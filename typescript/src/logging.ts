import pino, { type Logger } from "pino";

const sensitive =
  /(password|token|proof|key|secret|authorization|cookie|credential|content|body|values|cause|stack|ciphertext|envelope|message|path|session)/i;

export function redactSensitive(value: unknown): unknown {
  if (value instanceof Error) return { name: "Error" };
  if (Array.isArray(value)) return value.map(redactSensitive);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        sensitive.test(key) ? "[REDACTED]" : redactSensitive(item),
      ]),
    );
  }
  return value;
}

export function createLogger(options: { level?: string } = {}): Logger {
  return pino({
    level: options.level ?? "info",
    formatters: {
      log: (fields) => ({
        ...Object.fromEntries(
          Object.entries(fields).map(([key, value]) => [
            key,
            sensitive.test(key) ? "[REDACTED]" : redactSensitive(value),
          ]),
        ),
      }),
    },
    serializers: { err: redactSensitive },
  });
}
