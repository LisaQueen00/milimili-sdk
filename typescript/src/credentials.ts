import { MilimiliError } from "./errors.js";
export interface CredentialStore {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  close(): Promise<void>;
}

export class MemoryCredentialStore implements CredentialStore {
  private readonly values = new Map<string, string>();
  private closed = false;

  async get(key: string): Promise<string | undefined> {
    this.ensureOpen();
    return this.values.get(key);
  }

  async set(key: string, value: string): Promise<void> {
    this.ensureOpen();
    if (!key || !value) {
      throw new MilimiliError(
        "CREDENTIALS_INVALID",
        "Credential keys and values must be non-empty",
      );
    }
    this.values.set(key, value);
  }

  async delete(key: string): Promise<void> {
    this.ensureOpen();
    this.values.delete(key);
  }

  async close(): Promise<void> {
    this.values.clear();
    this.closed = true;
  }

  private ensureOpen(): void {
    if (this.closed) {
      throw new MilimiliError("CREDENTIALS_UNAVAILABLE", "Credential store is closed");
    }
  }
}

import type { AsyncEntry } from "@napi-rs/keyring";

function invalid(): MilimiliError {
  return new MilimiliError("CREDENTIALS_INVALID", "Invalid credential data");
}

function failure(error: unknown): MilimiliError {
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  switch (code) {
    case "NoStorageAccess":
      return new MilimiliError("CREDENTIALS_ACCESS_DENIED", "Keychain access denied or locked");
    case "BadEncoding":
    case "BadDataFormat":
    case "Invalid":
    case "TooLong":
      return invalid();
    case "Cancelled":
      return new MilimiliError(
        "CANCELLED",
        "Keychain operation cancelled, verify state before retry",
      );
    case "TIMEOUT":
    case "ETIMEDOUT":
      return new MilimiliError(
        "TIMEOUT",
        "Keychain operation timed out, verify state before retry",
      );
    default:
      return new MilimiliError("CREDENTIALS_UNAVAILABLE", "Keychain operation failed");
  }
}

export class MacOSKeychainCredentialStore implements CredentialStore {
  private closed = false;
  private tail = Promise.resolve();
  constructor(
    private readonly service: string,
    private readonly account: string,
  ) {}
  private run<T>(key: string, work: (entry: AsyncEntry) => Promise<T>): Promise<T> {
    if (this.closed || process.platform !== "darwin")
      return Promise.reject(
        new MilimiliError("CREDENTIALS_UNAVAILABLE", "Requires an open macOS Keychain store"),
      );
    if ([key, this.service, this.account].some((s) => !s || s.includes("\0") || !s.isWellFormed()))
      return Promise.reject(invalid());
    const task = this.tail.then(async () => {
      const { AsyncEntry } = await import("@napi-rs/keyring").catch(() => {
        throw new MilimiliError(
          "CREDENTIALS_UNAVAILABLE",
          "Install @napi-rs/keyring and its macOS binary",
        );
      });
      try {
        return await work(new AsyncEntry(this.service, this.account + ":" + key));
      } catch (error) {
        if (error instanceof MilimiliError) throw error;
        throw failure(error);
      }
    });
    this.tail = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }
  get(key: string): Promise<string | undefined> {
    return this.run(key, async (entry) => {
      const bytes = await entry.getSecret();
      if (bytes === null) return undefined;
      if (!bytes?.length) throw invalid();
      try {
        return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          Uint8Array.from(bytes),
        );
      } catch {
        throw invalid();
      } finally {
        bytes.fill(0);
      }
    });
  }
  async set(key: string, value: string): Promise<void> {
    if (!value || !value.isWellFormed()) throw invalid();
    await this.run(key, async (entry) => {
      const bytes = Buffer.from(value, "utf8");
      try {
        await entry.setSecret(bytes);
      } finally {
        bytes.fill(0);
      }
    });
  }
  delete(key: string): Promise<void> {
    return this.run(key, async (entry) => {
      await entry.deleteCredential();
    });
  }
  async close(): Promise<void> {
    this.closed = true;
    await this.tail;
  }
}
