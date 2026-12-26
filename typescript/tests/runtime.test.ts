import { it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MilimiliClient, MemoryCredentialStore, encodeEnvelope } from "../src/index.js";

const server = "http://localhost:8000";
it("locks and reopens the workspace with the same installation", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "sdk-test-"));
  const memory = new MemoryCredentialStore();
  const credentials = {
    get: memory.get.bind(memory),
    set: memory.set.bind(memory),
    delete: memory.delete.bind(memory),
    close: async () => {},
  };
  const options = { server, dataDir, credentials };
  try {
    const first = await MilimiliClient.create(options);
    await expect(MilimiliClient.create(options)).rejects.toThrow(/locked|busy/i);
    await Promise.all([first.close(), first.close()]);
    await expect(
      MilimiliClient.create({ ...options, credentials: "memory" }),
    ).rejects.toMatchObject({ code: "CREDENTIALS_NOT_FOUND" });
    await expect(first.connect()).rejects.toThrow(/closed/i);
    await expect(
      MilimiliClient.create({ ...options, server: "http://localhost:8001" }),
    ).rejects.toThrow(/server mismatch/i);
    const second = await MilimiliClient.create(options);
    expect(second.config.installationId).toBe(first.config.installationId);
    expect(second.key.publicKey).toBe(first.key.publicKey);
    await second.close();
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

it("runs conversations concurrently and retains exhausted messages in order", async () => {
  const client = await MilimiliClient.create({ server, store: "memory", credentials: "memory" });
  const key = Buffer.alloc(32).toString("base64");
  const add = (id: string, conversationId: string) => {
    const envelope = encodeEnvelope(
      { version: 1, operation: "message.create", type: "text", content: id },
      key,
      "a".repeat(64),
      { conversationId, clientMessageId: id, senderId: "sender" },
      2,
    );
    client.messages.handleEvent(
      { id, client_message_id: id, conversation_id: conversationId, sender_id: "sender", envelope },
      key,
    );
  };
  add("1", "a");
  add("2", "a");
  const started = Promise.withResolvers<void>();
  const unblock = Promise.withResolvers<void>();
  const failed = Promise.withResolvers<void>();
  const calls: string[] = [];
  const watch = client.messages.watch(
    async ({ id }) => {
      calls.push(id);
      if (id === "1") {
        await unblock.promise;
        throw Error("retry");
      }
      if (id === "3") started.resolve();
    },
    { concurrency: 2, retries: 1, onFailure: () => failed.resolve() },
  );
  add("3", "b");
  await started.promise;
  expect(calls).toEqual(["1", "3"]);
  unblock.resolve();
  await failed.promise;
  await watch.stop();
  expect(calls).toEqual(["1", "3", "1"]);
  expect(client.messages.unconsumed().map((m) => m.id)).toEqual(["1", "2"]);
  await client.close();
});
