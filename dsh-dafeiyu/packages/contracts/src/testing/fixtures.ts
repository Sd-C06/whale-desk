import { encodeScopeKey } from "../scope.js";
import type { CanonicalMessageInput, OwnerDecision, PolicyInput, RosterPerson, WorkspaceGroupInput } from "../types.js";

const tea: WorkspaceGroupInput = { group_id: "gp_tea", name: "茶艺协会", topic_kind: "club", board_enabled: true, description: "合成周末活动" };
const survey: WorkspaceGroupInput = { group_id: "gp_survey", name: "测绘组", topic_kind: "research", board_enabled: true, description: "独立科研主题域" };
function group(platform: "qq" | "wechat", id: string, name: string, group_id: string, tier: "5m" | "daily" = "5m") {
  const identity = { platform, account_id: "fixture-" + platform, conversation_type: "group" as const, conversation_id: id };
  return {
    ...identity, scope_key: encodeScopeKey(identity), group_id, alias_of_scope_key: null, display_name: name,
    tier, delay_s: tier === "daily" ? 86400 : 300, allow_extract: true, allow_urgent_check: tier !== "daily",
    allow_memory_write: tier !== "daily", daily_token_limit: 10000,
  } satisfies PolicyInput;
}
const policies = [
  group("qq", "G1", "茶艺协会筹备群", tea.group_id),
  group("qq", "G2", "茶艺协会执行群", tea.group_id),
  group("qq", "G3", "茶艺协会场务空群", tea.group_id),
  group("wechat", "G4", "茶艺协会宣传群", tea.group_id),
  group("wechat", "G5", "测绘组", survey.group_id),
  group("wechat", "G6", "茶艺协会志愿者水群", tea.group_id, "daily"),
];
function message(groupIndex: number, message_id: string, occurred_at: string, sender_id: string, sender_name: string, text: string): CanonicalMessageInput {
  const { platform, account_id, conversation_type, conversation_id } = policies[groupIndex - 1];
  return { platform, account_id, conversation_type, conversation_id, message_id, occurred_at, sender_id, sender_name, text, time_source: "platform" };
}
const initial = [
  message(1, "tea-1", "2026-12-12T01:00:00.000Z", "fixture-chair", "会长", "本周日三创下午茶在活动室，筹备表写的是 14:00 开场。"),
  message(2, "tea-2", "2026-12-12T01:02:00.000Z", "fixture-ops", "执行同学", "三创下午茶执行单写的是周日 14:30 开场，请确认。"),
  message(4, "tea-3", "2026-12-12T01:04:00.000Z", "fixture-lin-tea", "小林", "三创下午茶的海报由我小林负责。"),
  message(5, "survey-1", "2026-12-12T01:05:00.000Z", "fixture-lin-survey", "小林", "我们测绘组也有周日下午茶，在测绘实验室讨论测图。"),
  message(6, "water-1", "2026-12-12T03:00:00.000Z", "fixture-volunteer", "志愿者", "周末愉快！"),
  message(1, "tea-4", "2026-12-13T01:30:00.000Z", "fixture-owner", "本人", "三创下午茶的预算由我负责，今天中午 12:00 前提交。"),
];
const poster = message(4, "poster-old", "2026-12-13T02:30:00.000Z", "fixture-publicity", "宣传同学",
  "转发旧海报：三创下午茶 14:00 开场。");
function person(message: CanonicalMessageInput, group: WorkspaceGroupInput, is_owner: boolean): RosterPerson {
  const { platform, account_id, sender_id, sender_name } = message;
  if (!sender_id || !sender_name) throw Error("Fixture roster member needs a named sender");
  return { person_id: "ps_" + sender_id, display_name: sender_name, org_name: group.name, is_owner,
    identities: [{ platform, account_id, external_sender_id: sender_id, display_name: sender_name, confirmed: true }] };
}
const roster = [person(initial[5], tea, true), person(initial[2], tea, false), person(initial[3], survey, false)];
const decision: OwnerDecision = {
  title: "下午茶", field_name: "start_time", value: "15:00",
  source_ref: { namespace: "owner-decisions", record_id: "fixture-decision", revision: 1, occurred_at: "2026-12-13T02:00:00.000Z" },
};
export const fixture_six_groups_tea_party = {
  groups: [tea, survey], policies, roster,
  messages: initial, owner_decision: decision, resolved_owner_decision: { ...decision, group_id: tea.group_id }, after_decision: [poster],
  owner_sender_id: "fixture-owner", empty_scope_key: policies[2].scope_key, water_scope_key: policies[5].scope_key,
};
export const fixture_5001_messages = Array.from({ length: 5001 }, (_, i) => message(
  1, "batch-" + (i + 1), new Date(Date.UTC(2026, 11, 12) + i * 1000).toISOString(), "fixture-chair", "会长",
  i === 5000 ? "最终改期：三创下午茶改为 15:00 开场。" : "三创下午茶筹备记录 " + (i + 1),
));
const water = Array.from({ length: 500 }, (_, i) => message(6, "noise-" + i,
  new Date(Date.UTC(2026, 11, 12, 2) + i * 1000).toISOString(), "fixture-volunteer", "志愿者", "周末闲聊 " + (i + 1)));
export const fixture_collision_and_needle = {
  groups: [tea, survey], policies, roster,
  messages: [
    message(1, "needle-tea", "2026-12-12T01:00:00.000Z", "fixture-lin-tea", "小林", "茶艺协会的活动名叫「周末茶会」，由我负责海报。"),
    ...water,
    message(5, "needle-survey", "2026-12-12T05:00:00.000Z", "fixture-lin-survey", "小林", "测绘组的活动名也叫「周末茶会」，由我负责地图。"),
  ],
  owner_decision: { ...decision, title: "周末茶会" },
  resolved_owner_decision: { ...decision, title: "周末茶会", group_id: tea.group_id },
  after_decision: [{ ...poster, text: "转发旧通知：茶艺协会的周末茶会仍是 14:00 开场。" }],
};
