export type ErrorCode =
  | "CONFIGURATION_INVALID"
  | "CREDENTIALS_UNAVAILABLE"
  | "CREDENTIALS_NOT_FOUND"
  | "CREDENTIALS_INVALID"
  | "INTERNAL"
  | "AUTHENTICATION_FAILED"
  | "PERMISSION_DENIED"
  | "RATE_LIMITED"
  | "HTTP_ERROR";

export class MilimiliError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;

  constructor(
    code: ErrorCode,
    message: string,
    options: { cause?: unknown; retryable?: boolean } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "MilimiliError";
    this.code = code;
    this.retryable = options.retryable ?? false;
  }
}
