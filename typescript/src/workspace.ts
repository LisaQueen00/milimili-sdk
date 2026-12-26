import type { DatabaseSync } from "node:sqlite";
import { openDatabase } from "./database.js";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { validateClientConfig } from "./config.js";
import {
  MacOSKeychainCredentialStore,
  MemoryCredentialStore,
  type CredentialStore,
} from "./credentials.js";
import { MemoryStore, SQLiteStore, type MessageStore } from "./storage.js";
import { MilimiliError } from "./errors.js";

export interface ClientOptions {
  logLevel?: "silent" | "error" | "warn" | "info" | "debug";
  server: string;
  dataDir?: string;
  store?: "memory" | MessageStore;
  credentials: "system" | "memory" | CredentialStore;
  userAgent?: string;
}
export function openWorkspace(input: ClientOptions) {
  const config = validateClientConfig({
    serverUrl: input.server,
    installationId: randomUUID(),
    userAgent: input.userAgent,
  });
  const url = new URL(config.serverUrl);
  const invalid = (message: string) => new MilimiliError("CONFIGURATION_INVALID", message);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw invalid("Expected HTTP origin");
  config.serverUrl = url.origin;
  if (!input.dataDir && !input.store) throw invalid("Specify dataDir or an explicit store");
  if (input.credentials === "system" && (process.platform !== "darwin" || !input.dataDir))
    throw invalid("System credentials require macOS and dataDir");
  const dir = input.dataDir ? resolve(input.dataDir) : undefined;
  let db: DatabaseSync | undefined;
  let lock: DatabaseSync | undefined;
  try {
    if (dir) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      mkdirSync(join(dir, "staging"), { recursive: true, mode: 0o700 });
      lock = openDatabase(join(dir, "lock.sqlite"));
      lock.exec("BEGIN IMMEDIATE");
      db = openDatabase(join(dir, "installation.sqlite"));
      db.exec(
        "CREATE TABLE IF NOT EXISTS identity(id TEXT PRIMARY KEY,server TEXT,account TEXT,device TEXT); BEGIN IMMEDIATE",
      );
      const row = db.prepare("SELECT * FROM identity").get();
      if (row) {
        if (row.server !== url.origin || typeof row.id !== "string")
          throw invalid("Workspace server mismatch");
        config.installationId = validateClientConfig({
          ...config,
          installationId: row.id,
        }).installationId;
      } else
        db.prepare("INSERT INTO identity(id,server) VALUES(?,?)").run(
          config.installationId,
          url.origin,
        );
      db.exec("COMMIT");
    }
    const prefix = JSON.stringify([url.origin, config.installationId]);
    const source = input.credentials;
    if (!source) throw invalid("Specify credentials");
    const credentials: CredentialStore =
      source === "system"
        ? new MacOSKeychainCredentialStore("milimili-sdk", prefix)
        : source === "memory"
          ? new MemoryCredentialStore()
          : {
              get: (key) => source.get(prefix + key),
              set: (key, value) => source.set(prefix + key, value),
              delete: (key) => source.delete(prefix + key),
              close: () => source.close(),
            };
    const store =
      input.store === "memory"
        ? new MemoryStore()
        : (input.store ?? new SQLiteStore(join(dir ?? "", "messages.sqlite")));
    return {
      config,
      logLevel: input.logLevel ?? "silent",
      boundDevice: db?.prepare("SELECT device FROM identity").get()?.device,
      staging: dir ? join(dir, "staging") : undefined,
      credentials,
      store,
      release: () => {
        db?.close();
        lock?.close();
      },
      bind: (field: "device" | "account", value: string) => {
        if (!db) return;
        const row = db.prepare("SELECT * FROM identity").get();
        if (row?.[field] === value) return;
        if (row?.[field] !== null) throw invalid("Workspace " + field + " mismatch");
        db.prepare("UPDATE identity SET " + field + "=?").run(value);
      },
    };
  } catch (error) {
    db?.close();
    lock?.close();
    throw error;
  }
}
