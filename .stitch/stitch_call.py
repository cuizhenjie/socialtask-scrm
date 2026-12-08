#!/usr/bin/env python3
"""Stitch MCP 直连调用助手：从 ~/.zcode/mcp.json 读 key，调 tools/call，打印 content text。
用法: python3 stitch_call.py <tool_name> '<json_arguments>'
安全: 仅 https；host 固定 stitch.googleapis.com；解析后 IP 拒绝私网/环回/链路本地/保留地址。
"""
import ipaddress, json, os, socket, sys, urllib.request

ENDPOINT = "https://stitch.googleapis.com/mcp"
ALLOWED_HOST = "stitch.googleapis.com"

def check_ssrf(url):
    p = urllib.parse.urlparse(url)
    if p.scheme != "https" or p.hostname != ALLOWED_HOST:
        raise ValueError("only https to stitch.googleapis.com allowed")
    infos = socket.getaddrinfo(p.hostname, p.port or 443, proto=socket.IPPROTO_TCP)
    fakeip = ipaddress.ip_network("198.18.0.0/15")  # 本机 Clash TUN fake-ip 段，真实出口由本地代理完成
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if ip in fakeip:
            continue
        if (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved
                or ip.is_multicast or ip.is_unspecified):
            raise ValueError(f"resolved address {ip} is not allowed")

def api_key():
    # 优先读环境变量；未设置时回退到本机 MCP 配置文件（路径可用 STITCH_MCP_CONFIG 覆盖）。
    env = os.environ.get('STITCH_API_KEY')
    if env:
        return env.strip()
    config = os.environ.get(
        'STITCH_MCP_CONFIG', os.path.expanduser('~/.zcode/mcp.json'))
    d = json.load(open(config))
    return d['mcpServers']['stitch']['headers']['X-Goog-Api-Key']

def call(tool, args, timeout=300):
    check_ssrf(ENDPOINT)
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                       "params": {"name": tool, "arguments": args}}).encode()
    req = urllib.request.Request(ENDPOINT, data=body, headers={
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
        "X-Goog-Api-Key": api_key()})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        d = json.loads(r.read())
    if 'error' in d:
        print("RPC_ERROR:", json.dumps(d['error'], ensure_ascii=False)); sys.exit(2)
    content = d.get('result', {}).get('content', [])
    return '\n'.join(c.get('text', '') for c in content if c.get('type') == 'text')

if __name__ == '__main__':
    tool = sys.argv[1]
    args = json.loads(sys.argv[2]) if len(sys.argv) > 2 else {}
    print(call(tool, args))
