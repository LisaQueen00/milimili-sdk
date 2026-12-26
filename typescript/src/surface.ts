import { z } from "zod";
import type { SurfaceDocument } from "./blocks.js";
import { MilimiliError } from "./errors.js";

type Instruction = SurfaceDocument["messages"][number];
type Component = Extract<
  Instruction,
  { updateComponents: unknown }
>["updateComponents"]["components"][number];
const media = new Set(["Image", "AudioPlayer", "Video", "FileAttachment"]);
export class SurfaceError extends MilimiliError {
  constructor(
    readonly path: readonly (string | number)[],
    reason: string,
  ) {
    super("INVALID_CONTENT", reason);
  }
}
export function validateSurface(
  ui: SurfaceDocument,
  resources: readonly string[],
  delta = false,
): void {
  const surfaces = new Map<string, Map<string, Component>>();
  let total = 0,
    charts = 0;
  for (const [i, instruction] of ui.messages.entries()) {
    const path = ["messages", i];
    if ("createSurface" in instruction) {
      const id = instruction.createSurface.surfaceId;
      if (surfaces.has(id) || surfaces.size >= 4)
        throw new SurfaceError(path, "Duplicate or excessive surfaces");
      surfaces.set(id, new Map());
      continue;
    }
    const op =
      "updateComponents" in instruction
        ? instruction.updateComponents
        : "updateDataModel" in instruction
          ? instruction.updateDataModel
          : instruction.deleteSurface;
    const nodes = surfaces.get(op.surfaceId);
    if (!nodes && !delta) throw new SurfaceError(path, "Unknown surface");
    if ("deleteSurface" in instruction) {
      surfaces.delete(op.surfaceId);
      continue;
    }
    if (!("updateComponents" in instruction)) continue;
    for (const [index, node] of instruction.updateComponents.components.entries()) {
      const field = [...path, "updateComponents", "components", index];
      if (++total > 128 || nodes?.has(node.id))
        throw new SurfaceError(field, "Too many or duplicate components");
      if (["Chart", "Diagram"].includes(node.component) && ++charts > 4)
        throw new SurfaceError(field, "Too many charts");
      if (media.has(node.component)) {
        if (
          typeof node.resourceId !== "string" ||
          !resources.includes(node.resourceId) ||
          Object.keys(node).length !== 3
        )
          throw new SurfaceError([...field, "resourceId"], "Invalid resource binding");
      }
      nodes?.set(node.id, node);
    }
  }
  for (const [surface, nodes] of surfaces) {
    const seen = new Set<string>();
    function visit(id: string, depth: number, modal: boolean): void {
      const node = nodes.get(id);
      const path = [surface, id];
      if (!node || seen.has(id) || depth > 12)
        throw new SurfaceError(path, "Invalid component tree");
      seen.add(id);
      let children: string[] = [];
      switch (node.component) {
        case "Row":
        case "List":
        case "Column":
          children = z.array(z.string()).parse(node.children);
          break;
        case "Card":
        case "Button":
          children = [z.string().parse(node.child)];
          break;
        case "Tabs":
          children = z
            .array(z.object({ child: z.string() }))
            .parse(node.tabs)
            .map((t) => t.child);
          break;
        case "Modal":
          if (modal || nodes.get(String(node.trigger))?.component !== "Text")
            throw new SurfaceError(path, "Invalid modal");
          children = [z.string().parse(node.trigger), z.string().parse(node.content)];
          break;
      }
      for (const child of children) visit(child, depth + 1, modal || node.component === "Modal");
    }
    visit("root", 1, false);
    if (seen.size !== nodes.size) throw new SurfaceError([surface], "Unreachable components");
  }
  if (!delta && !surfaces.size) throw new SurfaceError(["messages"], "Missing surface");
}
