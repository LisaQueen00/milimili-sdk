import { fork } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MilimiliClient, MemoryCredentialStore, SQLiteStore } from "../typescript/dist/index.js";

const base = process.env.MILIMILI_BASE_URL ?? "http://127.0.0.1:8000/";
const alicePassword = process.env.MILIMILI_ALICE_PASSWORD;
const bobPassword = process.env.MILIMILI_BOB_PASSWORD;
if (!alicePassword || !bobPassword) throw new Error("Set MILIMILI_ALICE_PASSWORD and MILIMILI_BOB_PASSWORD");
const root = mkdtempSync(join(tmpdir(), "milimili-sdk4-"));
const paths = { alice: join(root, "alice.sqlite"), bob: join(root, "bob.sqlite") };
const id = (suffix) => `d0000000-0000-4000-8000-00000000000${suffix}`;
const result = {};
const alice = await MilimiliClient.create({ serverUrl: base, installationId: id(1) }, new MemoryCredentialStore(), new SQLiteStore(paths.alice));
const bob = await MilimiliClient.create({ serverUrl: base, installationId: id(2) }, new MemoryCredentialStore(), new SQLiteStore(paths.bob));
try {
  await alice.auth.login({ username: "test_alice", password: alicePassword });
  await bob.auth.login({ username: "test_bob", password: bobPassword });
  const ac = await alice.capabilities(); const bc = await bob.capabilities();
  const conversation = await alice.conversations.createDirect(bc.userId);

  await alice.realtime.connect(ac.socketProtocol); await bob.realtime.connect(bc.socketProtocol);
  await bob.realtime.close();
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const offlineSend = await alice.messages.sendText(conversation.id, "sdk4 offline recovery");
  const firstBobEvent = new Promise((resolve) => bob.realtime.on("conversation:event", resolve));
  await bob.realtime.connect(bc.socketProtocol);
  try { const offlineEvent = await Promise.race([firstBobEvent, new Promise((_, reject) => setTimeout(() => reject(new Error("offline timeout")), 15000))]); const offlineSaved = bob.messages.handleEvent(offlineEvent, bc.key); await bob.realtime.emit("message:ack", { message_id: offlineEvent.id, outcome: "saved" }); result.offline = { sent: offlineSend.ok, saved: offlineSaved, rows: bob.messages.list(conversation.id).length }; } catch (error) { result.offline = { sent: offlineSend.ok, passed: false, error: error instanceof Error ? error.message : String(error) }; }

  let duplicateEvent; const duplicateWait = new Promise((resolve) => bob.realtime.on("conversation:event", (event) => { duplicateEvent = event; resolve(event); }));
  const duplicateSend = await alice.messages.sendText(conversation.id, "sdk4 duplicate delivery");
  const firstDuplicate = await Promise.race([duplicateWait, new Promise((_, reject) => setTimeout(() => reject(new Error("duplicate timeout")), 15000))]);
  const firstSaved = bob.messages.handleEvent(firstDuplicate, bc.key);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const secondSaved = bob.messages.handleEvent(firstDuplicate, bc.key);
  await bob.realtime.emit("message:ack", { message_id: firstDuplicate.id, outcome: "saved" });
  result.duplicate = { sent: duplicateSend.ok, firstSaved, secondSaved, rows: bob.messages.list(conversation.id).length };

  const outgoingMessage = alice.messages.list(conversation.id).at(-1);
  if (outgoingMessage) alice.store.saveOutgoingState({ message: outgoingMessage, status: "uncertain", attempts: 1, lastError: "injected timeout" });
  const outgoingBefore = alice.messages.pending();
  result.outgoing = { pendingBefore: outgoingBefore.length, originalId: outgoingMessage?.clientMessageId ?? null, originalEnvelope: Boolean(outgoingMessage?.envelope.ciphertext) };
  const child = fork(new URL("./sdk4-recovery-child.mjs", import.meta.url), [], { env: { ...process.env, SDK4_DB: paths.alice }, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  const childResult = await new Promise((resolve, reject) => { child.on("message", resolve); child.on("error", reject); });
  result.processRecovery = childResult;

  const receipts = await alice.messages.receipts(alice.transport, [offlineSend.message_id]);
  result.receipts = { count: receipts.length, messageId: receipts[0]?.message_id ?? null };
  result.consumption = { before: bob.messages.unconsumed().length };
  const pending = bob.messages.unconsumed()[0];
  if (pending) await bob.messages.consume(pending.id, async () => undefined);
  result.consumption.after = bob.messages.unconsumed().length;
  console.log(JSON.stringify(result));
} finally { await alice.close(); await bob.close(); rmSync(root, { recursive: true, force: true }); }
