import { MilimiliError } from "./errors.js";
import { spawn } from "node:child_process";

async function runSecurity(args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("security", args, { stdio: ["pipe", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0
        ? resolve(Buffer.concat(chunks).toString("utf8"))
        : reject(Object.assign(new Error("security command failed"), { code })),
    );
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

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

export class MacOSKeychainCredentialStore implements CredentialStore {
  private closed = false;
  constructor(
    private readonly service: string,
    private readonly account: string,
  ) {}
  async get(key: string): Promise<string | undefined> {
    this.ensureOpen();
    try {
      const stdout = await runSecurity([
        "find-generic-password",
        "-s",
        this.service,
        "-a",
        `${this.account}:${key}`,
        "-w",
      ]);
      return stdout.trimEnd();
    } catch (error) {
      if (this.isMissing(error)) return undefined;
      throw new MilimiliError("CREDENTIALS_UNAVAILABLE", "Unable to read macOS Keychain", {
        cause: error,
      });
    }
  }
  async set(key: string, value: string): Promise<void> {
    this.ensureOpen();
    if (!key || !value)
      throw new MilimiliError(
        "CREDENTIALS_INVALID",
        "Credential keys and values must be non-empty",
      );
    try {
      await runSecurity(
        ["add-generic-password", "-U", "-s", this.service, "-a", `${this.account}:${key}`, "-w"],
        `${value}\n`,
      );
    } catch (error) {
      throw new MilimiliError("CREDENTIALS_UNAVAILABLE", "Unable to write macOS Keychain", {
        cause: error,
      });
    }
  }
  async delete(key: string): Promise<void> {
    this.ensureOpen();
    try {
      await runSecurity([
        "delete-generic-password",
        "-s",
        this.service,
        "-a",
        `${this.account}:${key}`,
      ]);
    } catch (error) {
      if (!this.isMissing(error))
        throw new MilimiliError("CREDENTIALS_UNAVAILABLE", "Unable to delete macOS Keychain item", {
          cause: error,
        });
    }
  }
  async close(): Promise<void> {
    this.closed = true;
  }
  private ensureOpen(): void {
    if (this.closed)
      throw new MilimiliError("CREDENTIALS_UNAVAILABLE", "Credential store is closed");
  }
  private isMissing(error: unknown): boolean {
    return (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error.code === 44 || error.code === 128)
    );
  }
}
