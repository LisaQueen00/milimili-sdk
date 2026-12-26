import { afterEach, expect, it, vi } from "vitest";
import { MacOSKeychainCredentialStore, MilimiliClient } from "../src/index.js";
const mock = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), remove: vi.fn() }));
vi.mock("@napi-rs/keyring", () => ({
  AsyncEntry: class {
    getSecret = mock.get;
    setSecret = mock.set;
    deleteCredential = mock.remove;
  },
}));
function store() {
  vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
  return new MacOSKeychainCredentialStore("service", "account");
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});
it("preserves byte sequences, rejects invalid UTF-8, and drains before close", async () => {
  const s = store();
  const text = "\uFEFF-----BEGIN TEST-----\r\n雪\0\n\t ";
  let bytes: number[] = [];
  mock.set.mockImplementation(async (b) => {
    bytes = Array.from(b);
  });
  mock.get.mockImplementation(async () => bytes.slice());
  await s.set("k", text);
  expect(await s.get("k")).toEqual(text);
  bytes = [255];
  await expect(s.get("k")).rejects.toMatchObject({ code: "CREDENTIALS_INVALID" });
  mock.get.mockResolvedValue(null);
  expect(await s.get("k")).toBeUndefined();
  mock.remove.mockResolvedValue(false);
  const deleting = s.delete("k");
  await s.close();
  await deleting;
  await expect(s.get("k")).rejects.toMatchObject({ code: "CREDENTIALS_UNAVAILABLE" });
});
it.each([
  ["NoStorageAccess", "CREDENTIALS_ACCESS_DENIED"],
  ["PlatformFailure", "CREDENTIALS_UNAVAILABLE"],
  ["Cancelled", "CANCELLED"],
  ["BadEncoding", "CREDENTIALS_INVALID"],
  ["ETIMEDOUT", "TIMEOUT"],
])("does not replace identity on %s", async (code, expected) => {
  const credentials = store();
  mock.get.mockRejectedValue(Object.assign(new Error("secret marker"), { code }));
  const promise = MilimiliClient.create({
    server: "http://localhost",
    credentials,
    store: "memory",
  });
  await expect(promise).rejects.toMatchObject({ code: expected });
  await expect(promise).rejects.not.toThrow("secret marker");
  expect(mock.set).not.toHaveBeenCalled();
});
it("does not replay a write after cancellation", async () => {
  const s = store();
  mock.set.mockRejectedValue(Object.assign(new Error("redact"), { code: "Cancelled" }));
  await expect(s.set("key", "value")).rejects.toMatchObject({ code: "CANCELLED" });
  expect(mock.set).toHaveBeenCalledTimes(1);
});
