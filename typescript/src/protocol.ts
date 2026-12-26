import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { gzipSync, gunzipSync, inflateRawSync } from "node:zlib";
import { z } from "zod";
import { MilimiliError } from "./errors.js";

const contentSchema = z
  .object({
    version: z.literal(1),
    operation: z.string(),
    type: z.enum(["text", "rich_text", "a2ui"]),
    content: z.string().min(1).max(4096),
  })
  .passthrough();
const resourceIdSchema = z
  .string()
  .uuid()
  .regex(/^[0-9a-f-]+$/);
export const attachmentSchema = z.object({
  id: resourceIdSchema,
  format_version: z.literal(1),
  name: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[^\\/\0]+$/),
  mime: z.string().min(1),
  size: z.number().int().positive(),
  chunk_size: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  key: z.string().regex(/^[0-9a-f]{64}$/),
});
const envelopeSchema = z.object({
  protocol_version: z.union([z.literal(2), z.literal(3), z.literal(4)]),
  key_id: z.string().regex(/^[0-9a-f]{64}$/),
  nonce: z.string(),
  ciphertext: z.string(),
});
export type Content = z.infer<typeof contentSchema>;
export interface Envelope {
  protocol_version: 2 | 3 | 4;
  key_id: string;
  nonce: string;
  ciphertext: string;
}
export interface EnvelopeRoute {
  conversationId: string;
  clientMessageId: string;
  senderId: string;
  operation?: string;
  targetMessageId?: string | null;
  revision?: number;
  sourceActionId?: string | null;
  closed?: boolean;
  resourceIds?: string[];
}
const b64 = (value: Uint8Array): string => Buffer.from(value).toString("base64");
const unb64 = (value: string): Buffer => {
  try {
    return Buffer.from(value, "base64");
  } catch (cause) {
    throw new MilimiliError("INTERNAL", "Invalid base64", { cause });
  }
};
function aad(version: number, keyId: string, route: EnvelopeRoute): Buffer {
  const values: unknown[] = [
    version,
    keyId,
    route.conversationId,
    route.clientMessageId,
    route.senderId,
    route.operation ?? "message.create",
    route.targetMessageId ?? null,
    route.revision ?? 0,
    route.sourceActionId ?? null,
    route.closed ?? false,
  ];
  if (version === 4) values.push(route.resourceIds ?? []);
  return Buffer.from(JSON.stringify(values));
}
export function encodeContent(input: unknown): Content {
  const parsed = contentSchema.safeParse(input);
  if (!parsed.success) throw new MilimiliError("INTERNAL", "Invalid message content");
  const value = parsed.data as Content & { attachments?: unknown };
  if (value.attachments !== undefined) {
    const attachments = z.array(attachmentSchema).safeParse(value.attachments);
    if (!attachments.success) throw new MilimiliError("INTERNAL", "Invalid attachment descriptor");
    value.attachments = attachments.data;
  }
  return parsed.data;
}

