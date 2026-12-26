import { uiSchema, type SurfaceDocument, type Action } from "./blocks.js";
import { SurfaceError, validateSurface } from "./surface.js";
import { pointer } from "./catalog.js";
import { z } from "zod";
type Op = SurfaceDocument["messages"][number];
type Node = Extract<Op, { updateComponents: unknown }>["updateComponents"]["components"][number];
type Model = { nodes: Map<string, Node>; data: unknown };
function invalid(path: string): never {
  throw new SurfaceError([path], "Invalid surface model or binding");
}
function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function inspect(v: unknown, d = 0): void {
  if (d > 20) invalid("depth");
  if (v && typeof v === "object")
    for (const [key, item] of Object.entries(v)) {
      if (
        key === "prototype" ||
        key in Object.prototype ||
        (key.startsWith("@") && key !== "@path")
      )
        invalid("key");
      if (key === "@path" && !pointer.safeParse(item).success) invalid("path");
      inspect(item, d + 1);
    }
}
function write(model: Model, path: string, value: unknown) {
  if (path === "/") {
    model.data = value;
    return;
  }
  let current = model.data;
  const parts = path.slice(1).split("/");
  for (const [i, key] of parts.entries()) {
    if (!record(current)) invalid(path);
    if (i === parts.length - 1) current[key] = value;
    else current = current[key] ??= {};
  }
}
function bindings(node: Node, data: unknown) {
  function check(v: unknown, field: string) {
    if (record(v) && typeof v["@path"] === "string") {
      const path = v["@path"];
      let result = data;
      for (const key of path.slice(1).split("/").filter(Boolean)) {
        if (!record(result) || !Object.hasOwn(result, key)) invalid(path);
        result = result[key];
      }
      const kind = field === "disabled" ? "CheckBox" : node.component;
      if (kind === "Button" && field !== "disabled") return;
      if (field === "value" && kind === "Slider") {
        if (
          typeof result !== "number" ||
          result < Number(node.min ?? 0) ||
          result > Number(node.max)
        )
          invalid(path);
      } else if (field === "value" && kind === "ChoicePicker") {
        if (
          !Array.isArray(result) ||
          result.some(
            (v) =>
              !Array.isArray(node.options) || !node.options.some((o) => record(o) && o.value === v),
          ) ||
          (node.variant === "mutuallyExclusive" && result.length > 1)
        )
          invalid(path);
      } else if (
        typeof result !==
        ((field === "value" && kind === "CheckBox") || field === "disabled" ? "boolean" : "string")
      )
        invalid(path);
    } else if (v && typeof v === "object")
      for (const [key, item] of Object.entries(v)) check(item, key);
  }
  check(node, "");
  if (node.component === "Slider" && Number(node.max) <= Number(node.min ?? 0)) invalid(node.id);
  if (node.component === "DateTimeInput" && !node.enableDate && !node.enableTime) invalid(node.id);
  if (
    Array.isArray(node.rows) &&
    node.rows.some(
      (row) =>
        !Array.isArray(row) || !Array.isArray(node.headers) || row.length !== node.headers.length,
    )
  )
    invalid(node.id);
  if (
    Array.isArray(node.labels) &&
    (!Array.isArray(node.values) || node.values.length !== node.labels.length)
  )
    invalid(node.id);
  if (
    Array.isArray(node.edges) &&
    node.edges.flat().some((i) => !Array.isArray(node.nodes) || Number(i) >= node.nodes.length)
  )
    invalid(node.id);
}
export function mergeSurface(
  base: SurfaceDocument | undefined,
  input: unknown,
  resources: readonly string[],
): SurfaceDocument {
  inspect(input);
  const parsed = uiSchema.safeParse(input);
  if (!parsed.success)
    throw new SurfaceError(
      parsed.error.issues[0]?.path.map(String) ?? [],
      "Invalid surface instruction",
    );
  const models = new Map<string, Model>();
  for (const op of [...(base ? structuredClone(base.messages) : []), ...parsed.data.messages]) {
    if ("createSurface" in op) {
      const id = op.createSurface.surfaceId;
      if (models.has(id) || models.size >= 4) invalid(id);
      models.set(id, { nodes: new Map(), data: {} });
    } else if ("deleteSurface" in op) {
      if (!models.delete(op.deleteSurface.surfaceId)) invalid("deleteSurface");
    } else if ("updateDataModel" in op) {
      const { surfaceId, path, value } = op.updateDataModel;
      write(models.get(surfaceId) ?? invalid(surfaceId), path, value);
    } else {
      const { surfaceId, components } = op.updateComponents;
      const model = models.get(surfaceId) ?? invalid(surfaceId);
      const seen = new Set<string>();
      for (const node of components) {
        if (seen.has(node.id)) invalid(node.id);
        seen.add(node.id);
        model.nodes.set(node.id, node);
      }
    }
  }
  const messages: Op[] = [];
  const version = "1.0";
  for (const [surfaceId, { nodes, data }] of models) {
    const components = [...nodes.values()];
    for (const node of components) bindings(node, data);
    messages.push(
      { version, createSurface: { surfaceId, catalogId: "urn:milimili:catalog:1" } },
      { version, updateDataModel: { surfaceId, path: "/", value: z.json().parse(data) } },
      { version, updateComponents: { surfaceId, components } },
    );
  }
  const doc = { version: "1.0" as const, messages };
  if (Buffer.byteLength(JSON.stringify(doc)) > 30720) invalid("size");
  validateSurface(doc, resources);
  return doc;
}
export function checkAction(doc: SurfaceDocument, action: Action): void {
  for (const op of doc.messages)
    if ("updateComponents" in op && op.updateComponents.surfaceId === action.surface) {
      const node = op.updateComponents.components.find((c) => c.id === action.component);
      if (
        node?.component === "Button" &&
        record(node.action) &&
        record(node.action.event) &&
        node.action.event.name === action.name
      )
        return;
    }
  invalid("action");
}
