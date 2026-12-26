import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decodeEnvelope, encodeEnvelope } from "../src/protocol.js";
import { SQLiteStore } from "../src/storage.js";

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
});
