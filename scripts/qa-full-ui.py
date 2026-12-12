#!/usr/bin/env python3
"""Capture every rendered SocialTask page in the disposable Next/DB fixture.

Use SOCIALTASK_FULL_UI_QA=1 with scripts/test-next-runtime.mjs, never a live URL.
Existing interaction assertions remain in browser-acceptance.py.
"""
import json
import os
import re
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright


WIDTHS = {"desktop": (1440, 960), "mobile": (390, 844)}
ADMIN = [
    ("overview", "/admin", "客户与工单看板"),
    ("messages", "/admin/messages", "企微内部消息"),
    ("kf", "/admin/kf", "微信客服会话"),
    ("tasks", "/admin/tasks", "工单中心"),
    ("people", "/admin/people", "组织通讯录"),
    ("customers", "/admin/customers", "客户档案"),
    ("followups", "/admin/followups", "次日回访工作台"),
    ("content", "/admin/content", "内容素材"),
    ("batches", "/admin/batches", "发布批次"),
    ("works", "/admin/works", "作品管理"),
    ("comments", "/admin/comments", "评论.*互动"),
    ("templates", "/admin/ticket-templates", "工单模板"),
    ("sla", "/admin/sla", "SLA"),
    ("reports", "/admin/reports", "工单.*统计|工作统计|运营.*统计"),
    ("audit", "/admin/audit", "审计"),
    ("settings", "/admin/settings", "设置"),
]


def check_password_toggle(page):
    # Exercise reveal with a disposable value before touching the login credential.
    field = page.get_by_placeholder("请输入密码")
    expect(field).to_have_attribute("type", "password")
    field.fill("qa-toggle-only")
    page.get_by_role("button", name="显示密码", exact=True).click()
    expect(field).to_have_attribute("type", "text")
    expect(field).to_have_value("qa-toggle-only")
    page.get_by_role("button", name="隐藏密码", exact=True).click()
    expect(field).to_have_attribute("type", "password")
    expect(field).to_have_value("qa-toggle-only")
    field.clear()


def check_navigation_links(panel):
    nav = panel.get_by_role("navigation", name="后台模块")
    for _, path, _ in ADMIN:
        expect(nav.locator(f'a[href="{path}"]')).to_be_visible()
    expect(nav.locator('a[href="/admin/accounts"]')).to_have_count(0)


def check_desktop_navigation(page, base, capture):
    panel = page.locator("#socialtask-navigation")
    check_navigation_links(panel)
    collapse = page.get_by_role("button", name="收起导航", exact=True)
    expand = page.get_by_role("button", name="展开导航", exact=True)
    collapse.click()
    expect(expand).to_have_attribute("aria-expanded", "false")
    page.reload(wait_until="networkidle")
    expect(expand).to_have_attribute("aria-expanded", "false")
    capture(page, "collapsed", "/admin", "客户与工单看板", navigate=False)
    expand.click()
    expect(collapse).to_have_attribute("aria-expanded", "true")

    trigger = page.get_by_role("button", name="快速查找", exact=True)
    dialog = page.get_by_role("dialog", name="快速查找", exact=True)
    field = dialog.get_by_label("搜索功能", exact=True)
    options = dialog.get_by_role("listbox").get_by_role("option")
    trigger.click()
    expect(field).to_be_focused()
    field.press("Escape")
    expect(dialog).to_be_hidden()
    expect(trigger).to_be_focused()
    page.keyboard.press("Control+k")
    expect(field).to_be_focused()
    field.fill("zxq404")
    expect(dialog.get_by_text("未找到匹配的功能")).to_be_visible()
    expect(options).to_have_count(0)
    field.fill("工单")
    expect(options.nth(1)).to_be_visible()
    expect(options.first).to_have_attribute("aria-selected", "true")
    field.press("ArrowDown")
    expect(options.nth(1)).to_have_attribute("aria-selected", "true")
    expect(options.first).to_have_attribute("aria-selected", "false")
    capture(page, "quick-find", "/admin", "快速查找", navigate=False)
    field.press("ArrowUp")
    expect(options.first).to_have_attribute("aria-selected", "true")
    field.press("Escape")
    expect(dialog).to_be_hidden()
    expect(trigger).to_be_focused()
    page.keyboard.press("Meta+k")
    expect(field).to_be_focused()
    field.fill("客户档案")
    expect(options).to_have_count(1)
    field.press("Enter")
    expect(dialog).to_be_hidden()
    expect(page).to_have_url(base + "/admin/customers")
    expect(page.get_by_role("region", name="客户档案管理")).to_be_visible()


