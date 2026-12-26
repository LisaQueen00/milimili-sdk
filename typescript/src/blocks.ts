import { z } from "zod";
import { catalog, identifier, pointer, values } from "./catalog.js";
import { attachmentSchema, encodeContent, type Content } from "./protocol.js";
import type { LocalMessage } from "./storage.js";
import type { ResourceDescriptor } from "./resources.js";
const id = z.string().min(1);
const component = z
  .object({
    id,
    component: z.enum([
      "Image",
      "Video",
      "AudioPlayer",
      "FileAttachment",
      "Text",
      "Icon",
      "Row",
      "Column",
      "List",
      "Card",
      "Tabs",
      "Modal",
      "Divider",
      "Button",
      "TextField",
      "CheckBox",
      "ChoicePicker",
      "Slider",
      "DateTimeInput",
      "Markdown",
      "CodeBlock",
      "Math",
      "Table",
      "Chart",
      "Diagram",
    ]),
  })
  .catchall(z.json())
  .refine((node) => catalog.safeParse(node).success, "Invalid component properties");
const version = z.literal("1.0");
const surfaceId = identifier;
export const uiSchema = z.strictObject({
  version,
  messages: z
    .array(
      z.union([
        z.strictObject({
          version,
          createSurface: z.strictObject({
            surfaceId,
            catalogId: z.literal("urn:milimili:catalog:1"),
          }),
        }),
        z.strictObject({
          version,
          updateDataModel: z.strictObject({
            surfaceId,
            path: pointer,
            value: z.json(),
          }),
        }),
        z.strictObject({
          version,
          updateComponents: z.strictObject({
            surfaceId,
            components: z.array(component).min(1).max(128),
          }),
        }),
        z.strictObject({ version, deleteSurface: z.strictObject({ surfaceId }) }),
      ]),
    )
    .min(1)
    .max(64),
});
export type SurfaceDocument = z.infer<typeof uiSchema>;
export const surfaceSchema = z.toJSONSchema(uiSchema);
export const componentSchema = z.toJSONSchema(catalog);
export const actionSchema = z
  .strictObject({
    surface: identifier,
    component: identifier,
    name: z.enum(["submit", "confirm", "select", "cancel"]),
    values,
  })
  .refine(
    (a) =>
      Buffer.byteLength(JSON.stringify(a)) <= 8192 &&
      (a.name !== "submit" ||
        Object.values(a.values).every((v) =>
          typeof v === "string" ? !!v.trim() : !Array.isArray(v) || v.length > 0,
        )),
  );
export const feedbackSchema = z.strictObject({
  status: z.enum(["pending", "accepted", "rejected"]),
  text: z.string().trim().min(1).max(512),
});
export type Action = z.infer<typeof actionSchema>;
export type Feedback = z.infer<typeof feedbackSchema>;
export type TextBlock = { kind: "text"; text: string };
export type RichTextBlock = { kind: "rich_text"; text: string };
export type A2UIBlock = { kind: "a2ui"; text: string; ui: SurfaceDocument };
export type AttachmentBlock = { kind: "attachment" } & Pick<
  ResourceDescriptor,
  "id" | "mime" | "size" | "name" | "sha256"
>;
export type MessageContent =
  | readonly [TextBlock, ...AttachmentBlock[]]
  | readonly [RichTextBlock]
  | readonly [A2UIBlock, ...AttachmentBlock[]];
export type FileInput = { kind: "attachment"; path: string; name: string; mime: string };
export type SendContent =
  | readonly [TextBlock, ...FileInput[]]
  | readonly [RichTextBlock]
  | readonly [A2UIBlock, ...FileInput[]];
export type Interaction =
  | { kind: "action"; action: Action; text: string }
  | { kind: "feedback"; feedback: Feedback; text: string }
  | { kind: "update"; mode: "delta" | "snapshot"; ui: SurfaceDocument; text: string };
export type Message = Omit<LocalMessage, "content" | "envelope"> & {
  content: MessageContent | readonly [Interaction];
  operation: string;
};
const text = z.string().min(1).max(4096);
const file = z.strictObject({ kind: z.literal("attachment"), path: id, name: id, mime: id });
export const inputSchema = z.union([
  z.tuple([z.strictObject({ kind: z.literal("text"), text })], file),
  z.tuple([z.strictObject({ kind: z.literal("rich_text"), text })]),
  z.tuple([z.strictObject({ kind: z.literal("a2ui"), text, ui: uiSchema })], file),
]);
export function descriptors(content: Content): ResourceDescriptor[] {
  return z.array(attachmentSchema).parse(content.attachments ?? []);
}
export function publicMessage(local: LocalMessage): Message {
  const { content: raw, envelope, ...fields } = local;
  const c = encodeContent(raw);
  const base = { ...fields, operation: c.operation };
  const text = c.content;
  const files = descriptors(c).map(({ id, name, mime, size, sha256 }): AttachmentBlock => ({
    kind: "attachment",
    id,
    name,
    mime,
    size,
    sha256,
  }));
  if (c.operation === "message.action")
    return { ...base, content: [{ kind: "action", text, action: actionSchema.parse(c.action) }] };
  if (c.operation === "message.feedback")
    return {
      ...base,
      content: [{ kind: "feedback", text, feedback: feedbackSchema.parse(c.feedback) }],
    };
  if (c.operation === "message.update")
    return {
      ...base,
      content: [
        {
          kind: "update",
          text,
          mode: z.enum(["delta", "snapshot"]).parse(c.mode),
          ui: uiSchema.parse(c.ui),
        },
      ],
    };
  if (c.operation !== "message.create") throw Error("Unsupported operation");
  if (c.type === "rich_text") return { ...base, content: [{ kind: "rich_text", text }] };
  if (c.type === "text") return { ...base, content: [{ kind: "text", text }, ...files] };
  return { ...base, content: [{ kind: "a2ui", text, ui: uiSchema.parse(c.ui) }, ...files] };
}
