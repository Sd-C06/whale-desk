import { checkRoom } from "./native-room.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { listen, close } from "../../../tests/support/mock-provider.mjs";

// Runs inside Edge. The in-flight turn, its messages and the clipboard are synthetic.
// The isolated host has no configEditor. Check its unchanged selection first, then
// emulate only that editor while still posting settings and compaction to the host.
function soulBrowserChecks(realFetch) {
  const at = "2026-12-20T09:03:00.000Z";
  const code = "const count = 2;";
  const text = ["## 合成周报", "**两件事**，*请核对* `状态`", "- 准备材料", "- 核对场地",
    "> 例会记录", "---", "1. 第一项", "2. 第二项", "**关联 记忆#lm_chip_demo 与 `记忆#lm_bold_code`** 和 `记忆#lm_code_only`", "```js", code, "```"].join("\n");
  const trace = { id: "t1", label: "翻查聊天记录", summary: "翻查聊天记录 · 查询",
    name: "dafeiyu_search_archive", status: "completed", started_at: at, finished_at: at };
  let step = 0, busy = true, copied = "", cleared = false, stopped = false;
  let useEditor = false, selection;
  let queued = ["第一条待撤回", "第二条待清空", "第三条待清空"].map((text, i) =>
    ({ request_id: "queue-" + i, source: i ? "clawbot" : "panel", text }));
  const dom = document.documentElement.dataset;
  const find = selector => document.querySelector(selector);
  const choose = (el, value) => { el.value = value; el.dispatchEvent(new Event("change", { bubbles: true })); };
  async function fetch(url, options, payload) {
    if (url.endsWith("/settings")) {
      const res = await realFetch(url, options);
      if (!res.ok) return res;
      const data = await res.json();
      if (useEditor && payload?.soul_default_model) selection = payload.soul_default_model;
      if (selection) data.soul_default_model = selection;
      data.catalog.push({ source: "custom", provider: "fixture-custom", display_name: "自定义测试", models: [] });
      return Response.json(data);
    }
    if (step && !dom.m6Soul && url.endsWith("/soul-chat") && !payload) {
      const data = await (await realFetch(url, options)).json();
      if (selection) data.current_model = selection;
      data.messages.push({ id: "md-user", source: "panel", role: "user", at, text: "**保留原样**" },
        { id: "md-assistant", source: "panel", role: "assistant", at, text, tools: [trace],
          model_id: "fixture/reference", usage: { total_tokens: 1234 } });
      return Response.json({ ...data, busy, can_cancel: busy, queued_items: queued, queued_count: queued.length,
        active_tools: busy ? [{ ...trace, status: "running" }] : [] });
    }
    if (step && !dom.m6Soul && url.endsWith("/soul-chat/cancel") && options?.method === "POST") {
      const before = queued.length;
      if (payload.request_id) queued = queued.filter(q => q.request_id !== payload.request_id);
      else if (payload.clear_queue === true) { queued = []; busy = false; cleared = true; }
      else if (!Object.keys(payload).length) { busy = false; stopped = true; }
      return Response.json({ ok: true, cancelled: true, cleared_count: before - queued.length });
    }
    return realFetch(url, options);
  }
  function check({ click, shown, enter, buttons }) {
    dom.m6SoulStep = step;
    const button = label => buttons.find(b => b.textContent === label);
    const log = find(".dfy-chat-log");
    const md = find(".dfy-chat-row .dfy-markdown");
    const search = find('[aria-label="搜索当前对话"]');
    const tool = find(".dfy-tool-trace");
    const picker = find(".dfy-model-picker");
    const slot = find('[data-setting-slot="soul"]');
    const prompts = find('[name="quick_prompts"]');
    const save = button("保存 Soul 设置（立即生效）");
    switch (step) {
      case 0:
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { async writeText(value) { copied = value; } } });
        click("刷新对话"); break;
      case 1:
        if (!md || md.querySelector("h2")?.textContent !== "合成周报" || md.querySelector("strong")?.textContent !== "两件事" ||
          md.querySelector("em")?.textContent !== "请核对" || md.querySelector("p code")?.textContent !== "状态" ||
          md.querySelectorAll("ul li").length !== 2 || md.querySelectorAll("ol li").length !== 2 || !md.querySelector("hr") ||
          md.querySelector("blockquote")?.textContent !== "例会记录" || md.querySelector("pre code")?.textContent !== code ||
          md.querySelectorAll(".dfy-mem-chip").length !== 1 || md.querySelector("strong .dfy-mem-chip")?.dataset.memRef !== "lm_chip_demo" ||
          md.querySelector("strong code")?.textContent !== "记忆#lm_bold_code" ||
          md.textContent.includes("**") || !find(".dfy-chat-owner .dfy-chat-bubble")?.textContent.includes("**保留原样**") ||
          !["fixture/reference", "1,234 tokens", "今日 Soul", "正在执行：翻查聊天记录 · 查询"].every(shown)) return;
        if (!tool || tool.open || !tool.querySelector("summary").textContent.includes("已执行 1 项操作")) return;
        tool.querySelector("summary").click(); break;
      case 2:
        if (!tool?.open || !tool.querySelector("time") || !["查询", "完成"].every(s => tool.innerText.includes(s))) return;
        click("复制代码"); break;
      case 3:
        if (copied !== code || !md.innerText.includes("已复制")) return;
        md.closest(".dfy-chat-content").querySelector(".dfy-chat-meta button").click(); break;
      case 4:
        if (copied !== text) return;
        dom.m6Markdown = "seen"; enter(search, "翻查聊天记录"); break;
      case 5:
        if (!shown("命中 1 条") || !md || log.querySelector(".dfy-chat-notice")) return;
        enter(search, "合成周报"); break;
      case 6:
        if (!shown("命中 1 条") || !md) return;
        click("提醒与活动"); break;
      case 7:
        if (!shown("命中 0 条") || md || !shown("未找到匹配消息")) return;
        enter(search, "台账"); break;
      case 8:
        if (!log.querySelector(".dfy-chat-notice") || log.querySelector(".dfy-chat-row")) return;
        click("清空"); break;
      case 9:
        if (search.value || !md || !log.querySelector(".dfy-chat-notice")) return;
        click("仅对话"); break;
      case 10:
        if (log.querySelector(".dfy-chat-notice") || !md || !shown("3 条消息排队中") || !shown("第一条待撤回")) return;
        dom.m6Filter = "seen"; click("撤回"); break;
      case 11:
        if (queued.length !== 2 || !busy || shown("第一条待撤回") || !shown("已撤回排队消息") || !shown("第二条待清空")) return;
        click("清空排队"); break;
      case 12:
        if (!cleared || queued.length || find(".dfy-chat-queue") || !shown("已清空 2 条排队消息")) return;
        busy = true; click("刷新对话"); break;
      case 13:
        if (!find(".dfy-tool-active") || !button("停止生成") || button("停止生成").disabled) return;
        click("停止生成"); break;
      case 14:
        if (!stopped || !shown("已停止本次生成") || find(".dfy-tool-active") || !button("浓缩上下文") || button("浓缩上下文").disabled) return;
        click("浓缩上下文"); break;
      case 15:
        if (!shown("当前对话无需压缩") && !shown("已压缩 ")) return;
        dom.m6Controls = "seen"; find(".dfy-chat-model").click(); break;
      case 16:
        if (!picker?.querySelector("select") || picker.querySelector('[value="fixture-custom"]')) return;
        choose(picker.querySelector("select"), "probe-processor"); break;
      case 17:
        if (picker?.querySelectorAll("select")[1]?.value !== "processor") return;
        click("切换模型"); break;
      case 18:
        if (!useEditor) {
          if (!picker || !shown("DSH 宿主未确认所选模型") || find(".dfy-chat-model")?.textContent !== "probe-soul/soul") return;
          useEditor = true; click("切换模型"); return;
        }
        if (picker || find(".dfy-chat-model")?.textContent !== "probe-processor/processor") return;
        click("Soul 设置"); break;
      case 19:
        if (!find('[data-settings-section="soul"]') || slot?.querySelector("select")?.value !== "probe-processor" ||
          slot.querySelector('[value="fixture-custom"]') ||
          !["manage_todos", "manage_conversations", "ack_gaps", "confirm_decisions", "dispatch_activities",
            "fast_reply_enabled", "show_tool_traces", "auto_inject_ledger_on_renew", "wallpaper_bridge_enabled",
            "proactive_morning_enabled", "proactive_evening_enabled", "proactive_followup_enabled", "proactive_backlog_enabled"]
            .every(n => find('[name="' + n + '"]')?.checked) ||
          find('[name="proactive_enabled"]')?.checked !== false) return;
        choose(slot.querySelector("select"), "probe-soul"); break;
      case 20:
        if (slot?.querySelectorAll("select")[1]?.value !== "soul") return;
        choose(slot.querySelectorAll("select")[1], "__custom__"); break;
      case 21:
        if (!slot?.querySelector("input") || !save?.disabled) return;
        enter(slot.querySelector("input"), "soul"); click("模型与路由"); break;
      case 22:
        if (!find('[data-settings-section="models"]') || slot?.querySelectorAll("select")[1]?.value !== "soul") return;
        click("Soul 对话与工具"); break;
      case 23:
        if (!prompts || !prompts.value.startsWith("今天的安排")) return;
        if (find('[name="show_tool_traces"]').checked) { find('[name="show_tool_traces"]').click(); return; }
        find('[name="manage_todos"]').click(); enter(prompts, "好".repeat(81)); break;
      case 24:
        if (!save?.disabled || !shown("第 1 条应为 1–80 字")) return;
        click("恢复默认提示"); break;
      case 25:
        if (save?.disabled || !prompts.value.startsWith("今天的安排")) return;
        enter(prompts, "合成快捷提问\n第二个提示"); enter(find('[name="busy_ack_seconds"]'), "7"); break;
      case 26:
        if (save?.disabled || find('[name="manage_todos"]').checked || !shown("2 / 12 条")) return;
        save.click(); break;
      case 27:
        if (!shown("Soul 设置已保存并立即生效") || find('[name="manage_todos"]').checked) return;
        click("大肥鱼对话"); break;
      case 28:
        if (!button("合成快捷提问") || !button("第二个提示") || button("今天的安排") ||
          !md || tool || find(".dfy-chat-model")?.textContent !== "probe-soul/soul") return;
        dom.m6Soul = "seen"; break;
    }
    step++;
  }
  return { check, fetch };
}

