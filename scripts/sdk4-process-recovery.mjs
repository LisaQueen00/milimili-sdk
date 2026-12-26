import { fork } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MilimiliClient, MemoryCredentialStore, SQLiteStore } from "../typescript/dist/index.js";

const base = process.env.MILIMILI_BASE_URL ?? "http://127.0.0.1:8000/";
const alicePassword = process.env.MILIMILI_ALICE_PASSWORD;
const bobPassword = process.env.MILIMILI_BOB_PASSWORD;
if (!alicePassword || !bobPassword) throw new Error("Credentials must be supplied through environment variables");
const root = mkdtempSync(join(tmpdir(), "milimili-sdk4-process-"));
const db = process.env.SDK4_DB ?? join(root, "outgoing.sqlite");
const installationId = "f3000000-0000-4000-8000-000000000001";

async function outgoingChild(conversationId) {
  const client = await MilimiliClient.create({ serverUrl: base, installationId }, new MemoryCredentialStore(), new SQLiteStore(db));
  await client.auth.login({ username: "test_alice", password: alicePassword });
  await client.capabilities();
  const original = client.store.updateOutgoingState.bind(client.store);
  client.store.updateOutgoingState = (id, state) => { if (state.status === "accepted") { process.send?.({ phase: "accepted-before-local-commit", id }); setTimeout(() => process.kill(process.pid, "SIGKILL"), 10); } else original(id, state); };
  await client.realtime.connect(4);
  const result = await client.messages.sendText(conversationId, "sdk4 outgoing process recovery");
  console.error(JSON.stringify({ childResult: result }));
}

if (process.argv[2] === "child") { await outgoingChild(process.argv[3]); await new Promise(() => {}); }

const alice = await MilimiliClient.create({ serverUrl: base, installationId }, new MemoryCredentialStore(), new SQLiteStore(db));
const bob = await MilimiliClient.create({ serverUrl: base, installationId: "f3000000-0000-4000-8000-000000000002" }, new MemoryCredentialStore(), new SQLiteStore(join(root, "bob.sqlite")));
try {
  await alice.auth.login({ username: "test_alice", password: alicePassword });
  await bob.auth.login({ username: "test_bob", password: bobPassword });
  const bc = await bob.capabilities();
  const conversation = await alice.conversations.createDirect(bc.userId);
  await alice.close();
  const child = fork(new URL("./sdk4-process-recovery.mjs", import.meta.url), ["child", conversation.id], { env: { ...process.env, SDK4_DB: db, MILIMILI_BASE_URL: base, MILIMILI_ALICE_PASSWORD: alicePassword }, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  let childError = ""; child.stderr?.on("data", (chunk) => { childError += chunk.toString(); });
  const exit = await new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
  const restored = await MilimiliClient.create({ serverUrl: base, installationId }, new MemoryCredentialStore(), new SQLiteStore(db));
  await restored.auth.login({ username: "test_alice", password: alicePassword });
  const caps = await restored.capabilities(); await restored.realtime.connect(caps.socketProtocol);
  const pendingBefore = restored.messages.pending();
  const retried = await restored.messages.retryPending();
  const pendingAfter = restored.messages.pending();
  console.log(JSON.stringify({ childExit: exit, childError: childError.slice(-500), pendingBefore: pendingBefore.length, preservedId: pendingBefore[0]?.message.clientMessageId ?? null, preservedEnvelope: Boolean(pendingBefore[0]?.message.envelope.ciphertext), retry: retried[0] ?? null, pendingAfter: pendingAfter.length }));
  await restored.close();
} finally { try { await alice.close(); } catch {} try { await bob.close(); } catch {} rmSync(root, { recursive: true, force: true }); }
