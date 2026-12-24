import { randomUUID } from "node:crypto";
import { assertText, DafeiyuError, type OwnerBinding, type OwnerChannel, type OwnerChatBridge,
  type OwnerInboundRequest, type OwnerInboundResult } from "../../index.js";

export class InMemoryOwnerChatBridgeReferenceFake implements OwnerChatBridge {
  private binding: OwnerBinding | null = null;
  private readonly replies = new Map<string, Promise<OwnerInboundResult>>();
  constructor(private readonly reply: (req: OwnerInboundRequest) => string | Promise<string> = req => "已收到：" + req.text) {}
  async bindOwnerChannel(channel: OwnerChannel) {
    assertText(channel.account_id, "account_id");
    assertText(channel.owner_id, "owner_id");
    if (this.binding?.account_id !== channel.account_id || this.binding?.owner_id !== channel.owner_id) {
      this.binding = { ...channel, session_id: randomUUID(), binding_version: (this.binding?.binding_version ?? 0) + 1 };
      this.replies.clear();
    }
    return { ok: true as const, session_id: this.binding.session_id, binding_version: this.binding.binding_version };
  }
  getBinding() { return this.binding && { ...this.binding }; }
  async sendOwnerMessage(req: OwnerInboundRequest): Promise<OwnerInboundResult> {
    const b = this.binding;
    if (!b || b.account_id !== req.account_id || b.owner_id !== req.sender_id)
      throw new DafeiyuError("FORBIDDEN_BINDING", "Sender does not match owner binding", false);
    for (const key of ["request_id", "message_id", "text"] as const) assertText(req[key], key);
    const cached = this.replies.get(req.request_id);
    if (cached) return cached;
    const pending = Promise.resolve().then(async () => ({
      ok: true as const, session_id: b.session_id, request_id: req.request_id, reply: await this.reply(req),
    }));
    this.replies.set(req.request_id, pending);
    try { return await pending; }
    catch (err) {
      if (this.replies.get(req.request_id) === pending) this.replies.delete(req.request_id);
      throw err;
    }
  }
}
