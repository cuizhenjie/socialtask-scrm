#!/usr/bin/env python3
"""单屏生成器：读 screens-manifest.json，按 slug 生成一屏，响应打印到 stdout。
用法: python3 gen_one.py <slug>
不写任何文件（由调用方用静态路径重定向落盘），仅访问 stitch.googleapis.com。
"""
import json, os, re, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from stitch_call import call

SLUG_RE = re.compile(r"^[a-z0-9-]+$")

def main():
    slug = sys.argv[1]
    if not SLUG_RE.match(slug):
        print("bad slug", file=sys.stderr); sys.exit(3)
    base = os.path.dirname(os.path.abspath(__file__))
    manifest = json.load(open(os.path.join(base, "screens-manifest.json")))
    s = next((x for x in manifest["screens"] if x["slug"] == slug), None)
    if not s:
        print("slug not found", file=sys.stderr); sys.exit(4)
    args = {
        "projectId": manifest["projectId"],
        "prompt": s["prompt"],
        "designSystem": manifest["designSystem"],
        "deviceType": s["device"],
    }
    print(call("generate_screen_from_text", args, timeout=580))

main()
