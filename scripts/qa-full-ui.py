#!/usr/bin/env python3
"""Capture every rendered SocialTask page in the disposable Next/DB fixture.

Use SOCIALTASK_FULL_UI_QA=1 with scripts/test-next-runtime.mjs, never a live URL.
Existing interaction assertions remain in browser-acceptance.py.
"""
import json
import os
import re
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


WIDTHS = {"desktop": (1440, 960), "mobile": (390, 844)}
ADMIN = [
    ("overview", "/admin", "客户与工单看板"),
    ("messages", "/admin/messages", "企微内部消息"),
    ("kf", "/admin/kf", "微信客服会话"),
    ("tasks", "/admin/tasks", "工单中心"),
    ("people", "/admin/people", "组织通讯录"),
    ("customers", "/admin/customers", "客户档案"),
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
                es.clear()
                file = out / f"{kind}-{name}.png"
                entry = {"viewport": kind, "width": width, "height": height, "route": path, "name": name}
                try:
                    if navigate:
                        response = page.goto(base + path, wait_until="domcontentloaded", timeout=12_000)
                        assert response and response.status == 200, "expected HTTP 200 document"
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

            page = context.new_page()
            instrument(page)
            capture(page, "login", "/login", "登录工作空间|登录.*工作台|登录")
            login(page, "ADMIN", "/admin")
            for name, path, title in ADMIN:
                capture(page, name, path, title)
                if name == "messages":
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
            capture(worker, "worker-ticket", worker_path, "隔离工单")
            capture(worker, "worker-submit", pending_path, "待提交验收工单")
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
                page.goto(base + "/login")
                page.wait_for_load_state("networkidle")
                mode = "ready" if enabled else "fallback"
                art = page.locator(".technology-art")
                expect(art).to_have_attribute("data-canvas-state", mode)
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
        json.dumps({"synthetic": True, "results": evidence, "failures": failures}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    if failures:
        raise SystemExit("\n".join(failures))
    print(f"PASS {len(evidence)}/{len(evidence)} real-route browser screenshots, headings, loading, global overflow, and console checks", flush=True)


if __name__ == "__main__":
    main()