def check_mobile_navigation(page, base, capture):
    trigger = page.get_by_role("button", name="打开导航", exact=True)
    panel = page.locator("#socialtask-navigation")
    dialog = page.get_by_role("dialog", name="移动导航", exact=True)
    trigger.click()
    expect(dialog).to_have_id("socialtask-navigation")
    check_navigation_links(panel)
    capture(page, "navigation", "/admin", "移动导航", navigate=False)
    # Test both edges of the focus loop, not just Tab between adjacent links.
    controls = panel.locator("a[href]:visible, button:enabled:visible")
    controls.last.focus()
    page.keyboard.press("Tab")
    expect(controls.first).to_be_focused()
    page.keyboard.press("Shift+Tab")
    expect(controls.last).to_be_focused()
    page.keyboard.press("Escape")
    expect(dialog).to_be_hidden()
    expect(trigger).to_be_focused()
    expect(trigger).to_have_attribute("aria-expanded", "false")
    trigger.click()
    panel.locator('a[href="/admin/customers"]').click()
    expect(page).to_have_url(base + "/admin/customers")
    expect(dialog).to_be_hidden()
    expect(trigger).to_have_attribute("aria-expanded", "false")


def check_search(page, resource):
    if resource == "customers":
        field = page.get_by_label(re.compile("^搜索客户编号"))
        rows = page.locator('a[href^="/admin/customers/"]:visible')
        page.locator('input[aria-label^="选择客户 "]:enabled:visible').first.check()
        clear_selection = page.get_by_role("button", name="清除选择", exact=True)
        expect(clear_selection).to_be_visible()
    else:
        field = page.get_by_label("搜索工单", exact=True)
        rows = page.get_by_role("button", name="查看/处理", exact=True)
    expect(rows.first).to_be_visible()
    initial_count = rows.count()
    requests = []

    def query(request):
        parsed = urlsplit(request.url)
        if request.method == "GET" and parsed.path == "/api/proxy/" + resource:
            return parse_qs(parsed.query).get("q", [""])[0]
        return None

    def observe(request):
        keyword = query(request)
        if keyword is not None:
            requests.append(keyword)

    page.on("request", observe)
    try:
        keyword = "zxq404"
        with page.expect_response(lambda response: query(response.request) == keyword, timeout=8000) as search:
            field.press_sequentially(keyword)
        assert search.value.ok and search.value.json() == [], "expected empty search result"
        expect(page.get_by_text("暂无记录", exact=True)).to_be_visible()
        expect(rows).to_have_count(0)
        with page.expect_response(lambda response: query(response.request) == "", timeout=8000) as reset:
            field.clear()
        assert reset.value.ok and len(reset.value.json()) == initial_count, "list did not reset"
        expect(rows).to_have_count(initial_count)
        if resource == "customers":
            expect(clear_selection).to_have_count(0)
        page.wait_for_load_state("networkidle")
        assert requests == [keyword, ""], f"unexpected {resource} search requests: {requests}"
    finally:
        page.remove_listener("request", observe)


def check_dashboard(page, base, capture):
    scope = page.get_by_label("看板统计范围", exact=True)
    expect(scope).to_have_value("customers")
    for value in ("all", "customers"):
        suffix = "?scope=customers" if value == "customers" else ""
        with page.expect_response(base + "/api/proxy/dashboard" + suffix, timeout=8000) as result:
            scope.select_option(value)
        assert result.value.ok, f"dashboard {value} failed"
        expect(scope).to_have_value(value)
        data = result.value.json()
        keys = ("customers", "total_tasks", "open_sla_overdue", "completed")
        expect(page.locator(".ds-summary-band dd")).to_have_text([str(data[key]) for key in keys])
        totals = {row["status"]: row["column_total"] for row in data["board"]}
        for status in ("PENDING", "REWORK", "SUBMITTED", "COMPLETED"):
            count = page.locator(f'section[data-status="{status}"] h3 a span')
            expect(count).to_have_text(str(totals.get(status, 0)))
        if value == "all":
            capture(page, "overview-all", "/admin?scope=all", "客户与工单看板", navigate=False)
    page.locator('section[data-status="PENDING"] h3 a').click()
    expect(page).to_have_url(base + "/admin/tasks?status=PENDING&scope=customers")
    expect(page.get_by_label("工单范围", exact=True)).to_have_value("customers")
    expect(page.get_by_label("工单状态", exact=True)).to_have_value("PENDING")
    expect(page.locator(".st-queue-results")).to_have_attribute("aria-busy", "false")


