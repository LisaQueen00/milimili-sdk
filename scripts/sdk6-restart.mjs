import { fork } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { MilimiliClient, encodeEnvelope } from "../typescript/dist/index.js";
const phase = process.argv[2];
if (!phase) {
  const dir = await mkdtemp(join(tmpdir(), "sdk6-restart-"));
  const secrets = new Map();
  try {
    for (const step of ["interrupt", "recover", "verify"]) {
      await new Promise((resolve, reject) => {
        const child = fork(import.meta.filename, [step, dir]);
        let entered = false;
        const timer = setTimeout(() => child.kill("SIGKILL"), 10000);
        child.on("message", (m) => {
          if (m.op === "entered") {
            entered = m.id === "stored";
            child.kill("SIGKILL");
          } else {
            if (m.op === "set") secrets.set(m.key, m.value);
            child.send({ value: secrets.get(m.key) });
          }
        });
        child.once("error", reject);
        child.once("exit", (code, signal) => {
          clearTimeout(timer);
          if (
            step === "interrupt" ? entered && signal === "SIGKILL" : code === 0
          )
            resolve();
          else reject(Error("Unexpected termination in " + step));
        });
      });
    }
    console.log("SQLite consumer restart OK");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
} else {
  const request = (op, key, value) =>
    new Promise((resolve) => {
      process.once("message", (reply) => resolve(reply.value));
      process.send({ op, key, value });
    });
  const client = await MilimiliClient.create({
    server: "http://localhost:8000",
    dataDir: process.argv[3],
    credentials: {
      get: (key) => request("get", key),
      set: (k, v) => request("set", k, v),
      delete: () => {},
      close: () => {},
    },
  });
  if (phase === "interrupt") {
    const key = Buffer.alloc(32).toString("base64");
    const envelope = encodeEnvelope(
      {
        version: 1,
        operation: "message.create",
        type: "text",
        content: "hello",
      },
      key,
      "f".repeat(64),
      { conversationId: "c", clientMessageId: "m", senderId: "u" },
      2,
    );
    client.messages.handleEvent(
      {
        id: "stored",
        conversation_id: "c",
        client_message_id: "m",
        sender_id: "u",
        sequence: 42,
        created_at: "2026-01-01T00:00:00Z",
        envelope,
      },
      key,
    );
    client.messages.watch(
      async (m) => {
        process.send({ op: "entered", id: m.id });
        await new Promise(() => {});
      },
      { onFailure: () => process.exit(1) },
    );
    setInterval(() => {}, 1000);
  } else {
    if (phase === "recover") {
      const done = Promise.withResolvers();
      const watcher = client.messages.watch(
        async (m) => {
          assert.equal(m.id, "stored");
          assert.equal(m.sequence, 42);
          assert.equal(m.sentAt, "2026-01-01T00:00:00Z");
          done.resolve();
        },
        { onFailure: done.reject },
      );
      await done.promise;
      await watcher.stop();
    }
    assert.equal(client.messages.unconsumed().length, 0);
    await client.close();
  }
}
