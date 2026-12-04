#!/usr/bin/env python3
"""Publish and revise a Chinese ticket form through the isolated Next/PGlite fixture."""
import json
import os
import re
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


base = os.environ["QA_WEB_URL"]
origin = urlsplit(base)
if (os.environ.get("QA_CONFIRM_DISPOSABLE") != "YES" or origin.scheme != "http"
        or origin.hostname != "127.0.0.1" or not origin.port):
    raise SystemExit("Run from the disposable test-next-runtime fixture")


def open_page(browser, role, width, height):
    context = browser.new_context(base_url=base, viewport={"width": width, "height": height},
                                  locale="zh-CN", service_workers="block", reduced_motion="reduce")
    context.route("**/*", lambda route: route.continue_() if
                  urlsplit(route.request.url).netloc == origin.netloc else route.abort())
    login = context.request.post("/api/auth/login", data={
        "username": os.environ[f"QA_{role}_USERNAME"], "password": os.environ[f"QA_{role}_PASSWORD"],
    })
    assert login.ok, f"{role} fixture login failed: {login.status}"
    page = context.new_page()
    page.set_default_timeout(10000)
    return page


def click_post(page, button, endpoint, expected_status=200):
    with page.expect_response(lambda r: r.url == base + "/api/proxy/" + endpoint
                              and r.request.method == "POST") as reply:
        button.click()
    response = reply.value
    assert response.status == expected_status, f"{endpoint}: {response.status} {response.text()}"
    return response.json()


def screenshot(page, name):
    if directory := os.getenv("QA_TICKET_TEMPLATES_DIR"):
        Path(directory).mkdir(parents=True, exist_ok=True)
        page.screenshot(path=Path(directory) / (name + ".png"), full_page=True, animations="disabled")


def json_column(value):
    return json.loads(value) if isinstance(value, str) else value


def drop_between_second_and_third(source, field_list):
    position = field_list.evaluate("""list => {
        const boxes = [...list.querySelectorAll("button")].map(card => card.getBoundingClientRect());
        const bottom = boxes[1].bottom, top = boxes[2].top, listBox = list.getBoundingClientRect();
        if (top <= bottom) throw new Error("Expected a visible gap between field cards 2 and 3");
        return {x: boxes[1].left + boxes[1].width / 2 - listBox.left - list.clientLeft,
                y: (bottom + top) / 2 - listBox.top - list.clientTop};
    }""")
    source.drag_to(field_list, target_position=position)


