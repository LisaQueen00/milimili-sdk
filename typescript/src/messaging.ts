import {
  encodeEnvelope,
  selectVersion,
  decodeEnvelope,
  validateResourceBinding,
  type Content,
  type Envelope,
} from "./protocol.js";
import type { ServerCapabilities } from "./capabilities.js";
import type { RealtimeConnection } from "./realtime.js";
import type { MessageStore, LocalMessage, OutgoingMessage } from "./storage.js";
import { newMessageId } from "./storage.js";
import { mergeSurface } from "./model.js";
import {
  publicMessage,
  inputSchema,
  descriptors,
  type Message,
  type SendContent,
  type FileInput,
} from "./blocks.js";
import type { ResourceTransferClient } from "./resource-transfer.js";
import { encodeContent } from "./protocol.js";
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
  private consumer: { wake: () => void; stop: () => Promise<void> } | undefined;
  watch(
    handler: (message: Message) => Promise<void>,
    options: {
      concurrency?: number;
      retries?: number;
      onFailure: (error: unknown, id?: string) => void;
    },
  ): { stop: () => Promise<void> } {
    const limit = options.concurrency ?? 4;
    const retries = options.retries ?? 2;
    if (
      this.consumer ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      !Number.isSafeInteger(retries) ||
      retries < 0
    )
      throw Error("Invalid or duplicate consumer");
    const active = new Map<string, Promise<void>>();
    const failed = new Set<string>();
    let stopped = false;
    const run = async (message: Message) => {
      for (let attempt = 0; !stopped; attempt++) {
        try {
          await this.consume(message.id, handler);
          return;
        } catch (error) {
          if (attempt >= retries) {
            failed.add(message.id);
            options.onFailure(error, message.id);
            return;
          }
        }
      }
    };
    const wake = () => {
      if (stopped) return;
      try {
        const seen = new Set<string>();
        for (const message of this.unconsumed()) {
          if (active.size >= limit) break;
          const conversation = message.conversationId;
          if (seen.has(conversation)) continue;
          seen.add(conversation);
          if (active.has(conversation) || failed.has(message.id) || this.consuming.has(message.id))
            continue;
          const task = Promise.resolve()
            .then(() => run(message))
            .finally(() => {
              active.delete(conversation);
              wake();
            });
          active.set(conversation, task);
        }
      } catch (error) {
        stopped = true;
        options.onFailure(error);
      }
    };
    const stop = async () => {
      stopped = true;
      await Promise.all(active.values());
      if (this.consumer?.wake === wake) this.consumer = undefined;
    };
    this.consumer = { wake, stop };
    queueMicrotask(wake);
    return { stop };
  }
  private readonly consuming = new Set<string>();
  constructor(
    private readonly realtime: RealtimeConnection,
    private readonly store: MessageStore,
    private readonly capabilities: () => Promise<ServerCapabilities>,
    private readonly userId: () => string,
    private readonly resources?: ResourceTransferClient,
    private retryTimer: ReturnType<typeof setTimeout> | undefined = undefined,
    private retryStopped = false,
  ) {}
  async download(
    conversationId: string,
    messageId: string,
    resourceId: string,
    destination: string,
  ): Promise<void> {
    const message = this.store.list(conversationId).find((m) => m.id === messageId);
    const file = message && descriptors(message.content).find((f) => f.id === resourceId);
    if (!file || !this.resources) throw Error("Unknown attachment");
    await this.resources.download(file, destination);
  }
  sendFile(conversationId: string, file: FileInput, text = file.name): Promise<SendResult> {
    return this.send(conversationId, [{ kind: "text", text }, file]);
  }
  async send(conversationId: string, input: SendContent): Promise<SendResult> {
    const [head, ...files] = inputSchema.parse(input);
    if (head.kind === "a2ui")
      mergeSurface(
        undefined,
        head.ui,
        files.map((_, index) => "file:" + index),
      );
    const content = encodeContent({
      version: 1,
      operation: "message.create",
      type: head.kind,
      content: head.text,
      ...(head.kind === "a2ui" ? { ui: head.ui } : {}),
    });
    if (!files.length) return this.sendBody(conversationId, content);
    const caps = await this.capabilities();
    const size = Number(caps.resourceLimits?.chunk_size);
    if (
      !this.resources ||
      caps.socketProtocol !== 4 ||
      !size ||
      files.length > Number(caps.resourceLimits?.max_resources_per_message)
    )
      throw Error("Unsupported attachment set");
    const attachments = [];
    for (const file of files)
      attachments.push(await this.resources.upload(file.path, file.name, file.mime, size));
    if (head.kind === "a2ui") {
      for (const command of head.ui.messages)
        if ("updateComponents" in command)
          for (const node of command.updateComponents.components) {
            if (typeof node.resourceId === "string" && node.resourceId.startsWith("file:")) {
              const file = attachments[Number(node.resourceId.slice(5))];
              if (!file) throw Error("Missing resource");
              node.resourceId = file.id;
            }
          }
      mergeSurface(
        undefined,
        head.ui,
        attachments.map((file) => file.id),
      );
    }
    attachments.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return this.sendAttachments(conversationId, { ...content, attachments });
  }
  sendText(conversationId: string, text: string): Promise<SendResult> {
    return this.send(conversationId, [{ kind: "text", text }]);
  }
  async sendBody(
    conversationId: string,
    content: Content,
    interaction?: {
      targetMessageId: string;
      revision: number;
      sourceActionId?: string;
      closed?: boolean;
    },
  ): Promise<SendResult> {
    const caps = await this.capabilities();
    const clientMessageId = newMessageId();
    const version = selectVersion(content);
    const route = {
      conversationId,
      clientMessageId,
      senderId: this.userId(),
      operation: content.operation,
      revision: 0,
      closed: false,
      ...interaction,
    };
    const envelope = encodeEnvelope(content, caps.key, caps.keyId, route, version);
    const local: LocalMessage = {
      id: clientMessageId,
      clientMessageId,
      conversationId,
      senderId: this.userId(),
      content,
      ...interaction,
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
        operation: record.message.content.operation,
        target_message_id: record.message.targetMessageId,
        revision: record.message.revision,
        source_action_id: record.message.sourceActionId,
        closed: record.message.closed,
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
      ...(typeof event.sequence === "number" ? { sequence: event.sequence } : {}),
      ...(typeof event.created_at === "string" ? { sentAt: event.created_at } : {}),
      ...(typeof event.expires_at === "string" ? { expiresAt: event.expires_at } : {}),
      ...(route.targetMessageId ? { targetMessageId: route.targetMessageId } : {}),
      ...(route.sourceActionId ? { sourceActionId: route.sourceActionId } : {}),
      revision: route.revision,
      closed: route.closed,
      clientMessageId: route.clientMessageId,
      conversationId: route.conversationId,
      senderId: route.senderId,
      content,
      envelope,
      status: "received",
    };
    const block = publicMessage(message).content[0];
    if (block.kind === "a2ui") mergeSurface(undefined, block.ui, route.resourceIds ?? []);
    const saved = this.store.saveIncoming(message);
    if (saved && this.consumer) queueMicrotask(this.consumer.wake);
    return saved;
  }
  async acceptEvent(event: Record<string, unknown>, key: string): Promise<boolean> {
    const saved = this.handleEvent(event, key);
    await this.realtime.emit("message:ack", { message_id: String(event.id), outcome: "saved" });
    return saved;
  }
  list(conversationId: string): Message[] {
    return this.store.list(conversationId).map(publicMessage);
  }
  pending(): OutgoingMessage[] {
    return this.store.pendingOutgoing();
  }
  unconsumed(): Message[] {
    return this.store.unconsumed().map(publicMessage);
  }
  async consume(id: string, handler: (message: Message) => Promise<void>): Promise<void> {
    if (this.consuming.has(id)) return;
    const message = this.store.unconsumed().find((item) => item.id === id);
    if (!message) return;
    this.consuming.add(id);
    try {
      await handler(publicMessage(message));
      this.store.markConsumed(id);
    } finally {
      this.consuming.delete(id);
      this.consumer?.wake();
    }
  }
  async close(): Promise<void> {
    this.stopRetryScheduler();
    await this.consumer?.stop();
  }
}
