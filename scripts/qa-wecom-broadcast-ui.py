#!/usr/bin/env python3
"""Exercise administrator broadcast in an isolated Next.js fixture."""
import os
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

base = os.environ["QA_WEB_URL"]
url = urlsplit(base)
if os.environ.get("QA_CONFIRM_DISPOSABLE") != "YES" or url.scheme != "http" or url.hostname != "127.0.0.1" or not url.port:
    raise SystemExit("Loopback-only fixture required")
out = Path(os.environ.get("QA_WECOM_UI_DIR", "/tmp/socialtask-wecom-ui"))
out.mkdir(parents=True, exist_ok=True)
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get("QA_CHROMIUM") or None, headless=True)
    page = b.new_page(viewport={"width":1440,"height":960},locale="zh-CN",reduced_motion="reduce")
    page.route("**/*",lambda route:route.continue_() if urlsplit(route.request.url).netloc == url.netloc else route.abort())
    page.goto(base+"/login")
    page.get_by_placeholder("请输入账号").fill(os.environ["QA_ADMIN_USERNAME"])
    page.get_by_placeholder("请输入密码").fill(os.environ["QA_ADMIN_PASSWORD"])
    page.get_by_role("button",name="登录系统").click()
    expect(page).to_have_url(base+"/admin", timeout=12000)
    page.goto(base+"/admin/messages")
    # These accepted app messages were sent by the disposable transport scenario.
    # Reload drops all client file receipts; playback must now use the authenticated API.
    page.reload()
    page.get_by_label("搜索企业微信成员").fill("fixture_transport_a")
    page.get_by_role("button",name="搜索",exact=True).click()
    page.locator(".inbox-item").filter(has_text="企微合成员工 1").click()
    for filename, kind, tag in [("reloaded.png","图片","img"),("reloaded.amr","音频","audio"),("reloaded.mp4","视频","video")]:
        bubble = page.locator(".chat-message").filter(has_text=filename)
        bubble.get_by_role("button",name="查看"+kind).click()
        player = bubble.locator(tag)
        expect(player).to_be_visible()
        page.wait_for_function("(e) => e.tagName === 'IMG' ? e.naturalWidth > 0 : e.duration > 0",arg=player.element_handle())
        if tag in ("audio","video"):
            player.evaluate("(e) => { e.muted = true; return e.play(); }")
            page.wait_for_function("(e) => e.currentTime > 0 || e.ended",arg=player.element_handle())
    page.get_by_label("消息记录").screenshot(path=str(out/"应用会话媒体回放.png"),animations="disabled")
    page.get_by_role("button",name="任务通知 / 催办记录").click()
    page.get_by_role("button",name="内部群发",exact=True).click()
    dialog=page.get_by_role("dialog",name="企业微信内部群发")
    dialog.get_by_label("人员分组").select_option(label="内部群发合成分组")
    dialog.get_by_label("人员标签").select_option(label="内部群发合成标签")
    dialog.get_by_label("内部消息").fill("浏览器合成验收，不发真实企微")
    dialog.get_by_role("button",name="预览接收人").click()
    expect(dialog.get_by_text("接收预览：2 人",exact=True)).to_be_visible()
    confirm=dialog.get_by_role("button",name="确认入队")
    expect(confirm).to_be_disabled()
    page.screenshot(path=str(out/"内部群发预览.png"),animations="disabled")
    dialog.get_by_role("checkbox").check()
    confirm.click()
    expect(page.get_by_text("已确认 2 位成员的发送队列记录",exact=False)).to_be_visible()
    expect(page.get_by_role("table").get_by_text("内部群发",exact=True).first).to_be_visible()
    page.screenshot(path=str(out/"群发入队记录.png"),animations="disabled")
    b.close()
print("PASS Chromium: app image/voice/video playback after reload, broadcast preview, confirmation and queued outbox",flush=True)
