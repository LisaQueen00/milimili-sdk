# @milimili/sdk

Node.js 24.24.0+ ESM client. Build with `pnpm build`, run `npm pack` in typescript and install the resulting archive with `npm install ./milimili-sdk-0.1.0.tgz`.

[API reference](API.md) · [Examples](examples)

## Quick start

```js
import { MilimiliClient } from "@milimili/sdk";
const client = await MilimiliClient.create({
  server: process.env.SDK_SERVER, credentials: "memory", store: "memory"
});
try {
  client.on("message", message => console.log(message.id));
  await client.start({username: process.env.SDK_USER, password: process.env.SDK_PASSWORD});
  const result = await client.messages.sendText(process.env.SDK_CONVERSATION, "Hello");
  if (!result.ok) throw Error("Send rejected");
} finally {
  await client.close();
}
```

## Configuration and authentication

On macOS install optional dependencies for `credentials: "system"`. The SDK loads `@napi-rs/keyring@2.1.3` on first use. Other platforms should supply a custom CredentialStore or explicitly use memory. Missing native binaries and inaccessible Keychains fail without fallback. Verify background access under the same logged-in user and Node executable used for deployment. Boot before user login is outside the supported deployment model.

Use one private dataDir per server, account and installation. It selects SQLite and takes an exclusive writer lock. Protect the database, WAL, staging files and backups as they can contain file keys or plaintext. Supply a durable CredentialStore with get, set, delete and close. The macOS system option requires accessible Keychain services and can fail in unattended sessions. Memory credentials disappear on close and cannot recover the same device. Use explicit memory storage for temporary sessions.

create initializes local state. login and restoreSession authenticate, connect discovers capabilities and opens realtime delivery. start combines these operations and retries pending sends and eligible resource tasks. Pass an async login callback for missing or expired credentials. disconnect permits reconnect. logout revokes the session. close releases local resources. Inspect MilimiliError.code and retryable and avoid logging credentials or message bodies.

## Messaging

Use contacts.list(), conversations.list(), conversations.createDirect(userId) and messages.list(conversationId). Register message and failure listeners with on, once and off. For manual processing use messages.unconsumed() and await messages.consume(id, handler). A successful handler marks local consumption. Protocol ACK and file ACK are independent.

messages.watch(handler, {onFailure, concurrency:4, retries:2}) processes persisted and arriving items in local insertion order per conversation. Exhaustion blocks that conversation until manual processing or watcher restart. Await watch.stop() before shutdown. Make handlers idempotent by message ID. A crash before local confirmation can repeat a business operation.

messages.send accepts a text or a2ui block followed by file inputs, or a single rich_text block. Protocol 4 attachments are ordered by UUID. Use messages.download(conversationId, messageId, id, destination) with a trusted local path. For structured messages send an a2ui block with text and ui matching surfaceSchema. Use a2ui.update, action and feedback with the server targetMessageId. Track public revisions and per-action feedback revisions separately. The caller must check component references and revision gaps.

## Examples

Use `file:0` as the resourceId of a media component to refer to the first attachment input. The SDK substitutes the uploaded UUID before sorting descriptors. The receiving application sees UUIDs only. `a2ui.state(conversationId, targetMessageId)` returns the latest snapshot, ordered deltas, gap and closure flags and feedback by action ID. The snapshot already includes all applied deltas. Validate application-specific component fields and action values separately. See [interaction.mjs](examples/interaction.mjs) for the SQLite reopen and media workflow.

Set SDK_SERVER, SDK_USER, SDK_PASSWORD and SDK_CONVERSATION. Run `node examples/client.mjs` with send, reply, watch, restore, upload or download. Restore requires a private SDK_DATA directory and accessible macOS Keychain. Upload uses SDK_FILE. Download uses SDK_DESTINATION. The two-client interaction example uses dedicated local development accounts with MILIMILI_ALICE_PASSWORD and MILIMILI_BOB_PASSWORD.
