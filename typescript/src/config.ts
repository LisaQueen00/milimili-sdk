import { z } from "zod";
import { MilimiliError } from "./errors.js";

const configSchema = z.object({
  serverUrl: z
    .string()
    .url()
    .refine((value) => new URL(value).pathname === "/", "must be an origin URL"),
  installationId: z.string().uuid(),
  userAgent: z.string().min(1).max(256).optional(),
});

export type ClientConfig = z.infer<typeof configSchema>;

export function validateClientConfig(input: unknown): ClientConfig {
  const result = configSchema.safeParse(input);
  if (!result.success) {
    throw new MilimiliError(
      "CONFIGURATION_INVALID",
      "Invalid server or installation configuration",
    );
  }
  return result.data;
}
