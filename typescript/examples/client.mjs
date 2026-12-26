import { MilimiliClient } from "@milimili/sdk";
import { basename } from "node:path";
import { once } from "node:events";
const mode = process.argv[2] ?? "send";
/** @param {string} name */
function required(name) {
  const v = process.env[name];
  if (!v) throw Error("Set " + name);
  return v;
}
const client = await MilimiliClient.create({
  server: required("SDK_SERVER"),
  ...(mode === "restore"
    ? { credentials: "system", dataDir: required("SDK_DATA") }
    : { credentials: "memory", store: "memory" }),
});
const id = mode === "restore" ? "" : required("SDK_CONVERSATION");
try {
  client.on("message", (m) => console.log("received", m.id));
  await client.start(async () => ({
    username: required("SDK_USER"),
    password: required("SDK_PASSWORD"),
  }));
  if (mode === "send" || mode === "upload") {
    const result =
      mode === "send"
        ? await client.messages.sendText(id, "Hello")
        : await client.messages.sendFile(id, {
            kind: "attachment",
            path: required("SDK_FILE"),
            name: basename(required("SDK_FILE")),
            mime: "application/octet-stream",
          });
    if (!result.ok) throw Error("Send rejected");
  } else if (mode === "download") {
    const message = client.messages.list(id).find((m) => m.content[1]);
    if (!message?.content[1]) throw Error("No attachment");
    await client.messages.download(
      id,
      message.id,
      message.content[1].id,
      required("SDK_DESTINATION"),
    );
  } else if (mode === "watch" || mode === "reply") {
    const watcher = client.messages.watch(
      async (m) => {
        console.log("processing", m.id);
        if (mode === "reply" && m.conversationId === id && m.content[0].text === "ping") {
          if (!(await client.messages.sendText(id, "pong")).ok) throw Error("Reply rejected");
        }
      },
      { onFailure: (_, id) => console.error("failed", id) },
    );
    await once(process, "SIGINT");
    await watcher.stop();
  }
} finally {
  await client.close();
}
