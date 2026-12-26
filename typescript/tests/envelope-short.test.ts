import { createCipheriv, createDecipheriv } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { decodeEnvelope, encodeEnvelope } from "../src/index.js";

const route = { conversationId: "c", clientMessageId: "m", senderId: "s" };
const keyId = "a".repeat(64);
const aad = Buffer.from(`[3,"${keyId}","c","m","s","message.create",null,0,null,false]`);
const key = Buffer.alloc(32);
const content = { version: 1, operation: "message.create", type: "text", content: "短" };

it("always frames short Envelope 3 content as gzip", () => {
  const envelope = encodeEnvelope(content, key.toString("base64"), keyId, route, 3);
  const data = Buffer.from(envelope.ciphertext, "base64");
  const decoder = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.nonce, "base64"));
  decoder.setAAD(aad);
  decoder.setAuthTag(data.subarray(-16));
  const frame = Buffer.concat([decoder.update(data.subarray(0, -16)), decoder.final()]);
  expect(frame[0]).toBe(1);
  const body = gunzipSync(frame.subarray(3));
  expect(frame.readUInt16BE(1)).toBe(body.length);
  expect(JSON.parse(body.toString())).toEqual(content);
});

it.each(["raw", "concatenated", "padding"])(
  "rejects authenticated %s Envelope 3 content",
  (variant) => {
    const nonce = Buffer.alloc(12);
    const encoder = createCipheriv("aes-256-gcm", key, nonce);
    encoder.setAAD(aad);
    const body = Buffer.from(JSON.stringify(content));
    const frame =
      variant === "raw"
        ? Buffer.concat([Buffer.from([0, 0, body.length]), body])
        : Buffer.concat([
            Buffer.from([1, 0, body.length]),
            gzipSync(body),
            variant === "padding" ? Buffer.alloc(1) : gzipSync(""),
          ]);
    const data = Buffer.concat([encoder.update(frame), encoder.final(), encoder.getAuthTag()]);
    const envelope = {
      protocol_version: 3,
      key_id: keyId,
      nonce: nonce.toString("base64"),
      ciphertext: data.toString("base64"),
    };
    expect(() => decodeEnvelope(envelope, key.toString("base64"), route)).toThrow(/decode/);
  },
);
