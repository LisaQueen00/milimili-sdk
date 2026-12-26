import type { SignedHttpTransport } from "./http.js";
import { MilimiliError } from "./errors.js";
export interface ServerCapabilities {
  userId: string;
  keyId: string;
  socketProtocol: 3 | 4;
  resourceLimits?: Record<string, number>;
  key: string;
}
export async function loadCapabilities(
  transport: SignedHttpTransport,
): Promise<ServerCapabilities> {
  const data = (await transport.request<Record<string, unknown>>("POST", "/auth/chat-key")).data;
  if (
    typeof data.user_id !== "string" ||
    typeof data.key_id !== "string" ||
    (data.socket_protocol !== 3 && data.socket_protocol !== 4) ||
    typeof data.key !== "string"
  )
    throw new MilimiliError("INTERNAL", "Invalid chat-key response");
  return {
    userId: data.user_id,
    keyId: data.key_id,
    socketProtocol: data.socket_protocol,
    key: data.key,
    ...(data.resource_limits
      ? { resourceLimits: data.resource_limits as Record<string, number> }
      : {}),
  };
}
