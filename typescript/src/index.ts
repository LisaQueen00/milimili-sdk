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
export { SurfaceError } from "./surface.js";
export { mergeSurface } from "./model.js";
export type { InteractionTarget, InteractionState } from "./a2ui.js";
export { surfaceSchema, componentSchema } from "./blocks.js";
export type {
  Message,
  SendContent,
  MessageContent,
  TextBlock,
  RichTextBlock,
  A2UIBlock,
  AttachmentBlock,
  FileInput,
  Action,
  Feedback,
  SurfaceDocument,
  Interaction,
} from "./blocks.js";
export type { ClientOptions } from "./workspace.js";
export type { LoginOptions, User } from "./auth.js";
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
export type { SendResult, DeliveryReceipt } from "./messaging.js";
export type { Contact, Conversation } from "./domains.js";
export type { Content, Envelope, EnvelopeRoute } from "./protocol.js";
export {
  encryptResourceChunk,
  decryptResourceChunk,
  resourceChunkCount,
  resourceSha256,
} from "./resources.js";
export type { ResourceDescriptor } from "./resources.js";
export { ResourceTransferClient, MemoryResourceTaskStore } from "./resource-transfer.js";
export type { ResourceTask, ResourceTaskStore } from "./resource-transfer.js";
