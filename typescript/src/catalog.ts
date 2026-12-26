import { z } from "zod";
export const identifier = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/);
export const pointer = z
  .string()
  .regex(/^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+){0,7})?$/)
  .refine((v) => v.split("/").every((k) => !(k in Object.prototype) && k !== "prototype"));
const binding = z.strictObject({ "@path": pointer });
const string = z.string(),
  text = z.union([string, binding]),
  flag = z.boolean();
const label = string.min(1).max(64);
const value = z.union([string.max(4096), flag, z.number(), z.array(string.max(256)).max(64)]);
export const values = z.record(identifier, value);
const context = z.record(identifier, z.union([binding, value]));
const event = z.strictObject({
  name: z.enum(["confirm", "submit", "cancel", "select"]),
  context: context.optional(),
});
const options = z
  .array(z.strictObject({ label: text, value: string }))
  .min(1)
  .max(64);
const common = { id: identifier, weight: z.number().positive().optional() };
const layout = {
  children: z.array(identifier),
  align: z.enum(["start", "center", "end", "stretch"]).optional(),
  justify: z
    .enum(["start", "center", "end", "spaceAround", "spaceBetween", "spaceEvenly", "stretch"])
    .optional(),
};
const input = { label: text, value: binding };
const file = { resourceId: z.union([z.uuid(), string.regex(/^file:\d+$/)]) };
const definitions = {
  Text: { text, variant: z.enum(["body", "caption"]).optional() },
  Icon: { name: z.union([identifier, z.strictObject({ svgPath: string.min(1) })]) },
  Row: layout,
  Column: layout,
  List: {
    children: layout.children,
    align: layout.align,
    direction: z.enum(["horizontal", "vertical"]).optional(),
  },
  Card: { child: identifier },
  Divider: { axis: z.enum(["horizontal", "vertical"]).optional() },
  Tabs: { tabs: z.array(z.strictObject({ title: text, child: identifier })).min(1) },
  Modal: { trigger: identifier, content: identifier },
  Button: {
    child: identifier,
    action: z.strictObject({ event }),
    variant: z.enum(["primary", "default", "borderless"]).optional(),
  },
  TextField: {
    ...input,
    value: text,
    placeholder: text.optional(),
    variant: z.enum(["shortText", "longText", "number"]).optional(),
  },
  CheckBox: { ...input, value: z.union([binding, flag]) },
  ChoicePicker: {
    options,
    value: z.union([binding, z.array(string)]),
    displayStyle: z.enum(["checkbox", "chips"]).optional(),
    filterable: flag.optional(),
    label: text.optional(),
    variant: z.enum(["mutuallyExclusive", "multipleSelection"]).optional(),
  },
  Slider: {
    value: z.union([binding, z.number()]),
    label: text.optional(),
    min: z.number().optional(),
    max: z.number(),
    steps: z.int().positive().max(256).optional(),
  },
  DateTimeInput: {
    value: text,
    min: text.optional(),
    max: text.optional(),
    label: text.optional(),
    enableDate: flag.optional(),
    enableTime: flag.optional(),
  },
  Markdown: { text: string.max(8192) },
  CodeBlock: { text: string.max(8192) },
  Math: { text: string.max(1024) },
  Table: {
    headers: z.array(label).min(1).max(12),
    rows: z.array(z.array(string.max(256)).max(12)).max(100),
  },
  Chart: {
    kind: z.enum(["bar", "line"]),
    labels: z.array(label).min(1).max(128),
    values: z.array(z.number().min(-1e12).max(1e12)).max(128),
  },
  Diagram: {
    nodes: z.array(label).min(1).max(32),
    edges: z.array(z.array(z.int().nonnegative()).length(2)).max(64),
  },
  Image: file,
  AudioPlayer: file,
  Video: file,
  FileAttachment: file,
};
export const catalog = z.union(
  Object.entries(definitions).map(([name, props]) =>
    z.strictObject({ ...common, component: z.literal(name), ...props }),
  ),
);
