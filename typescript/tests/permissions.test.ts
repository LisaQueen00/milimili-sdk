import { expect, it } from "vitest";
import { chmodSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MilimiliClient,
  SQLiteStore,
  SQLiteResourceTaskStore,
  type CredentialStore,
} from "../src/index.js";
const mode = (path: string) => statSync(path).mode & 0o777;
it.skipIf(process.platform === "win32")(
  "keeps new databases and recreated WAL sidecars private",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "sdk-perms-"));
    const dataDir = join(root, "client");
    const secrets = new Map<string, string>();
    const credentials: CredentialStore = {
      async get(k) {
        return secrets.get(k);
      },
      async set(k, v) {
        secrets.set(k, v);
      },
      async delete(k) {
        secrets.delete(k);
      },
      async close() {},
    };
    try {
      for (let cycle = 0; cycle < 2; cycle++) {
        const client = await MilimiliClient.create({
          server: "http://localhost",
          dataDir,
          credentials,
        });
        try {
          client.store.markConsumed("test" + cycle);
          for (const dir of [dataDir, join(dataDir, "staging")]) expect(mode(dir)).toBe(0o700);
          for (const name of [
            "installation.sqlite",
            "lock.sqlite",
            "messages.sqlite",
            "messages.sqlite-wal",
            "messages.sqlite-shm",
          ])
            expect(mode(join(dataDir, name)), name).toBe(0o600);
        } finally {
          await client.close();
        }
        for (const suffix of ["-wal", "-shm"])
          expect(existsSync(join(dataDir, "messages.sqlite" + suffix))).toBe(false);
        expect(mode(join(dataDir, "messages.sqlite"))).toBe(0o600);
      }
      const other = join(root, "other");
      chmodSync(dataDir, 0o750);
      const reopened = await MilimiliClient.create({
        server: "http://localhost",
        dataDir,
        credentials,
      });
      await reopened.close();
      expect(mode(dataDir)).toBe(0o750);
      writeFileSync(other, "untouched");
      chmodSync(other, 0o640);
      const existing = join(root, "existing.sqlite");
      new SQLiteStore(existing).close();
      chmodSync(existing, 0o640);
      new SQLiteStore(existing).close();
      expect(mode(existing)).toBe(0o640);
      const tasks = join(root, "tasks.sqlite");
      new SQLiteResourceTaskStore(tasks).close();
      expect(mode(tasks)).toBe(0o600);
      expect(mode(other)).toBe(0o640);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