title = "门店设备巡检"
dispatch_label, reply_label = "巡检地点", "是否恢复营业"
with sync_playwright() as pw:
    browser = pw.chromium.launch(headless=True, executable_path=os.getenv("QA_CHROMIUM") or None)
    designer = open_page(browser, "ADMIN", 1440, 960)
    designer.goto("/admin/ticket-templates")
    designer.get_by_role("button", name="新建模板", exact=True).click()
    expect(designer.get_by_label(re.compile("字段标识|模板标识"))).to_have_count(0)
    publish_first = designer.get_by_role("button", name="发布 v1", exact=True)
    form_alert = designer.locator("form").get_by_role("alert")
    publish_first.click()
    expect(form_alert).to_contain_text("模板名称")
    designer.get_by_label("模板名称").fill(title)
    canvas = designer.get_by_role("region", name="表单画布")
    designer.get_by_role("button", name="添加已审核素材包").drag_to(canvas)
    expect(designer.get_by_label("字段类型")).to_have_value("MATERIAL_PACKAGE")
    expect(designer.get_by_label("使用阶段").locator('option[value="RESPONSE"]')).to_be_disabled()
    designer.get_by_role("button", name="移除", exact=True).click()
    expect(canvas.get_by_role("button")).to_have_count(0)

    designer.get_by_role("button", name="添加文字", exact=True).click()
    designer.get_by_label("字段名称").fill(" ")
    required = designer.get_by_role("switch", name="必填")
    if required.get_attribute("aria-checked") == "true":
        required.click()
    designer.get_by_role("button", name="添加是/否", exact=True).click()
    designer.get_by_label("字段名称").fill(reply_label)
    designer.get_by_label("使用阶段").select_option("RESPONSE")
    if required.get_attribute("aria-checked") != "true":
        required.click()
    publish_first.click()
    expect(form_alert).to_contain_text("第 1 个字段")
    expect(designer.get_by_label("字段名称")).to_be_focused()
    designer.get_by_label("字段名称").fill(dispatch_label)
    screenshot(designer, "designer-desktop")
    designer.get_by_role("button", name="预览表单").click()
    preview = designer.get_by_role("dialog")
    expect(preview.get_by_label("处理结果（必填）")).to_have_js_property("required", True)
    preview.get_by_label(dispatch_label).fill("预览示例")
    preview.get_by_label(reply_label).select_option("true")
    preview.get_by_role("button", name="关闭").click()

    template_api = "ticket-templates"
    publish_url = base + "/api/proxy/" + template_api
    def is_publish(request):
        return request.url == publish_url and request.method == "POST"
    designer.route(publish_url, lambda route: route.abort("failed"), times=1)
    with designer.expect_event("requestfailed", predicate=is_publish) as lost:
        publish_first.click()
    expect(form_alert).to_be_visible()
    with designer.expect_request(is_publish) as retried:
        v1 = click_post(designer, publish_first, template_api)
    assert retried.value.post_data_json == lost.value.post_data_json, "a retry must retain the original keys"
    assert v1["title"] == title and v1["version"] == 1
    dispatch, reply = v1["fields"]
    assert len({dispatch["key"], reply["key"]}) == 2
    assert all(re.fullmatch(r"[a-z][a-z0-9_]{0,39}", key) for key in (v1["key"], dispatch["key"], reply["key"]))
    assert (dispatch["label"], dispatch["kind"], dispatch["phase"], dispatch["required"]) == (dispatch_label, "TEXT", "DISPATCH", False)
    assert (reply["label"], reply["kind"], reply["phase"], reply["required"]) == (reply_label, "CHECKBOX", "RESPONSE", True)

    desk = designer.context.new_page()
    desk.goto(base + "/admin/tasks")
    desk.get_by_role("button", name="新建服务工单").click()
    form = desk.get_by_role("dialog", name="新建服务工单")
    form.get_by_label("工单标题").fill("门店巡检回访")
    form.get_by_label("详细内容").fill("按照模板检查现场设备")
    form.get_by_label("工单负责人").select_option(value=os.environ["QA_WORKER_ID"])
    form.get_by_label("工单模板").select_option(label=title + " · v1")
    expect(form.get_by_label(dispatch_label)).to_be_empty()
    form.get_by_label(dispatch_label).fill("北区一店")
    ticket = click_post(desk, form.get_by_role("button", name="创建并下发"), "tickets")
    snapshot = {"template": v1, "values": {dispatch["key"]: "北区一店"}}
    assert json_column(ticket["payload_json"])["template_snapshot"] == snapshot
    desk.close()

    designer.reload()
    designer.get_by_label("已发布模板").select_option(v1["key"])
    stale = designer.context.new_page()
    stale.goto(base + "/admin/ticket-templates")
    stale.get_by_label("已发布模板").select_option(v1["key"])
    stale.get_by_label("模板名称").fill("暂存的并发修订")
    canvas.get_by_role("button", name=reply_label, exact=True).click()
    designer.get_by_label("字段名称").fill("是否已恢复")
    designer.get_by_role("button", name="上移", exact=True).click()
    designer.set_viewport_size({"width": 390, "height": 844})
    assert designer.evaluate("document.documentElement.scrollWidth <= innerWidth")
    screenshot(designer, "designer-mobile")
    v2 = click_post(designer, designer.get_by_role("button", name="发布 v2", exact=True), template_api)
    assert (v2["key"], v2["version"]) == (v1["key"], 2)
    assert v2["fields"] == [{**reply, "label": "是否已恢复"}, dispatch]
    click_post(stale, stale.get_by_role("button", name="发布 v2", exact=True), template_api, 409)
    expect(stale.locator("form").get_by_role("alert")).to_contain_text("版本已变化")
    expect(stale.get_by_label("模板名称")).to_have_value("暂存的并发修订")
    stale.get_by_role("button", name="载入已发布版本").click()
    expect(stale.get_by_role("button", name="发布 v3", exact=True)).to_be_visible()
    expect(stale.get_by_label("模板名称")).to_have_value(title)
    expect(stale.get_by_role("region", name="表单画布").get_by_role("button").first).to_have_accessible_name("是否已恢复")
    stale.close()

    # Also revise a template that predates automatic identifiers.
    designer.get_by_label("已发布模板").select_option("fixture")
    designer.get_by_label("模板名称").fill("旧模板修订")
    legacy = click_post(designer, designer.get_by_role("button", name="发布 v2", exact=True), template_api)
    assert (legacy["key"], [f["key"] for f in legacy["fields"]]) == ("fixture", ["material", "response"])

    mobile = open_page(browser, "WORKER", 390, 844)
    mobile.goto(f"/m/tasks/{ticket['id']}")
    expect(mobile.get_by_text(title + " · v1", exact=True)).to_be_visible()
    expect(mobile.get_by_text("北区一店", exact=False)).to_be_visible()
    mobile.get_by_label("处理结果（必填）").fill("已核实设备情况")
    mobile.get_by_label(reply_label).select_option("false")
    result = click_post(mobile, mobile.get_by_role("button", name=re.compile("提交结果")),
                        f"tasks/{ticket['id']}/submissions")
    assert result["status"] == "SUBMITTED" and json_column(result["payload_json"])["template_snapshot"] == snapshot
    submission, = result["submissions"]
    assert json_column(submission["payload_json"])["fieldValues"] == {reply["key"]: False}
    print("PASS ticket designer: Chinese v1, dispatch, persisted v2 reorder/rename, mobile v1 response", flush=True)

    designer.set_viewport_size({"width": 1440, "height": 960})
    designer.get_by_role("button", name="新建模板", exact=True).click()
    for kind in ("文字", "图片", "音频"):
        designer.get_by_role("button", name="添加" + kind, exact=True).click()
    field_list, cards = canvas.get_by_role("list"), canvas.get_by_role("button")
    drop_between_second_and_third(designer.get_by_role("button", name="添加视频"), field_list)
    expect(cards).to_have_count(4)
    expect(cards.nth(2)).to_have_accessible_name("视频")
    expect(cards.nth(3)).to_have_accessible_name("音频")
    drop_between_second_and_third(cards.nth(3), field_list)
    expect(cards.nth(2)).to_have_accessible_name("音频")
    expect(cards.nth(3)).to_have_accessible_name("视频")
    print("PASS native drag from palette and canvas into the visible gap between field cards 2 and 3")

    uploads = []
    def block_upload(route):
        uploads.append(route.request.url)
        route.abort()
    designer.route("**/api/proxy/attachments**", block_upload)
    designer.get_by_role("button", name="预览表单").click()
    files = preview.locator('input[type="file"]')
    expect(files).to_have_count(3)
    for control in files.all():
        expect(control).to_be_disabled()
    files.first.set_input_files({"name": "preview.png", "mimeType": "image/png", "buffer": b"fixture"})
    preview.get_by_role("button", name="关闭").click()
    assert not uploads, "a preview change must never initiate an attachment upload"
    print("PASS preview: required result notes; image, audio and video disabled; zero attachment requests")
    browser.close()
