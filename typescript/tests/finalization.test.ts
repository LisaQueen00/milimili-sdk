import { expect, it, vi } from "vitest";
import { MilimiliClient, SurfaceError, mergeSurface, redactSensitive } from "../src/index.js";
const version = "1.0",
  surfaceId = "status";
const create = { version, createSurface: { surfaceId, catalogId: "urn:milimili:catalog:1" } };
const components = (...nodes: unknown[]) => ({
  version,
  updateComponents: { surfaceId, components: nodes },
});
const data = (path: string, value: unknown) => ({
  version,
  updateDataModel: { surfaceId, path, value },
});
const doc = (...messages: unknown[]) => ({ version, messages });
const text = { component: "Text", id: "root", text: { "@path": "/progress" } };
it("merges the reference progress instruction without mutating history", () => {
  const initial = mergeSurface(
    undefined,
    doc(create, data("/", { progress: "waiting", keep: 1 }), components(text)),
    [],
  );
  const result = mergeSurface(initial, doc(data("/progress", "done")), []);
  expect(result.messages[1]).toEqual(data("/", { progress: "done", keep: 1 }));
  expect(initial.messages[1]).toEqual(data("/", { progress: "waiting", keep: 1 }));
  expect(() =>
    mergeSurface(initial, doc(components({ id: "root", component: "Card", child: "missing" })), []),
  ).toThrow(SurfaceError);
});
it.each([
  text,
  { id: "root", component: "Column", children: ["root"] },
  { id: "root", component: "Image", resourceId: "f4747799-8f04-47bf-930a-a5907a382622" },
  { id: "root", component: "Table", headers: ["a"], rows: [["b", "c"]] },
  { id: "root", component: "Chart", kind: "bar", labels: ["x"], values: [] },
  { id: "root", component: "Diagram", nodes: ["a"], edges: [[0, 1]] },
  { id: "root", component: "Text", text: "hello", script: "unsafe" },
])("rejects invalid $component", (node) => {
  expect(() => mergeSurface(undefined, doc(create, components(node)), [])).toThrow(SurfaceError);
});
it("rejects prototype paths before merging", () => {
  expect(() =>
    mergeSurface(undefined, doc(create, data("/constructor/x", 1), components(text)), []),
  ).toThrow(SurfaceError);
});
it("shares concurrent start and invalidates delayed credentials on close", async () => {
  const client = await MilimiliClient.create({
    server: "http://localhost",
    store: "memory",
    credentials: "memory",
  });
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const login = vi.fn(async () => {
    entered.resolve();
    await release.promise;
    return { username: "u", password: "p" };
  });
  const first = client.start(login),
    second = client.start(login);
  expect(first).toBe(second);
  await entered.promise;
  const closing = client.close();
  release.resolve();
  await expect(first).rejects.toMatchObject({ code: "CANCELLED" });
  await closing;
  expect(login).toHaveBeenCalledTimes(1);
});
it("redacts nested protocol fields", () => {
  expect(
    JSON.stringify(
      redactSensitive({
        Authorization: "testsecret",
        items: [{ key: "testsecret", client_proof: "testsecret", content: "testsecret" }],
      }),
    ),
  ).not.toContain("testsecret");
});
it("matches desktop variants and input properties", () => {
  const root = {
    id: "root",
    component: "TextField",
    label: "Note",
    value: "",
    placeholder: "Enter text",
  };
  expect(() => mergeSurface(undefined, doc(create, components(root)), [])).not.toThrow();
  for (const node of [
    { ...root, variant: "obscured" },
    { ...text, text: "test", variant: "h1" },
    { ...text, text: "test", variant: "short" },
  ]) {
    expect(() => mergeSurface(undefined, doc(create, components(node)), [])).toThrow(SurfaceError);
  }
});
