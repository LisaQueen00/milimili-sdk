import { randomUUID } from "node:crypto";
import type { CredentialStore } from "./credentials.js";
import { MilimiliError } from "./errors.js";
import type { DeviceKey } from "./identity.js";
import type { SignedHttpTransport } from "./http.js";

export interface User {
  id: string;
  username: string;
  display_name: string;
  role: string;
}
export interface LoginOptions {
  username: string;
  password: string;
  deviceName?: string;
}
export interface AuthState {
  user: User;
  token: string;
}

export class AuthClient {
  constructor(
    readonly transport: SignedHttpTransport,
    private readonly store: CredentialStore,
    private readonly installationId: string,
    private readonly key: DeviceKey,
    private readonly bind?: (id: string) => void,
  ) {}
  async login(options: LoginOptions): Promise<AuthState> {
    const data = await this.transport.publicJson<User & { token: string }>("POST", "/auth/login", {
      username: options.username,
      password: options.password,
      auth_mode: "bearer",
      client_key: this.key.publicKey,
      installation_id: this.installationId,
      client_type: "native",
      ...(options.deviceName ? { device_name: options.deviceName } : {}),
    });
    this.bind?.(data.id);
    await this.store.set("token", data.token);
    this.transport.setToken(data.token);
    const { token, ...user } = data;
    return { user, token };
  }
  async restore(): Promise<User> {
    const token = await this.store.get("token");
    if (!token) throw new MilimiliError("CREDENTIALS_NOT_FOUND", "No saved session token");
    this.transport.setToken(token);
    try {
      const user = await this.currentUser();
      this.bind?.(user.id);
      return user;
    } catch (error) {
      this.transport.setToken(undefined);
      throw error;
    }
  }
  async currentUser(): Promise<User> {
    return (await this.transport.request<User>("GET", "/auth/me")).data;
  }
  async logout(): Promise<void> {
    await this.transport.request("POST", "/auth/logout");
    await this.store.delete("token");
    this.transport.setToken(undefined);
  }
}
