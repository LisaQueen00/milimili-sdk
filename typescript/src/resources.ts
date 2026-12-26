import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { MilimiliError } from "./errors.js";

export interface ResourceDescriptor {
  id: string;
  format_version: 1;
  name: string;
  mime: string;
  size: number;
  chunk_size: number;
  sha256: string;
  key: string;
}

function uuidBytes(id: string): Buffer {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id))
    throw new MilimiliError("INTERNAL", "Invalid resource UUID");
  return Buffer.from(id.replaceAll("-", ""), "hex");
}

export function resourceChunkCount(size: number, chunkSize: number): number {
  if (
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    !Number.isSafeInteger(chunkSize) ||
    chunkSize <= 0 ||
    chunkSize > 0xffffffff ||
    Math.ceil(size / chunkSize) > 0xffffffff
  )
    throw new MilimiliError("INTERNAL", "Invalid resource dimensions");
  return Math.ceil(size / chunkSize);
}

function aad(
  id: string,
  index: number,
  total: number,
  size: number,
  chunkSize: number,
  length: number,
): Buffer {
  const out = Buffer.alloc(41);
  out[0] = 1;
  uuidBytes(id).copy(out, 1);
  out.writeUInt32BE(index, 17);
  out.writeUInt32BE(total, 21);
  out.writeBigUInt64BE(BigInt(size), 25);
  out.writeUInt32BE(chunkSize, 33);
  out.writeUInt32BE(length, 37);
  return out;
}

export function encryptResourceChunk(
  id: string,
  key: Uint8Array,
  index: number,
  plaintext: Uint8Array,
  size: number,
  chunkSize: number,
): Buffer {
  if (key.length !== 32) throw new MilimiliError("INTERNAL", "Resource key must be 32 bytes");
  const total = resourceChunkCount(size, chunkSize);
  if (
    !Number.isInteger(index) ||
    index < 0 ||
    index >= total ||
    plaintext.length !== Math.min(chunkSize, size - index * chunkSize)
  )
    throw new MilimiliError("INTERNAL", "Invalid resource chunk");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(aad(id, index, total, size, chunkSize, plaintext.length));
  return Buffer.concat([nonce, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
}

export function decryptResourceChunk(
  id: string,
  key: Uint8Array,
  index: number,
  chunk: Uint8Array,
  size: number,
  chunkSize: number,
): Buffer {
  const length = Math.min(chunkSize, size - index * chunkSize);
  const total = resourceChunkCount(size, chunkSize);
  if (
    !Number.isInteger(index) ||
    index < 0 ||
    index >= total ||
    key.length !== 32 ||
    chunk.length !== length + 28
  )
    throw new MilimiliError("INTERNAL", "Invalid resource chunk");
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, chunk.subarray(0, 12));
    decipher.setAAD(aad(id, index, total, size, chunkSize, length));
    decipher.setAuthTag(chunk.subarray(-16));
    return Buffer.concat([decipher.update(chunk.subarray(12, -16)), decipher.final()]);
  } catch (cause) {
    throw new MilimiliError("INTERNAL", "Resource chunk authentication failed", { cause });
  }
}

export function resourceSha256(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}
