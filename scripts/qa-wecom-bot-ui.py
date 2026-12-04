#!/usr/bin/env python3
"""Exercise the real Next.js workbench against test-next-runtime's disposable bot database."""
import base64
import io
import os
import re
import time
import wave
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

base = os.environ["QA_WEB_URL"]
url = urlsplit(base)
if os.environ.get("QA_CONFIRM_DISPOSABLE") != "YES" or url.scheme != "http" or url.hostname != "127.0.0.1" or not url.port:
    raise SystemExit("Loopback-only fixture required")
out = Path(os.environ.get("QA_WECOM_UI_DIR", "/tmp/socialtask-wecom-ui"))
out.mkdir(parents=True, exist_ok=True)
with sync_playwright() as pw:
    browser = pw.chromium.launch(
        executable_path=os.environ.get("QA_CHROMIUM") or None, headless=True,
        args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--no-zygote", "--single-process"],
    )
    page = browser.new_page(viewport={"width": 1440, "height": 960}, locale="zh-CN", reduced_motion="reduce")
    page.route("**/*", lambda route:route.continue_() if urlsplit(route.request.url).netloc==url.netloc else route.abort())
    page.goto(base + "/login")
    page.get_by_placeholder("请输入账号").fill(os.environ["QA_ADMIN_USERNAME"])
    page.get_by_placeholder("请输入密码").fill(os.environ["QA_ADMIN_PASSWORD"])
    page.get_by_role("button", name="登录系统").click()
    expect(page).to_have_url(base + "/admin",timeout=15000)
    page.goto(base + "/admin/messages")
    page.get_by_label("筛选消息渠道").select_option("WECOM_BOT")
    page.get_by_label("搜索企业微信成员").fill("qa_workbench_chat")
    page.get_by_role("button", name="搜索", exact=True).click()
    expect(page.locator(".inbox-item")).to_have_count(3)
    page.locator(".inbox-item").filter(has_text="[发送媒体]").click()
    stream = page.get_by_label("消息记录")
    expect(stream.get_by_text("sender_one · TEXT",exact=True).first).to_be_visible()
    details = page.get_by_role("button", name="会话详情")
    expect(page.get_by_role("heading", name="群聊信息")).to_be_hidden()
    details.click()
    dialog = page.get_by_role("dialog", name="会话详情")
    expect(dialog.get_by_role("heading", name="群聊信息")).to_be_visible()
    dialog.get_by_role("button", name="关闭").click()
    expect(page.get_by_role("button", name="发送至群聊")).to_be_disabled()
    linked = stream.locator(".chat-message").filter(has_text="第一位成员的请求")
    card = linked.locator(".wecom-ticket-card")
    expect(card.get_by_role("heading", name="从指定群消息建单")).to_be_visible()
    expect(card.get_by_text("工作台合成执行人", exact=True)).to_be_visible()
    expect(card.get_by_text("截止时间", exact=True)).to_be_visible()
    expect(linked.get_by_role("link",name="查看关联工单",exact=False)).to_be_visible()
    expect(linked.get_by_role("button")).to_have_count(0)
    source = stream.locator(".chat-message").filter(has_text="尚待派发的工作台请求")
    download = stream.get_by_role("link",name="下载 fixture-workbench.bin",exact=False)
    response = page.request.get(base + download.get_attribute("href"))
    assert response.ok and response.body()==b"retained fixture bytes"
    page.screenshot(path=str(out/"机器人群聊工作台.png"),animations="disabled")
    source.get_by_role("button").click()
    form = page.get_by_role("dialog",name="从机器人消息创建工单")
    expect(form.get_by_label("工单说明")).to_have_value("尚待派发的工作台请求")
    title = "工作台浏览器机器人建单-" + str(time.time_ns())
    form.get_by_label("标题").fill(title)
    form.get_by_label("执行人员").select_option(label="工作台合成执行人")
    form.get_by_role("button",name="创建工单",exact=True).click()
    details.click()
    expect(dialog.locator(".related-ticket").filter(has_text=title)).to_be_visible()
    page.keyboard.press("Escape")
    expect(source.get_by_role("link",name="查看关联工单",exact=False)).to_be_visible()
    expect(source.get_by_role("button")).to_have_count(0)
    reply = page.get_by_role("textbox", name="回复内容")
    send_button = page.get_by_role("button", name="发送至群聊")
    composer = page.get_by_role("form", name="回复会话")
    expect(composer.get_by_role("combobox")).to_have_count(0)
    reply.fill("上午确认")
    reply.evaluate("(e) => e.setSelectionRange(2, 2)")
    composer.get_by_role("button", name="插入表情").click()
    page.get_by_role("button", name="赞 👍").click()
    expect(reply).to_have_value("上午👍确认")
    expect(reply).to_be_focused()
    reply.press("Enter")
    expect(stream.get_by_text("上午👍确认", exact=True)).to_be_visible()
    expect(reply).to_have_value("")
    reply.fill("字" * 700)
    expect(send_button).to_be_disabled()
    expect(composer.get_by_role("alert")).to_contain_text("2048")
    reply.fill("合成群聊回复已入队")
    reply.dispatch_event("keydown", {"key":"Enter","isComposing":True,"bubbles":True})
    reply.press("Shift+Enter")
    expect(reply).to_have_value("合成群聊回复已入队\n")
    reply.press("Enter")
    queued = stream.locator(".chat-message").filter(has_text="合成群聊回复已入队")
    expect(queued).to_contain_text("已入队 · 等待发送")
    expect(reply).to_have_value("")
    expect(reply).to_be_focused()
    page.screenshot(path=str(out/"机器人回复入队.png"),animations="disabled")

    # The backend stores each attachment as its own WeCom message; a caption draft
    # must survive both removing an attachment and sending one successfully.
    draft = "这段文字留作下一条回复"
    picker = composer.locator('input[type="file"]')
    reply.fill(draft)
    page.locator(".inbox-item").filter(has_text="机器人单聊").click()
    expect(reply).to_have_value("")
    generated = stream.locator(".chat-line.outbound .wecom-ticket-card").filter(has_text="从指定群消息建单")
    expect(generated.get_by_text("提交结果",exact=True)).to_be_visible()
    expect(generated.get_by_role("link", name="查看关联工单",exact=False)).to_be_visible()
    generated.screenshot(path=str(out/"企微工单卡片.png"),animations="disabled")
    page.locator(".inbox-item").filter(has_text="机器人群聊").filter(has_not_text="历史").click()
    expect(reply).to_have_value(draft)
    with page.expect_file_chooser() as chooser:
        composer.get_by_role("button", name="添加附件").click()
    chooser.value.set_files({"name":"tiny.txt","mimeType":"text/plain","buffer":b"tiny"})
    expect(composer.get_by_role("alert")).to_be_visible()
    expect(composer.get_by_role("button", name=re.compile("发送附件"))).to_be_disabled()
    composer.get_by_role("button", name="移除附件", exact=False).click()
    expect(reply).to_have_value(draft)
    # A pasted screenshot can be attached without opening a menu. Check both clipboard
    # and drop entry points, which browsers expose as DataTransfer FileLists.
    for event_type in ("paste", "drop"):
        reply.evaluate("""(e, type) => {
            const transfer = new DataTransfer();
            transfer.items.add(new File(['copied-file'], '粘贴文件.txt', {type:'text/plain'}));
            const event = type === 'paste'
                ? new ClipboardEvent(type,{clipboardData:transfer,bubbles:true,cancelable:true})
                : new DragEvent(type,{dataTransfer:transfer,bubbles:true,cancelable:true});
            e.dispatchEvent(event);
        }""", event_type)
        expect(composer.get_by_text("粘贴文件.txt", exact=True)).to_be_visible()
        composer.get_by_role("button", name="移除附件").click()
    wav = io.BytesIO()
    with wave.open(wav, "wb") as writer:
        # The source exceeds both channel upload limits. Only the short encoded
        # AMR is uploaded, so the resulting voice message should still succeed.
        writer.setparams((2, 2, 48000, 0, "NONE", "not compressed"))
        writer.writeframes(bytes(30 * 48000 * 2 * 2))
    for name, mime, data, kind in [
        ("qa.png", "application/octet-stream", base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO0C/wAAAABJRU5ErkJggg=="), "IMAGE"),
        ("qa.amr", "audio/amr", b"#!AMR\n" + bytes(13), "VOICE"),
        ("qa-converted.wav", "audio/wav", wav.getvalue(), "VOICE"),
        ("qa-unsupported.wav", "audio/wav", b"unsupported audio fixture", "FILE"),
        ("qa.mp4", "video/mp4", (Path(__file__).parent / "fixtures" / "chat-video.mp4").read_bytes(), "VIDEO"),
        ("qa.txt", "text/plain", b"qa document", "FILE"),
    ]:
        picker.set_input_files({"name":name,"mimeType":mime,"buffer":data})
        expect(composer.get_by_text(name, exact=False).first).to_be_visible()
        if name == "qa-unsupported.wav":
            expect(composer.get_by_text("以文件发送", exact=False)).to_be_visible()
        with page.expect_response(lambda r:r.url.endswith("/reply-media") and r.request.method=="POST") as result:
            composer.get_by_role("button", name=re.compile("发送")).click()
        assert result.value.ok, (kind, result.value.status)
        assert result.value.json()["message_type"] == kind
        delivered_name = result.value.json()["media_filename"]
        sent_message = stream.locator(".chat-message").filter(has_text=delivered_name).last
        expect(sent_message).to_be_visible()
        if kind == "IMAGE":
            image = sent_message.get_by_role("img", name=delivered_name)
            expect(image).to_be_visible()
            page.wait_for_function("(img) => img.naturalWidth > 0", arg=image.element_handle())
        if kind in ("VOICE", "VIDEO"):
            player = sent_message.locator("audio" if kind == "VOICE" else "video")
            expect(player).to_be_visible()
            page.wait_for_function("(player) => player.readyState >= 1 && player.duration > 0", arg=player.element_handle())
        expect(reply).to_have_value(draft)
    expect(stream.get_by_text(draft, exact=True)).to_have_count(0)
    history_route = "**/api/proxy/wecom/inbox/conversations/*/messages"
    page.route(history_route, lambda route:route.fulfill(status=503, json={"error":"模拟历史暂不可读"}), times=1)
    reply.press("Enter")
    expect(page.get_by_role("alert").filter(has_text="模拟历史暂不可读")).to_be_visible()
    expect(stream.get_by_text(draft, exact=True)).to_be_visible()
    page.get_by_role("button",name="刷新当前会话").click()
    expect(page.get_by_role("alert").filter(has_text="模拟历史暂不可读")).to_be_hidden()
    expect(stream.get_by_text(draft, exact=True)).to_have_count(1)

    # The server can accept a reply before the connection that returns the
    # receipt fails. Retrying the same draft must recover that original receipt.
    receipts = []
    def lose_first_receipt(route):
        accepted = route.fetch()
        assert accepted.ok
        receipts.append(accepted.json()["id"])
        route.fulfill(status=503, json={"error":"模拟发送回执丢失"})

    page.route("**/api/proxy/wecom/inbox/conversations/*/reply", lose_first_receipt, times=1)
    retry_text = "重试后只出现一次"
    reply.fill(retry_text)
    reply.press("Enter")
    expect(composer.get_by_role("alert")).to_contain_text("模拟发送回执丢失")
    expect(reply).to_have_value(retry_text)
    with page.expect_response(lambda r:r.ok and r.url.endswith("/reply")) as recovered:
        reply.press("Enter")
    assert receipts == [recovered.value.json()["id"]]
    expect(stream.get_by_text(retry_text, exact=True)).to_have_count(1)
    media = {"name":"retry.txt", "mimeType":"text/plain", "buffer":b"one uploaded copy"}
    media_route = "**/api/proxy/wecom/inbox/conversations/*/reply-media"
    page.route(media_route, lose_first_receipt, times=1)
    picker.set_input_files(media)
    composer.get_by_role("button",name=re.compile("发送附件")).click()
    expect(composer.get_by_role("alert")).to_contain_text("模拟发送回执丢失")
    picker.set_input_files(media)
    with page.expect_response(lambda r:r.ok and r.url.endswith("/reply-media")) as recovered_media:
        composer.get_by_role("button",name=re.compile("发送附件")).click()
    assert recovered_media.value.json()["id"] == receipts[-1]
    expect(stream.locator(".chat-message").filter(has_text="retry.txt")).to_have_count(1)
    page.set_viewport_size({"width":390,"height":844})
    expect(page.get_by_role("button",name="返回会话列表")).to_be_visible()
    page.wait_for_function("document.documentElement.scrollWidth <= innerWidth + 1", timeout=5000)
    expect(send_button).to_be_in_viewport(ratio=1, timeout=5000)
    send = send_button.bounding_box()
    assert send and send["y"]+send["height"] <= 845, f"群聊发送按钮须留在首屏，包括通知提示可见时 {send}"
    page.screenshot(path=str(out/"机器人群聊移动端.png"),animations="disabled")
    page.get_by_role("button",name="返回会话列表").click()
    expect(page.locator(".inbox-list")).to_be_visible()
    page.set_viewport_size({"width":1440,"height":960})
    # A reply can finish after a CorpID change makes the open conversation inaccessible.
    group_item = page.locator(".inbox-item").filter(has_text="机器人群聊").filter(has_not_text="历史")
    group_item.click()
    held = []
    delayed_text = "会话失效前的在途回执"
    page.route("**/api/proxy/wecom/inbox/conversations/*/reply",lambda route:held.append(route),times=1)
    reply.fill(delayed_text)
    with page.expect_request(lambda r:r.url.endswith("/reply") and r.method=="POST"):
        reply.press("Enter")
    page.route(history_route, lambda route:route.fulfill(status=404,json={"error":"会话不存在"}),times=1)
    expect(page.get_by_text("此会话已不可访问，请刷新会话列表。")).to_be_visible(timeout=12000)
    expect(page.get_by_role("textbox",name="回复内容")).to_have_count(0)
    thread_id = int(urlsplit(held[0].request.url).path.split("/")[-2])
    held[0].fulfill(status=200,json={"id":2147483640,"conversation_id":thread_id,"direction":"OUTBOUND",
        "delivery_status":"PENDING","message_type":"TEXT","content":delayed_text})
    page.get_by_role("button",name="搜索",exact=True).click()
    group_item.click()
    expect(reply).to_have_value("")
    expect(reply).to_be_editable()
    expect(stream.get_by_text(delayed_text,exact=True)).to_have_count(0)
    ticket_route = "**/api/proxy/wecom/inbox/conversations/*/tickets"
    stream.get_by_role("button",name=re.compile("从消息 #")).last.click()
    form = page.get_by_role("dialog",name="从机器人消息创建工单")
    form.get_by_label("执行人员").select_option(label="工作台合成执行人")
    page.route(ticket_route,lambda route:route.fulfill(status=403,json={"error":"无权建单"}),times=1)
    form.get_by_role("button",name="创建工单",exact=True).click()
    expect(form).to_have_count(0)
    expect(reply).to_have_count(0)
    page.get_by_role("button",name="搜索",exact=True).click()
    expect(group_item).to_be_visible()
    page.route(ticket_route,lambda route:route.fulfill(status=403,json={"error":"无权查看工单"}),times=1)
    group_item.click()
    expect(page.get_by_text("此会话已不可访问，请刷新会话列表。")).to_be_visible()
    expect(reply).to_have_count(0)
    page.goto(base + "/admin/settings")
    app_panel = page.locator('section[aria-labelledby="settings-wecom"]')
    expect(app_panel.get_by_role("switch", name="发送应用消息")).to_be_visible()
    expect(app_panel.get_by_label("应用 Secret")).to_have_count(0)
    page.get_by_text("智能机器人与部署诊断", exact=True).click()
    panel = page.locator('section[aria-labelledby="settings-bot"]')
    expect(panel).to_contain_text("长连接已认证")
    expect(panel).to_contain_text("入站媒体原件留存")
    app_panel.evaluate("e=>e.scrollIntoView({block:'center'})")
    app_panel.screenshot(path=str(out/"可选自建应用.png"),animations="disabled")
    page.evaluate("window.scrollTo(0, 0)")
    page.screenshot(path=str(out/"机器人设置.png"),animations="disabled")
    browser.close()
print("PASS Chromium: linked ticket cards, IM text and emoji, paste/drop, PNG preview, AMR and WAV voice playback, audio file fallback, MP4 playback, draft retention, retry and mobile navigation")
