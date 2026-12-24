"""Drive production Python adapter entry points against the temporary M1 + M5 host."""
import asyncio
import json
import os
from pathlib import Path
import sys
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

REPO = Path(__file__).resolve().parents[4]
ROOT = Path.cwd()
PORT = int(os.environ["M5_TEST_PORT"])
BASE = f"http://127.0.0.1:{PORT}"


async def qq():
    import aiohttp
    from test_capture import main, Config, Event, star_tools

    config = Config(group_ids=["4321"])
    config.config_path = ROOT / "qq.json"
    config.config_path.write_text(json.dumps(dict(base_url=BASE, token_file=str(ROOT / "owner.token"))), encoding="utf8")
    with patch.object(star_tools, "get_data_dir", return_value=ROOT, create=True):
        plugin = main.DafeiyuQQ(None, config)
        plugin.pending.mkdir()
        await plugin.capture_group(Event("合成 QQ 群原文", kind="group", sender="5678"))
        plugin.main_account_id = "2468"
        plugin.main_bot = SimpleNamespace(_wsr_api_clients={})
        plugin.observe_main(1000)
        plugin.main_bot._wsr_api_clients["2468"] = object()
        plugin.observe_main(1120)
        [gap] = plugin.pending.glob("gap-*.json")
        payload = gap.read_bytes()
        async with aiohttp.ClientSession() as client:
            assert await plugin.flush(client) is None
            gap.write_bytes(payload)
            assert await plugin.flush(client) is None
            rich = dict(post_type="message", message_type="private", self_id=2468, user_id=1357,
                        time=1795800001, message_id=88, message=[
                            {"type": "reply", "data": {"id": "42"}},
                            {"type": "markdown", "data": {"content": "合成正文"}},
                            {"type": "text", "data": {"text": "合成正文"}},
                            {"type": "inline_keyboard", "data": {"rows": [{"buttons": [
                                {"label": "详情", "data": "not part of the summary"}]}]}},
                            {"type": "forward", "data": {"id": "fixture"}},
                            {"type": "json", "data": {"data": '{"meta":{"news":{"title":"合成标题"}}}'}},
                        ])
            for _ in range(2):
                await plugin.capture_main(rich)
                assert await plugin.flush(client) is None
        assert not list(plugin.pending.iterdir())


async def wechat():
    from collector import ChatSession, observe, post_gap

    config = dict(platform="wechat", account_id="screen-account", conversation_type="group", conversation_id="group|甲",
                  title="fixture group", port=PORT, token_file=str(ROOT / "owner.token"))
    session = ChatSession(config, ROOT / "wechat.json")
    session.state["visible"] = []
    observe(session.state, [dict(text="合成微信群原文", author="成员")], config, report_gap=post_gap)
    session.deliver()
    assert not session.state["pending"] and not session.issue
    observe(session.state, [dict(text="无重叠的屏幕", author="另一人")], config, report_gap=post_gap)
    assert len(session.state["unconfirmed_screens"]) == 1

    private = dict(config, conversation_type="private", conversation_id="wechat-peer", sender_id="wechat-peer", title="好友备注")
    contact = ChatSession(private, ROOT / "wechat-private.json")
    observe(contact.state, ["合成微信私聊原文"], private, first_unread=1, capture_method="wxocr-screen")
    contact.deliver()
    assert not contact.state["pending"] and not contact.issue

    frames = [
        ["合成微信私聊原文", "合成同文", "合成同文", "旧安排 Room 305"],
        ["合成微信私聊原文", "合成同文", "合成同文", "日安排 Room305", "合成后续"],
    ]
    for frame in frames:
        observe(contact.state, frame, private)
        contact.deliver()
        observe(contact.state, frame, private)
        assert not contact.state["pending"] and not contact.issue
        assert not contact.state.get("unconfirmed_screens")


async def clawbot():
    import bind
    from astrbot.core.platform.sources.weixin_oc.weixin_oc_adapter import WeixinOCAdapter
    from astrbot.api.star import Context
    from main import DafeiyuClawBot, PLATFORM_ID, StarTools

    config = dict(base_url=BASE, token_file=str(ROOT / "clawbot.token"))
    settings = ROOT / "config/astrbot_plugin_dafeiyu_clawbot_config.json"
    settings.parent.mkdir(exist_ok=True)
    settings.write_text(json.dumps(config), encoding="utf8")
    platform = WeixinOCAdapter({"id":PLATFORM_ID,"weixin_oc_token":"fixture-token","weixin_oc_account_id":"bot",
                                "weixin_oc_user_id":"owner"}, {}, asyncio.Queue())
    with patch.object(bind, "DATA", ROOT):
        assert bind.register_owner(platform.config)
    platform.client.request_json = AsyncMock(return_value={"ret":0})
    context = SimpleNamespace(platform_manager=SimpleNamespace(platform_insts=[platform]), get_config=lambda **kw: {})
    context.get_platform_inst = lambda key: platform if key == PLATFORM_ID else None
    context.send_message = Context.send_message.__get__(context)
    plugin = DafeiyuClawBot(context, config)
    with patch.object(StarTools,"get_data_dir",return_value=ROOT), \
            patch("astrbot.core.platform.astr_message_event.Metric.upload",new_callable=AsyncMock):
        await plugin.initialize()
        try:
            async def reported(status):
                async with asyncio.timeout(10):
                    while not plugin.receipts.execute("SELECT 1 FROM outbound_attempts WHERE status=? AND reported=1",
                                                       (status,)).fetchone():
                        await asyncio.sleep(.015)
            await reported("waiting_context")
            platform.client.request_json.assert_not_awaited()
            events = []
            platform.commit_event = events.append
            message = {"from_user_id":"owner","to_user_id":"bot","message_id":"delivered-before-restart",
                       "context_token":"synthetic","message_type":1,"item_list":[{"type":1,"text_item":{"text":"合成提问"}}]}
            with plugin.receipts:
                plugin.receipts.execute("INSERT INTO delivered VALUES(?,?,?)", ("bot","owner",message["message_id"]))
            await platform._handle_inbound_message(message)
            await plugin.conversation(events[0])
            # This redelivery refreshes context without calling /clawbot/message.
            await reported("platform_accepted")
            await platform._handle_inbound_message(dict(message,message_id="seam-1"))
            await plugin.conversation(events[1])
            await plugin.conversation(events[1])
            messages = [call.kwargs["payload"]["msg"] for call in platform.client.request_json.await_args_list]
            assert all(msg["to_user_id"] == "owner" for msg in messages)
            assert sorted(msg["item_list"][0]["text_item"]["text"] for msg in messages) == sorted(["合成主动推送","回复：合成提问"])
        finally:
            await plugin.terminate()


if __name__ == "__main__":
    channel = sys.argv[1]
    sys.path.insert(0, str(REPO / (channel + "-adapter")))
    (ROOT / "owner.token").write_text("seam-owner", encoding="utf8")
    (ROOT / "clawbot.token").write_text("seam-clawbot", encoding="utf8")
    asyncio.run({"qq":qq, "wechat":wechat, "clawbot":clawbot}[channel]())
    print(channel, "HTTP OK")