export async function checkClient(installed, local, pkg, get, post, roomFetch, incomingClawbot, ping, seedProactiveCard) {
  // withDesktopProfile supplies a disposable LOCALAPPDATA to both the host and the fixture.
  const directory = join(process.env.LOCALAPPDATA, "Dafeiyu", "wechat");
  mkdirSync(directory, { recursive: true });
  const statusPath = join(directory, "config.status.json");
  const windowState = { mode: "primary", taskbar_toggle_enabled: true, last_command_id: null, last_result: null };
  const actions = [];
  function publish() {
    writeFileSync(statusPath + ".tmp", JSON.stringify({ status: "watching", title: "private fixture", pending_count: 3, pending_unverified_count: 2,
      at: new Date().toISOString(), ocr_engine: { active: "wxocr", fallback_count: 2 },
      pinned_checked_at: new Date().toISOString(), pinned_state: "expanded", scan_metrics: { scans: 40, skipped: 31 },
      recovery: { attempts: 3, successes: 2, last_reason: "user_takeover", last_pages: 5, last_elapsed_ms: 5860,
        aborts: { user_takeover: 1 } }, scroll_pending: true,
      window_control: { ...windowState, updated_at: new Date().toISOString() } }));
    // Windows can deny replacement while the window poll has the fixture open.
    function replace(attempt = 0) {
      try { renameSync(statusPath + ".tmp", statusPath); }
      catch (error) {
        if (error.code !== "EPERM" || attempt >= 5) throw error;
        setTimeout(() => replace(attempt + 1), 20);
      }
    }
    replace();
  }
  publish();
  const names = { "sidebar.panellist": "sidebar", main: "layout", "settings.section": "settings-general",
    "conversation.composer.dock": "conversation" };
  const specs = {};
  for (const [key, owner] of Object.entries(names)) {
    const js = readFileSync(installed.resolve("@deepseek-ai/dsh-client-ui-" + owner + "/client"), "utf8");
    const match = js.match(new RegExp('["\'`]' + key.replaceAll(".", "\\.") + '["\'`]\\s*:\\s*\\{\\s*kind\\s*:\\s*["\'`](\\w+)["\'`]\\s*,\\s*scope\\s*:\\s*["\'`](\\w+)["\'`]'));
    assert.ok(match); specs[key] = { kind: match[1], scope: match[2] };
  }
  const modules = "@deepseek-ai/dsh-client-modules", renderer = "@deepseek-ai/dsh-client-ui-renderer";
  const uiReact = "@deepseek-ai/dsh-client-ui-react", uiSlots = "@deepseek-ai/dsh-client-ui-slots";
  const fixture = "@dafeiyu/m6-slot-fixture", id = "@dafeiyu/dsh-plugin";
  const fixtureJs = `window.__ModuleLoader__.load({id:"@dafeiyu/m6-slot-fixture",factory(require){
    return {inject:["slots"],apply(ctx){
      ctx.reflect.provide("layout",{selectPanel(){}});
      ctx.reflect.provide("uiWorkspace",{openSession(){document.documentElement.dataset.m6Jump="yes"}});
      ctx.slots.register({name:"root",children:window.m6Specs},({renderSlot})=>renderSlot("main",{},{entryKey:"dafeiyu"}));
      function inspect(){document.documentElement.dataset.m6Slots=Object.keys(window.m6Specs).filter(
        k=>ctx.slots.entriesOfSlot(k).filter(e=>(e.options.key??e.options.id)==="dafeiyu").length===1).join(",")}
      ctx.on("slots/changed",inspect,{global:true});inspect();
      // Mount in the Desktop-sized content pane, outside the empty host root's document flow.
      const container=document.createElement("div");
      container.style.cssText="position:fixed;inset:0 0 0 auto;width:min(995px,100vw)";
      document.body.append(container);
      const preview=require("react-dom/client").createRoot(container);
      let serviceStep=0, startAttempts=0, releaseService, phoneRunning=false, statusReads=0;
      let notifyStep=0, notifyReads=0, monitorDisabled=false, scanStep=0;
      let pendingScope, healthStep=0, ux=0, frameRequests=0, releaseFrame, releaseTurn, posted=[], selectedOutside=false;
      const todo={todo_id:"td_panel",title:"无日期合成待办",status:"open",ownership:"organization",due_at:null,
        source_context:{platform:"qq",conversation_type:"group",conversation_name:"示例活动群",scope_key:"qq|fixture|group|one",
          sender_name:"测试班长",occurred_at:"2026-12-22T06:00:00.000Z",excerpt:"请明天前核对场地清单"}};
      const realFetch=window.fetch.bind(window);
      const soul=(${soulBrowserChecks.toString()})(realFetch);
      window.fetch=async (url, options)=>{
        const route=String(url).split("/").pop();
        const payload=options?.body&&JSON.parse(options.body);
        if(route==="settings"||route==="soul-chat"&&!payload||String(url).endsWith("/soul-chat/cancel"))
          return soul.fetch(String(url),options,payload);
        if(route==="wechat-window"&&!payload&&scanStep>0&&scanStep<4){
          const state=await (await realFetch(url,options)).json();
          if(scanStep===1)Object.assign(state,{mode:"minimized",collector_status:"window_unavailable"});
          if(scanStep===2)Object.assign(state,{collector_status:"user_control"});
          if(scanStep===3)delete state.diagnostics;
          return Response.json(state);
        }
        if(route==="overview"||route.startsWith("overview?scope=")){
          const response=await realFetch(url,options);
          const data=await response.json();
          data.overview??={};
          data.gaps??=[];
          data.inbox_health.main.online=false;
          data.inbox_health.receiver.online=true;
          data.inbox_health.review_count=4;
          if(data.policies){
            pendingScope=data.policies.find(p=>!p.trashed).scope_key;
            data.inbox_health.model_pending=8;
            data.inbox_health.pending_scope=pendingScope;
          }
          const refs=["a","b"].map(record_id=>({namespace:"fixture",record_id,revision:1}));
          const fields=refs.map((source_ref,i)=>({source_ref,field_name:"location",value:i?"乙厅":"甲厅"}));
          data.overview.matters=[{matter_id:"move",title:"展览",status:"active",schedule_status:"rescheduled"},
            {matter_id:"stop",title:"茶会",status:"cancelled",summary:"status cancelled"}];
          data.overview.conflicts=[{conflict_id:"cf",matter_id:"move",description:"场地变更",field_name:"location",source_refs:refs}];
          data.evidence=[{matter_id:"move",fields:fields.slice(1),history:fields}];
          data.board_todos=[todo];
          data.reviewed_memories=[null,"upserted","deleted"].map((remote_status,i)=>({candidate_id:String(i),title:"审批样例",status:"confirmed",remote_status}));
          data.outbox=[{delivery_id:"d",event_id:"e",version:1,attempt:2,status:"unknown",last_error_code:"unknown_retry_exhausted",
            last_error_msg:"自动补发已停止，请核对平台送达状态。request_timeout。模拟原因"}];
          data.gaps=[...data.gaps, ...["no_screen_overlap","no_screen_overlap","collector_pause"].map((reason,i)=>({
            ...data.gaps[0],reason,gap_id:"gap"+i}))];
          return Response.json(data);
        }
        if(route==="todo-action"){
          if(payload.todo_id!==todo.todo_id)throw Error("wrong todo");
          if(payload.action==="claim")todo.ownership="mine";
          else if(payload.action==="dismiss")todo.status="dismissed";
          else todo.status=payload.action==="complete"?"done":"open";
          return Response.json(todo);
        }
        if(route.startsWith("roster?"))return Response.json(route==="roster?q="?[
          {person_id:"p",display_name:"示例人员",identities:[{confirmed:false,platform:"qq",external_sender_id:"abc"}]}]:[]);
        if(String(url).endsWith("/phone/notifications/status"))return Response.json({monitor:monitorDisabled?
          {enabled:false,running:false}:{enabled:true,running:true,persistent_shell:true,consecutive_adb_errors:0,
          next_interval_ms:85,poll_mode:"burst",last_success_at:new Date().toISOString(),possible_overwrites:3,pending:0}});
        if(route.startsWith("notifications?")){
          notifyReads++;
          const q=new URL(url,location.href).searchParams, account=q.get("receiver_account_ref"), status=q.get("status");
          const accounts=[{receiver_account_ref:"alpha1",pc_receiver:true,total:0,linked:0,truncated_pending:0,unmatched:0},
            {receiver_account_ref:"beta02",pc_receiver:false,total:11,linked:1,truncated_pending:1,unmatched:9}];
          const all=Array.from({length:11},(_,i)=>({observation_id:String(i),receiver_account_ref:"beta02",observed_at:new Date().toISOString(),
            source:i===10?"webhook-notification":"adb-notification",truncated:i<2,characters:i<2?150:6,
            status:i===0?"linked":i===1?"truncated_pending":"unmatched",pc:i===0?{record_id:"test1234",revision:1}:null}));
          const rows=all.filter(r=>(!account||account===r.receiver_account_ref)&&(!status||r.status===status));
          return Response.json({available:true,accounts,total:rows.length,items:rows.slice(+q.get("offset"),+q.get("offset")+10)});
        }
        if(route==="activities")return Response.json({phone:{ok:true,online:true},leases:[],tasks:[],diaries:[]});
        if(route==="preview?fresh=1"){
          frameRequests++;
          if(frameRequests===2)await new Promise(resolve=>releaseFrame=resolve);
          if(frameRequests===3)return new Response(null,{status:503});
          const canvas=document.createElement("canvas");
          const bytes=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg"));
          return new Response(bytes,{headers:{"X-Captured-At":new Date().toISOString()}});
        }
        if(route==="soul-chat"&&payload?.text.startsWith("测试连续")){
          posted.push(payload);
          if(posted.length===1)await new Promise(resolve=>releaseTurn=resolve);
          return Response.json({ok:true,queued:posted.length===2});
        }
        if(!String(url).startsWith("/api/dafeiyu/services/"))return realFetch(url,options);
        let results=[];
        if(route==="status"&&!payload)statusReads++;
        else if(route==="ensure-started"&&payload?.service_id==="phone_adapter"){
          startAttempts++;
          if(startAttempts===1){
            await new Promise(resolve=>releaseService=resolve);
            results=[{id:"phone_adapter",status:"failed",detail:"模拟端口占用"}];
          }else{
            phoneRunning=true; results=[{id:"phone_adapter",status:"started",detail:"健康在线"}];
          }
        }else if(route==="stop"&&payload?.service_id==="phone_adapter"){
          phoneRunning=false; results=[{id:"phone_adapter",status:"stopped",detail:"进程已退出"}];
        }else if(route==="ensure-started"&&Object.keys(payload).length===0){
          phoneRunning=true; results=[{id:"phone_adapter",status:"started",detail:"健康在线"},{id:"wechat",status:"already_running",detail:"采集中"}];
        }else throw Error("unexpected service action");
        const services=[{id:"gateway",name:"兼容网关",controllable:false,running:true},{id:"wechat",name:"微信采集器",controllable:true,running:true},
          {id:"phone_adapter",name:"手机适配器",controllable:true,running:phoneRunning,endpoint:"127.0.0.1:47325"}]
          .map(row=>({...row,status:row.running?"running":"stopped",detail:row.running?"健康在线":"进程已退出"}));
        return Response.json({services,results,autostart_enabled:true,logon_recheck:{enabled:true,delay_minutes:5,last_run_at:null,last_result:null}});
      };
      let windowStep=0;
      let mounted=false, stage=0, batchStep=0, trashStep=0, discoveryStep=0, normalCount=0, trashKeys=[], resetRequested=false;
      const watch=setInterval(()=>{
        const entry=ctx.slots.entriesOfSlot("main").find(e=>e.options.key==="dafeiyu");
        if(entry&&!mounted){mounted=true;preview.render(require("react").createElement(entry.component))}
        if(location.search==="?room-check"){if(mounted)clearInterval(watch);return}
        const buttons=[...document.querySelectorAll("button")];
        const click=label=>buttons.find(b=>b.textContent===label)?.click();
        const dom=document.documentElement.dataset;
        dom.m6Stage=stage;
        const shown = text=>document.body.innerText.includes(text);
        const enter = (el,value)=>{
          Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),"value").set.call(el,value);
          el.dispatchEvent(new Event("input",{bubbles:true}));
        };
        if(healthStep<5){
          dom.m6HealthStep=healthStep;
          if(healthStep===0){
            if(!["收件健康概览","有漏收风险","QQ 主号 · 离线","QQ 副号 · 在线","待核对 4 屏"].every(shown))return;
            document.querySelector('[data-health="main"]').click();
          }else if(healthStep===1){
            if(document.activeElement?.dataset.section!=="gaps"||!shown("采集断档"))return;
            document.querySelector('[data-health="wechat"]').click();
          }else if(healthStep===2){
            dom.m6ScanStep=scanStep;
            if(document.activeElement?.dataset.section!=="wechat")return;
            if(scanStep===0){
              if(!["微信 2.0 · 观察中 · wxocr","OCR 回退 2 次","跳过 31 帧","置顶巡检 · 展开","用户接管中断","5 页"].every(shown))return;
              scanStep++;return;
            }
            if(scanStep===1){if(!shown("微信 2.0 · 窗口不可读")||!shown("已最小化"))return;scanStep++;return;}
            if(scanStep===2){if(!shown("微信 2.0 · 用户接管"))return;scanStep++;return;}
            if(scanStep===3){if(!shown("OCR 回退 — 次")||!shown("跳过 — 帧"))return;scanStep++;return;}
            if(!shown("微信 2.0 · 观察中 · wxocr"))return;
            document.querySelector('[data-health="backlog"]').click();
          }else if(healthStep===3){
            if(!pendingScope||document.activeElement?.dataset.scope!==pendingScope)return;
            const search=document.querySelector('input[type="search"]');
            if(search)enter(search,"");
          }else{
            dom.m6Health="seen";click("活动大黑板");
          }
          healthStep++;return;
        }
        if(ux<23){
          dom.m6Ux=ux;
          const detail=document.querySelector(".dfy-section-warn details");
          const person=document.querySelector('input[name="q"]');
          const phone=document.querySelector('img[alt="手机实时画面"]');
          const area=document.querySelector('textarea[aria-label="给 Soul 发消息"]');
          const send=document.querySelector('.dfy-chat-compose button[type="submit"]');
          switch(ux){
            case 0:
              if(!detail||!["已取消","最新改期","乙厅","已撤销","已入库","已确认 · 投递中","无截止时间","QQ群 · 示例活动群","发言人：测试班长","请明天前核对场地清单","微信待传 3 · 待核实 2","投递未确认 1 · 重试耗尽 1"].every(shown))return;
              if(![...document.querySelectorAll(".dfy-kpi")].some(e=>e.innerText.includes("DeepSeek")&&e.innerText.includes("80.00%")))return;
              detail.open=true;break;
            case 1:
              if(!["来源 1","来源 2","甲厅","乙厅","fixture / a","fixture / b"].every(shown))return;
              buttons.filter(b=>b.textContent==="选用此值")[1].click();break;
            case 2:
              if(detail.querySelector("input").value!=="乙厅")return;
              if(document.body.innerText.includes("cancelled"))throw Error("untranslated status");
              click("认领为本人");break;
            case 3:
              if(!shown("已认领为本人")||todo.ownership!=="mine")return;
              click("标记完成");break;
            case 4:
              if(!shown("已完成 1 项")||todo.status!=="done")return;
              document.querySelector("[data-todo]").closest("details").open=true;break;
            case 5: if(!shown("重开"))return;click("重开");break;
            case 6:
              if(!shown("已重开待办")||todo.status!=="open")return;
              click("与我无关");break;
            case 7:
              if(!shown("已标记为与我无关")||!shown("与我无关 / 已忽略 1 项")||todo.status!=="dismissed")return;
              document.querySelector("[data-todo]").closest("details").open=true;break;
            case 8:
              if(!shown("恢复待办"))return;
              click("恢复待办");break;
            case 9:
              if(todo.status!=="open")return;
              click("人员名册");break;
            case 10: if(!shown("来源未确认")||!person)return;enter(person,"查无此人");break;
            case 11: if(person.value!=="查无此人")return;click("查询");break;
            case 12:
              if(!shown("未找到匹配人员")||shown("暂无人员记录")||person.value!=="查无此人")return;
              click("清空搜索");break;
            case 13:
              if(!shown("示例人员")||person.value!==""||notifyReads)return;
              document.querySelector('[data-health="notifications"]').click();break;
            case 14: {
              dom.m6NotifyStep=notifyStep;
              const change=(name,value)=>{
                const el=document.querySelector('[name="'+name+'"]');
                el.value=value;el.dispatchEvent(new Event("change",{bubbles:true}));
              };
              const count=document.querySelectorAll(".dfy-notification-row").length;
              if(notifyStep===0){
                if(document.activeElement?.dataset.section!=="notifications"||count!==10||
                  !["提频 85 ms","独立 ADB 管道在线","未读计数跳增仅提示可能存在覆盖，不等于漏收条数",
                    "已截断（仅前 150 字左右）","原文 test1234","观察 0 条","观察 11 条"].every(shown))return;
                click("下一页");
              }else if(notifyStep===1){
                if(count!==1||!shown("webhook")||!shown("第 2 页"))return;
                change("receiver_account_ref","alpha1");
              }else if(notifyStep===2){
                if(count||!shown("当前筛选下暂无观察")||!shown("第 1 页"))return;
                change("receiver_account_ref","beta02");
              }else if(notifyStep===3){
                if(count!==10)return;change("notification_status","truncated_pending");
              }else if(notifyStep===4){
                if(count!==1||shown("原文 test1234")||!shown("已截断（仅前 150 字左右）"))return;
                monitorDisabled=true;click("清空筛选");
              }else{
                if(count!==10||!shown("监听已关闭")||!phone?.naturalWidth||!shown("最新帧")||!shown("拍摄于"))return;
                dom.m6Notifications="seen";click("刷新画面");break;
              }
              notifyStep++;return;
            }
            case 15:{
              const blocked=buttons.find(b=>b.textContent==="正在刷新…");
              if(!releaseFrame||!blocked?.disabled||!shown("旧帧"))return;
              blocked.click();releaseFrame();break;}
            case 16: if(!shown("最新帧")||frameRequests!==2)return;click("刷新画面");break;
            case 17: if(!shown("刷新失败")||!phone?.naturalWidth||!shown("旧帧"))return;click("大肥鱼对话");break;
            case 18: if(!area||!shown("probe-soul"))return;enter(area,"测试连续一");break;
            case 19: if(send?.disabled)return;send.click();break;
            case 20: if(!releaseTurn||area.value||!shown("排队发送"))return;enter(area,"测试连续二");break;
            case 21: if(send?.disabled||!shown("正在回答"))return;send.click();break;
            case 22:
              if(posted.length!==2||posted[0].request_id===posted[1].request_id||area.value)return;
              releaseTurn();click("活动大黑板");dom.m6Workbench="seen";break;
          }
          ux++;return;
        }
        if(stage===0){
          if(buttons.find(b=>b.textContent==="活动大黑板")?.getAttribute("aria-pressed")!=="true")return;
          if(serviceStep<9){
            dom.m6ServiceStep=serviceStep;
            dom.m6Geometry=[document.querySelector(".dfy-root").getBoundingClientRect().top,
              Math.ceil(document.querySelector(".dfy-tabs").getBoundingClientRect().bottom),innerHeight].join("/");
            const panel=document.querySelector('[aria-label="后台服务"]');
            const badge=panel?.querySelector('[aria-expanded]');
            const row=id=>panel?.querySelector('[data-service="'+id+'"]');
            const phoneButton=row("phone_adapter")?.querySelector("button");
            switch(serviceStep){
              case 0: if(badge?.textContent!=="2/3 运行中"||badge.getAttribute("aria-expanded")!=="false")return;badge.click();break;
              case 1:
                if(document.querySelector(".dfy-tabs").getBoundingClientRect().bottom>innerHeight)return;
                if(!shown("登录自愈")||!shown("独立复查已启用")||!shown("采集 · 观察中"))return;
                if(row("gateway")?.querySelector("button")||!row("gateway")?.textContent.includes("核心宿主")||
                   row("gateway")?.querySelector("[data-state]")?.dataset.state!=="running"||
                   row("phone_adapter")?.querySelector("[data-state]")?.dataset.state!=="stopped"||phoneButton?.textContent!=="启动")return;
                phoneButton.click();phoneButton.click();break;
              case 2:
                if(!phoneButton?.disabled||!releaseService||startAttempts!==1||row("wechat").querySelector("button").disabled)return;
                releaseService();break;
              case 3:
                if(!row("phone_adapter").textContent.includes("模拟端口占用")||phoneButton?.textContent!=="重试启动"||
                   row("phone_adapter").querySelector("[data-state]").dataset.state!=="failed")return;
                phoneButton.click();break;
              case 4:
                if(badge?.textContent!=="3/3 运行中"||phoneButton?.textContent!=="关闭"||!panel.textContent.includes("已启动 · 手机适配器"))return;
                phoneButton.click();break;
              case 5:
                if(phoneButton?.textContent!=="启动"||!panel.textContent.includes("已关闭 · 手机适配器"))return;
                click("一键检查并启动全部");break;
              case 6:
                if(badge?.textContent!=="3/3 运行中"||!panel.textContent.includes("已启动 1 项，已在运行 1 项"))return;
                panel.querySelector('[aria-label="刷新服务状态"]').click();break;
              case 7: if(statusReads<2)return;badge.click();break;
              case 8: if(row("gateway")||badge.getAttribute("aria-expanded")!=="false")return;dom.m6Services="seen";break;
            }
            serviceStep++;return;
          }
          const shortcut=document.querySelector("header button");
          if (!windowStep) {
            if(shortcut?.disabled||!shortcut?.textContent.includes("微信：主屏显示"))return;
            shortcut.click();windowStep++;return;
          }
          if(!shortcut?.textContent.includes("微信：虚拟离屏"))return;
          click("打开主会话");stage++;return;
        }
        if(stage===1){
          const active=buttons.find(b=>b.textContent==="大肥鱼对话")?.getAttribute("aria-pressed");
          const log=document.querySelector('[role="log"]');
          if(active!=="true"||!document.querySelector('textarea[aria-label="给 Soul 发消息"]')||
            !log?.textContent.includes("微信 ClawBot")||!log.textContent.includes("probe-soul"))return;
          if(!document.querySelector("header button")?.textContent.includes("微信：虚拟离屏"))return;
          // 1280×720: shrink the Desktop-sized pane to 720 px and record where the whole composer lands.
          container.style.bottom="auto";container.style.height="720px";
          const fit=document.querySelector(".dfy-chat-compose").getBoundingClientRect();
          dom.m6Fit=Math.round(fit.top)+"/"+Math.round(fit.bottom);
          container.style.height="";container.style.bottom="0px";
          dom.m6Chat="seen";click("今天的安排");stage++;return;
        }
        if(stage===2){
          const log=document.querySelector('[role="log"]')?.textContent;
          if(!log?.includes("台账秒回 · 0 Token")||!log.includes("今日概览"))return;
          dom.m6Quick="seen";
          const area=document.querySelector('textarea[aria-label="给 Soul 发消息"]');
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(area,"桌面换行测试");
          area.dispatchEvent(new Event("input",{bubbles:true}));stage++;return;
        }
        if(stage===3){
          const area=document.querySelector('textarea[aria-label="给 Soul 发消息"]');
          if(!area.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",shiftKey:true,bubbles:true,cancelable:true})))return;
          area.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}));stage++;return;
        }
        if(stage===4){
          if(!document.querySelector('[role="log"]')?.textContent.includes("桌面换行测试"))return;
          dom.m6Enter="seen";click("活动大黑板");stage++;return;
        }
        if(stage===5){click("从台账新建主会话");stage++;return}
        if(stage===6){
          if(!document.body.textContent.includes("已基于最新台账开启新的 Soul 对话")||
             !document.querySelector('[role="log"]')?.textContent.includes("已载入当前台账"))return;
          dom.m6Renew="seen";stage++;
        }
        const has = text => document.body.innerText.includes(text);
        const cards = () => [...document.querySelectorAll("details[data-scope]")];
        const choose = (form, name, value) => {
          const e = form.elements.namedItem(name);
          e.value = value;
          e.dispatchEvent(new Event("change",{bubbles:true}));
        };
        if(stage===7&&!dom.m6Soul){soul.check({click,shown,enter,buttons});return}
        if(stage===7){
          if(!has("今日用量摘要")){click("用量与投递");return}
          if(!has("缓存命中率低于 40%")||!has("当日 Flash 离峰折算已达")||!has("0.00% (0/2)"))return;
          if(!has("统一统筹上下文")||!has("0 / 28,000 tokens"))return;
          if(!dom.m6Table){
            if(!has("平台结果未知")||!has("已读未知")||!has("重试已耗尽")||!has("智谱 · 缓存命中率 10.00%"))return;
            const table=document.querySelector(".dfy-table");
            if(!table||table.querySelectorAll("th").length!==6||getComputedStyle(table.querySelector("td")).position!=="sticky")return;
            document.querySelector(".dfy-details").open=true;
            dom.m6Table="short";click("展开明细列");return;
          }
          if(!has("request_timeout")||!has("unknown_retry_exhausted")||!has("缓存未命中"))return;
          if(!resetRequested){if(!has("第 1 代"))return;click("重置统筹上下文");resetRequested=true;return}
          if(!has("第 2 代"))return;
          dom.m6Usage="seen";click("会话与采集");stage++;return;
        }
        if(stage===8 && windowStep<5){
          const bar=document.querySelector('[aria-label="微信窗口控制"]');
          const checkbox=bar?.querySelector("input[type=checkbox]");
          if(!bar||!checkbox||checkbox.disabled||!bar.textContent.includes("点击任务栏自动切换主屏/离屏"))return;
          if(windowStep===1){
            if(!["画面衔接断开","采集暂停空窗","北京时间","2 次","待核实而挂起"].every(has))return;
            const group=[...document.querySelectorAll("details")].find(d=>d.textContent.includes("画面衔接断开"));
            group.open=true;if(!group.innerText.includes("本组已阅")||!group.innerText.includes("09:00:00"))return;
            click("拉到主屏")
          }
          if(windowStep===2){if(!bar.textContent.includes("微信：主屏显示"))return;click("移到虚拟离屏")}
          if(windowStep===3){if(!bar.textContent.includes("微信：虚拟离屏")||!checkbox.checked)return;checkbox.click()}
          if(windowStep===4){if(checkbox.checked)return;dom.m6Window="seen"}
          windowStep++;return;
        }
        if(stage===8 && batchStep<21){
          const batch=document.querySelector('form[aria-label="批量编辑会话策略"]');
          const selected=n=>has("已选 "+n+" 项");
          const boxes=()=>cards().slice(0,2).map(c=>c.querySelector('summary input[type="checkbox"]'));
          dom.m6BatchStep=batchStep;
          switch(batchStep){
            case 0: if(cards().length!==40)return;click("微信");break;
            case 1: if(!buttons.some(b=>b.textContent==="全选当前筛选（101）"))return;click("全选当前筛选（101）");break;
            case 2: if(!selected(101)||cards().length!==40)return;click("反选");break;
            case 3: if(!selected(0)||batch)return;boxes()[0].click();break;
            case 4: if(!selected(1)||cards()[0].open||!boxes()[0].checked)return;click("清空选择");break;
            case 5: if(batch||!selected(0))return;boxes().forEach(b=>b.click());break;
            case 6:
              if(!batch||!selected(2)||boxes().some(b=>!b.checked||!b.getAttribute("aria-label").startsWith("选择 ")))return;
              if([...batch.querySelectorAll("select")].some(s=>s.value!=="")||!batch.querySelector("button").disabled||
                 batch.elements.daily||batch.elements.minutes||batch.elements.custom_budget||batch.elements.group_name)return;
              choose(batch,"budget","__custom__");break;
            case 7:
              if(!batch?.elements.custom_budget)return;
              batch.elements.custom_budget.value="23017";batch.requestSubmit();break;
            case 8:
              if(batch||!selected(0)||!has("已批量更新 2 个会话")||!cards()[0].textContent.includes("23,017"))return;
              boxes().forEach(b=>b.click());break;
            case 9:
              if(!batch||batch.elements.custom_budget)return;
              choose(batch,"tier","custom");break;
            case 10:
              if(!batch.elements.minutes||batch.elements.daily)return;
              choose(batch,"tier","daily");choose(batch,"budget","__unlimited__");choose(batch,"group","replace");
              choose(batch,"monitoring","enable");choose(batch,"allow_memory_write","off");
              choose(batch,"allow_urgent_check","off");choose(batch,"discovery_acknowledged","known");break;
            case 11: batch.querySelector('button[aria-pressed]').click();break;
            case 12:
              if(batch.elements.minutes||batch.elements.daily?.value!=="21:30"||!batch.elements.group_kind)return;
              batch.elements.daily.value="04:15";batch.elements.group_name.value="批量主题";batch.elements.group_kind.value="课程";
              batch.requestSubmit();break;
            case 13:
              if(batch||!cards().slice(0,2).every(c=>c.querySelector("summary").textContent.includes("批量主题")))return;
              boxes().forEach(b=>b.click());break;
            case 14: if(!batch)return;choose(batch,"group","add");break;
            case 15: batch.querySelector('input[value="gp_policy"]').click();break;
            case 16: if(!batch.querySelector('input[value="gp_policy"]').checked)return;batch.requestSubmit();break;
            case 17:
              if(batch||!cards().slice(0,2).every(c=>["课程","批量主题"].every(d=>c.querySelector("summary").textContent.includes(d))))return;
              boxes().forEach(b=>b.click());break;
            case 18: if(!batch)return;choose(batch,"group","clear");break;
            case 19: batch.requestSubmit();break;
            case 20: if(batch||!cards().slice(0,2).every(c=>c.querySelector("summary").textContent.includes("无关联专题")))return;break;
          }
          batchStep++;return;
        }
        if(stage===8 && batchStep===21){
          if(!has("已选 0 项")||!cards().slice(0,2).every(c=>
            !c.open&&c.textContent.includes("无关联专题")&&c.textContent.includes("预算 无上限")))return;
          dom.m6Batch="seen";click("全平台");batchStep++;return;
        }
        if(stage===8 && trashStep<16){
          const normalTab = n => buttons.find(b => b.textContent==="正常列表 ("+n+")");
          const trashTab = n => buttons.find(b => b.textContent==="垃圾桶 ("+n+")");
          const cardButton = (c, label) => [...c.querySelectorAll("summary button")].find(b=>b.textContent===label);
          const search = value => {
            const input=document.querySelector('input[type="search"]');
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,value);
            input.dispatchEvent(new Event("input",{bubbles:true}));
          };
          dom.m6TrashStep=trashStep;
          switch(trashStep){
            case 0:
              if(!trashTab(0)||!document.querySelector(".dfy-section-warn")||
                !buttons.find(b=>b.textContent==="已知晓")?.parentElement.textContent.includes("扔进垃圾桶"))return;
              normalCount=Number(buttons.find(b=>b.textContent.startsWith("正常列表 (")).textContent.split("(")[1].slice(0,-1));
              click("微信");break;
            case 1:
              if(!cards()[0]?.dataset.scope.startsWith("wechat|"))return;
              trashKeys=cards().slice(0,3).map(c=>c.dataset.scope);
              cardButton(cards()[0],"扔进垃圾桶").click();
              if(cards()[0].open)throw Error("trash button expanded the card");
              break;
            case 2:
              if(!trashTab(1)||!normalTab(normalCount-1)||cards().some(c=>c.dataset.scope===trashKeys[0]))return;
              cards().slice(0,2).forEach(c=>c.querySelector('summary input').click());break;
            case 3:
              if(!has("已选 2 项"))return;
              if(!selectedOutside){
                // A prefix such as directory-1 also matches directory-10.
                selectedOutside=true;search(trashKeys.slice(1).sort((a,b)=>b.length-a.length)[0]);return;
              }
              if(!has("当前筛选外 1 个")||!trashKeys.slice(1).every(k=>document.querySelector(".dfy-selected").innerText.includes(k.split("|").pop()))||
                 !cards()[0].textContent.includes("接收账号 zzz"))return;
              click("扔进垃圾桶（已选 2）");break;
            case 4:
              if(!trashTab(3)||!normalTab(normalCount-3)||cards().some(c=>trashKeys.includes(c.dataset.scope)))return;
              trashTab(3).click();break;
            case 5:
              if(!has("移出后保持仅归档")||cards().length!==3||!cards().every(c=>trashKeys.includes(c.dataset.scope)&&c.textContent.includes("已扔进垃圾桶")))return;
              click("QQ");break;
            case 6: if(cards().length)return;click("微信");click("私聊");break;
            case 7: if(cards().length)return;click("群聊");break;
            case 8: if(cards().length!==3)return;search(trashKeys[0]);break;
            case 9:
              if(cards().length!==1||cards()[0].dataset.scope!==trashKeys[0])return;
              cardButton(cards()[0],"移出垃圾桶").click();break;
            case 10: if(!trashTab(2)||cards().length)return;search("");break;
            case 11: if(cards().length!==2)return;click("全选当前筛选（2）");break;
            case 12: if(!has("已选 2 项"))return;click("反选");break;
            case 13: if(!has("已选 0 项"))return;click("全选当前筛选（2）");break;
            case 14: if(!has("已选 2 项"))return;click("批量移出垃圾桶（已选 2）");break;
            case 15:
              if(!trashTab(0)||!normalTab(normalCount)||cards().length)return;
              normalTab(normalCount).click();break;
          }
          trashStep++;return;
        }
        if(stage===8 && discoveryStep<3){
          const discTab = n => buttons.find(b => b.textContent==="待处理新发现 ("+n+")");
          const normalTab = n => buttons.find(b => b.textContent==="正常列表 ("+n+")");
          if(discoveryStep===0){
            if(!trashKeys.every(key=>cards().some(c=>c.dataset.scope===key&&[...c.querySelectorAll("summary button")].some(b=>b.textContent==="开启监控"))))return;
            if(!discTab(2)||!has("新发现会话"))return;
            dom.m6Trash="seen";discTab(2).click();
          }else if(discoveryStep===1){
            if(cards().length!==2||!has("微信会话将自动同步至采集黑名单")||!buttons.some(b=>b.textContent==="标记已知晓"))return;
            cards()[0].querySelector('summary input').click();
          }else{
            if(!has("批量开启监控（已选 1）")||!has("批量标记已知晓（已选 1）"))return;
            normalTab(normalCount).click();
          }
          discoveryStep++;return;
        }
        if(stage===8){
          if(!has("新发现会话")||cards().length!==40)return;
          click("显示更多");stage++;return;
        }
        if(stage===9){
          if(cards().length!==80)return;
          click("私聊");stage++;return;
        }
        if(stage===10){
          if(cards().length!==2||!cards().every(c=>c.textContent.includes("QQ 私聊")))return;
          if(!cards().every(c=>c.textContent.includes("仅归档") && c.textContent.includes("无待处理窗口")))return;
          const notice=buttons.find(b=>b.textContent==="已知晓")?.closest("section");
          if(!notice?.textContent.includes("仅归档 · 0 Token")||notice.textContent.includes("拉黑"))return;
          click("已知晓");stage++;return;
        }
        if(stage===11){
          if(!has("1 个新会话"))return;
          const enable=buttons.find(b=>b.textContent==="已知晓")?.parentElement.querySelectorAll("button");
          const action=[...(enable??[])].find(b=>b.textContent==="开启监控");
          if(!action)return;
          action.click();stage++;return;
        }
        if(stage===12){
          if(has("新发现会话")||!buttons.some(b=>b.textContent==="待处理新发现 (0)")||!cards().some(c=>c.textContent.includes("监控中")))return;
          click("未监控");stage++;return;
        }
        if(stage===13){
          if(cards().length!==1 || cards()[0].open || !cards()[0].textContent.includes("仅归档") ||
            !cards()[0].textContent.includes("测试好友甲"))return;
          click("开启监控");stage++;return;
        }
        if(stage===14){
          if(cards().length)return;
          dom.m6Discovery="seen";click("全部状态");click("全部");click("QQ");stage++;return;
        }
        if(stage>=22){
          if(stage===22){
            if(!document.querySelector('[data-settings-section="models"]')||!document.querySelector('[data-provider-manager="1"]'))return;
            const testBtn=document.querySelector('[data-setting-slot="group_notes"] button');
            if(!testBtn||testBtn.disabled)return;
            testBtn.click();stage++;return;
          }
          if(stage===23){
            if(!shown("已连通")&&!shown("连通正常"))return;
            click("我是谁（主人身份）");stage++;return;
          }
          if(stage===24){
            if(!document.querySelector('[data-settings-section="owner"]'))return;
            click("要紧信息提醒");stage++;return;
          }
          if(stage===25){
            if(!document.querySelector('[data-settings-section="urgent"]'))return;
            click("发送测试要紧提醒");stage++;return;
          }
          if(stage===26){
            if(!document.querySelector('[data-urgent-test-result="1"]')||!shown("Windows 桌面弹窗"))return;
            click("采集与预算");stage++;return;
          }
          if(stage===27){
            if(!document.querySelector('[data-settings-section="capture"]'))return;
            click("连接与状态");stage++;return;
          }
          if(stage===28){
            if(!document.querySelector('[data-settings-section="connections"]'))return;
            dom.m6Settings="seen";click("会话与采集");stage++;return;
          }
          if(stage===29){
            const c=cards().find(el=>el.dataset.scope==="qq|fixture|group|one");
            if(!c)return;
            if(!c.open){c.open=true;return}
            if(c.querySelector('select[name="budget"]')?.options[0]?.text.includes("30000"))clearInterval(watch);
          }
          return;
        }
        const card=cards().find(c=>c.dataset.scope==="qq|fixture|group|one");
        if(!card)return;
        if(!card.open){card.open=true;return}
        const form=card.querySelector('select[name="tier"]')?.form;
        if(!form)return;
        if(stage===15){choose(form,"tier","5m");stage++;return}
        if(stage===16){
          if(form.elements.daily)return;
          choose(form,"tier","daily");stage++;return;
        }
        if(stage===17){
          if(form.elements.daily?.value!=="21:30")return;
          const other = [...form.querySelectorAll('input[name="group_ids"]')].find(box=>box.labels[0].textContent==="批量主题");
          if(!other || other.checked)return;
          other.click();
          choose(form,"tier","custom");form.querySelector('button[aria-pressed]').click();choose(form,"budget","__custom__");stage++;return;
        }
        if(stage===18){
          if(form.elements.daily || form.elements.custom_budget?.min!=="1000" || !form.elements.group_name || !form.elements.minutes)return;
          form.elements.minutes.value="7";form.elements.group_name.value="内联主题";form.elements.group_kind.value="课程";
          choose(form,"budget","__unlimited__");stage++;return;
        }
        if(stage===19){if(form.elements.custom_budget)return;form.requestSubmit();stage++;return}
        if(stage===20){
          if(!form.elements.budget.options[0].text.includes("无上限")||form.elements.minutes?.value!=="7"||
             !["内联主题","课程","批量主题"].every(n=>[...form.querySelectorAll('input[name="group_ids"]:checked')].some(c=>c.labels[0].textContent===n)))return;
          dom.m6Custom="seen";choose(form,"budget","30000");form.requestSubmit();stage++;return;
        }
        if(stage===21 && form.elements.budget.options[0].text.includes("30000")){
          dom.m6Saved="seen";click("设置");stage++;return;
        }
      },30)
    }} }});`;
  const hasV3React = (() => { try { installed.resolve(uiReact + "/client"); return true; } catch { return false; } })();
  const rawList = hasV3React
    ? [
      { id: modules, inject: [], file: installed.resolve(modules + "/client"), phase: "bootstrap" },
      { id: uiReact, inject: [], immediately: true, file: installed.resolve(uiReact + "/client"), phase: "application" },
      { id: uiSlots, inject: [], immediately: true, file: installed.resolve(uiSlots + "/client"), phase: "application" },
      { id: renderer, inject: [modules], immediately: true, file: installed.resolve(renderer + "/client"), phase: "application" },
      { id: fixture, inject: [renderer], file: null, phase: "application" },
      { id, inject: [renderer], file: local.resolve(id + "/client"), phase: "application" },
    ]
    : [
      { id: modules, inject: [], file: installed.resolve(modules + "/client"), phase: "bootstrap" },
      { id: renderer, inject: [], file: installed.resolve(renderer + "/client"), phase: "application" },
      { id: fixture, inject: [renderer], file: null, phase: "application" },
      { id, inject: [renderer], file: local.resolve(id + "/client"), phase: "application" },
    ];
  const entries = rawList.map(e => ({
    id: e.id, inject: e.inject, ...(e.immediately ? { immediately: true } : {}), rev: "m6",
    url: "/m6/??" + e.id + "/client.js&rev=m6",
  }));
  const graph = { rev: "m6", entries, batches: entries.map((e, i) => ({ entries: [e.id], rev: e.rev, url: e.url, phase: rawList[i].phase })) };
  const { bootInjections } = await pkg("dsh-client-modules");
  const { renderIndexInjections } = await pkg("dsh-host-webserver");
  const index = installed.resolve("@deepseek-ai/dsh-web-frontend/dist/index.html");
  const html = renderIndexInjections(readFileSync(index, "utf8"), [{ kind:"global", name:"m6Specs", value: specs }, ...bootInjections(graph)]);
  const resources = new Map([["/", ["text/html;charset=utf-8", html]]]);
  entries.forEach((e, i) => {
    const file = rawList[i].file;
    resources.set(e.url, ["text/javascript", file ? readFileSync(file) : fixtureJs]);
    if (file) {
      const dir = join(file, "..");
      for (const chunk of readdirSync(dir).filter(f => /^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$/.test(f))) {
        resources.set("/m6/" + e.id + "/" + chunk, ["text/javascript", readFileSync(join(dir, chunk))]);
      }
    }
  });
  const assets = join(index,"..","assets");
  for (const file of readdirSync(assets).filter(f=>/\.(js|css)$/.test(f)))
    resources.set("/assets/"+file,[file.endsWith(".js")?"text/javascript":"text/css",readFileSync(join(assets,file))]);
  let incoming = false;
  const batchRequests = [];
  const server = createServer(async (req,res) => {
    if (req.url === "/?room-check") return res.writeHead(200, { "content-type":"text/html;charset=utf-8" }).end(html);
    if (req.url.startsWith("/api/dafeiyu/feiyu-room/") || req.url.startsWith("/api/dafeiyu/living-") || req.url.startsWith("/api/dafeiyu/proactive/") || req.url.startsWith("/api/dafeiyu/drafts")) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const reply = await roomFetch(req.url.slice("/api/dafeiyu/".length),
        { method: req.method, body: req.method === "POST" ? Buffer.concat(chunks) : undefined,
          headers: req.headers.range ? { Range:req.headers.range } : {} });
      const headers = {};
      for (const name of ["content-type","accept-ranges","content-range"]) if (reply.headers.has(name)) headers[name] = reply.headers.get(name);
      res.writeHead(reply.status, headers).end(Buffer.from(await reply.arrayBuffer()));
      return;
    }
    if (req.url === "/api/dafeiyu/wechat-window" || req.url === "/api/dafeiyu/soul-chat" || req.url === "/api/dafeiyu/overview" || req.url.startsWith("/api/dafeiyu/overview?scope=") || req.url === "/api/dafeiyu/usage-warnings" ||
        req.url === "/api/dafeiyu/settings" || req.url === "/api/dafeiyu/desktop" ||
        (req.method === "POST" && ["/api/dafeiyu/soul-chat/cancel", "/api/dafeiyu/soul-chat/compact"].includes(req.url)) ||
        (req.method === "POST" && ["/api/dafeiyu/main-session", "/api/dafeiyu/desktop/read", "/api/dafeiyu/policy", "/api/dafeiyu/policies-batch", "/api/dafeiyu/policy-trash", "/api/dafeiyu/group", "/api/dafeiyu/coord-reset", "/api/dafeiyu/policy-monitor", "/api/dafeiyu/policy-ack", "/api/dafeiyu/settings/test-model", "/api/dafeiyu/settings/test-urgent", "/api/dafeiyu/settings/provider", "/api/dafeiyu/settings/provider-delete", "/api/dafeiyu/settings/fetch-models", "/api/dafeiyu/settings/apply-budget", "/api/dafeiyu/roster-action"].includes(req.url))) {
      try {
        const body = [];
        for await (const chunk of req) body.push(chunk);
        const route = req.url.slice("/api/dafeiyu/".length);
        const payload = req.method === "POST" ? JSON.parse(Buffer.concat(body).toString()) : null;
        const before = route === "policies-batch" ? await get("policies") : null;
        const saved = payload ? await post(route, payload) : await get(route);
        if (before) batchRequests.push({ payload, before, after: await get("policies"), result: saved });
        if (!incoming && req.method === "GET" && route === "soul-chat" && saved.messages.some(m => m.fast_path)) {
          incoming = true;
          // This new message is absent from this response. Only the active tab's next poll can show it.
          await incomingClawbot();
        }
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(saved));
      } catch { res.writeHead(500).end(); }
      return;
    }
    const item = resources.get(req.url) ?? resources.get(req.url.split("?", 1)[0]);
    if (!item) return res.writeHead(404).end();
    res.writeHead(200, { "content-type":item[0] }).end(item[1]);
  });
  const port = await listen(server);
  const collector = setInterval(() => {
    let command;
    try { command = JSON.parse(readFileSync(join(directory, "window-control.json"), "utf8")); }
    catch { return; }
    if (command.id === windowState.last_command_id) return;
    actions.push(command.action);
    windowState.last_command_id = command.id;
    windowState.last_result = "ok";
    if (command.action === "set_taskbar_toggle") windowState.taskbar_toggle_enabled = command.enabled;
    else windowState.mode = command.action === "to_primary" ? "primary" : "offscreen";
    publish();
  }, 20);
  try {
    const {stdout} = await promisify(execFile)(process.env.M6_BROWSER, ["--headless","--disable-gpu","--disable-extensions",
      "--disable-background-networking","--no-first-run","--no-default-browser-check","--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1","--user-data-dir="+join(process.cwd(),"chromium"),
      "--window-size=1280,961","--virtual-time-budget=34000","--dump-dom","http://127.0.0.1:"+port], {timeout:30000,maxBuffer:4194304,windowsHide:true});
    assert.match(stdout, /data-m6-workbench="seen"/, stdout.match(/<html[^>]*>/)?.[0] + stdout.slice(-800));
    const fit = stdout.match(/data-m6-fit="(-?\d+)\/(-?\d+)"/);
    assert.ok(fit && Number(fit[1]) >= 0 && Number(fit[2]) <= 720, "1280×720 chat composer must stay on the first screen: " + fit?.[0]);
    for (const marker of ["markdown", "filter", "controls", "soul"]) {
      assert.match(stdout, new RegExp('data-m6-' + marker + '="seen"'), stdout.match(/<html[^>]*>/)?.[0] + stdout.slice(-2000));
    }
    const settings = await get("settings");
    assert.equal(settings.settings.soul.tool_permissions.manage_todos, false);
    assert.equal(settings.settings.soul.tool_permissions.manage_conversations, true);
    assert.equal(settings.settings.soul.show_tool_traces, false);
    assert.equal(settings.settings.soul.busy_ack_seconds, 7);
    assert.deepEqual(settings.settings.soul.quick_prompts, ["合成快捷提问", "第二个提示"]);
    assert.deepEqual(settings.soul_default_model, { provider: "probe-soul", model: "soul" });
    assert.match(stdout, /data-m6-window="seen"/, stdout.match(/<html[^>]*>/)?.[0]);
    assert.match(stdout, /data-m6-services="seen"/);
    assert.match(stdout, /data-m6-health="seen"/);
    assert.match(stdout, /data-m6-notifications="seen"/);
    assert.deepEqual(actions, ["toggle", "to_primary", "to_offscreen", "set_taskbar_toggle"]);
    assert.deepEqual(stdout.match(/data-m6-slots="([^"]*)"/)?.[1].split(","),Object.keys(specs),stdout.slice(-1600));
    for (const marker of ["chat", "quick", "enter", "renew", "custom", "discovery", "saved", "settings"]) assert.match(stdout, new RegExp('data-m6-' + marker + '="seen"'), stdout.match(/<html[^>]*>/)?.[0] + stdout.slice(-1000));
    assert.doesNotMatch(stdout, /data-m6-jump="yes"/);
    assert.match(stdout, /data-m6-usage="seen"/);
    assert.doesNotMatch(stdout, /name="daily"/);
    assert.match(stdout,/采集断档<\/h3>/,stdout.slice(-1600));
    assert.match(stdout,/<strong style="color: rgb\(192, 57, 50\);">断档 · fixture/);
    assert.match(stdout, /<option value="30000">重要 · 30000<\/option>/);
    assert.match(stdout, /<option value="15000">普通 · 15000<\/option>/);
    assert.match(stdout, /当前额度 · 30000<\/option>/);
    assert.match(stdout, /data-m6-batch="seen"/);
    assert.match(stdout, /data-m6-trash="seen"/);
    assert.equal(batchRequests.length, 4);
    const keys = ["wechat|zzz|group|directory-0", "wechat|zzz|group|directory-1"];
    const [budget, daily, added, cleared] = batchRequests;
    assert.deepEqual(added.payload.patch, { group_hint_mode: "add", group_ids: ["gp_policy"] });
    assert.deepEqual(cleared.payload.patch, { group_hint_mode: "clear" });
    assert.deepEqual(budget.payload, { scope_keys: keys, patch: { daily_token_limit: 23017 } });
    assert.deepEqual(budget.result, { updated_count: 2, group_id: null });
    assert.deepEqual(daily.payload, { scope_keys: keys, patch: { monitoring: "enable", tier: "daily", daily_run_hhmm: "04:15",
      daily_token_limit: null, group_hint_mode: "replace", group_ids: [], new_group: { name: "批量主题", topic_kind: "课程" }, allow_memory_write: false,
      allow_urgent_check: false, discovery_acknowledged: true } });
    assert.equal(daily.result.updated_count, 2);
    assert.match(daily.result.group_id, /^gp_/);
    for (const [i, old] of budget.before.entries()) {
      const next = budget.after[i], last = daily.after[i];
      if (!keys.includes(old.scope_key)) {
        assert.deepEqual(next, old);
        assert.deepEqual(last, old);
        assert.deepEqual(added.after[i], old); assert.deepEqual(cleared.after[i], old);
      } else {
        assert.deepEqual(next, { ...old, daily_token_limit: 23017, policy_version: old.policy_version + 1, updated_at: next.updated_at });
        assert.deepEqual(added.after[i].group_ids, [daily.result.group_id, "gp_policy"]);
        assert.deepEqual(cleared.after[i].group_ids, []);
        assert.deepEqual(last, { ...next, group_id: daily.result.group_id, group_ids: [daily.result.group_id], tier: "daily", delay_s: 0, daily_run_hhmm: "04:15",
          allow_extract: true, daily_token_limit: null, allow_memory_write: false, allow_urgent_check: false,
          discovery_acknowledged: 1, policy_version: next.policy_version + 1, updated_at: last.updated_at });
      }
    }
    await checkRoom(port, ping, seedProactiveCard);
    return Object.keys(specs);
  } finally { clearInterval(collector); await close(server); }
}
