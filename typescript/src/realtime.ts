import { io, type Socket } from "socket.io-client";
import type { SignedHttpTransport } from "./http.js";
import { MilimiliError } from "./errors.js";
export type ConnectionState =
  "disconnected" | "connecting" | "connected" | "reconnecting" | "closed";
export class RealtimeConnection {
  private socket: Socket | undefined;
  private epoch = 0;
  private cancelConnect: (() => void) | undefined;
  private state: ConnectionState = "disconnected";
  private readonly listeners = new Map<string, Set<(payload: unknown) => void>>();
  constructor(private readonly transport: SignedHttpTransport) {}
  get connectionState(): ConnectionState {
    return this.state;
  }
  on(event: string, listener: (payload: unknown) => void): void {
    const set = this.listeners.get(event) ?? new Set<(payload: unknown) => void>();
    set.add(listener);
    this.listeners.set(event, set);
    this.socket?.on(event, listener);
  }
  off(event: string, listener: (payload: unknown) => void): void {
    this.listeners.get(event)?.delete(listener);
    this.socket?.off(event, listener);
  }
  async connect(protocol: 3 | 4): Promise<void> {
    if (this.state === "closed") throw new MilimiliError("INTERNAL", "Closed client");
    if (this.socket?.connected) return;
    this.disconnect();
    this.state = "connecting";
    const epoch = this.epoch;
    const auth = await this.transport.socketAuth(protocol);
    if (epoch !== this.epoch) throw new MilimiliError("CANCELLED", "Connection cancelled");
    this.socket = io(this.transport.serverUrl, {
      transports: ["websocket"],
      auth,
      reconnection: true,
      autoConnect: false,
    });
    for (const [event, listeners] of this.listeners)
      for (const listener of listeners) this.socket.on(event, listener);
    this.socket.on("connect", () => {
      this.state = "connected";
    });
    this.socket.on("disconnect", () => {
      if (this.state !== "closed") this.state = "reconnecting";
    });
    this.socket.on("connect_error", () => {
      this.state = "disconnected";
    });
    const socket = this.socket;
    socket.once("connect", () => {
      socket.auth = (done: (data: object) => void) => {
        void this.transport.socketAuth(protocol).then(
          (data) => {
            if (this.socket === socket) done(data);
          },
          () => {
            if (this.socket !== socket) return;
            socket.disconnect();
            this.state = "disconnected";
          },
        );
      };
    });
    try {
      await new Promise<void>((resolve, reject) => {
        this.cancelConnect = () => reject(new MilimiliError("CANCELLED", "Connection cancelled"));
        this.socket?.once("connect", () => resolve());
        this.socket?.once("connect_error", (error) =>
          reject(
            new MilimiliError("NETWORK_ERROR", "Socket connection failed", {
              cause: error,
              retryable: true,
            }),
          ),
        );
        this.socket?.connect();
      });
    } catch (error) {
      if (this.socket === socket) this.disconnect();
      throw error;
    } finally {
      if (this.socket === socket) this.cancelConnect = undefined;
    }
  }
  emit<T>(event: string, payload: unknown): Promise<T> {
    if (!this.socket?.connected)
      throw new MilimiliError("INTERNAL", "Socket is not connected", { retryable: true });
    return this.socket
      .timeout(15000)
      .emitWithAck(event, payload)
      .catch((cause: unknown) => {
        throw new MilimiliError("INTERNAL", "Socket acknowledgement failed", {
          cause,
          retryable: true,
        });
      });
  }
  disconnect(): void {
    this.epoch++;
    this.cancelConnect?.();
    this.cancelConnect = undefined;
    this.socket?.removeAllListeners();
    this.socket?.disconnect();
    this.socket = undefined;
    if (this.state !== "closed") this.state = "disconnected";
  }
  async close(): Promise<void> {
    this.disconnect();
    this.listeners.clear();
    this.state = "closed";
  }
}
