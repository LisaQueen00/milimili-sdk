import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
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
  return parsed.data;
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
  if (
    version === 4 &&
    (!route.resourceIds ||
      route.resourceIds.length < 1 ||
      route.resourceIds.length > 16 ||
      [...route.resourceIds].sort().join() !== route.resourceIds.join())
  )
    throw new MilimiliError("INTERNAL", "Envelope 4 resource IDs must be sorted");
  const nonce = randomBytes(12);
  let payload = raw;
  if (version === 3) {
    const compressed = gzipSync(raw);
    if (compressed.length + 3 < raw.length && raw.length - compressed.length >= 64)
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
      if (payload.length < 3) throw new Error("truncated compression header");
      const mode = payload[0];
      const length = payload.readUInt16BE(1);
      const body = payload.subarray(3);
      payload = mode === 1 ? gunzipSync(body) : mode === 0 ? body : Buffer.alloc(0);
      if (payload.length !== length) throw new Error("content length mismatch");
    }
    return encodeContent(JSON.parse(payload.toString("utf8")));
  } catch (cause) {
    throw new MilimiliError("INTERNAL", "Unable to authenticate or decode message envelope", {
      cause,
    });
  }
}
