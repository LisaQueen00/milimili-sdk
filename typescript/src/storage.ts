import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import type { Content, Envelope } from "./protocol.js";
export interface LocalMessage {
  id: string;
  clientMessageId: string;
  conversationId: string;
  senderId: string;
  content: Content;
  envelope: Envelope;
  status: string;
}
export interface MessageStore {
  saveOutgoing(message: LocalMessage): void;
  saveIncoming(message: LocalMessage): boolean;
  list(conversationId: string): LocalMessage[];
  close(): void;
}
export class MemoryStore implements MessageStore {
  private readonly rows = new Map<string, LocalMessage>();
  saveOutgoing(message: LocalMessage): void {
    this.rows.set(message.id, message);
  }
  saveIncoming(message: LocalMessage): boolean {
    if (this.rows.has(message.id)) return false;
    this.rows.set(message.id, message);
    return true;
  }
  list(conversationId: string): LocalMessage[] {
    return [...this.rows.values()].filter((m) => m.conversationId === conversationId);
  }
  close(): void {
    this.rows.clear();
  }
}
export class SQLiteStore implements MessageStore {
  private readonly db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(
      "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS schema_version(version INTEGER NOT NULL); INSERT INTO schema_version SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM schema_version); CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY, client_message_id TEXT NOT NULL, conversation_id TEXT NOT NULL, sender_id TEXT NOT NULL, content TEXT NOT NULL, envelope TEXT NOT NULL, status TEXT NOT NULL, UNIQUE(conversation_id, client_message_id));",
    );
  }
  saveOutgoing(message: LocalMessage): void {
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare("INSERT OR REPLACE INTO messages VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(
          message.id,
          message.clientMessageId,
          message.conversationId,
          message.senderId,
          JSON.stringify(message.content),
          JSON.stringify(message.envelope),
          message.status,
        );
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  saveIncoming(message: LocalMessage): boolean {
    try {
      this.db.exec("BEGIN");
      this.db
        .prepare("INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(
          message.id,
          message.clientMessageId,
          message.conversationId,
          message.senderId,
          JSON.stringify(message.content),
          JSON.stringify(message.envelope),
          message.status,
        );
      this.db.exec("COMMIT");
      return true;
    } catch (error) {
      this.db.exec("ROLLBACK");
      if (String(error).includes("UNIQUE")) return false;
      throw error;
    }
  }
  list(conversationId: string): LocalMessage[] {
    return (
      this.db
        .prepare("SELECT * FROM messages WHERE conversation_id=? ORDER BY rowid")
        .all(conversationId) as Array<Record<string, string>>
    ).map((row) => ({
      id: row.id!,
      clientMessageId: row.client_message_id!,
      conversationId: row.conversation_id!,
      senderId: row.sender_id!,
      content: JSON.parse(row.content!) as Content,
      envelope: JSON.parse(row.envelope!) as Envelope,
      status: row.status!,
    }));
  }
  close(): void {
    this.db.close();
  }
}
export function newMessageId(): string {
  const bytes = randomBytes(16);
  const timestamp = BigInt(Date.now());
  bytes[0] = Number(timestamp >> 40n) & 0xff;
  bytes[1] = Number(timestamp >> 32n) & 0xff;
  bytes[2] = Number(timestamp >> 24n) & 0xff;
  bytes[3] = Number(timestamp >> 16n) & 0xff;
  bytes[4] = Number(timestamp >> 8n) & 0xff;
  bytes[5] = Number(timestamp) & 0xff;
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
