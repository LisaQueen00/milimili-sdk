import type { DatabaseSync } from "node:sqlite";
import { openDatabase } from "./database.js";
import { randomBytes } from "node:crypto";
import type { Content, Envelope } from "./protocol.js";
import type { ResourceTask } from "./resource-transfer.js";
export interface MessageMetadata {
  sequence?: number;
  sentAt?: string;
  expiresAt?: string;
  targetMessageId?: string;
  sourceActionId?: string;
  revision?: number;
  closed?: boolean;
}
export interface LocalMessage extends MessageMetadata {
  id: string;
  clientMessageId: string;
  conversationId: string;
  senderId: string;
  content: Content;
  envelope: Envelope;
  status: string;
}
export type OutgoingStatus = "pending" | "sending" | "uncertain" | "accepted" | "failed";
export interface OutgoingMessage {
  message: LocalMessage;
  status: OutgoingStatus;
  serverMessageId?: string;
  sequence?: number;
  attempts: number;
  lastError?: string;
}
export interface MessageStore {
  saveOutgoing(message: LocalMessage): void;
  saveIncoming(message: LocalMessage): boolean;
  list(conversationId: string): LocalMessage[];
  saveOutgoingState(record: OutgoingMessage): void;
  updateOutgoingState(
    clientMessageId: string,
    state: Partial<Omit<OutgoingMessage, "message">>,
  ): void;
  pendingOutgoing(): OutgoingMessage[];
  unconsumed(): LocalMessage[];
  markConsumed(id: string): void;
  close(): void;
}
export class MemoryStore implements MessageStore {
  private readonly rows = new Map<string, LocalMessage>();
  private readonly outgoing = new Map<string, OutgoingMessage>();
  private readonly consumed = new Set<string>();
  saveOutgoing(message: LocalMessage): void {
    this.rows.set(message.id, message);
  }
  saveIncoming(message: LocalMessage): boolean {
    if (this.rows.has(message.id)) return false;
    this.rows.set(message.id, message);
    return true;
  }
  list(conversationId: string): LocalMessage[] {
    return [...this.rows.values()]
      .filter((m) => m.conversationId === conversationId)
      .map((message) => {
        const sent =
          message.status === "outgoing" ? this.outgoing.get(message.clientMessageId) : undefined;
        return sent?.serverMessageId
          ? {
              ...message,
              id: sent.serverMessageId,
              status: sent.status,
              ...(sent.sequence !== undefined ? { sequence: sent.sequence } : {}),
            }
          : message;
      });
  }
  saveOutgoingState(record: OutgoingMessage): void {
    this.outgoing.set(record.message.clientMessageId, record);
    this.saveOutgoing(record.message);
  }
  updateOutgoingState(
    clientMessageId: string,
    state: Partial<Omit<OutgoingMessage, "message">>,
  ): void {
    const current = this.outgoing.get(clientMessageId);
    if (current) this.outgoing.set(clientMessageId, { ...current, ...state });
  }
  pendingOutgoing(): OutgoingMessage[] {
    return [...this.outgoing.values()].filter(
      (r) => r.status === "pending" || r.status === "uncertain" || r.status === "sending",
    );
  }
  unconsumed(): LocalMessage[] {
    return [...this.rows.values()].filter(
      (m) => m.status === "received" && !this.consumed.has(m.id),
    );
  }
  markConsumed(id: string): void {
    this.consumed.add(id);
  }
  close(): void {
    this.rows.clear();
    this.outgoing.clear();
    this.consumed.clear();
  }
}
export class SQLiteStore implements MessageStore {
  private readonly db: DatabaseSync;
  readonly resourceTasks: SQLiteResourceTaskStore;
  constructor(path: string) {
    this.db = openDatabase(path);

    this.db.exec(
      "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS schema_version(version INTEGER NOT NULL); INSERT INTO schema_version SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM schema_version); CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY, client_message_id TEXT NOT NULL, conversation_id TEXT NOT NULL, sender_id TEXT NOT NULL, content TEXT NOT NULL, envelope TEXT NOT NULL, status TEXT NOT NULL, UNIQUE(conversation_id, client_message_id)); CREATE TABLE IF NOT EXISTS outgoing(client_message_id TEXT PRIMARY KEY, message TEXT NOT NULL, status TEXT NOT NULL, server_message_id TEXT, sequence INTEGER, attempts INTEGER NOT NULL, last_error TEXT); CREATE TABLE IF NOT EXISTS consumption(message_id TEXT PRIMARY KEY, consumed_at TEXT NOT NULL); UPDATE schema_version SET version=2 WHERE version < 2;",
    );
    this.resourceTasks = new SQLiteResourceTaskStore(this.db);
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS message_metadata(message_id TEXT PRIMARY KEY, metadata TEXT NOT NULL)",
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
      const { sequence, sentAt, expiresAt, targetMessageId, sourceActionId, revision, closed } =
        message;
      this.db.prepare("INSERT INTO message_metadata VALUES(?,?)").run(
        message.id,
        JSON.stringify({
          sequence,
          sentAt,
          expiresAt,
          targetMessageId,
          sourceActionId,
          revision,
          closed,
        }),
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
        .prepare(
          "SELECT m.*,d.metadata,o.message AS original,o.server_message_id,o.sequence FROM messages m LEFT JOIN message_metadata d ON d.message_id=m.id LEFT JOIN outgoing o ON m.status='outgoing' AND o.client_message_id=m.client_message_id WHERE m.conversation_id=? ORDER BY m.rowid",
        )
        .all(conversationId) as Array<Record<string, string>>
    ).map((row) => ({
      ...(JSON.parse(row.metadata ?? "{}") as MessageMetadata),
      ...(row.original ? (JSON.parse(row.original) as LocalMessage) : {}),
      ...(row.sequence != null ? { sequence: Number(row.sequence) } : {}),
      id: row.server_message_id ?? row.id!,
      clientMessageId: row.client_message_id!,
      conversationId: row.conversation_id!,
      senderId: row.sender_id!,
      content: JSON.parse(row.content!) as Content,
      envelope: JSON.parse(row.envelope!) as Envelope,
      status: row.server_message_id ? "accepted" : row.status!,
    }));
  }
  saveOutgoingState(record: OutgoingMessage): void {
    this.saveOutgoing(record.message);
    this.db
      .prepare("INSERT OR REPLACE INTO outgoing VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(
        record.message.clientMessageId,
        JSON.stringify(record.message),
        record.status,
        record.serverMessageId ?? null,
        record.sequence ?? null,
        record.attempts,
        record.lastError ?? null,
      );
  }
  updateOutgoingState(
    clientMessageId: string,
    state: Partial<Omit<OutgoingMessage, "message">>,
  ): void {
    const current = this.db
      .prepare("SELECT * FROM outgoing WHERE client_message_id=?")
      .get(clientMessageId) as Record<string, unknown> | undefined;
    if (!current) return;
    this.db
      .prepare(
        "UPDATE outgoing SET status=?, server_message_id=?, sequence=?, attempts=?, last_error=? WHERE client_message_id=?",
      )
      .run(
        String(state.status ?? current.status),
        (state.serverMessageId ?? current.server_message_id ?? null) as string | null,
        (state.sequence ?? current.sequence ?? null) as number | null,
        Number(state.attempts ?? current.attempts),
        (state.lastError ?? current.last_error ?? null) as string | null,
        clientMessageId,
      );
  }
  pendingOutgoing(): OutgoingMessage[] {
    return (
      this.db
        .prepare("SELECT * FROM outgoing WHERE status IN ('pending','sending','uncertain')")
        .all() as Array<Record<string, unknown>>
    ).map((r) => ({
      message: JSON.parse(String(r.message)) as LocalMessage,
      status: String(r.status) as OutgoingStatus,
      ...(r.server_message_id ? { serverMessageId: String(r.server_message_id) } : {}),
      ...(r.sequence !== null ? { sequence: Number(r.sequence) } : {}),
      attempts: Number(r.attempts),
      ...(r.last_error ? { lastError: String(r.last_error) } : {}),
    }));
  }
  unconsumed(): LocalMessage[] {
    return (
      this.db
        .prepare(
          "SELECT m.*, d.metadata FROM messages m LEFT JOIN message_metadata d ON d.message_id=m.id LEFT JOIN consumption c ON c.message_id=m.id WHERE m.status='received' AND c.message_id IS NULL ORDER BY m.rowid",
        )
        .all() as Array<Record<string, string>>
    ).map((row) => ({
      ...(JSON.parse(row.metadata ?? "{}") as MessageMetadata),
      id: row.id!,
      clientMessageId: row.client_message_id!,
      conversationId: row.conversation_id!,
      senderId: row.sender_id!,
      content: JSON.parse(row.content!) as Content,
      envelope: JSON.parse(row.envelope!) as Envelope,
      status: row.status!,
    }));
  }
  markConsumed(id: string): void {
    this.db.prepare("INSERT OR IGNORE INTO consumption VALUES (?, datetime('now'))").run(id);
  }
  close(): void {
    this.db.close();
  }
}
export class SQLiteResourceTaskStore {
  private readonly db: DatabaseSync;
  private readonly owned: boolean;
  constructor(path: string | DatabaseSync) {
    this.owned = typeof path === "string";
    this.db = typeof path === "string" ? openDatabase(path) : path;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.exec(
        "CREATE TABLE IF NOT EXISTS resource_tasks(id TEXT PRIMARY KEY, resource_id TEXT, direction TEXT NOT NULL, state TEXT NOT NULL, path TEXT NOT NULL, staging_path TEXT NOT NULL, descriptor TEXT, confirmed INTEGER NOT NULL DEFAULT 0)",
      );
      if (
        !this.db
          .prepare("PRAGMA table_info(resource_tasks)")
          .all()
          .some((r) => r.name === "metadata")
      )
        this.db.exec("ALTER TABLE resource_tasks ADD COLUMN metadata TEXT");
      if (!this.owned) this.db.exec("UPDATE schema_version SET version=3 WHERE version=2");
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  save(task: ResourceTask): void {
    this.db.prepare("INSERT OR REPLACE INTO resource_tasks VALUES(?,?,?,?,?,?,?,?,?)").run(
      task.id,
      task.resourceId ?? null,
      task.direction,
      task.state,
      task.path,
      task.stagingPath,
      task.descriptor ? JSON.stringify(task.descriptor) : null,
      task.confirmed,
      JSON.stringify({
        owner: task.owner,
        attempts: task.attempts,
        expires: task.expires,
        plainStamp: task.plainStamp,
        stageStamp: task.stageStamp,
      }),
    );
  }
  update(id: string, patch: Partial<ResourceTask>): void {
    const t = this.get(id);
    if (t) this.save({ ...t, ...patch });
  }
  get(id: string): ResourceTask | undefined {
    const r = this.db.prepare("SELECT * FROM resource_tasks WHERE id=?").get(id) as
      Record<string, unknown> | undefined;
    return r ? this.map(r) : undefined;
  }
  list(): ResourceTask[] {
    return (
      this.db.prepare("SELECT * FROM resource_tasks").all() as Array<Record<string, unknown>>
    ).map((r) => this.map(r));
  }
  close(): void {
    if (this.owned) this.db.close();
  }
  private map(r: Record<string, unknown>): ResourceTask {
    return {
      ...JSON.parse(String(r.metadata ?? "{}")),
      id: String(r.id),
      ...(r.resource_id ? { resourceId: String(r.resource_id) } : {}),
      direction: r.direction as "upload" | "download",
      state: String(r.state),
      path: String(r.path),
      stagingPath: String(r.staging_path),
      ...(r.descriptor ? { descriptor: JSON.parse(String(r.descriptor)) } : {}),
      confirmed: Number(r.confirmed),
    };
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
