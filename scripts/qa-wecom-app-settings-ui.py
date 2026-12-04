"""Exercise the real form against the isolated application/provider fixture."""
import os
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

base = os.environ["QA_WEB_URL"]
url = urlsplit(base)
if os.environ.get("QA_CONFIRM_DISPOSABLE") != "YES" or url.hostname != "127.0.0.1" or url.scheme != "http" or not url.port:
    raise SystemExit("Loopback fixture required")

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.getenv("QA_CHROMIUM") or None, headless=True,
        args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"])
    page = browser.new_page(viewport={"width": 1360, "height": 900}, locale="zh-CN", reduced_motion="reduce")
    page.route("**/*", lambda route: route.continue_() if urlsplit(route.request.url).netloc == url.netloc else route.abort())
    page.goto(base + "/login")
    page.get_by_placeholder("请输入账号").fill(os.environ["QA_ADMIN_USERNAME"])
    page.get_by_placeholder("请输入密码").fill(os.environ["QA_ADMIN_PASSWORD"])
    page.get_by_role("button", name="登录系统").click()
    expect(page).to_have_url(base + "/admin")
    page.goto(base + "/admin/settings")
    panel = page.get_by_role("region", name="企业微信自建应用")
    expect(panel.get_by_role("switch", name="发送应用消息")).to_be_checked()
    expect(panel.get_by_label("回调 Token")).to_have_count(0)
    expect(panel.get_by_label("应用 Secret")).to_have_value("")
    panel.get_by_label("应用 Secret").fill(os.environ["QA_SETTINGS_SECRET"])
    panel.get_by_role("switch", name="收发媒体").click()
    panel.get_by_role("button", name="保存应用配置").click()
    expect(page.get_by_text("应用配置已保存，并已重新读取。")).to_be_visible()
    page.reload()
    expect(panel.get_by_role("switch", name="收发媒体")).to_be_checked()
    expect(panel.get_by_label("应用 Secret")).to_have_value("")
    panel.get_by_role("button", name="检测已保存凭证").click()
    expect(panel.get_by_role("status")).to_contain_text("fixture-test-token-rotated")
    if os.environ.get("QA_WECOM_UI_DIR"):
        out = Path(os.environ["QA_WECOM_UI_DIR"])
        out.mkdir(parents=True, exist_ok=True)
        panel.screenshot(path=str(out / "企业微信应用保存与检测.png"))
    page.set_viewport_size({"width":390,"height":844})
    page.wait_for_function("document.documentElement.scrollWidth <= innerWidth + 1")
    browser.close()

print("PASS Chromium: application edit, save, reload, write-only secret, provider diagnostic, narrow viewport")
