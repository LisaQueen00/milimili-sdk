import { describe, expect, it } from "vitest";
import {
  MemoryCredentialStore,
  MilimiliError,
  redactSensitive,
  validateClientConfig,
} from "../src/index.js";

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
});
