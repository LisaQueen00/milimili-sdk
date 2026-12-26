import { io, type Socket } from "socket.io-client";
import type { SignedHttpTransport } from "./http.js";
import { MilimiliError } from "./errors.js";
export type ConnectionState =
  "disconnected" | "connecting" | "connected" | "reconnecting" | "closed";
export class RealtimeConnection {
  private socket: Socket | undefined;
  private state: ConnectionState = "disconnected";
  constructor(private readonly transport: SignedHttpTransport) {}
  get connectionState(): ConnectionState {
    return this.state;
  }
  on(event: string, listener: (payload: unknown) => void): void {
    this.socket?.on(event, listener);
  }
  async connect(protocol: 3 | 4): Promise<void> {
    if (this.socket?.connected) return;
    this.state = "connecting";
    const auth = await this.transport.socketAuth(protocol);
    this.socket = io(this.transport.serverUrl, {
      transports: ["websocket"],
      auth,
      reconnection: true,
      autoConnect: false,
    });
    this.socket.on("connect", () => {
      this.state = "connected";
    });
    this.socket.on("disconnect", () => {
      if (this.state !== "closed") this.state = "reconnecting";
    });
    this.socket.on("connect_error", () => {
      this.state = "disconnected";
    });
    await new Promise<void>((resolve, reject) => {
      this.socket?.once("connect", () => resolve());
      this.socket?.once("connect_error", (error) =>
        reject(
          new MilimiliError("AUTHENTICATION_FAILED", "Socket connection failed", { cause: error }),
        ),
      );
      this.socket?.connect();
    });
  }
  emit<T>(event: string, payload: unknown): Promise<T> {
    if (!this.socket?.connected)
      throw new MilimiliError("INTERNAL", "Socket is not connected", { retryable: true });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new MilimiliError("INTERNAL", "Socket event timed out", { retryable: true })),
        15000,
      );
      this.socket?.emit(event, payload, (response: T) => {
        clearTimeout(timer);
        resolve(response);
      });
    });
  }
  async close(): Promise<void> {
    this.state = "closed";
    this.socket?.removeAllListeners();
    this.socket?.disconnect();
    this.socket = undefined;
  }
}
