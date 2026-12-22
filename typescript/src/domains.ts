import type { SignedHttpTransport } from "./http.js";
export interface Contact {
  id: string;
  username: string;
  display_name: string;
}
export interface Conversation {
  id: string;
  type: string;
  name?: string | null;
  status: string;
  created_at?: string;
  created_by?: string;
}
export class ConversationClient {
  constructor(private readonly transport: SignedHttpTransport) {}
  async contacts(): Promise<Contact[]> {
    return (await this.transport.request<Contact[]>("GET", "/conversations/contacts")).data;
  }
  async list(): Promise<Conversation[]> {
    return (await this.transport.request<Conversation[]>("GET", "/conversations")).data;
  }
  async get(id: string): Promise<Conversation> {
    return (
      await this.transport.request<Conversation>("GET", `/conversations/${encodeURIComponent(id)}`)
    ).data;
  }
  async members(id: string): Promise<Array<{ user_id: string; display_name: string }>> {
    return (
      await this.transport.request<Array<{ user_id: string; display_name: string }>>(
        "GET",
        `/conversations/${encodeURIComponent(id)}/members`,
      )
    ).data;
  }
  async createDirect(targetUserId: string): Promise<Conversation> {
    return (
      await this.transport.request<Conversation>("POST", "/conversations/direct", {
        target_user_id: targetUserId,
      })
    ).data;
  }
  async createGroup(name: string): Promise<Conversation> {
    return (await this.transport.request<Conversation>("POST", "/conversations/groups", { name }))
      .data;
  }
  async addMember(id: string, targetUserId: string): Promise<void> {
    await this.transport.request(
      "POST",
      `/conversations/groups/${encodeURIComponent(id)}/members`,
      { target_user_id: targetUserId },
    );
  }
  async removeMember(id: string, targetUserId: string): Promise<void> {
    await this.transport.request(
      "DELETE",
      `/conversations/groups/${encodeURIComponent(id)}/members/${encodeURIComponent(targetUserId)}`,
    );
  }
  async leave(id: string): Promise<void> {
    await this.transport.request("POST", `/conversations/groups/${encodeURIComponent(id)}/leave`);
  }
}
