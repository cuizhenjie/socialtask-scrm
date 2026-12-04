"""Exercise the visible archive-to-customer ticket workflow in the disposable database."""
import json
import os
import re
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


def main():
    base = os.environ["QA_WEB_URL"].rstrip("/")
    url = urlsplit(base)
    if os.environ.get("QA_CONFIRM_DISPOSABLE") != "YES" or url.scheme != "http" or url.hostname != "127.0.0.1" or not url.port:
        raise SystemExit("The archive UI test requires the local disposable runtime")
    customer = os.environ["QA_ARCHIVE_CUSTOMER_ID"]
    original = "浏览器验收：请协助跟进本条评论。"
    archive = {"platform": "douyin", "works": [{"externalWorkId": "browser-archive-1", "title": "浏览器验收作品",
               "url": "https://example.org/browser-archive-1", "authorUid": "archive-browser-owner"}], "comments": [{"externalWorkId": "browser-archive-1",
               "externalCommentId": "browser-comment-1", "nickname": "来源昵称", "authorUid": "archive-browser-commenter", "content": original,
               "url": "https://example.org/browser-archive-1?comment=browser-comment-1"}]}

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, executable_path=os.environ.get("QA_CHROMIUM") or None)
        page = browser.new_page(viewport={"width": 1440, "height": 960})
        page.route("**/*", lambda route: route.continue_() if urlsplit(route.request.url).netloc == url.netloc else route.abort())
        page.goto(base + "/login")
        page.get_by_placeholder("请输入账号").fill("fixture-admin")
        page.get_by_placeholder("请输入密码").fill(os.environ["QA_ADMIN_PASSWORD"])
        page.get_by_role("button", name="登录系统").click()
        page.get_by_role("link", name="作品库", exact=True).click()
        page.get_by_role("searchbox", name="搜索作品").fill("archive-browser-claim")
        page.get_by_role("row").filter(has_text="浏览器验收发布归属").get_by_role("button", name=re.compile("核对发布归属")).click()
        claim = page.get_by_role("dialog", name="核对作品发布归属")
        claim.get_by_label("申请的执行人和发布工单").select_option(index=1)
        claim.get_by_label("核验依据").fill("核对该执行人的原作品发布证明")
        claim.get_by_role("button", name="确认归属").click()
        expect(claim.get_by_text("已确认归属，执行人可重新提交。")).to_be_visible()
        claim.get_by_role("button", name="关闭").click()
        page.get_by_role("button", name="导入采集文件").click()
        page.get_by_label("采集文件（JSON）").set_input_files({"name": "sample.json", "mimeType": "application/json",
                                                        "buffer": json.dumps(archive, ensure_ascii=False).encode()})
        page.get_by_role("button", name="导入", exact=True).click()
        expect(page.get_by_text("已处理 1 条作品、1 条评论。")).to_be_visible()
        page.get_by_role("searchbox", name="搜索作品").fill("browser-archive-1")
        page.get_by_role("row").filter(has_text="浏览器验收作品").get_by_role("link", name="1 条评论").click()
        page.get_by_role("searchbox", name="搜索评论").fill("browser-comment-1")
        row = page.get_by_role("row").filter(has_text=original)
        row.get_by_role("button", name="定位客户 / 回复工单").click()
        dialog = page.get_by_role("dialog")
        expect(dialog.get_by_role("option", name=re.compile("作品作者 UID"))).to_have_count(1)
        expect(dialog.get_by_role("option", name=re.compile("评论作者 UID"))).to_have_count(1)
        expect(dialog.get_by_role("combobox")).to_have_value("")
        dialog.get_by_role("combobox").select_option(customer)
        expect(dialog.get_by_role("link", name="查看所选客户档案")).to_have_attribute("href", "/admin/customers/" + customer)
        dialog.get_by_role("button", name="确认客户并填写工单").click()
        form = page.get_by_role("dialog", name="发送评论回复工单")
        expect(form.get_by_text(original, exact=True)).to_be_visible()
        expect(form.locator('a[href="/admin/customers/' + customer + '"]')).to_be_visible()
        expect(form.get_by_role("link", name="打开原评论")).to_have_attribute("href", archive["comments"][0]["url"])
        expect(form.get_by_label("工单标题")).to_have_value("评论回复")
        expect(form.get_by_label("发给客户的工单内容")).to_have_value("")
        form.get_by_role("button", name="将评论链接加入客户消息").click()
        expect(form.get_by_label("发给客户的工单内容")).to_have_value(archive["comments"][0]["url"])
        form.get_by_label("工单标题").fill("浏览器验收评论回复")
        form.get_by_label("给跟进成员的处理说明").fill("核对原评论，跟进并登记执行结果")
        form.get_by_label("发给客户的工单内容").fill("请回复本次服务反馈")
        with page.expect_response(lambda response: urlsplit(response.url).path == "/api/proxy/tickets/customer-dispatch") as receipt:
            form.get_by_role("button", name=re.compile("创建 1 张工单")).click()
        assert receipt.value.status == 200, receipt.value.text()
        assert receipt.value.json()["created_count"] == 1
        browser.close()
    print("PASS browser publisher claim review, import → work and comment search → confirm UID match → prefilled comment and customer → one reply ticket")


if __name__ == "__main__":
    main()
