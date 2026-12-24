import { nowUtcIso, type Clock, type OwnerBinding, type OwnerInboundResult, type StateDb } from "@dafeiyu/contracts";

export class OwnerChannelStore {
  constructor(private readonly db: StateDb, private readonly clock: Clock) {}

  // A bridge using the shared tables already persisted this binding. A bridge
  // with separate storage supplies the same version and session through getBinding().
  sync(binding: OwnerBinding) {
    this.db.runInTransaction(tx => {
      const current = tx.prepare("SELECT * FROM notify_clawbot_bindings WHERE active=1").get();
      if (current?.binding_version === binding.binding_version && current.account_id === binding.account_id
        && current.owner_id === binding.owner_id) {
        if (current.session_id !== binding.session_id) {
          tx.prepare("UPDATE notify_clawbot_bindings SET session_id=? WHERE active=1").run(binding.session_id);
          tx.prepare("DELETE FROM notify_clawbot_inbound_cache WHERE session_id=?").run(current.session_id);
        }
        return;
      }
      tx.prepare("UPDATE notify_clawbot_bindings SET active=0 WHERE active=1").run();
      tx.prepare(`INSERT INTO notify_clawbot_bindings(account_id,owner_id,session_id,binding_version,active,created_at)
        VALUES(?,?,?,?,1,?)`).run(binding.account_id, binding.owner_id, binding.session_id, binding.binding_version, nowUtcIso(this.clock));
    });
  }

  reply(binding: OwnerBinding, request_id: string): OwnerInboundResult | undefined {
    return this.db.runInTransaction(tx => {
      const cached = tx.prepare(`SELECT session_id,reply_text FROM notify_clawbot_inbound_cache
        WHERE request_id=? AND account_id=? AND sender_id=? AND session_id=?`)
        .get(request_id,binding.account_id,binding.owner_id,binding.session_id);
      if (cached) return { ok: true, session_id: String(cached.session_id), request_id, reply: String(cached.reply_text) };
    });
  }

  save(binding: OwnerBinding, result: OwnerInboundResult) {
    this.db.runInTransaction(tx => {
      tx.prepare(`INSERT INTO notify_clawbot_inbound_cache(request_id,account_id,sender_id,session_id,reply_text,created_at)
        SELECT ?,account_id,owner_id,?,?,? FROM notify_clawbot_bindings WHERE active=1 AND binding_version=?
          AND account_id=? AND owner_id=? AND session_id=? ON CONFLICT(request_id) DO NOTHING`)
        .run(result.request_id, result.session_id, result.reply, nowUtcIso(this.clock), binding.binding_version,
          binding.account_id, binding.owner_id, binding.session_id);
    });
  }
}
