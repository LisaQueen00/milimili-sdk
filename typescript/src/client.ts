import { randomUUID } from "node:crypto";
import { validateClientConfig, type ClientConfig } from "./config.js";
import { MemoryCredentialStore } from "./credentials.js";
import type { CredentialStore } from "./credentials.js";
import { AuthClient } from "./auth.js";
import { DeviceKey } from "./identity.js";
import { SignedHttpTransport } from "./http.js";
import { ConversationClient } from "./domains.js";
import { loadCapabilities, type ServerCapabilities } from "./capabilities.js";
export class MilimiliClient {
  readonly auth: AuthClient;
  readonly conversations: ConversationClient;
  readonly transport: SignedHttpTransport;
  private constructor(
    readonly config: ClientConfig,
    readonly credentials: CredentialStore,
    readonly key: DeviceKey,
  ) {
    this.transport = new SignedHttpTransport(
      { serverUrl: config.serverUrl, ...(config.userAgent ? { userAgent: config.userAgent } : {}) },
      key,
    );
    this.auth = new AuthClient(this.transport, credentials, config.installationId, key);
    this.conversations = new ConversationClient(this.transport);
  }
  static async create(
    input: unknown,
    credentials: CredentialStore = new MemoryCredentialStore(),
  ): Promise<MilimiliClient> {
    const config = validateClientConfig(input);
    const stored = await credentials.get("device_private_key");
    const key = stored ? DeviceKey.fromPkcs8(stored) : DeviceKey.generate();
    if (!stored) await credentials.set("device_private_key", key.exportPkcs8());
    if (!config.installationId) await credentials.set("installation_id", randomUUID());
    return new MilimiliClient(config, credentials, key);
  }
  async capabilities(): Promise<ServerCapabilities> {
    return loadCapabilities(this.transport);
  }
  async close(): Promise<void> {
    await this.credentials.close();
  }
}
