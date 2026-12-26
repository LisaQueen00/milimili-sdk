import { A2UIClient } from "./a2ui.js";
import { EventEmitter } from "node:events";
import { createLogger } from "./logging.js";
import { openWorkspace, type ClientOptions } from "./workspace.js";
import { MilimiliError } from "./errors.js";
import type { LoginOptions, User } from "./auth.js";
import type { Message } from "./blocks.js";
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
  private readonly logger: ReturnType<typeof createLogger>;
  readonly a2ui: A2UIClient;
  private readonly events = new EventEmitter<{ message: [Message]; failure: [unknown] }>();
  readonly on = this.events.on.bind(this.events);
  readonly off = this.events.off.bind(this.events);
  readonly once = this.events.once.bind(this.events);
  readonly contacts: { list: ConversationClient["contacts"] };
  private tail = Promise.resolve();
  private closing?: Promise<void>;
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
    private readonly workspace?: ReturnType<typeof openWorkspace>,
  ) {
    this.logger = createLogger({ level: workspace?.logLevel ?? "silent" });
    this.transport = new SignedHttpTransport(
      { serverUrl: config.serverUrl, ...(config.userAgent ? { userAgent: config.userAgent } : {}) },
      key,
    );
    this.resources = new ResourceTransferClient(
      this.transport,
      resourceTasks,
      JSON.stringify([config.installationId, key.publicKey]),
      workspace?.staging,
    );
    this.auth = new AuthClient(this.transport, credentials, config.installationId, key, (id) =>
      workspace?.bind("account", id),
    );
    this.conversations = new ConversationClient(this.transport);
    this.contacts = { list: this.conversations.contacts.bind(this.conversations) };
    this.realtime = new RealtimeConnection(this.transport);
    this.messages = new MessagingClient(
      this.realtime,
      store,
      () => this.capabilities(),
      () => this.cachedCapabilities?.userId ?? "",
      this.resources,
    );
    this.a2ui = new A2UIClient(this.messages);
  }
  static async create(
    input: ClientOptions | ClientConfig,
    credentials: CredentialStore = new MemoryCredentialStore(),
    store: MessageStore = new MemoryStore(),
    resourceTasks?: ResourceTaskStore,
  ): Promise<MilimiliClient> {
    const workspace =
      input && typeof input === "object" && "server" in input ? openWorkspace(input) : undefined;
    const config = workspace?.config ?? validateClientConfig(input);
    if (workspace) {
      credentials = workspace.credentials;
      store = workspace.store;
    }
    try {
      const stored = await credentials.get("device_private_key");
      if (stored === "") throw new MilimiliError("CREDENTIALS_INVALID", "Empty device key");
      if (stored === undefined && workspace?.boundDevice)
        throw new MilimiliError(
          "CREDENTIALS_NOT_FOUND",
          "Missing private key for this installation",
        );
      let key: DeviceKey;
      if (stored === undefined) {
        key = DeviceKey.generate();
        await credentials.set("device_private_key", key.exportPkcs8());
      } else
        try {
          key = DeviceKey.fromPkcs8(stored);
        } catch {
          throw new MilimiliError("CREDENTIALS_INVALID", "Invalid device key");
        }
      workspace?.bind("device", key.publicKey);
      const resolvedTasks =
        resourceTasks ??
        (store instanceof SQLiteStore ? store.resourceTasks : new MemoryResourceTaskStore());
      return new MilimiliClient(config, credentials, key, store, resolvedTasks, workspace);
    } catch (error) {
      if (workspace) {
        try {
          store.close();
        } finally {
          workspace.release();
        }
      }
      throw error;
    }
  }
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(new MilimiliError("CLIENT_CLOSED", "Client closed"));
    const result = this.tail.then(task).catch((error: unknown) => {
      const failure =
        error instanceof MilimiliError
          ? error
          : new MilimiliError("INTERNAL", "Client operation failed");
      this.logger.warn(
        { code: failure.code, retryable: failure.retryable },
        "Client operation failed",
      );
      throw failure;
    });
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  login(options: LoginOptions): Promise<User> {
    return this.enqueue(async () => (await this.auth.login(options)).user);
  }
  restoreSession(): Promise<User> {
    return this.enqueue(() => this.auth.restore());
  }
  private readonly acknowledgements = new Set<Promise<void>>();
  private async detach(): Promise<void> {
    this.realtime.off("conversation:event", this.receive);
    await Promise.allSettled(this.acknowledgements);
    this.realtime.disconnect();
  }
  private readonly receive = (event: unknown) => {
    const caps = this.cachedCapabilities;
    if (!caps || !event || typeof event !== "object" || !("id" in event)) return;
    try {
      const saved = this.messages.handleEvent(event, caps.key);
      const ack = this.realtime
        .emit<{ ok: boolean }>("message:ack", { message_id: event.id, outcome: "saved" })
        .then((result) => {
          if (!result?.ok) throw new MilimiliError("HTTP_ERROR", "Message ACK rejected");
        })
        .catch((error) => {
          this.events.emit("failure", error);
        })
        .finally(() => this.acknowledgements.delete(ack));
      this.acknowledgements.add(ack);
      if (saved) {
        const message = this.messages.unconsumed().find((item) => item.id === event.id);
        if (message) this.events.emit("message", message);
      }
    } catch (error) {
      this.events.emit("failure", error);
    }
  };
  private epoch = 0;
  private starting: Promise<User> | undefined;
  private interrupt(): void {
    this.epoch++;
    this.starting = undefined;
    this.messages.stopRetryScheduler();
    if (this.realtime.connectionState !== "connected") this.realtime.disconnect();
  }
  private checkEpoch(epoch: number): void {
    if (epoch !== this.epoch) throw new MilimiliError("CANCELLED", "Connection cancelled");
  }
  private async openConnection(epoch: number): Promise<void> {
    this.checkEpoch(epoch);
    if (this.realtime.connectionState === "connected") return;
    const caps = await this.capabilities();
    this.checkEpoch(epoch);
    this.realtime.off("conversation:event", this.receive);
    this.realtime.on("conversation:event", this.receive);
    await this.realtime.connect(caps.socketProtocol);
  }
  connect(): Promise<void> {
    const epoch = this.epoch;
    return this.enqueue(() => this.openConnection(epoch));
  }
  start(login?: LoginOptions | (() => Promise<LoginOptions>)): Promise<User> {
    if (this.starting) return this.starting;
    const epoch = this.epoch;
    const task = this.enqueue(async () => {
      this.checkEpoch(epoch);
      if (this.realtime.connectionState === "connected") return this.auth.currentUser();
      let user: User;
      if (login && typeof login !== "function") user = (await this.auth.login(login)).user;
      else
        try {
          user = await this.auth.restore();
        } catch (error) {
          if (
            !login ||
            !(error instanceof MilimiliError) ||
            !["CREDENTIALS_NOT_FOUND", "AUTHENTICATION_FAILED"].includes(error.code)
          )
            throw error;
          const options = await login();
          this.checkEpoch(epoch);
          user = (await this.auth.login(options)).user;
        }
      await this.openConnection(epoch);
      this.checkEpoch(epoch);
      await this.messages.retryPending();
      this.checkEpoch(epoch);
      if (this.cachedCapabilities?.resourceLimits) await this.resources.recoverPending();
      return user;
    }).finally(() => {
      if (this.starting === task) this.starting = undefined;
    });
    this.starting = task;
    return task;
  }
  disconnect(): Promise<void> {
    this.interrupt();
    return this.enqueue(async () => {
      this.messages.stopRetryScheduler();
      await this.detach();
    });
  }
  logout(): Promise<void> {
    this.interrupt();
    return this.enqueue(async () => {
      this.messages.stopRetryScheduler();
      await this.detach();
      delete this.cachedCapabilities;
      await this.auth.logout();
    });
  }
  async capabilities(): Promise<ServerCapabilities> {
    this.cachedCapabilities = await loadCapabilities(this.transport);
    return this.cachedCapabilities;
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.interrupt();
    return (this.closing ??= this.tail.then(async () => {
      try {
        this.events.removeAllListeners();
        await this.messages.close();
        await this.resources.close();
        await this.detach();
        await this.realtime.close();
        this.store.close();
        this.resourceTasks.close?.();
        await this.credentials.close();
      } finally {
        this.workspace?.release();
      }
    }));
  }
}
