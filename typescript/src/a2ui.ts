import { z } from "zod";
import {
  actionSchema,
  feedbackSchema,
  uiSchema,
  type Action,
  type Feedback,
  type SurfaceDocument,
} from "./blocks.js";
import type { MessagingClient, SendResult } from "./messaging.js";
import { encodeContent } from "./protocol.js";
import { SurfaceError } from "./surface.js";
import { mergeSurface, checkAction } from "./model.js";
export interface InteractionState {
  snapshot: SurfaceDocument;
  deltas: SurfaceDocument[];
  revision: number;
  closed: boolean;
  gap: boolean;
  feedback: Record<string, { revision: number; feedback: Feedback }>;
  resources: string[];
}

export interface InteractionTarget {
  conversationId: string;
  targetMessageId: string;
  revision: number;
  text: string;
}
export class A2UIClient {
  constructor(private readonly messages: MessagingClient) {}
  state(conversationId: string, targetMessageId: string): InteractionState {
    const history = this.messages.list(conversationId).filter((m) => m.status !== "outgoing");
    const root = history.find((m) => m.id === targetMessageId);
    if (!root || root.content[0].kind !== "a2ui")
      throw new SurfaceError(["targetMessageId"], "Unknown A2UI root");
    const resources = root.content.flatMap((b) => (b.kind === "attachment" ? [b.id] : []));
    const state: InteractionState = {
      snapshot: mergeSurface(undefined, root.content[0].ui, resources),
      deltas: [],
      revision: 0,
      closed: false,
      gap: false,
      feedback: {},
      resources,
    };
    const events = history
      .filter((m) => m.targetMessageId === targetMessageId)
      .sort((a, b) => (a.revision ?? 0) - (b.revision ?? 0));
    for (const event of events) {
      const block = event.content[0];
      const revision = event.revision ?? 0;
      if (block.kind === "feedback" && event.sourceActionId) {
        const prior = state.feedback[event.sourceActionId];
        if (
          !events.some((m) => m.id === event.sourceActionId && m.operation === "message.action") ||
          revision < 1 ||
          (prior && (prior.revision >= revision || prior.feedback.status !== "pending"))
        )
          continue;
        state.feedback[event.sourceActionId] = { revision, feedback: block.feedback };
      }
      if (block.kind !== "update" || revision <= state.revision || state.closed) continue;
      if (block.mode === "delta" && revision !== state.revision + 1) {
        state.gap = true;
        continue;
      }
      try {
        state.snapshot = mergeSurface(
          block.mode === "delta" ? state.snapshot : undefined,
          block.ui,
          resources,
        );
      } catch (error) {
        if (!(error instanceof SurfaceError)) throw error;
        state.gap = true;
        continue;
      }
      if (block.mode === "snapshot") {
        state.deltas = [];
        state.gap = false;
      } else state.deltas.push(block.ui);
      state.revision = revision;
      state.closed = event.closed ?? false;
    }
    if (root.expiresAt && Date.parse(root.expiresAt) <= Date.now()) state.closed = true;
    return state;
  }
  update(
    input: InteractionTarget & {
      mode: "delta" | "snapshot";
      ui: SurfaceDocument;
      closed?: boolean;
    },
  ): Promise<SendResult> {
    const state = this.state(input.conversationId, input.targetMessageId);
    if (state.closed || input.revision !== state.revision + 1)
      throw new SurfaceError(["revision"], "Invalid update revision");
    mergeSurface(input.mode === "delta" ? state.snapshot : undefined, input.ui, state.resources);
    return this.send(
      input,
      "message.update",
      { mode: z.enum(["delta", "snapshot"]).parse(input.mode), ui: uiSchema.parse(input.ui) },
      { closed: input.closed ?? false },
    );
  }
  action(input: InteractionTarget & { action: Action }): Promise<SendResult> {
    const state = this.state(input.conversationId, input.targetMessageId);
    if (state.gap || state.closed || input.revision !== state.revision)
      throw new SurfaceError(["revision"], "Interaction unavailable");
    const action = actionSchema.parse(input.action);
    checkAction(state.snapshot, action);
    return this.send(input, "message.action", { action }, {});
  }
  feedback(
    input: InteractionTarget & { feedback: Feedback; sourceActionId: string },
  ): Promise<SendResult> {
    const state = this.state(input.conversationId, input.targetMessageId);
    const source = this.messages
      .list(input.conversationId)
      .find((m) => m.id === input.sourceActionId);
    if (
      state.closed ||
      source?.targetMessageId !== input.targetMessageId ||
      source?.operation !== "message.action" ||
      (state.feedback[input.sourceActionId] &&
        state.feedback[input.sourceActionId]?.feedback.status !== "pending") ||
      input.revision !== (state.feedback[input.sourceActionId]?.revision ?? 0) + 1
    )
      throw new SurfaceError(["sourceActionId"], "Invalid feedback reference or revision");
    return this.send(
      input,
      "message.feedback",
      { feedback: feedbackSchema.parse(input.feedback) },
      { sourceActionId: z.uuid().parse(input.sourceActionId) },
    );
  }
  private async send(
    input: InteractionTarget,
    operation: string,
    data: object,
    extra: { closed?: boolean; sourceActionId?: string },
  ): Promise<SendResult> {
    const targetMessageId = z.uuid().parse(input.targetMessageId);
    const revision = z
      .int()
      .min(operation === "message.action" ? 0 : 1)
      .max(2147483647)
      .parse(input.revision);
    const body = encodeContent({
      version: 1,
      type: "a2ui",
      operation,
      content: input.text,
      ...data,
    });
    return this.messages.sendBody(input.conversationId, body, {
      targetMessageId,
      revision,
      ...extra,
    });
  }
}
