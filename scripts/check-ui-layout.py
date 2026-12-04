#!/usr/bin/env python3
"""Chromium layout tests against actual TSX markup + CSS rendered with an offline adapter.
No authentication, effects, API requests or React event simulation. Requires Node, TypeScript and Playwright.
Run the existing browser-acceptance.py separately for the real application and business-flow checks.
"""
import argparse
import os
import subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--messages-only', action='store_true', help='Check conversation layout and ticket form only.')
args = parser.parse_args()
OUT = Path(os.getenv('UI_EVIDENCE_DIR', str(ROOT / 'ui-layout-evidence')))
OUT.mkdir(parents=True, exist_ok=True)
checks = 0

def check(condition, label):
    global checks
    if not condition:
        raise AssertionError(label)
    checks += 1
    print('PASS:', label)

def fixture(scenario):
    return subprocess.check_output(['node', str(ROOT / 'scripts/ui-layout-fixture.cjs'), scenario], cwd=ROOT, text=True)

with sync_playwright() as p:
    options = {'headless': True}
    if os.getenv('UI_CHROMIUM_EXECUTABLE'):
        options['executable_path'] = os.environ['UI_CHROMIUM_EXECUTABLE']
    browser = p.chromium.launch(**options)
    scenarios = ['messages', 'messages-list', 'modal', 'empty']
    if not args.messages_only:
        scenarios.extend(['dashboard', 'mobile', 'login'])
    html_cache = {name: fixture(name) for name in scenarios}
    page = browser.new_page(device_scale_factor=1, reduced_motion='reduce')
    # Any HTTP request from the fixture is a regression; block it even if one is introduced.
    requests = []
    page.route('**/*', lambda route: (requests.append(route.request.url), route.abort()))
    def show(name, width, height):
        page.set_viewport_size({'width': width, 'height': height})
        page.set_content(html_cache[name], wait_until='load')
        page.evaluate('document.fonts.ready')
        # Mirror the production chat's scroll-to-latest effect for screenshot framing only.
        page.evaluate("document.querySelectorAll('.inbox-stream').forEach(e=>e.scrollTop=e.scrollHeight)")
        overflow = page.evaluate('document.documentElement.scrollWidth - innerWidth')
        check(overflow <= 1, f'{name} {width}px no page-wide horizontal overflow ({overflow}px)')
    def screenshot(name):
        page.screenshot(path=str(OUT / f'{name}.png'), animations='disabled')
    def check_composer(height):
        composer = page.get_by_label('回复内容', exact=True)
        check(composer.is_editable(), 'selected conversation accepts a text reply')
        check(page.get_by_role('form', name='回复会话').get_by_role('combobox').count() == 0, 'no message type selector')
        check(page.get_by_role('button',name='添加附件').is_enabled(), 'attachment action is available alongside the text field')
        send = page.get_by_role('button', name='发送应用消息', exact=True)
        position = send.bounding_box()
        check(position and position['y'] + position['height'] <= height + 1, 'send control within viewport')
    def check_scroll():
        stream = page.get_by_label('消息记录', exact=True)
        send = page.get_by_role('button', name='发送应用消息', exact=True)
        send_y = send.bounding_box()['y']
        # Populate a history longer than this viewport, then read an older message.
        scrolls = stream.evaluate("""el => {
            const message = el.querySelector('.chat-line');
            for (let i = 0; i < 25; i++) el.appendChild(message.cloneNode(true));
            el.scrollTop = el.scrollHeight;
            const bottom = el.scrollTop;
            el.scrollTop = 0;
            return bottom > 0 && el.scrollTop === 0;
        }""")
        check(scrolls, 'message history scrolls inside its own region')
        check(abs(send.bounding_box()['y'] - send_y) < 1, 'composer stays in place while reading history')
    for w, h in [(1536,960),(1366,900),(1024,900),(768,1024)]:
        show('messages',w,h)
        listing = page.get_by_role('region', name='会话列表').bounding_box()
        chat = page.get_by_role('region', name='会话内容').bounding_box()
        check(listing and chat and listing['x'] + listing['width'] <= chat['x'] + 1 and abs(listing['y'] - chat['y']) <= 1, f'{w}px conversations beside chat')
        check(page.get_by_role('button',name='会话详情',exact=True).is_visible(), f'{w}px conversation details accessible')
        check(not page.locator('.inbox-context').is_visible(), f'{w}px details folded by default')
        check_composer(h)
        if w == 1536: screenshot('messages-desktop')
        if w == 768: screenshot('messages-tablet')
        check_scroll()
    show('messages',1536,960)
    page.locator('.app-shell').evaluate('e=>e.classList.add("sidebar-collapsed")')
    page.wait_for_function("Math.abs(document.querySelector('.sidebar').getBoundingClientRect().width - 68) < 1", timeout=2000)
    check(abs(page.locator('.sidebar').bounding_box()['width'] - 68) < 1, 'collapsed desktop navigation width')
    check(page.evaluate('document.documentElement.scrollWidth <= innerWidth+1'), 'collapsed layout does not overflow')
    show('messages',390,844)
    check(not page.locator('.inbox-list').is_visible() and page.locator('.inbox-conversation').is_visible(), 'mobile selected conversation hides list')
    check(page.locator('.inbox-back').is_visible(), 'mobile back control visible')
    check_composer(844)
    screenshot('messages-mobile-thread')
    check_scroll()
    show('messages-list',390,844)
    check(page.locator('.inbox-list').is_visible() and not page.locator('.inbox-conversation').is_visible(), 'mobile conversation list state')
    page.locator('.sidebar').evaluate('e=>e.classList.add("open")')
    page.locator('.sidebar').wait_for(state='visible', timeout=2000)
    check(page.locator('.sidebar').is_visible(), 'mobile navigation open CSS state')
    page.locator('.sidebar').evaluate('e=>e.classList.remove("open")')
    page.locator('.sidebar').wait_for(state='hidden', timeout=2000)
    screenshot('messages-mobile-list')
    show('messages',320,760)
    check(page.locator('.inbox-back').is_visible(), '320px conversation back control')
    check_composer(760)
    show('empty',1536,960)
    check(page.locator('.inbox-placeholder').is_visible(), 'no selection empty state')
    check(page.get_by_label('回复内容',exact=True).count() == 0, 'empty conversation has no reply target')
    show('modal',1366,900)
    check(page.get_by_role('dialog').is_visible(), 'ticket modal visible')
    check(page.get_by_label('标题').count() == 1, 'field label is associated with input')
    check(page.get_by_label('工单模板').count() == 1, 'ticket template selector is labeled')
    page.get_by_label('标题').focus()
    check(page.get_by_label('标题').evaluate('e=>getComputedStyle(e).outlineStyle') == 'solid', 'visible keyboard focus')
    screenshot('ticket-modal')
    if not args.messages_only:
        for w,h in [(1536,960),(1024,900),(390,844),(320,760)]:
            show('dashboard',w,h)
            frame = page.get_by_role('region', name='客户工单看板')
            summary = frame.locator('.ds-summary-band')
            check(summary.locator('dt').all_text_contents() == ['客户档案','全部工单','未结工单 SLA 超时','审核已完成']
                  and summary.locator('dd').all_text_contents() == ['83','128','4','91'], f'dashboard {w}px scoped metrics')
            check(summary.get_by_role('link', name='查看 4 张未结 SLA 超时工单').get_attribute('href')
                  == '/admin/tasks?sla=OPEN_BREACHED&scope=customers', f'dashboard {w}px overdue drill-down')
            columns = frame.locator('section[data-status]')
            check(columns.count() == 4, f'dashboard {w}px workflow status columns')
            grid_columns = columns.first.evaluate("el=>getComputedStyle(el.parentElement).gridTemplateColumns.split(' ').length")
            check(grid_columns == (4 if w > 1150 else 2 if w > 560 else 1), f'dashboard {w}px responsive board grid')
            for status,label,count,task in [('PENDING','待处理',21,42),('REWORK','需返工',3,45),
                                            ('SUBMITTED','待审核',10,43),('COMPLETED','已完成',91,44)]:
                column = frame.get_by_role('region', name=label+'工单', exact=True)
                heading = column.get_by_role('heading', level=3).get_by_role('link')
                check(column.get_attribute('data-status') == status and heading.locator('span').inner_text() == str(count)
                      and heading.get_attribute('href') == f'/admin/tasks?status={status}&scope=customers'
                      and column.locator(f'a[href="/admin/tasks?task={task}"]').is_visible(), f'dashboard {w}px {status} count, card and drill-down')
            if w==1536: screenshot('dashboard-desktop')
        for w,h in [(1440,900),(390,844),(320,760)]:
            show('login',w,h)
            check(page.get_by_role('button',name='登录系统').is_visible(), f'login {w}px submit accessible')
            check(page.get_by_placeholder('请输入密码').get_attribute('type') == 'password', 'password field type retained')
            if w==1440: screenshot('login-desktop')
            if w==390: screenshot('login-mobile')
        for w,h in [(390,844),(320,760)]:
            show('mobile',w,h)
            check(page.locator('.mobile-stat').count() == 3, 'mobile task state summary')
            check(page.locator('.mobile-task').count() == 3, 'fixture tasks render')
            check(page.locator('.mobile-bottom').bounding_box()['y']+page.locator('.mobile-bottom').bounding_box()['height'] <= h+1, 'mobile bottom nav fits viewport')
            if w==390: screenshot('mobile-task-list')
    check(not requests, 'no external requests made')
    browser.close()
print(f'PASS: {checks} offline layout assertions. Not a full application build or browser acceptance test.')
