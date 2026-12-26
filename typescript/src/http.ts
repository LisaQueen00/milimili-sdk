import { createHash } from "node:crypto";
import { MilimiliError } from "./errors.js";
import type { DeviceKey } from "./identity.js";

export interface HttpResponse<T> {
  status: number;
  headers: Headers;
  data: T;
}
export interface TransportOptions {
  serverUrl: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  userAgent?: string;
}

function sha256(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

export class SignedHttpTransport {
  private readonly fetchImpl: typeof fetch;
  private token: string | undefined;
  constructor(
    private readonly options: TransportOptions,
    private readonly key: DeviceKey,
  ) {
    const request = options.fetchImpl ?? fetch;
    this.fetchImpl = async (input, init) => {
      const timeout = AbortSignal.timeout(options.timeoutMs ?? 15000);
      const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
      try {
        return await request(input, { ...init, signal });
      } catch (error) {
        const code =
          signal.reason?.name === "TimeoutError"
            ? "TIMEOUT"
            : signal.aborted
              ? "CANCELLED"
              : "NETWORK_ERROR";
        throw new MilimiliError(code, "HTTP transport failed", {
          retryable: code !== "CANCELLED",
          cause: new Error(error instanceof TypeError ? "Transport error" : "Request interrupted"),
        });
      }
    };
  }
  setToken(token: string | undefined): void {
    this.token = token;
  }
  getToken(): string | undefined {
    return this.token;
  }
  get serverUrl(): string {
    return this.options.serverUrl;
  }
  async socketAuth(
    protocol: 3 | 4,
  ): Promise<{ token: string; protocol_version: number; proof: string }> {
    const challenge = await this.challenge();
    const body = new Uint8Array();
    const token = this.token;
    if (!token)
      throw new MilimiliError("CREDENTIALS_NOT_FOUND", "An authenticated token is required");
    const tokenHash = sha256(new TextEncoder().encode(token));
    const message = [
      "milimili-client-v1",
      challenge,
      tokenHash,
      "SOCKET",
      String(protocol),
      "",
      sha256(body),
    ].join("\n");
    return {
      token,
      protocol_version: protocol,
      proof: `${challenge}.${this.key.sign(new TextEncoder().encode(message))}`,
    };
  }
  async publicJson<T>(
    method: string,
    path: string,
    body: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const target = new URL(path, this.options.serverUrl);
    if (target.origin !== new URL(this.options.serverUrl).origin)
      throw new MilimiliError(
        "CONFIGURATION_INVALID",
        "Request target is outside the configured server origin",
      );
    const response = await this.fetchImpl(target, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "manual",
      ...(signal ? { signal } : {}),
    });
    if (response.status >= 300 && response.status < 400)
      throw new MilimiliError("INTERNAL", "Redirects are not permitted");
    const data = (await response.json().catch(() => undefined)) as T;
    if (!response.ok) throw this.httpError(response.status, data);
    return data;
  }
  async request<T>(
    method: string,
    path: string,
    body?: unknown,
    options: { retry?: boolean; signal?: AbortSignal; range?: string } = {},
  ): Promise<HttpResponse<T>> {
    const base = new URL(this.options.serverUrl);
    const target = new URL(path, base);
    if (target.origin !== base.origin || !target.pathname.startsWith("/"))
      throw new MilimiliError(
        "CONFIGURATION_INVALID",
        "Request target is outside the configured server origin",
      );
    const bytes =
      body === undefined ? new Uint8Array() : new TextEncoder().encode(JSON.stringify(body));
    const timeout = AbortSignal.timeout(this.options.timeoutMs ?? 15000);
    options = {
      ...options,
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    };
    const challenge = await this.challenge(options.signal);
    const proof = this.proof(
      challenge,
      method,
      target.pathname + target.search,
      options.range ?? "",
      bytes,
    );
    const headers = new Headers({ "X-Client-Proof": proof });
    if (this.token) headers.set("Authorization", `Bearer ${this.token}`);
    if (this.options.userAgent) headers.set("User-Agent", this.options.userAgent);
    if (body !== undefined) headers.set("Content-Type", "application/json");
    if (options.range) headers.set("Range", options.range);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.timeoutMs ?? 15000);
    const abort = () => controller.abort();
    options.signal?.addEventListener("abort", abort, { once: true });
    try {
      const response = await this.fetchImpl(target, {
        method,
        headers,
        ...(body === undefined ? {} : { body: Buffer.from(bytes) }),
        redirect: "manual",
        signal: controller.signal,
      });
      if (response.status >= 300 && response.status < 400)
        throw new MilimiliError(
          "INTERNAL",
          "Redirects are not permitted for authenticated requests",
        );
      const text = await response.text();
      let data: unknown = undefined;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = text;
        }
      }
      if (!response.ok) throw this.httpError(response.status, data);
      return { status: response.status, headers: response.headers, data: data as T };
    } catch (cause) {
      if (cause instanceof MilimiliError) throw cause;
      if (cause instanceof DOMException && cause.name === "AbortError")
        throw new MilimiliError("INTERNAL", "HTTP request cancelled or timed out", {
          cause,
          retryable: true,
        });
      throw new MilimiliError("INTERNAL", "Network request failed", { cause, retryable: true });
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
    }
  }
  async requestBytes(
    method: string,
    path: string,
    body: Uint8Array | undefined = undefined,
    options: { retry?: boolean; signal?: AbortSignal; range?: string } = {},
  ): Promise<HttpResponse<Buffer>> {
    const base = new URL(this.options.serverUrl);
    const target = new URL(path, base);
    if (target.origin !== base.origin)
      throw new MilimiliError(
        "CONFIGURATION_INVALID",
        "Request target is outside the configured server origin",
      );
    const bytes = body ?? new Uint8Array();
    const timeout = AbortSignal.timeout(this.options.timeoutMs ?? 15000);
    options = {
      ...options,
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    };
    const challenge = await this.challenge(options.signal);
    const proof = this.proof(
      challenge,
      method,
      target.pathname + target.search,
      options.range ?? "",
      bytes,
    );
    const headers = new Headers({ "X-Client-Proof": proof });
    if (this.token) headers.set("Authorization", `Bearer ${this.token}`);
    if (options.range) headers.set("Range", options.range);
    if (body) headers.set("Content-Type", "application/octet-stream");
    const response = await this.fetchImpl(target, {
      method,
      headers,
      ...(body ? { body: Buffer.from(body) } : {}),
      redirect: "manual",
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw this.httpError(response.status, undefined);
    }
    if (options.range && response.status !== 206) {
      await response.body?.cancel();
      throw Error("Expected partial content");
    }
    return {
      status: response.status,
      headers: response.headers,
      data: Buffer.from(await response.arrayBuffer()),
    };
  }
  private async challenge(signal?: AbortSignal): Promise<string> {
    if (!this.token)
      throw new MilimiliError("CREDENTIALS_NOT_FOUND", "An authenticated token is required");
    const base = new URL("/auth/challenge", this.options.serverUrl);
    const response = await this.fetchImpl(base, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.token}` },
      redirect: "manual",
      ...(signal ? { signal } : {}),
    });
    if (!response.ok)
      throw this.httpError(response.status, await response.json().catch(() => undefined));
    const data = (await response.json()) as { challenge?: string };
    if (!data.challenge || !/^[0-9a-f]{64}$/.test(data.challenge))
      throw new MilimiliError("INTERNAL", "Invalid challenge response");
    return data.challenge;
  }
  private proof(
    challenge: string,
    method: string,
    target: string,
    range: string,
    body: Uint8Array,
  ): string {
    const tokenHash = sha256(new TextEncoder().encode(this.token ?? ""));
    const bodyHash = sha256(body);
    const message = [
      "milimili-client-v1",
      challenge,
      tokenHash,
      method.toUpperCase(),
      target,
      range,
      bodyHash,
    ].join("\n");
    return `${challenge}.${this.key.sign(new TextEncoder().encode(message))}`;
  }
  private httpError(status: number, data: unknown): MilimiliError {
    const detail = `HTTP ${status}`;
    const code =
      status === 401
        ? "AUTHENTICATION_FAILED"
        : status === 403
          ? "PERMISSION_DENIED"
          : status === 429
            ? "RATE_LIMITED"
            : "HTTP_ERROR";
    return new MilimiliError(code, detail, { retryable: status >= 500 || status === 429 });
  }
}
