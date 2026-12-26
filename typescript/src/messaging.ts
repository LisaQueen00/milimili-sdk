import {
  encodeEnvelope,
  decodeEnvelope,
  validateResourceBinding,
  type Content,
  type Envelope,
} from "./protocol.js";
import type { ServerCapabilities } from "./capabilities.js";
import type { RealtimeConnection } from "./realtime.js";
import type { MessageStore, LocalMessage, OutgoingMessage } from "./storage.js";
import { newMessageId } from "./storage.js";
export interface SendResult {
  ok: boolean;
  duplicate?: boolean;
  message_id?: string;
  sequence?: number;
  error?: string;
}
export interface DeliveryReceipt {
  message_id: string;
  conversation_id: string;
  recipient_id: string;
  delivered_at: string;
}
export class MessagingClient {
  private readonly consuming = new Set<string>();
  constructor(
    private readonly realtime: RealtimeConnection,
    private readonly store: MessageStore,
    private readonly capabilities: () => Promise<ServerCapabilities>,
    private readonly userId: () => string,
    private retryTimer: ReturnType<typeof setTimeout> | undefined = undefined,
    private retryStopped = false,
  ) {}
  async sendText(conversationId: string, text: string): Promise<SendResult> {
    const caps = await this.capabilities();
    const clientMessageId = newMessageId();
    const version = caps.socketProtocol === 3 ? 3 : 2;
    const route = {
      conversationId,
      clientMessageId,
      senderId: this.userId(),
      operation: "message.create",
      revision: 0,
      closed: false,
    };
    const envelope = encodeEnvelope(
      { version: 1, operation: "message.create", type: "text", content: text },
      caps.key,
      caps.keyId,
      route,
      version,
    );
    const local: LocalMessage = {
      id: clientMessageId,
      clientMessageId,
      conversationId,
      senderId: this.userId(),
      content: { version: 1, operation: "message.create", type: "text", content: text },
      envelope,
      status: "outgoing",
    };
    this.store.saveOutgoingState({ message: local, status: "pending", attempts: 0 });
    return this.dispatch({ message: local, status: "pending", attempts: 0 });
  }
  async sendAttachments(
    conversationId: string,
    content: Content & { attachments: Array<{ id: string }> },
  ): Promise<SendResult> {
    const caps = await this.capabilities();
    if (
      caps.socketProtocol !== 4 ||
      !caps.resourceLimits ||
      content.attachments.length > Number(caps.resourceLimits.max_resources_per_message)
    )
      throw new Error("Attachments require Protocol 4");
    const resourceIds = content.attachments.map((item) => item.id);
    validateResourceBinding(content, resourceIds);
    const clientMessageId = newMessageId();
    const route = {
      conversationId,
      clientMessageId,
      senderId: this.userId(),
      operation: "message.create",
      revision: 0,
      closed: false,
      resourceIds,
    };
    const envelope = encodeEnvelope(content, caps.key, caps.keyId, route, 4);
    const local: LocalMessage = {
      id: clientMessageId,
      clientMessageId,
      conversationId,
      senderId: this.userId(),
      content,
      envelope,
      status: "outgoing",
    };
    this.store.saveOutgoingState({ message: local, status: "pending", attempts: 0 });
    return this.dispatch({ message: local, status: "pending", attempts: 0 });
  }
  private async dispatch(record: OutgoingMessage): Promise<SendResult> {
    this.store.updateOutgoingState(record.message.clientMessageId, {
      status: "sending",
      attempts: record.attempts + 1,
    });
    try {
      const result = await this.realtime.emit<SendResult>("conversation:send", {
        client_message_id: record.message.clientMessageId,
        conversation_id: record.message.conversationId,
        envelope: record.message.envelope,
        ...(record.message.content && "attachments" in record.message.content
          ? {
              resource_ids: (
                record.message.content as Content & { attachments: Array<{ id: string }> }
              ).attachments.map((item) => item.id),
            }
          : {}),
      });
      if (result.ok)
        this.store.updateOutgoingState(record.message.clientMessageId, {
          status: "accepted",
          attempts: record.attempts + 1,
          ...(result.message_id ? { serverMessageId: result.message_id } : {}),
          ...(result.sequence !== undefined ? { sequence: result.sequence } : {}),
        });
      else if (result.error === "pending")
        this.store.updateOutgoingState(record.message.clientMessageId, {
          status: "uncertain",
          attempts: record.attempts + 1,
          ...(result.error ? { lastError: result.error } : {}),
        });
      else
        this.store.updateOutgoingState(record.message.clientMessageId, {
          status: "failed",
          attempts: record.attempts + 1,
          ...(result.error ? { lastError: result.error } : {}),
        });
      return result;
    } catch (error) {
      this.store.updateOutgoingState(record.message.clientMessageId, {
        status: "uncertain",
        attempts: record.attempts + 1,
        lastError: error instanceof Error ? error.message : "network failure",
      });
      throw error;
    }
  }
  async retryPending(): Promise<SendResult[]> {
    const results: SendResult[] = [];
    for (const record of this.store.pendingOutgoing()) results.push(await this.dispatch(record));
    return results;
  }
  startRetryScheduler(options: { intervalMs?: number; maxAttempts?: number } = {}): void {
    this.retryStopped = false;
    const interval = options.intervalMs ?? 5000;
    const max = options.maxAttempts ?? 5;
    const run = async () => {
      if (this.retryStopped) return;
      for (const record of this.store.pendingOutgoing()) {
        if (record.attempts >= max) continue;
        try {
          await this.dispatch(record);
        } catch {
          /* state is persisted as uncertain */
        }
      }
      if (!this.retryStopped)
        this.retryTimer = setTimeout(() => {
          void run();
        }, interval);
    };
    this.retryTimer = setTimeout(() => {
      void run();
    }, interval);
  }
  stopRetryScheduler(): void {
    this.retryStopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
  }
  async receipts(
    transport: { request<T>(method: string, path: string, body?: unknown): Promise<{ data: T }> },
    ids: string[],
  ): Promise<DeliveryReceipt[]> {
    return (await transport.request<DeliveryReceipt[]>("POST", "/messages/receipts", ids)).data;
  }
  handleEvent(event: Record<string, unknown>, key: string): boolean {
    const route = {
      conversationId: String(event.conversation_id),
      clientMessageId: String(event.client_message_id),
      senderId: String(event.sender_id),
      operation: String(event.operation ?? "message.create"),
      revision: Number(event.revision ?? 0),
      closed: Boolean(event.closed),
      targetMessageId: (event.target_message_id as string | null) ?? null,
      sourceActionId: (event.source_action_id as string | null) ?? null,
      ...("resource_ids" in event ? { resourceIds: event.resource_ids as string[] } : {}),
    };
    const content = decodeEnvelope(event.envelope, key, route);
    const envelope = event.envelope as Envelope;
    const message: LocalMessage = {
      id: String(event.id),
      clientMessageId: route.clientMessageId,
      conversationId: route.conversationId,
      senderId: route.senderId,
      content,
      envelope,
      status: "received",
    };
    return this.store.saveIncoming(message);
  }
  async acceptEvent(event: Record<string, unknown>, key: string): Promise<boolean> {
    const saved = this.handleEvent(event, key);
    await this.realtime.emit("message:ack", { message_id: String(event.id), outcome: "saved" });
    return saved;
  }
  list(conversationId: string): LocalMessage[] {
    return this.store.list(conversationId);
  }
  pending(): OutgoingMessage[] {
    return this.store.pendingOutgoing();
  }
  unconsumed(): LocalMessage[] {
    return this.store.unconsumed();
  }
  async consume(id: string, handler: (message: LocalMessage) => Promise<void>): Promise<void> {
    if (this.consuming.has(id)) return;
    const message = this.store.unconsumed().find((item) => item.id === id);
    if (!message) return;
    this.consuming.add(id);
    try {
      await handler(message);
      this.store.markConsumed(id);
    } finally {
      this.consuming.delete(id);
    }
  }
  close(): void {
    this.stopRetryScheduler();
  }
}
