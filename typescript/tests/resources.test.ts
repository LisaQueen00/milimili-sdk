import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQLiteStore, encodeEnvelope } from "../src/index.js";
import { describe, expect, it } from "vitest";
import {
  decryptResourceChunk,
  encryptResourceChunk,
  resourceChunkCount,
  resourceSha256,
} from "../src/resources.js";
import { MemoryResourceTaskStore } from "../src/resource-transfer.js";

describe("resource chunks", () => {
  const id = "00112233-4455-4677-8899-aabbccddeeff";
  const key = Buffer.alloc(32, 0x11);
  it("encrypts and authenticates chunk boundaries", () => {
    const plain = Buffer.from("abc");
    const chunk = encryptResourceChunk(id, key, 0, plain, 3, 1048576);
    expect(chunk.length).toBe(31);
    expect(decryptResourceChunk(id, key, 0, chunk, 3, 1048576)).toEqual(plain);
    expect(resourceChunkCount(1048577, 1048576)).toBe(2);
    expect(resourceSha256(plain)).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
  it("rejects tampering and wrong context", () => {
    const chunk = encryptResourceChunk(id, key, 0, Buffer.from("abc"), 3, 1048576);
    chunk[20] ^= 1;
    expect(() => decryptResourceChunk(id, key, 0, chunk, 3, 1048576)).toThrow();
  });
  it("persists resumable task state", () => {
    const store = new MemoryResourceTaskStore();
    store.save({
      id: "task",
      resourceId: id,
      direction: "upload",
      state: "uploading",
      path: "/tmp/a",
      stagingPath: "/tmp/a.stage",
      confirmed: 31,
    });
    store.update("task", { confirmed: 62, state: "ready" });
    expect(store.get("task")?.confirmed).toBe(62);
    expect(store.list()).toHaveLength(1);
  });
});
it("decrypts the independent resource protocol vector", () => {
  const block = Buffer.from(
    "000102030405060708090a0b7281d5d677ae46eb0560179510c1ff70e8d73b",
    "hex",
  );
  expect(
    decryptResourceChunk(
      "00112233-4455-4677-8899-aabbccddeeff",
      Buffer.alloc(32, 17),
      0,
      block,
      3,
      1048576,
    ).toString(),
  ).toBe("abc");
});
it("preserves SDK.4 consumption during migration and reopens tasks", () => {
  const dir = mkdtempSync(join(tmpdir(), "sdk5-"));
  try {
    const path = join(dir, "store");
    const db = new DatabaseSync(path);
    db.exec(
      "CREATE TABLE schema_version(version INTEGER NOT NULL); INSERT INTO schema_version VALUES(2); CREATE TABLE consumption(message_id TEXT PRIMARY KEY, consumed_at TEXT NOT NULL); INSERT INTO consumption VALUES('m','saved')",
    );
    db.close();
    const first = new SQLiteStore(path);
    first.resourceTasks.save({
      id: "t",
      direction: "download",
      state: "awaiting_ack",
      path: "a",
      stagingPath: "b",
      confirmed: 31,
      owner: "o",
    });
    first.close();
    const second = new SQLiteStore(path);
    expect(second.resourceTasks.get("t")).toMatchObject({
      owner: "o",
      confirmed: 31,
      state: "awaiting_ack",
    });
    second.close();
    const check = new DatabaseSync(path, { readOnly: true });
    expect(
      check.prepare("SELECT consumed_at FROM consumption WHERE message_id='m'").get()?.consumed_at,
    ).toBe("saved");
    check.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it("rejects duplicate IDs and legacy attachment routes", () => {
  const id = "00112233-4455-4677-8899-aabbccddeeff";
  const attachment = {
    id,
    name: "a",
    mime: "text/plain",
    format_version: 1,
    size: 1,
    chunk_size: 1,
    key: "1".repeat(64),
    sha256: "2".repeat(64),
  };
  const content = {
    version: 1,
    type: "text",
    operation: "message.create",
    content: "x",
    attachments: [attachment, attachment],
  };
  const route = { conversationId: id, senderId: id, clientMessageId: id, resourceIds: [id, id] };
  for (const v of [3, 4] as const)
    expect(() =>
      encodeEnvelope(content, Buffer.alloc(32).toString("base64"), "a".repeat(64), route, v),
    ).toThrow();
});
