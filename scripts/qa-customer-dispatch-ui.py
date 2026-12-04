"""Drive the customer list, enterprise delivery and work order review in an isolated Next app."""
import json
import os
import re
import sys
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

fixture = json.load(sys.stdin)
base = fixture["baseUrl"]
origin = urlsplit(base)
assert origin.scheme == "http" and origin.hostname == "127.0.0.1" and origin.port
evidence = os.environ.get("QA_CUSTOMER_DISPATCH_EVIDENCE")
if evidence:
    Path(evidence).mkdir(parents=True, exist_ok=True)


def screen(page, name):
    if evidence:
        page.screenshot(path=str(Path(evidence) / f"{name}.png"), animations="disabled")


def open_session(browser, token, width):
    ctx = browser.new_context(base_url=base, viewport={"width": width, "height": 960}, locale="zh-CN")
    ctx.route("**/*", lambda route: route.continue_() if urlsplit(route.request.url).netloc == origin.netloc else route.abort())
    ctx.add_cookies([{"name": "socialtask_session", "value": token, "url": base, "httpOnly": True}])
    page = ctx.new_page()
    page.set_default_timeout(12000)
    return page


def post(page, button, path):
    with page.expect_response(lambda r: r.url == base + "/api/proxy/" + path and r.request.method == "POST") as response:
        button.click()
    assert response.value.ok, (response.value.status, response.value.text())
    return response.value.json()


with sync_playwright() as pw:
    browser = pw.chromium.launch(headless=True, executable_path=os.environ.get("QA_CHROMIUM") or None)
    admin = open_session(browser, fixture["admin"], 1440)
    admin.goto("/admin/customers")
    admin.get_by_role("textbox", name=re.compile("搜索客户编号")).fill("浏览器派单客户")
    for name in ["浏览器派单客户甲", "浏览器派单客户乙"]:
        admin.get_by_role("checkbox", name="选择客户 " + name, exact=True).check()
    expect(admin.get_by_text("已选 2 位客户", exact=True)).to_be_visible()
    admin.get_by_role("link", name="批量派工单").click()
    dialog = admin.get_by_role("dialog")
    expect(dialog.get_by_text("收件客户 · 2 位")).to_be_visible()
    expect(dialog.get_by_role("link", name=re.compile("浏览器派单客户甲"))).to_be_visible()
    expect(dialog.get_by_role("link", name=re.compile("浏览器派单客户乙"))).to_be_visible()
    dialog.get_by_label("工单标题").fill("双客户服务回访")
    dialog.get_by_label("给跟进成员的处理说明").fill("记录每位客户的反馈供审核。")
    dialog.get_by_label("发给客户的工单内容").fill("请确认本次服务是否完成。")
    screen(admin, "01-customer-preview")
    result = post(admin, dialog.get_by_role("button", name="创建 2 张工单并提交企微"), "tickets/customer-dispatch")
    assert result["created_count"] == 2
    task_id = result["task_ids"][0]
    expect(admin.get_by_text("正在查看同一批次的客户工单", exact=False)).to_be_visible()
    row = admin.get_by_role("row").filter(has_text="浏览器派单客户甲")
    row.get_by_role("button", name="查看/处理").click()
    dialog = admin.get_by_role("dialog")
    expect(dialog.get_by_text("等待提交企微", exact=True)).to_be_visible()
    post(admin, dialog.get_by_role("button", name="提交企微队列"), f"tasks/{task_id}/customer-delivery/sync")
    expect(dialog.get_by_text("待成员在企微确认", exact=True)).to_be_visible()
    for _ in range(2):
        post(admin, dialog.get_by_role("button", name="查询企微回执"), f"tasks/{task_id}/customer-delivery/sync")
    expect(dialog.get_by_text("企微已发送", exact=True)).to_be_visible()
    expect(dialog.get_by_text("待处理", exact=True)).to_be_visible()
    screen(admin, "02-sent-awaiting-work")

    member = open_session(browser, fixture["member"], 390)
    member.goto(f"/m/tasks/{task_id}")
    expect(member.get_by_text("请确认本次服务是否完成。", exact=True)).to_be_visible()
    member.get_by_label("处理结果（必填）").fill("客户已确认服务完成。")
    submitted = post(member, member.get_by_role("button", name=re.compile("提交结果")), f"tasks/{task_id}/submissions")
    assert submitted["status"] == "SUBMITTED"
    admin.goto(f"/admin/tasks?task={task_id}")
    dialog = admin.get_by_role("dialog")
    expect(dialog.get_by_text("客户已确认服务完成。", exact=True)).to_be_visible()
    reviewed = post(admin, dialog.get_by_role("button", name="审核通过"), f"tasks/{task_id}/review")
    assert reviewed["status"] == "COMPLETED"
    expect(dialog.get_by_text("已完成", exact=True)).to_be_visible()
    expect(dialog.get_by_text("企微已发送", exact=True)).to_be_visible()
    screen(admin, "03-approved")
    admin.goto("/admin/tasks?scope=customers&status=PENDING&q=浏览器工单翻页验收")
    pages = admin.get_by_role("navigation", name="列表分页")
    expect(pages).to_contain_text("第 1 页 · 共 51 条")
    pages.get_by_role("button", name="下一页").click()
    expect(pages).to_contain_text("第 2 页 · 共 51 条")
    admin.get_by_role("searchbox", name="搜索工单").fill("双客户服务回访")
    expect(admin.get_by_role("row").filter(has_text="浏览器派单客户乙")).to_have_count(1)
    expect(pages).to_have_count(0)
    admin.goto("/admin/reports?scope=customers")
    expect(admin.get_by_role("combobox", name="统计范围")).to_have_value("customers")
    expect(admin.get_by_role("heading", name="企微客户工单投递")).to_be_visible()
    expect(admin.get_by_role("row").filter(has_text="企微已发送").first).to_be_visible()
    screen(admin, "04-report")
    unsent_task = fixture["unsentTask"]
    admin.goto(f"/admin/tasks?task={unsent_task}")
    dialog = admin.get_by_role("dialog")
    expect(dialog.get_by_text("停止已受理，待确认该客户发送结果", exact=True)).to_be_visible()
    post(admin, dialog.get_by_role("button", name="查询企微回执"), f"tasks/{unsent_task}/customer-delivery/sync")
    again = dialog.get_by_role("button", name="重新派送给该客户")
    expect(again).to_be_visible()
    screen(admin, "05-confirmed-unsent")
    post(admin, again, f"tasks/{unsent_task}/customer-delivery/redispatch")
    expect(dialog.get_by_text("等待提交企微", exact=True)).to_be_visible()
    admin.goto(f"/admin/tasks?task={fixture['stoppedTask']}")
    expect(dialog.get_by_text("投递已停止", exact=True)).to_be_visible()
    expect(dialog.get_by_role("button", name="重新派送给该客户")).to_have_count(0)
    browser.close()
print("PASS browser customer multiselect, dispatch preview, batch queue, member confirmation, receipts, mobile submission, admin review, pagination, reporting and confirmed-unsent customer redispatch")
