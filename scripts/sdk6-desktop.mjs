import { MilimiliClient } from "../typescript/dist/index.js";
import { randomUUID } from "node:crypto";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
const password = process.env.MILIMILI_ALICE_PASSWORD;
if (!password)
  throw Error("Set MILIMILI_ALICE_PASSWORD for the local test account");
const client = await MilimiliClient.create({
  server: "http://127.0.0.1:8000",
  store: "memory",
  credentials: "memory",
});
const marker = randomUUID();
const dir = await mkdtemp(join(tmpdir(), "sdk-native-"));
const path = join(dir, marker + ".txt");
function accepted(result) {
  if (!result.ok || !result.message_id) throw Error("Send rejected");
  return result.message_id;
}
try {
  await client.start({ username: "test_alice", password });
  const peer = (await client.contacts.list()).find(
    (c) => c.username === "test_bob",
  );
  if (!peer) throw Error("Missing test contact");
  const { id } = await client.conversations.createDirect(peer.id);
  await writeFile(path, marker);
  accepted(await client.messages.sendText(id, marker));
  accepted(
    await client.messages.sendFile(id, {
      kind: "attachment",
      path,
      name: marker + ".txt",
      mime: "text/plain",
    }),
  );
  const version = "1.0",
    surfaceId = "test";
  const ui = {
    version,
    messages: [
      {
        version,
        createSurface: { surfaceId, catalogId: "urn:milimili:catalog:1" },
      },
      {
        version,
        updateComponents: {
          surfaceId,
          components: [
            {
              id: "root",
              component: "Button",
              child: "label",
              action: { event: { name: "confirm" } },
            },
            { id: "label", component: "Text", text: marker },
          ],
        },
      },
    ],
  };
  const targetMessageId = accepted(
    await client.messages.send(id, [{ kind: "a2ui", text: marker, ui }]),
  );
  console.log(
    "Desktop test_bob: reply with this exact text, download and send back the same file, then click Confirm labelled",
    marker,
  );
  const done = Promise.withResolvers();
  const observed = new Set();
  const target = { conversationId: id, targetMessageId };
  const watcher = client.messages.watch(
    async (m) => {
      if (m.senderId !== peer.id || m.conversationId !== id) return;
      const [head, ...files] = m.content;
      if (head.kind === "text" && head.text === marker && !files.length)
        observed.add("text");
      for (const file of files)
        if (file.name === marker + ".txt" && file.size === marker.length) {
          await client.messages.download(id, m.id, file.id, path + ".return");
          if ((await readFile(path + ".return", "utf8")) !== marker)
            throw Error("File mismatch");
          observed.add("attachment");
        }
      if (
        head.kind === "action" &&
        m.targetMessageId === targetMessageId &&
        head.action.name === "confirm" &&
        head.action.component === "root" &&
        head.action.surface === surfaceId &&
        !observed.has("action")
      ) {
        accepted(
          await client.a2ui.feedback({
            ...target,
            revision: 1,
            text: "Accepted",
            sourceActionId: m.id,
            feedback: { status: "accepted", text: "Accepted" },
          }),
        );
        accepted(
          await client.a2ui.update({
            ...target,
            revision: 1,
            text: "Complete",
            closed: true,
            mode: "snapshot",
            ui: {
              version,
              messages: [
                ui.messages[0],
                {
                  version,
                  updateComponents: {
                    surfaceId,
                    components: [
                      { id: "root", component: "Text", text: "Complete" },
                    ],
                  },
                },
              ],
            },
          }),
        );
        observed.add("action");
      }
      if (observed.size === 3) done.resolve();
    },
    {
      retries: 0,
      onFailure: () => done.reject(Error("Desktop handler failed")),
    },
  );
  const timer = setTimeout(() => done.reject(Error("Desktop timeout")), 300000);
  try {
    await done.promise;
    console.log("PASS. Check Accepted and Complete on desktop.");
  } finally {
    clearTimeout(timer);
    await watcher.stop();
  }
} catch (e) {
  console.error("Desktop verification failed", e.code ?? "CHECK_FAILED");
  process.exitCode = 1;
} finally {
  try {
    await client.logout();
  } catch {
    console.error("Test session logout unavailable");
  }
  await client.close();
  await rm(dir, { recursive: true, force: true });
}
