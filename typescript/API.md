# TypeScript API reference

Import named exports from `@milimili/sdk` in Node.js 24.24.0 or newer. The package ships ESM and declarations. [Quick start](README.md) · [Messaging example](examples/client.mjs) · [Interaction example](examples/interaction.mjs).

## Configuration

`await MilimiliClient.create(options)` initializes local resources. It does not log in. Use one client per installation.

| ClientOptions field | Contract |
| --- | --- |
| server | HTTP or HTTPS origin. Use HTTPS outside trusted local development. |
| dataDir | Private directory for SQLite, installation identity, writer lock and encrypted staging. Use a separate directory per server, account and device. |
| store | Explicit "memory" or MessageStore override. Required when dataDir is absent. |
| credentials | "memory", "system" or CredentialStore. System requires macOS and dataDir. Memory credentials cannot reopen a bound directory after close. |
| userAgent | Optional HTTP user agent, 1 to 256 characters. |
| logLevel | silent by default. Other levels are error, warn, info and debug. Lifecycle warnings contain a code and retryability. |

CredentialStore provides async get(key), set(key,value), delete(key) and close(). The SDK scopes custom keys by installation and origin. The client closes injected stores. Implement missing reads with undefined. Keep device private keys and tokens in secure storage. Never persist login passwords. MemoryCredentialStore and MacOSKeychainCredentialStore(service,account) are available separately.

Protect the whole directory including SQLite journals and backups. File keys and decrypted messages can be read from the database. Use a private directory on a protected volume. Existing permissions are not tightened. Keep download destinations private and free from concurrent writers. A crash can leave a plaintext temporary file until recovery. Cleanup requires matching recorded file identity.

## Lifecycle and events

On POSIX filesystems new workspace and staging directories request mode 0700. New databases and sensitive temporary files request 0600. SQLite creates WAL and SHM files using the database permissions. The SDK never changes the process umask. Existing databases and directories retain their permissions, including potentially wider access. Check these separately before reusing a workspace. SQLite history, attachment keys and backup copies are not encrypted by the SDK. Use a protected volume and restrict backup access. Keychain protects the device private key and session token when using system credentials.

| Call | Result and behavior |
| --- | --- |
| login({username,password,deviceName?}) | Promise of User. Saves a bearer session. |
| restoreSession() | Promise of User. Checks saved token against the server. |
| start(login?) | Promise of User. Accepts LoginOptions or an async provider. Omit for restoration. Provider runs only on missing or invalid authentication. Concurrent calls share the first request. Connects and attempts pending work. |
| connect() | Promise of void. Requires authentication. Discovers capabilities before connecting. |
| disconnect() | Temporarily stops realtime delivery and send scheduling. A pending connection may reject with CANCELLED. |
| logout() | Disconnects and requests revocation. Clears the token on success. History remains. |
| close() | Idempotent asynchronous shutdown. Waits for active work. Call from outside a running handler. |
| capabilities() | ServerCapabilities including the sensitive chat key. Never log the response. |
| on, once, off | Supply event name and listener. message delivers a Message after local save. failure reports receive or ACK errors. Keep listeners short and catch asynchronous exceptions. |

## Contacts and conversations

contacts.list() returns Contact[]. conversations.list() returns Conversation[]. get(id) loads one conversation and members(id) returns member identifiers and display names. createDirect(targetUserId) and createGroup(name) return a conversation. addMember(id,targetUserId), removeMember(id,targetUserId) and leave(id) change membership. All are asynchronous.

## Messages

sendText(conversationId,text), sendFile(conversationId,file,summary?) and send(conversationId,blocks) resolve to SendResult. Check ok before using message_id or sequence. A rejected send can return error. A transport exception can leave acceptance uncertain. retryPending() reuses the stored envelope and client message ID. Avoid resubmitting uncertain work under a fresh ID.

SendContent starts with a TextBlock or A2UIBlock followed by zero or more FileInput objects, or a single RichTextBlock. Text and Markdown use kind text and rich_text with text. An a2ui block contains text and ui. FileInput has kind attachment, path, name and mime. Attachment order follows resource UUID order. Use file:0, file:1 and so on in outgoing media resourceId fields to refer to input order.

list(conversationId) returns Message[]. Message contains id, clientMessageId, senderId, conversationId, status, operation and content. sequence, sentAt, expiresAt and interaction routing fields are present when known. A pending local ID can change to a server ID on acceptance. Received AttachmentBlock includes id, name, size, mime and sha256. download(conversationId,messageId,resourceId,destination) resolves the descriptor from history. The destination must support hard links. Existing files must match the expected digest.

