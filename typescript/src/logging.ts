import pino, { type Logger } from "pino";

const SENSITIVE_KEYS = new Set(["password", "token", "proof", "privateKey", "chatKey", "secret"]);

export function redactSensitive(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSensitive);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        SENSITIVE_KEYS.has(key) ? "[REDACTED]" : redactSensitive(item),
      ]),
    );
  }
  return value;
}

export function createLogger(options: { level?: string } = {}): Logger {
  return pino({ level: options.level ?? "info", serializers: { err: pino.stdSerializers.err } });
}
