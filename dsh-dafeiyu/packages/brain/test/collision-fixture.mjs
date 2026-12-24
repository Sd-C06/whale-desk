import { fixture_collision_and_needle as base } from "@dafeiyu/contracts/testing";

// The contracts fixture registers the tea member's WeChat account. M7 also registers
// the QQ identity used for their poster assignment in this scenario.
const poster = base.messages.find((m) => m.message_id === "needle-tea");
const roster = base.roster.map((person) => person.person_id === "ps_fixture-lin-tea"
  ? { ...person, identities: [...person.identities, {
    platform: poster.platform, account_id: poster.account_id, external_sender_id: poster.sender_id,
    display_name: poster.sender_name, confirmed: true,
  }] }
  : person);

// Keep all 500 original chat messages. Anchor the terse reply in its own G6 batch.
const pivot = base.messages.findIndex((m) => m.message_id === "noise-249");
const middle = base.messages[pivot];
const followup = (message_id, text, ms) => ({
  ...middle, message_id, text, occurred_at: new Date(Date.parse(middle.occurred_at) + ms).toISOString(),
});
const context = followup("water-tea-context", "茶艺协会的「周末茶会」定在哪天？", 1);
export const needle = followup("water-tea-reschedule", "改到周日", 2);
export const collisionFixture = {
  ...base, roster,
  messages: [...base.messages.slice(0, pivot + 1), context, needle, ...base.messages.slice(pivot + 1)],
};
