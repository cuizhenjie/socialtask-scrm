#!/usr/bin/env python3
"""Exercise the real Next.js workbench against test-next-runtime's disposable bot database."""
import os
import time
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
    expect(page.get_by_role("heading", name="群聊信息")).to_be_visible()
    expect(page.get_by_role("button", name="发送至群聊")).to_be_disabled()
    linked = stream.locator(".chat-message").filter(has_text="第一位成员的请求")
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
    expect(page.locator(".related-ticket").filter(has_text=title)).to_be_visible()
    expect(source.get_by_role("link",name="查看关联工单",exact=False)).to_be_visible()
    expect(source.get_by_role("button")).to_have_count(0)
    page.get_by_label("回复内容").fill("合成群聊回复已入队")
    page.get_by_role("button",name="发送至群聊").click()
    queued = stream.locator(".chat-message").filter(has_text="合成群聊回复已入队")
    expect(queued).to_contain_text("已入队 · 等待发送")
    page.screenshot(path=str(out/"机器人回复入队.png"),animations="disabled")
    page.set_viewport_size({"width":390,"height":844})
    expect(page.get_by_role("button",name="返回会话列表")).to_be_visible()
    page.wait_for_function("document.documentElement.scrollWidth <= innerWidth + 1", timeout=5000)
    send_button = page.get_by_role("button",name="发送至群聊")
    expect(send_button).to_be_in_viewport(ratio=1, timeout=5000)
    send = send_button.bounding_box()
    assert send and send["y"]+send["height"] <= 845, f"群聊发送按钮须留在首屏，包括通知提示可见时 {send}"
    page.screenshot(path=str(out/"机器人群聊移动端.png"),animations="disabled")
    page.get_by_role("button",name="返回会话列表").click()
    expect(page.locator(".inbox-list")).to_be_visible()
    page.set_viewport_size({"width":1440,"height":960})
    page.goto(base + "/admin/settings")
    panel = page.locator('section[aria-labelledby="settings-bot"]')
    expect(panel).to_contain_text("配置齐备（未联调）")
    expect(panel).to_contain_text("入站媒体原件留存")
    panel.screenshot(path=str(out/"机器人设置.png"),animations="disabled")
    browser.close()
print("PASS real Chromium: filter bot chats, identify group senders, authorized original download, older-source ticket, pending group reply, mobile navigation and configuration")
