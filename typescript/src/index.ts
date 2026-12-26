export { validateClientConfig } from "./config.js";
export type { ClientConfig } from "./config.js";
export { MilimiliError } from "./errors.js";
export type { ErrorCode } from "./errors.js";
export { MacOSKeychainCredentialStore, MemoryCredentialStore } from "./credentials.js";
export type { CredentialStore } from "./credentials.js";
export { createLogger, redactSensitive } from "./logging.js";
export { DeviceKey } from "./identity.js";
export { SignedHttpTransport } from "./http.js";
export { AuthClient } from "./auth.js";
export { MilimiliClient } from "./client.js";
export { ConversationClient } from "./domains.js";
export { loadCapabilities } from "./capabilities.js";
export type { DeviceIdentity } from "./identity.js";
export type { ServerCapabilities } from "./capabilities.js";
export {
  encodeContent,
  encodeEnvelope,
  decodeEnvelope,
  validateResourceBinding,
} from "./protocol.js";
export { MemoryStore, SQLiteStore, SQLiteResourceTaskStore } from "./storage.js";
export type { MessageStore, LocalMessage } from "./storage.js";
export { RealtimeConnection } from "./realtime.js";
export { MessagingClient } from "./messaging.js";
export {
  encryptResourceChunk,
  decryptResourceChunk,
  resourceChunkCount,
  resourceSha256,
} from "./resources.js";
export type { ResourceDescriptor } from "./resources.js";
export { ResourceTransferClient, MemoryResourceTaskStore } from "./resource-transfer.js";
export type { ResourceTask, ResourceTaskStore } from "./resource-transfer.js";