def check_customer_detail(page, base, capture):
    directory = page.get_by_role("region", name="客户档案管理")
    first = directory.locator('a[href^="/admin/customers/"]:visible').first
    expect(first).to_be_visible()
    href = first.get_attribute("href")
    assert href and re.fullmatch(r"/admin/customers/[1-9]\d*", href), "invalid customer link"
    nickname = first.inner_text().strip()
    first.click()
    expect(page).to_have_url(base + href)
    expect(page.get_by_role("region", name="客户完整档案")).to_be_visible()
    capture(page, "customer-detail", href, re.escape("客户档案 · " + nickname), navigate=False)


def check_single_classification(page):
    expect(page.locator('input[aria-label^="选择客户 "]:checked')).to_have_count(0)
    page.get_by_role("button", name="档案 / 跟进", exact=True).first.click()
    detail = page.get_by_role("dialog", name=re.compile("^客户档案 ·"))
    detail.get_by_role("button", name="分组及标签", exact=True).click()
    form = page.get_by_role("dialog", name=re.compile("^客户分组与标签 ·"))
    group = form.get_by_role("combobox", name="客户分组", exact=True)
    group.select_option(index=1)
    expect(form.get_by_role("button", name="保存分类", exact=True)).to_be_enabled()
    form.get_by_role("button", name="返回", exact=True).click()
    detail.get_by_role("button", name="关闭", exact=True).click()
    expect(detail).to_be_hidden()


def check_worker_search(page):
    field = page.get_by_role("searchbox", name="搜索任务")
    keyword = "待提交验收工单"
    with page.expect_response(lambda response: urlsplit(response.url).path == "/api/proxy/me/tasks" and
                              parse_qs(urlsplit(response.url).query).get("q") == [keyword]) as search:
        field.fill(keyword)
    data = search.value.json()
    assert data["total"] == data["summary"]["PENDING"] == 1
    expect(page.locator(".mobile-task")).to_have_count(1)
    expect(page.locator(".mobile-task .title")).to_have_text(keyword)
    nav = page.get_by_role("navigation", name="任务导航")
    nav.get_by_role("button", name="已完成").click()
    expect(page.get_by_text("没有匹配的任务", exact=True)).to_be_visible()
    expect(page.locator(".mobile-stats b")).to_have_text(["1", "0", "0"])
    nav.get_by_role("button", name="待处理").click()
    expect(page.locator(".mobile-task .title")).to_have_text(keyword)
    page.get_by_role("button", name="清空搜索", exact=True).click()
    expect(field).to_be_focused()
    expect(field).to_have_value("")


def check_worker_draft(page):
    field = page.get_by_placeholder("填写处理过程与解决结果")
    note = "回访记录，尚未提交"
    field.fill(note)
    expect(page.get_by_text("草稿已保存到本机", exact=False)).to_be_visible()
    page.reload(wait_until="networkidle")
    expect(field).to_have_value(note)
    page.get_by_role("button", name="清空草稿").click()
    page.reload(wait_until="networkidle")
    expect(field).to_have_value("")


def check_customer_draft(page):
    create = page.get_by_role("button", name="新建客户", exact=True)
    form = page.get_by_role("dialog", name="创建或匹配唯一客户档案")
    nickname = form.get_by_label("客户昵称")
    allowed = form.get_by_role("checkbox", name="客户存在真实有效的联系依据")
    consent = form.get_by_label("联系依据（必填）")
    create.click()
    nickname.fill("未保存客户")
    allowed.check()
    consent.fill("未保存的联系依据")
    page.keyboard.press("Escape")
    expect(form).to_be_hidden()
    create.click()
    expect(nickname).to_have_value("")
    expect(allowed).not_to_be_checked()
    expect(consent).to_have_count(0)
    allowed.check()
    expect(consent).to_have_value("")
    form.get_by_role("button", name="关闭", exact=True).click()
    expect(form).to_be_hidden()


