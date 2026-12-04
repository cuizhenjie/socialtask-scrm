import json
import os
import sys
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

fixture = json.load(sys.stdin)
base = fixture["base"]
if urlsplit(base).hostname != "127.0.0.1":
    raise ValueError("需要隔离的本机验收工作区")
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get("QA_CHROMIUM") or None)
    page = browser.new_page()
    page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(base + "/") else r.abort())
    page.goto(base + "/login")
    page.get_by_placeholder("请输入账号").fill("fixture-admin")
    page.get_by_placeholder("请输入密码").fill(fixture["password"])
    page.get_by_role("button", name="登录系统").click()
    expect(page).to_have_url(base + "/admin")
    page.goto(base + "/admin/kf")
    page.get_by_role("button", name="客服客户 #" + fixture["peer"][:10], exact=False).click()
    page.get_by_role("button", name="关联客户档案").click()
    page.get_by_label("查找要关联的客户").fill(fixture["customerName"])
    page.get_by_label("核对客户档案").select_option(str(fixture["customerId"]))
    page.get_by_role("button", name="确认关联").click()
    expect(page.get_by_role("link", name="客户档案 · " + fixture["customerName"])).to_be_visible()
    page.get_by_label("回复客户", exact=True).fill("浏览器客服回复")
    page.get_by_role("button", name="发送回复").click()
    expect(page.get_by_text("企微已受理这条回复。", exact=True)).to_be_visible()
    page.get_by_role("link", name="客户档案 · " + fixture["customerName"]).click()
    page.locator("main").get_by_role("link",name="微信客服会话",exact=True).click()
    expect(page.get_by_text("浏览器客服回复", exact=True)).to_be_visible()
    browser.close()
print("PASS 微信客服页面关联客户、发送回复、从客户档案回到会话")
