#!/usr/bin/env python3
"""从 stdin 读 Stitch 生成响应 JSON，打印下载地址与 AI 反馈。
用法: cat gen/<slug>.json | python3 extract_urls.py <slug>
输出: screenshot_url<TAB>html_url<TAB>screen_name
      DESC: ... / SUGGESTIONS: ...
"""
import json, sys

def main():
    d = json.load(sys.stdin)
    comps = d.get("outputComponents", [])
    shot = html = name = ""
    for c in comps:
        for scr in c.get("design", {}).get("screens", []):
            name = scr.get("name", name)
            shot = (scr.get("screenshot") or {}).get("downloadUrl", shot) or shot
            html = (scr.get("htmlCode") or {}).get("downloadUrl", html) or html
    desc = ""
    sug = []
    for c in comps:
        t = c.get("text", {})
        if isinstance(t, str):
            desc = desc or t
            continue
        desc = t.get("description", desc) or desc
        sug += t.get("suggestions", []) or []
    print("\t".join([shot, html, name]))
    print("DESC:", desc[:400])
    for s in sug[:4]:
        print("SUG:", s[:150])

main()
