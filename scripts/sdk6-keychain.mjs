import {
  MacOSKeychainCredentialStore as Store,
  MilimiliClient,
  MilimiliError,
} from "../typescript/dist/index.js";
import { randomUUID, createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
const hash = (value) => createHash("sha256").update(value).digest("hex");
const server = new URL(process.env.SDK_SERVER ?? "http://127.0.0.1:8000")
  .origin;
if (new URL(server).hostname !== "127.0.0.1" || process.platform !== "darwin")
  throw Error("Requires macOS and a loopback backend");
const live = process.env.SDK_KEYCHAIN_LOGIN === "1";
let phase = "initialize";
function check(ok) {
  if (!ok) throw Error("Verification failed");
}
function report(error) {
  console.error(
    phase,
    error instanceof MilimiliError ? error.code : "CHECK_FAILED",
  );
  process.exitCode = 1;
}
const adapter = (id) => new Store("milimili-sdk-test", id);
const open = (dataDir) =>
  MilimiliClient.create({ server, dataDir, credentials: "system" });
async function child() {
  const [, , , dir, id, digest, identity] = process.argv;
  const store = adapter(id);
  phase = "cross-process read";
  try {
    check(hash(await store.get("sample")) === digest);
  } finally {
    await store.close();
  }
  phase = "device recovery";
  const client = await open(dir);
  try {
    check(
      hash(client.config.installationId + client.key.publicKey) === identity,
    );
    if (live) {
      phase = "session recovery";
      check((await client.start()).username === "test_alice");
      phase = "logout";
      await client.logout();
      try {
        await client.restoreSession();
        check(false);
      } catch (error) {
        check(error.code === "CREDENTIALS_NOT_FOUND");
      }
    }
  } finally {
    await client.close();
  }
}
async function parent() {
  const id = randomUUID(),
    store = adapter(id);
  const dir = await mkdtemp(join(tmpdir(), "sdk-keychain-"));
  let wrote = false,
    device = false;
  try {
    phase = "initial lookup";
    check((await store.get("sample")) === undefined);
    wrote = true;
    phase = "write and update";
    const value =
      "\uFEFF-----BEGIN TEST-----\r\n" +
      randomUUID() +
      " 雪 🐈 \0 $'\\\n-----END TEST-----\n\t  ";
    for (const sample of [randomUUID(), value]) {
      await store.set("sample", sample);
      check((await store.get("sample")) === sample);
    }
    phase = "device creation";
    device = true;
    const client = await open(dir);
    const identity = hash(client.config.installationId + client.key.publicKey);
    try {
      if (live) {
        phase = "login";
        check(process.env.MILIMILI_ALICE_PASSWORD);
        await client.start({
          username: "test_alice",
          password: process.env.MILIMILI_ALICE_PASSWORD,
        });
      }
    } finally {
      await client.close();
    }
    phase = "restart";
    const childEnv = {
      HOME: process.env.HOME,
      PATH: process.env.PATH,
      SDK_SERVER: server,
      SDK_KEYCHAIN_LOGIN: live ? "1" : "0",
    };
    const result = spawnSync(
      process.execPath,
      [process.argv[1], "child", dir, id, hash(value), identity],
      {
        env: childEnv,
        stdio: ["ignore", "inherit", "inherit"],
        timeout: 60000,
      },
    );
    check(result.status === 0);
  } catch (e) {
    report(e);
  } finally {
    phase = "cleanup";
    if (device) {
      const db = new DatabaseSync(join(dir, "installation.sqlite"), {
        readOnly: true,
      });
      const row = db.prepare("SELECT id FROM identity").get();
      db.close();
      if (row?.id) {
        const credentials = new Store(
          "milimili-sdk",
          JSON.stringify([server, row.id]),
        );
        for (const key of ["token", "device_private_key"])
          try {
            await credentials.delete(key);
            check((await credentials.get(key)) === undefined);
          } catch (e) {
            report(e);
          }
        await credentials.close();
      }
    }
    if (wrote)
      try {
        await store.delete("sample");
        await store.delete("sample");
        check((await store.get("sample")) === undefined);
      } catch (e) {
        report(e);
      }
    await store.close();
    await rm(dir, { recursive: true, force: true });
  }
  if (!process.exitCode)
    console.log(
      "Keychain lifecycle OK",
      live
        ? "including session restore and logout"
        : "including device restore",
    );
}
try {
  if (process.argv[2] === "child") await child();
  else await parent();
} catch (e) {
  report(e);
}
