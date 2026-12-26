import { randomUUID } from "node:crypto";
import { validateClientConfig, type ClientConfig } from "./config.js";
import { MemoryCredentialStore } from "./credentials.js";
import type { CredentialStore } from "./credentials.js";
import { AuthClient } from "./auth.js";
import { DeviceKey } from "./identity.js";
import { SignedHttpTransport } from "./http.js";
import { ConversationClient } from "./domains.js";
import { loadCapabilities, type ServerCapabilities } from "./capabilities.js";
import { RealtimeConnection } from "./realtime.js";
import { SQLiteStore, MemoryStore, type MessageStore } from "./storage.js";
import { MessagingClient } from "./messaging.js";
import { MemoryResourceTaskStore, ResourceTransferClient } from "./resource-transfer.js";
import type { ResourceTaskStore } from "./resource-transfer.js";
export class MilimiliClient {
  readonly auth: AuthClient;
  readonly conversations: ConversationClient;
  readonly transport: SignedHttpTransport;
  readonly realtime: RealtimeConnection;
  readonly messages: MessagingClient;
  readonly resources: ResourceTransferClient;
  private cachedCapabilities?: ServerCapabilities;
  private constructor(
    readonly config: ClientConfig,
    readonly credentials: CredentialStore,
    readonly key: DeviceKey,
    readonly store: MessageStore,
    readonly resourceTasks: ResourceTaskStore,
  ) {
    this.transport = new SignedHttpTransport(
      { serverUrl: config.serverUrl, ...(config.userAgent ? { userAgent: config.userAgent } : {}) },
      key,
    );
    this.resources = new ResourceTransferClient(
      this.transport,
      resourceTasks,
      JSON.stringify([config.installationId, key.publicKey]),
    );
    this.auth = new AuthClient(this.transport, credentials, config.installationId, key);
    this.conversations = new ConversationClient(this.transport);
    this.realtime = new RealtimeConnection(this.transport);
    this.messages = new MessagingClient(
      this.realtime,
      store,
      () => this.capabilities(),
      () => this.cachedCapabilities?.userId ?? "",
    );
  }
  static async create(
    input: unknown,
    credentials: CredentialStore = new MemoryCredentialStore(),
    store: MessageStore = new MemoryStore(),
    resourceTasks?: ResourceTaskStore,
  ): Promise<MilimiliClient> {
    const config = validateClientConfig(input);
    const stored = await credentials.get("device_private_key");
    const key = stored ? DeviceKey.fromPkcs8(stored) : DeviceKey.generate();
    if (!stored) await credentials.set("device_private_key", key.exportPkcs8());
    if (!config.installationId) await credentials.set("installation_id", randomUUID());
    const resolvedTasks =
      resourceTasks ??
      (store instanceof SQLiteStore ? store.resourceTasks : new MemoryResourceTaskStore());
    return new MilimiliClient(config, credentials, key, store, resolvedTasks);
  }
  async capabilities(): Promise<ServerCapabilities> {
    this.cachedCapabilities = await loadCapabilities(this.transport);
    return this.cachedCapabilities;
  }
  async close(): Promise<void> {
    this.messages.close();
    await this.resources.close();
    await this.realtime.close();
    this.store.close();
    this.resourceTasks.close?.();
    await this.credentials.close();
  }
}
