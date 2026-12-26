import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MilimiliClient } from "@milimili/sdk";
import assert from "node:assert/strict";
const server = process.env.SDK_SERVER ?? "http://127.0.0.1:8000";
assert.equal(new URL(server).hostname, "127.0.0.1");
const directory = await mkdtemp(join(tmpdir(), "sdk6-accounts-"));
const values = new Map();
/** @type {import("@milimili/sdk").CredentialStore} */
const credentials = {
  async get(key) {
    return values.get(key);
  },
  async set(key, value) {
    values.set(key, value);
  },
  async delete(key) {
    values.delete(key);
  },
  async close() {},
};
/** @param {string} name */
const create = (name) =>
  MilimiliClient.create({ server, credentials, dataDir: join(directory, name) });
const a = await create("sender");
let b = await create("receiver");
/** @param {MilimiliClient} receiver
 * @param {Promise<import("@milimili/sdk").SendResult>} send
 * @returns {Promise<import("@milimili/sdk").Message>} */
async function deliver(receiver, send) {
  const sent = await send;
  assert.ok(sent.ok && sent.message_id, sent.error);
  const found = receiver.messages.unconsumed().find((m) => m.id === sent.message_id);
  if (found) return found;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("delivery timeout")), 15000);
    receiver.on("message", (m) => {
      if (m.id === sent.message_id) {
        clearTimeout(timer);
        resolve(m);
      }
    });
  });
}
try {
  assert.ok(process.env.MILIMILI_ALICE_PASSWORD && process.env.MILIMILI_BOB_PASSWORD);
  await a.start({ username: "test_alice", password: process.env.MILIMILI_ALICE_PASSWORD });
  const user = await b.start({ username: "test_bob", password: process.env.MILIMILI_BOB_PASSWORD });
  const { id } = await a.conversations.createDirect(user.id);
  console.log("connected", (await a.capabilities()).socketProtocol);
  if (process.env.SDK_PROTOCOL)
    assert.equal((await a.capabilities()).socketProtocol, Number(process.env.SDK_PROTOCOL));
  await b.disconnect();
  await b.start();
  const message = await deliver(b, a.messages.sendText(id, "SDK.6"));
  assert.equal(message.content[0].text, "SDK.6");
  assert.ok(message.sentAt && Number.isInteger(message.sequence));
  /** @type {import("@milimili/sdk").SurfaceDocument} */
  const ui = {
    version: "1.0",
    messages: [
      {
        version: "1.0",
        createSurface: { surfaceId: "panel", catalogId: "urn:milimili:catalog:1" },
      },
      {
        version: "1.0",
        updateComponents: {
          surfaceId: "panel",
          components: [
            {
              id: "root",
              component: "Button",
              child: "label",
              action: { event: { name: "confirm" } },
            },
            { id: "label", component: "Text", text: "Confirm" },
          ],
        },
      },
    ],
  };
  const root = await deliver(b, a.messages.send(id, [{ kind: "a2ui", text: "Confirm", ui }]));
  const target = { conversationId: id, targetMessageId: root.id };
  const act = await deliver(
    a,
    b.a2ui.action({
      ...target,
      text: "Confirm",
      revision: 0,
      action: { name: "confirm", component: "root", surface: "panel", values: {} },
    }),
  );
  assert.equal(act.targetMessageId, root.id);
  const feedback = await deliver(
    b,
    a.a2ui.feedback({
      ...target,
      text: "Accepted",
      revision: 1,
      sourceActionId: act.id,
      feedback: { status: "accepted", text: "OK" },
    }),
  );
  assert.equal(feedback.sourceActionId, act.id);
  const update = await deliver(
    b,
    a.a2ui.update({ ...target, text: "Done", revision: 1, closed: true, mode: "snapshot", ui }),
  );
  assert.equal(update.closed, true);
  assert.equal(b.a2ui.state(id, root.id).closed, true);
  if ((await a.capabilities()).socketProtocol === 4) {
    const dir = await mkdtemp(join(tmpdir(), "sdk6-file-"));
    try {
      const path = join(dir, "test.txt");
      await writeFile(path, "SDK.6 attachment");
      const doc = structuredClone(ui);
      assert.ok("updateComponents" in doc.messages[1]);
      doc.messages[1].updateComponents.components = [
        { id: "root", component: "FileAttachment", resourceId: "file:0" },
      ];
      const media = await deliver(
        b,
        a.messages.send(id, [
          { kind: "a2ui", text: "file", ui: doc },
          { kind: "attachment", path, name: "test.txt", mime: "text/plain" },
        ]),
      );
      const [body, file] = media.content;
      assert.ok(body.kind === "a2ui" && file && "updateComponents" in body.ui.messages[1]);
      assert.equal(body.ui.messages[1].updateComponents.components[0].resourceId, file.id);
      assert.ok(!("key" in file));
      await b.close();
      b = await create("receiver");
      await b.start();
      assert.equal(b.a2ui.state(id, root.id).feedback[act.id].revision, 1);
      await b.messages.download(id, media.id, file.id, path + ".out");
      assert.equal(await readFile(path + ".out", "utf8"), "SDK.6 attachment");
      console.log("A2UI attachment OK");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  console.log("text, reconnect, A2UI create/action/feedback/update OK");
} finally {
  try {
    await Promise.all([a.logout(), b.logout()]);
    await assert.rejects(b.restoreSession(), { code: "CREDENTIALS_NOT_FOUND" });
  } finally {
    await Promise.all([a.close(), b.close()]);
    await rm(directory, { recursive: true, force: true });
  }
}
