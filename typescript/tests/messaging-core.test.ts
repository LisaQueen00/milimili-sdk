import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { decodeEnvelope, encodeEnvelope } from "../src/protocol.js";
import { MemoryStore, SQLiteStore } from "../src/storage.js";
import { MessagingClient } from "../src/messaging.js";

const key = randomBytes(32).toString("base64");
const route = {
  conversationId: "00000000-0000-4000-8000-000000000001",
  clientMessageId: "01900000-0000-7000-8000-000000000001",
  senderId: "00000000-0000-4000-8000-000000000002",
  operation: "message.create",
  revision: 0,
  closed: false,
};

describe("messaging core", () => {
  it("round trips encrypted content and rejects wrong key or AAD", () => {
    const envelope = encodeEnvelope(
      { version: 1, operation: "message.create", type: "text", content: "vector" },
      key,
      "a".repeat(64),
      route,
      2,
    );
    expect(decodeEnvelope(envelope, key, route).content).toBe("vector");
    expect(() => decodeEnvelope(envelope, randomBytes(32).toString("base64"), route)).toThrow();
    expect(() =>
      decodeEnvelope(envelope, key, { ...route, senderId: "00000000-0000-4000-8000-000000000003" }),
    ).toThrow();
    const tampered = { ...envelope, ciphertext: `${envelope.ciphertext.slice(0, -2)}AA` };
    expect(() => decodeEnvelope(tampered, key, route)).toThrow();
  });

  it("rejects invalid content, size and compressed payload corruption", () => {
    expect(() =>
      encodeEnvelope(
        { version: 1, operation: "message.create", type: "text", content: "" },
        key,
        "a".repeat(64),
        route,
        2,
      ),
    ).toThrow();
    expect(() =>
      encodeEnvelope(
        { version: 1, operation: "message.create", type: "text", content: "x".repeat(4097) },
        key,
        "a".repeat(64),
        route,
        2,
      ),
    ).toThrow();
    const compressed = encodeEnvelope(
      { version: 1, operation: "message.create", type: "text", content: "x".repeat(4096) },
      key,
      "a".repeat(64),
      route,
      3,
    );
    const raw = Buffer.from(compressed.ciphertext, "base64");
    raw[raw.length - 1] = raw[raw.length - 1]! ^ 1;
    expect(() =>
      decodeEnvelope({ ...compressed, ciphertext: raw.toString("base64") }, key, route),
    ).toThrow();
  });

  it("persists messages, rejects duplicates, and reopens isolated SQLite data", () => {
    const directory = mkdtempSync(join(tmpdir(), "milimili-sdk3-"));
    const path = join(directory, "messages.sqlite");
    const message = {
      id: "server-1",
      clientMessageId: route.clientMessageId,
      conversationId: route.conversationId,
      senderId: route.senderId,
      content: {
        version: 1 as const,
        operation: "message.create",
        type: "text" as const,
        content: "stored",
      },
      envelope: encodeEnvelope(
        { version: 1, operation: "message.create", type: "text", content: "stored" },
        key,
        "a".repeat(64),
        route,
        2,
      ),
      status: "received",
    };
    try {
      const first = new SQLiteStore(path);
      expect(first.saveIncoming(message)).toBe(true);
      expect(first.saveIncoming(message)).toBe(false);
      first.close();
      const reopened = new SQLiteStore(path);
      expect(reopened.list(route.conversationId)).toHaveLength(1);
      reopened.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("migrates schema version 1 to version 3", () => {
    const directory = mkdtempSync(join(tmpdir(), "milimili-sdk3-migration-"));
    const path = join(directory, "messages.sqlite");
    try {
      const db = new DatabaseSync(path);
      db.exec(
        "CREATE TABLE schema_version(version INTEGER NOT NULL); INSERT INTO schema_version VALUES (1); CREATE TABLE messages(id TEXT PRIMARY KEY, client_message_id TEXT NOT NULL, conversation_id TEXT NOT NULL, sender_id TEXT NOT NULL, content TEXT NOT NULL, envelope TEXT NOT NULL, status TEXT NOT NULL, UNIQUE(conversation_id, client_message_id));",
      );
      db.close();
      const store = new SQLiteStore(path);
      const version = new DatabaseSync(path)
        .prepare("SELECT version FROM schema_version")
        .get() as { version: number };
      expect(version.version).toBe(3);
      store.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("retains the original envelope across an uncertain send and supports application consumption", async () => {
    const store = new MemoryStore();
    const responses = [
      { ok: false, error: "pending" },
      { ok: true, message_id: "server-2", sequence: 2 },
    ];
    const fakeRealtime = { emit: async () => responses.shift() } as never;
    const client = new MessagingClient(
      fakeRealtime,
      store,
      async () => ({
        userId: route.senderId,
        keyId: "a".repeat(64),
        key,
        socketProtocol: 4 as const,
      }),
      () => route.senderId,
    );
    const first = await client.sendText(route.conversationId, "retry me");
    const original = store.pendingOutgoing()[0]!.message.envelope;
    const originalId = store.pendingOutgoing()[0]!.message.clientMessageId;
    expect(first.error).toBe("pending");
    expect(store.pendingOutgoing()[0]!.message.clientMessageId).toBe(originalId);
    await client.retryPending();
    expect(store.list(route.conversationId)[0]!.envelope).toEqual(original);
    const incoming = {
      ...store.list(route.conversationId)[0]!,
      id: "incoming-1",
      status: "received",
    };
    store.saveIncoming(incoming);
    await client.consume(incoming.id, async () => undefined);
    expect(client.unconsumed()).toHaveLength(0);
  });

  it("keeps failed consumption recoverable and serializes concurrent consumption", async () => {
    const store = new MemoryStore();
    const message = {
      id: "incoming-2",
      clientMessageId: route.clientMessageId,
      conversationId: route.conversationId,
      senderId: route.senderId,
      content: {
        version: 1 as const,
        operation: "message.create",
        type: "text" as const,
        content: "consume",
      },
      envelope: encodeEnvelope(
        { version: 1, operation: "message.create", type: "text", content: "consume" },
        key,
        "a".repeat(64),
        route,
        2,
      ),
      status: "received",
    };
    store.saveIncoming(message);
    const client = new MessagingClient(
      { emit: async () => ({ ok: true }) } as never,
      store,
      async () => ({
        userId: route.senderId,
        keyId: "a".repeat(64),
        key,
        socketProtocol: 4 as const,
      }),
      () => route.senderId,
    );
    await expect(
      client.consume(message.id, async () => {
        throw new Error("temporary");
      }),
    ).rejects.toThrow("temporary");
    expect(client.unconsumed()).toHaveLength(1);
    let calls = 0;
    await Promise.all([
      client.consume(message.id, async () => {
        calls++;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }),
      client.consume(message.id, async () => {
        calls++;
      }),
    ]);
    expect(calls).toBe(1);
    expect(client.unconsumed()).toHaveLength(0);
  });
});