unconsumed() returns saved incoming messages. consume(id,handler) runs an async handler and marks completion on success. watch(handler,{onFailure,concurrency?,retries?}) allows one watcher, defaults to four concurrent conversations and two retries. After exhaustion the failed item blocks later items in that conversation. Handle it manually or restart the watcher. Await stop() to drain active handlers. Keep onFailure synchronous and nonthrowing. Implement business idempotency by message ID. A crash can repeat work. Protocol ACK, resource ACK and application consumption are independent.

## Structured interaction

SurfaceDocument contains version 1.0 and a messages array of createSurface, updateComponents, updateDataModel and deleteSurface instructions. Use surfaceSchema for structure and componentSchema for catalog properties. mergeSurface(baseOrUndefined,input,resourceIds) validates and returns a new normalized document. SurfaceError.path identifies a failing location. Rendering, HTML safety, user input and business authorization belong to the application.

a2ui.state(conversationId,targetMessageId) rebuilds InteractionState from local history. snapshot already includes valid deltas. Do not apply deltas twice. gap indicates a missing or invalid update. A newer snapshot can close a gap. closed also covers a known expired root. feedback is indexed by action ID.

Each operation takes InteractionTarget fields conversationId, targetMessageId (server ID), revision and text. update adds mode delta or snapshot, ui and optional closed, with next public revision. action adds Action {surface,component,name,values} at the displayed revision. feedback adds sourceActionId and Feedback {status,text} at the next per-action revision starting at one. Each resolves to SendResult. Correlate received Interaction blocks by operation and source ID. Deduplicate actions in application storage before side effects.

## Transfer and storage adapters

resources.pending() lists task IDs and progress. cancel({id}) requests cancellation. recoverPending(maxAttempts=3) returns completed and failed counts. resume(task) retries an eligible ResourceTask. cleanupExpired(now?) removes eligible staging data. upload(path,name,mime,chunkSize) returns a sensitive ResourceDescriptor. download(descriptor,destination) verifies and acknowledges a resource. Prefer the message methods for user-facing attachments.

MemoryStore and SQLiteStore(path) implement MessageStore with LocalMessage records. SQLiteResourceTaskStore and MemoryResourceTaskStore implement ResourceTaskStore. Custom stores own transactionality, identity isolation and deduplication. The legacy create(ClientConfig,credentials?,store?,resourceTasks?) takes serverUrl and installationId and uses memory defaults. validateClientConfig checks that legacy shape.

## Errors and diagnostics

The macOS adapter serializes native AsyncEntry operations. Nonempty UTF-8 values preserve line endings, BOM and trailing whitespace. Only a missing item returns undefined. Deleting a missing item succeeds. CREDENTIALS_ACCESS_DENIED indicates denied or locked storage. Native platform failures and missing optional packages produce CREDENTIALS_UNAVAILABLE. Invalid data produces CREDENTIALS_INVALID. After CANCELLED or TIMEOUT, verify stored state before repeating a write. Native operations already started may finish. close waits for queued operations.

Catch MilimiliError and inspect code and retryable. CONFIGURATION_INVALID and CLIENT_CLOSED require changing configuration or instance. CREDENTIALS_NOT_FOUND, CREDENTIALS_INVALID and CREDENTIALS_UNAVAILABLE distinguish absent, invalid and inaccessible credentials. AUTHENTICATION_FAILED and PERMISSION_DENIED require credential or permission checks. RATE_LIMITED, HTTP_ERROR, NETWORK_ERROR and TIMEOUT can warrant backoff. CANCELLED denotes interruption. INVALID_CONTENT and RESOURCE_ERROR require inspecting the input or task. STORAGE_ERROR and INTERNAL indicate local failures. Some low-level adapters can throw native errors. Do not serialize causes, event payloads or SDK instances. createLogger({level}) and redactSensitive(value) support structured fields. Never interpolate secrets into log strings.

## Low-level compatibility exports

DeviceKey, DeviceIdentity, SignedHttpTransport, AuthClient, ConversationClient, RealtimeConnection, MessagingClient, ResourceTransferClient and loadCapabilities support explicit transport composition. Mixing direct calls with client lifecycle management can bypass its ordering. messages.pending(), sendBody(), sendAttachments(), handleEvent(), acceptEvent(), receipts(transport,ids), startRetryScheduler(options) and stopRetryScheduler() are advanced operations. Raw outbox records can contain keys. DeliveryReceipt describes a server receipt.

encodeContent, encodeEnvelope, decodeEnvelope and validateResourceBinding operate on Content, Envelope and EnvelopeRoute. encryptResourceChunk, decryptResourceChunk, resourceChunkCount and resourceSha256 are independent resource primitives. Treat all raw descriptors and decrypted Content as confidential. Use the distributed declarations for exact binary types.
