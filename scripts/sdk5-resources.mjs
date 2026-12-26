import assert from "node:assert/strict";
import { renameSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { SQLiteStore } from "../typescript/dist/index.js";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  MilimiliClient,
  MemoryCredentialStore,
  MemoryStore,
} from "../typescript/dist/index.js";

const base = process.env.MILIMILI_BASE_URL ?? "http://127.0.0.1:8000/";
const alicePassword = process.env.MILIMILI_ALICE_PASSWORD;
const bobPassword = process.env.MILIMILI_BOB_PASSWORD;
if (!alicePassword || !bobPassword)
  throw new Error("Set MILIMILI_ALICE_PASSWORD and MILIMILI_BOB_PASSWORD");
const [scenario, phase, dir] = process.argv.slice(2);
const recovery = phase === "recover";
const root = dir ?? mkdtempSync(join(tmpdir(), "milimili-sdk5-"));
const source = join(root, "source.bin");
const output = join(root, "output.bin");
const digest = (p) =>
  createHash("sha256").update(readFileSync(p)).digest("hex");
const marker = `sdk5-${Date.now()}-${Math.random().toString(16).slice(2)}`;
async function open(role) {
  const credentials = new MemoryCredentialStore();
  const path = join(root, role);
  const installationId = recovery
    ? readFileSync(path + ".id", "utf8")
    : randomUUID();
  if (recovery)
    await credentials.set(
      "device_private_key",
      readFileSync(path + ".key", "utf8"),
    );
  const client = await MilimiliClient.create(
    { serverUrl: base, installationId },
    credentials,
    new SQLiteStore(path + ".sqlite"),
  );
  if (!recovery) {
    writeFileSync(path + ".id", installationId);
    writeFileSync(path + ".key", client.key.exportPkcs8(), { mode: 0o600 });
  }
  return client;
}
const alice = await open("alice"),
  bob = await open("bob");
const result = {};
try {
  await alice.auth.login({ username: "test_alice", password: alicePassword });
  await bob.auth.login({ username: "test_bob", password: bobPassword });
  const ac = await alice.capabilities();
  const bc = await bob.capabilities();
  result.chunkSize = Number(ac.resourceLimits?.chunk_size);
  assert.ok(result.chunkSize > 0);
  if (!recovery)
    writeFileSync(source, Buffer.alloc(result.chunkSize * 2 + 77, 90));
  result.sourceSha256 = digest(source);
  if (recovery) {
    const target = scenario === "A" ? alice : bob;
    assert.deepEqual(await target.resources.recoverPending(), {
      completed: 1,
      failed: 0,
    });
    assert.equal(target.resourceTasks.list()[0].state, "complete");
  }
  if (!recovery || scenario === "A") {
    result.protocol = {
      alice: ac.socketProtocol,
      bob: bc.socketProtocol,
      resources: Boolean(ac.resourceLimits),
    };
    const conversation = await alice.conversations.createDirect(bc.userId);
    result.conversationId = conversation.id;
    const descriptor = recovery
      ? alice.resourceTasks.list()[0].descriptor
      : await alice.resources.upload(
          source,
          "sdk5.bin",
          "application/octet-stream",
          result.chunkSize,
        );
    result.upload = {
      resourceId: descriptor.id,
      size: descriptor.size,
      sha256: descriptor.sha256,
    };
    await alice.realtime.connect(ac.socketProtocol);
    await bob.realtime.connect(bc.socketProtocol);
    const events = [];
    const onEvent = (event) => {
      if (event.conversation_id === conversation.id) events.push(event);
    };
    bob.realtime.on("conversation:event", onEvent);
    const content = {
      version: 1,
      operation: "message.create",
      type: "text",
      content: marker,
      attachments: [descriptor],
    };
    result.trace = {
      descriptorId: descriptor.id,
      contentAttachmentId: content.attachments[0].id,
    };
    const sent = await alice.messages.sendAttachments(conversation.id, content);
    assert.ok(sent.ok && sent.message_id);
    result.trace.sendMessageId = sent.message_id;
    const event = await new Promise((resolve, reject) => {
      const deadline = Date.now() + 15000;
      const poll = () => {
        const match = events.find(
          (item) =>
            item.resource_ids?.[0] === descriptor.id &&
            item.id === sent.message_id &&
            item.conversation_id === conversation.id,
        );
        if (match) return resolve(match);
        if (Date.now() >= deadline)
          return reject(new Error("correlated message receive timeout"));
        setTimeout(poll, 25);
      };
      poll();
    });
    result.trace.eventMessageId = event.id;
    result.trace.eventResourceIds = event.resource_ids;
    const saved = await bob.messages.acceptEvent(event, bc.key);
    assert.ok(saved);
    const received = bob.messages
      .list(conversation.id)
      .find((m) => m.id === event.id).content[1];
    assert.ok(received.id === descriptor.id);
    assert.ok(!("key" in received));
    if (!scenario) {
      const original = bob.transport.requestBytes;
      const entered = Promise.withResolvers();
      const destination = output + ".cancel";
      writeFileSync(destination, "caller");
      bob.transport.requestBytes = async function (
        method,
        path,
        body,
        options,
      ) {
        if (
          method !== "GET" ||
          path !== "/resources/" + received.id + "/content"
        )
          return original.call(this, method, path, body, options);
        entered.resolve();
        return new Promise((_, reject) => {
          options.signal.addEventListener(
            "abort",
            () => reject(Error("cancel observed")),
            { once: true },
          );
        });
      };
      try {
        const transfer = bob.messages.download(
          conversation.id,
          event.id,
          received.id,
          destination,
        );
        const rejected = assert.rejects(transfer, /cancel observed/);
        await Promise.race([entered.promise, rejected]);
        const task = bob.resources
          .pending()
          .find((t) => t.direction === "download");
        assert.ok(task);
        const plain = destination + "." + task.id + ".milimili-staging.plain";
        if (process.platform !== "win32") {
          assert.equal(statSync(plain).mode & 0o777, 0o600);
          assert.equal(statSync(bob.resourceTasks.get(task.id).stagingPath).mode & 0o777, 0o600);
        }
        renameSync(plain, plain + ".original");
        writeFileSync(plain, "replacement");
        await bob.resources.cancel(task);
        await rejected;
        assert.equal(readFileSync(destination, "utf8"), "caller");
        assert.equal(readFileSync(plain, "utf8"), "replacement");
        assert.equal(bob.resourceTasks.get(task.id).state, "cancelled");
        console.log("active cancellation and file ownership OK");
      } finally {
        bob.transport.requestBytes = original;
      }
    }
    await bob.messages.download(conversation.id, event.id, received.id, output);
  }
  assert.equal(digest(output), result.sourceSha256);
  console.log(
    JSON.stringify({
      scenario,
      sha256: digest(output),
      messageId: result.trace?.sendMessageId,
    }),
  );
} finally {
  await alice.close();
  await bob.close();
  if (!dir) rmSync(root, { recursive: true, force: true });
}