export function validateResourceBinding(content: Content, resourceIds: string[]): void {
  const attachments =
    (content as Content & { attachments?: Array<{ id: string }> }).attachments ?? [];
  if (
    attachments.length !== resourceIds.length ||
    attachments.some((item, index) => item.id !== resourceIds[index])
  )
    throw new MilimiliError("INTERNAL", "Attachment descriptors do not match resource IDs");
}
function checkBinding(version: number, route: EnvelopeRoute, content: Content) {
  if ((route.operation ?? "message.create") !== content.operation)
    throw Error("Message operation mismatch");
  const ids = route.resourceIds;
  if (version !== 4) {
    if (ids !== undefined || content.attachments !== undefined)
      throw Error("Resources require Envelope 4");
    return;
  }
  if (
    !Array.isArray(ids) ||
    ids.length < 1 ||
    ids.length > 16 ||
    ids.some((id, i) => i > 0 && id <= (ids[i - 1] ?? "")) ||
    content.operation !== "message.create" ||
    (route.operation ?? content.operation) !== content.operation ||
    content.type === "rich_text" ||
    route.targetMessageId ||
    route.sourceActionId ||
    route.closed ||
    route.revision
  )
    throw Error("Invalid Envelope 4 binding");
  validateResourceBinding(content, ids);
}
function worthwhile(raw: number, framed: number): boolean {
  const encoded = (n: number) => 4 * Math.ceil((n + 16) / 3);
  return (
    raw >= 512 && raw - framed >= 64 && framed * 10 <= raw * 9 && encoded(framed) < encoded(raw)
  );
}
export function selectVersion(content: Content): 2 | 3 {
  const raw = Buffer.from(JSON.stringify(content));
  return raw.length >= 512 && worthwhile(raw.length, gzipSync(raw).length + 3) ? 3 : 2;
}
function singleMember(body: Buffer) {
  const result = gunzipSync(body, { maxOutputLength: 30720 });
  const flags = body.readUInt8(3);
  let offset = 10;
  if (flags & 4) offset += 2 + body.readUInt16LE(offset);
  for (const flag of [8, 16])
    if (flags & flag) {
      const end = body.indexOf(0, offset);
      if (end < 0) throw Error("Invalid gzip header");
      offset = end + 1;
    }
  if (flags & 2) offset += 2;
  const info = inflateRawSync(body.subarray(offset), { info: true, maxOutputLength: 30720 });
  if (
    !("engine" in info) ||
    !(info.engine instanceof Object) ||
    !("bytesWritten" in info.engine) ||
    info.engine.bytesWritten !== body.length - offset - 8
  )
    throw Error("Expected a single gzip member");
  return result;
}
export function encodeEnvelope(
  contentInput: unknown,
  keyBase64: string,
  keyId: string,
  route: EnvelopeRoute,
  version: 2 | 3 | 4,
): Envelope {
  const content = encodeContent(contentInput);
  const raw = Buffer.from(JSON.stringify(content));
  if (raw.length > 30720)
    throw new MilimiliError("INTERNAL", "Message content exceeds 30720 bytes");
  checkBinding(version, route, content);
  const nonce = randomBytes(12);
  let payload = raw;
  if (version >= 3) {
    const compressed = gzipSync(raw);
    if (version === 3 || worthwhile(raw.length, compressed.length + 3))
      payload = Buffer.concat([Buffer.from([1, raw.length >> 8, raw.length & 255]), compressed]);
    else payload = Buffer.concat([Buffer.from([0, raw.length >> 8, raw.length & 255]), raw]);
  }
  const cipher = createCipheriv("aes-256-gcm", unb64(keyBase64), nonce);
  cipher.setAAD(aad(version, keyId, route));
  const ciphertext = Buffer.concat([cipher.update(payload), cipher.final(), cipher.getAuthTag()]);
  return {
    protocol_version: version,
    key_id: keyId,
    nonce: b64(nonce),
    ciphertext: b64(ciphertext),
  };
}
export function decodeEnvelope(
  envelopeInput: unknown,
  keyBase64: string,
  route: EnvelopeRoute,
): Content {
  const envelope = envelopeSchema.parse(envelopeInput);
  const nonce = unb64(envelope.nonce);
  const data = unb64(envelope.ciphertext);
  if (nonce.length !== 12 || data.length < 17 || data.length > 32768)
    throw new MilimiliError("INTERNAL", "Invalid envelope size");
  try {
    const decipher = createDecipheriv("aes-256-gcm", unb64(keyBase64), nonce);
    decipher.setAAD(aad(envelope.protocol_version, envelope.key_id, route));
    decipher.setAuthTag(data.subarray(-16));
    let payload = Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()]);
    if (envelope.protocol_version >= 3) {
      {
        if (payload.length < 3) throw new Error("truncated compression header");
        const mode = payload[0];
        if (envelope.protocol_version === 3 && mode !== 1)
          throw new Error("Envelope 3 requires gzip");
        const length = payload.readUInt16BE(1);
        const body = payload.subarray(3);
        payload = mode === 1 ? singleMember(body) : mode === 0 ? body : Buffer.alloc(0);
        if (payload.length !== length) throw new Error("content length mismatch");
      }
    }
    if (payload.length > 30720) throw Error("Oversized content");
    const content = encodeContent(JSON.parse(payload.toString("utf8")));
    checkBinding(envelope.protocol_version, route, content);
    return content;
  } catch (cause) {
    throw new MilimiliError("INTERNAL", "Unable to authenticate or decode message envelope", {
      cause,
    });
  }
}
