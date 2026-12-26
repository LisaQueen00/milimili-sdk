import { encodeEnvelope, decodeEnvelope, type Content, type Envelope } from "./protocol.js";
import type { ServerCapabilities } from "./capabilities.js";
import type { RealtimeConnection } from "./realtime.js";
import type { MessageStore, LocalMessage } from "./storage.js";
import { newMessageId } from "./storage.js";
export interface SendResult {
  ok: boolean;
  duplicate?: boolean;
  message_id?: string;
  sequence?: number;
  error?: string;
}
export class MessagingClient {
  constructor(
    private readonly realtime: RealtimeConnection,
    private readonly store: MessageStore,
    private readonly capabilities: () => Promise<ServerCapabilities>,
    private readonly userId: () => string,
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
    this.store.saveOutgoing(local);
    return this.realtime.emit<SendResult>("conversation:send", {
      client_message_id: clientMessageId,
      conversation_id: conversationId,
      envelope,
    });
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
      ...(event.resource_ids ? { resourceIds: event.resource_ids as string[] } : {}),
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
  list(conversationId: string): LocalMessage[] {
    return this.store.list(conversationId);
  }
}