def check_ticket_draft(page):
    create = page.get_by_role("button", name="新建服务工单", exact=True)
    form = page.get_by_role("dialog", name="新建服务工单")
    title = form.get_by_label("工单标题")
    details = form.get_by_label("详细内容")
    priority = form.get_by_label("优先级")
    cancel = form.get_by_role("button", name="取消", exact=True)
    create.click()
    title.fill("未保存工单")
    details.fill("未保存的工单内容")
    priority.select_option("URGENT")
    cancel.click()
    expect(form).to_be_hidden()
    create.click()
    expect(title).to_have_value("")
    expect(details).to_have_value("")
    expect(priority).to_have_value("NORMAL")
    expect(form.get_by_role("button", name="创建并下发")).to_be_enabled()
    cancel.click()
    expect(form).to_be_hidden()


def main():
    if os.environ.get("QA_CONFIRM_DISPOSABLE") != "YES":
        raise SystemExit("Use only with a disposable synthetic database")
    base = os.environ["QA_WEB_URL"].rstrip("/")
    url = urlsplit(base)
    if url.scheme != "http" or url.hostname != "127.0.0.1" or not url.port or url.path or url.username or url.password or url.query or url.fragment:
        raise SystemExit("UI evidence requires the isolated 127.0.0.1 fixture URL")
    out = Path(os.environ.get("QA_FULL_UI_DIR", "/tmp/socialtask-full-ui")).resolve()
    out.mkdir(parents=True, exist_ok=True)
    worker_path = "/m/tasks/" + str(int(os.environ["QA_WORKER_TICKET_ID"]))
    pending_path = "/m/tasks/" + str(int(os.environ["QA_WORKER_PENDING_ID"]))
    evidence = []
    interactions = []
    failures = []

    def guard(route):
        parsed = urlsplit(route.request.url)
        if parsed.scheme == "http" and parsed.netloc == url.netloc:
            route.continue_()
        else:
            route.abort()

    def login(page, role, home):
        page.get_by_placeholder("请输入账号").fill(os.environ[f"QA_{role}_USERNAME"])
        page.get_by_placeholder("请输入密码").fill(os.environ[f"QA_{role}_PASSWORD"])
        page.get_by_role("button", name="登录系统").click()
        expect(page).to_have_url(base + home, timeout=12_000)

    with sync_playwright() as browser_api:
        browser = browser_api.chromium.launch(
            headless=True, executable_path=os.environ.get("QA_CHROMIUM") or None
        )
        for kind, (width, height) in WIDTHS.items():
            context = browser.new_context(
                viewport={"width": width, "height": height},
                **({"user_agent":"Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile MicroMessenger/8.0 wxwork/4.1"} if kind=="mobile" else {}), device_scale_factor=1,
                is_mobile=kind == "mobile", has_touch=kind == "mobile",
                locale="zh-CN", timezone_id="Asia/Shanghai", reduced_motion="reduce",
                service_workers="block",
            )
            context.route("**/*", guard)
            es = []

            def instrument(page):
                page.on("pageerror", lambda error: es.append("pageerror: " + str(error)))
                page.on("console", lambda msg: es.append("console: " + msg.text) if msg.type == "error" else None)
                page.on("response", lambda response: es.append(
                    f"HTTP {response.status} {urlsplit(response.url).path}"
                ) if response.status >= 400 and response.url.startswith(base + "/") else None)

            def capture(page, name, path, title, *, navigate=True):
                file = out / f"{kind}-{name}.png"
                entry = {"viewport": kind, "width": width, "height": height, "route": path, "name": name}
                try:
                    if navigate:
                        es.clear()
                        response = page.goto(base + path, wait_until="domcontentloaded", timeout=12_000)
                        assert response and response.status == 200, "expected HTTP 200 document"
                    if name != "conversation":
                        expect(page).to_have_url(base + path)
                    if name == "login":
                        art = page.locator(".technology-art")
                        expect(art).to_have_attribute("data-canvas-state", "fallback")
                        expect(page.get_by_placeholder("请输入账号")).to_be_editable()
                        if kind == "mobile":
                            expect(art).not_to_be_visible()
                        else:
                            expect(art.locator("svg")).to_be_visible()
                    if name == "conversation":
                        expect(page.get_by_role("region", name="会话内容")).to_be_visible(timeout=10_000)
                    elif name in ("quick-find", "navigation"):
                        expect(page.get_by_role("dialog", name=title, exact=True)).to_be_visible()
                    else:
                        expect(page.get_by_role("heading", name=re.compile(title)).first).to_be_visible(timeout=10_000)
                    page.wait_for_load_state("networkidle", timeout=12_000)
                    page.evaluate("document.fonts.ready")
                    # A loading placeholder may be replaced by an intentional empty-state.
                    spinner = page.locator('[role="status"]:visible').filter(has_text=re.compile(r"^(正在|加载中|读取中)"))
                    expect(spinner).to_have_count(0, timeout=8_000)
                    if name == "conversation":
                        expect(page.locator(".inbox-stream .chat-bubble").first).to_be_visible()
                    expect(page.locator(".form-alert.error:visible")).to_have_count(0)
                    if name == "worker-submit":
                        expect(page.get_by_role("button", name=re.compile("提交结果"))).to_be_visible()
                        expect(page.get_by_text("回传图片", exact=False).first).to_be_visible()
                        expect(page.locator('input[type="file"]')).to_have_count(1)
                    doc = page.evaluate("({viewport: innerWidth, scroll: document.documentElement.scrollWidth})")
                    entry["document"] = doc
                    assert doc["scroll"] <= width + 1 and doc["viewport"] <= width + 1, f"page-level horizontal overflow: {doc}"
                    assert not es, "; ".join(dict.fromkeys(es))
                except Exception as error:
                    entry["failure"] = str(error)
                    failures.append(f"{kind}/{name}: {error}")
                finally:
                    if page.url.startswith(base + "/") and (page.url == base + path or name == "conversation"):
                        try:
                            page.screenshot(path=str(file), full_page=True, animations="disabled", timeout=12_000)
                            entry["screenshot"] = file.name
                            print("SCREENSHOT", file.name, flush=True)
                        except Exception as error:
                            failures.append(f"{kind}/{name} screenshot: {error}")
                    evidence.append(entry)

            def check(name, action):
                es.clear()
                before = len(failures)
                try:
                    action()
                    page.wait_for_load_state("networkidle", timeout=12_000)
                    expect(page.locator(".form-alert.error:visible")).to_have_count(0)
                    assert not es, "; ".join(dict.fromkeys(es))
                except Exception as error:
                    failures.append(f"{kind}/{name}: {error}")
                passed = len(failures) == before
                interactions.append({"viewport": kind, "name": name, "passed": passed})
                print("PASS" if passed else "FAIL", kind, name, flush=True)
                return passed

            def check_accounts_redirect():
                page.goto(base + "/admin/accounts", wait_until="domcontentloaded", timeout=12_000)
                expect(page).to_have_url(base + "/admin/customers")
                expect(page.get_by_role("region", name="客户档案管理")).to_be_visible()

            page = context.new_page()
            instrument(page)
            capture(page, "login", "/login", "登录工作空间|登录.*工作台|登录")
            if not check("password-toggle", lambda: check_password_toggle(page)):
                page.goto(base + "/login", wait_until="networkidle")
            expect(page.get_by_placeholder("请输入密码")).to_have_attribute("type", "password")
            login(page, "ADMIN", "/admin")
            for name, path, title in ADMIN:
                capture(page, name, path, title)
                if name == "overview":
                    check("dashboard-scope-and-drilldown", lambda: check_dashboard(page, base, capture))
                    page.goto(base + "/admin", wait_until="networkidle")
                    navigation = check_desktop_navigation if kind == "desktop" else check_mobile_navigation
                    check("navigation", lambda: navigation(page, base, capture))
                elif name in ("tasks", "customers"):
                    if not check(name + "-search", lambda: check_search(page, name)):
                        page.goto(base + path, wait_until="networkidle")
                    if name == "customers":
                        if not check("customer-draft-reset", lambda: check_customer_draft(page)):
                            page.goto(base + path, wait_until="networkidle")
                        if not check("single-customer-classification", lambda: check_single_classification(page)):
                            page.goto(base + path, wait_until="networkidle")
                        check("customer-detail", lambda: check_customer_detail(page, base, capture))
                        check("accounts-redirect", check_accounts_redirect)
                    else:
                        check("ticket-draft-reset", lambda: check_ticket_draft(page))
                elif name == "messages":
                    item = page.locator(".inbox-item").first
                    try:
                        expect(item).to_be_visible(timeout=10_000)
                        item.click()
                        capture(page, "conversation", path, title, navigate=False)
                    except Exception as error:
                        failures.append(f"{kind}/conversation selection: {error}")
            context.close()

            context = browser.new_context(
                viewport={"width": width, "height": height},
                **({"user_agent":"Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile MicroMessenger/8.0 wxwork/4.1"} if kind=="mobile" else {}), device_scale_factor=1,
                is_mobile=kind == "mobile", has_touch=kind == "mobile",
                locale="zh-CN", timezone_id="Asia/Shanghai", reduced_motion="reduce",
                service_workers="block",
            )
            context.route("**/*", guard)
            worker = context.new_page()
            instrument(worker)
            worker.goto(base + "/login")
            login(worker, "WORKER", "/m")
            capture(worker, "worker-home", "/m", "我的任务")
            page = worker
            check("worker-search", lambda: check_worker_search(worker))
            capture(worker, "worker-ticket", worker_path, "隔离工单")
            capture(worker, "worker-submit", pending_path, "待提交验收工单")
            check("worker-draft", lambda: check_worker_draft(worker))
            context.close()
        browser.close()
        if os.environ.get("QA_CANVAS_GL") == "1":
            # Explicit GPU software backend for CI; separate from production browser defaults.
            for enabled in (True, False):
                browser = browser_api.chromium.launch(
                    headless=True, executable_path=os.environ.get("QA_CHROMIUM") or None,
                    args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"]
                    if enabled else ["--disable-webgl"],
                )
                context = browser.new_context(viewport={"width": 1440, "height": 960}, reduced_motion="no-preference")
                context.route("**/*", guard)
                page = context.new_page()
                errors = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                requested = []
                page.on("request", lambda request: requested.append(urlsplit(request.url).path))
                page.goto(base + "/login", wait_until="domcontentloaded")
                # The form must work independently of optional GPU decoration.
                account = page.get_by_placeholder("请输入账号")
                expect(account).to_be_editable()
                account.fill("keyboard-check")
                expect(account).to_have_value("keyboard-check")
                account.clear()
                page.wait_for_load_state("networkidle")
                mode = "ready" if enabled else "fallback"
                art = page.locator(".technology-art")
                # SwiftShader compiles on the CPU. Bound the wait separately from the form.
                expect(art).to_have_attribute("data-canvas-state", mode, timeout=15000 if enabled else 5000)
                expect(page.get_by_placeholder("请输入账号")).to_be_editable()
                assert ("/brand/workspace-mark.svg" in requested) == enabled
                assert not errors, errors
                if enabled:
                    expect(art.locator("canvas")).to_be_visible()
                    assert art.locator("canvas").evaluate("(c) => c.width > 300 && c.height > 200")
                    page.screenshot(path=str(out / "desktop-login-canvasui.png"), full_page=True)
                    art.locator("canvas").evaluate("(c) => c.dispatchEvent(new Event('webglcontextlost'))")
                    expect(art).to_have_attribute("data-canvas-state", "fallback")
                print(f"PASS Canvas UI login: {mode}, form remains editable", flush=True)
                context.close()
                browser.close()

    (out / "manifest.json").write_text(
        json.dumps({"synthetic": True, "results": evidence, "interactions": interactions, "failures": failures},
                   ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    if failures:
        raise SystemExit("\n".join(failures))
    print(f"PASS {len(evidence)}/{len(evidence)} real-route browser screenshots, headings, loading, global overflow, and console checks", flush=True)


if __name__ == "__main__":
    main()
