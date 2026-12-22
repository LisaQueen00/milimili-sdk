import { describe, expect, it } from "vitest";
import {
  DeviceKey,
  MemoryCredentialStore,
  MilimiliError,
  redactSensitive,
  validateClientConfig,
} from "../src/index.js";
import { createHash } from "node:crypto";

describe("foundation", () => {
  it("validates client configuration", () => {
    expect(
      validateClientConfig({
        serverUrl: "https://example.test/",
        installationId: "00000000-0000-4000-8000-000000000000",
      }).serverUrl,
    ).toBe("https://example.test/");
    expect(() =>
      validateClientConfig({ serverUrl: "https://example.test/api", installationId: "bad" }),
    ).toThrow(MilimiliError);
  });

  it("preserves error causes", () => {
    const cause = new Error("underlying failure");
    const error = new MilimiliError("INTERNAL", "wrapped", { cause });
    expect(error.cause).toBe(cause);
    expect(error.code).toBe("INTERNAL");
  });

  it("keeps credentials in memory and clears them on close", async () => {
    const store = new MemoryCredentialStore();
    await store.set("token", "value");
    expect(await store.get("token")).toBe("value");
    await store.set("other", "separate");
    await store.delete("token");
    expect(await store.get("token")).toBeUndefined();
    expect(await store.get("other")).toBe("separate");
    await store.close();
    await expect(store.get("token")).rejects.toThrow("closed");
  });

  it("redacts sensitive nested values", () => {
    expect(redactSensitive({ token: "secret", nested: { password: "pw", ok: true } })).toEqual({
      token: "[REDACTED]",
      nested: { password: "[REDACTED]", ok: true },
    });
  });

  it("redacts arrays and credential fields", () => {
    expect(redactSensitive([{ proof: "signature" }, { chatKey: "key", safe: "value" }])).toEqual([
      { proof: "[REDACTED]" },
      { chatKey: "[REDACTED]", safe: "value" },
    ]);
  });

  it("matches the published client proof vector", () => {
    const seed = Buffer.from(Uint8Array.from({ length: 32 }, (_, i) => i));
    const pkcs8 = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]);
    const key = DeviceKey.fromPkcs8(pkcs8.toString("base64"));
    const tokenHash = createHash("sha256").update("test-token").digest("hex");
    const bodyHash = createHash("sha256").update(Buffer.alloc(0)).digest("hex");
    const message = [
      "milimili-client-v1",
      "ab".repeat(32),
      tokenHash,
      "GET",
      "/auth/me",
      "",
      bodyHash,
    ].join("\n");
    expect(key.publicKey).toBe("03a107bff3ce10be1d70dd18e74bc09967e4d6309ba50d5f1ddc8664125531b8");
    expect(`${"ab".repeat(32)}.${key.sign(new TextEncoder().encode(message))}`).toBe(
      "abababababababababababababababababababababababababababababababab.5c653b7c6f072212ca2683ab9ea3f428b841e0a31e2f94ecb794506ebb6de33a53de81bc8674cc8c96f67f4aaccbdc4c108d33b56a28ccdf2a914e4f63fa1b02",
    );
  });
});
