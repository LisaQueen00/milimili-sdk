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
