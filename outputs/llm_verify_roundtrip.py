import json, urllib.request, sys

BASE = "http://localhost:8000/api/v1"
TOKEN = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJmM2QyMjFjYS1kN2Q5LTQ1M2YtOTIxYS1kYjE1MWFhOTQwZWUiLCJleHAiOjE3ODcyMjY1MDcsInR5cGUiOiJhY2Nlc3MifQ.LZFCBG9A57-V8bKcuJOaIJrT-_Z_Cm-bABE01EQCa90"

def post(path, body):
    req = urllib.request.Request(BASE + path, method="POST")
    req.add_header("Content-Type", "application/json")
    req.add_header("Authorization", f"Bearer {TOKEN}")
    data = json.dumps(body).encode()
    try:
        with urllib.request.urlopen(req, data, timeout=60) as r:
            return r.status, r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()

# 工具清单（resource.exec）
tools = [{
    "type": "function",
    "function": {
        "name": "resource.exec",
        "description": "在宿主沙箱执行一条只读 Shell 命令",
        "parameters": {"type": "object", "required": ["cmd"], "properties": {"cmd": {"type": "string"}}}
    }
}]

# ===== 第一轮：让 LLM 决定调工具 =====
round1_msgs = [{"role": "user", "content": "帮我看一下当前目录结构，用 ls -la 列出即可"}]
s1, b1 = post("/llm/deepseek", {"messages": round1_msgs, "tools": tools, "stream": False})
print(f"[Round1] HTTP {s1}")
tcs = []
try:
    j1 = json.loads(b1)
    tcs = j1["choices"][0]["message"].get("tool_calls") or []
    print(f"[Round1] tool_calls={len(tcs)}")
    if tcs:
        print("  tool_call:", json.dumps(tcs[0], ensure_ascii=False)[:300])
except Exception as e:
    print("[Round1] parse error:", b1[:300], e)
    sys.exit(1)

if not tcs:
    print("[FAIL] LLM 未生成 tool_call，链路未能验证")
    sys.exit(2)

# ===== 第二轮：标准形回灌（模拟修复后的前端 ReActAgent + Provider）=====
tc = tcs[0]
assistant_msg = {
    "role": "assistant",
    "content": "",
    "tool_calls": [{
        "id": tc["id"],
        "type": "function",
        "function": {"name": tc["function"]["name"], "arguments": tc["function"]["arguments"]}
    }]
}
tool_msg = {
    "role": "tool",
    "tool_call_id": tc["id"],
    "content": json.dumps({"tool": tc["function"]["name"], "ok": True, "data": "README.md\nsrc/\nbackend/", "error": None}, ensure_ascii=False)
}
round2_msgs = round1_msgs + [assistant_msg, tool_msg]
s2, b2 = post("/llm/deepseek", {"messages": round2_msgs, "tools": tools, "stream": False})
print(f"\n[Round2] HTTP {s2}")
if s2 == 200:
    j2 = json.loads(b2)
    final = j2["choices"][0]["message"].get("content") or ""
    print(f"[Round2] SUCCESS final={final[:200]}")
else:
    print(f"[Round2] FAIL body={b2[:400]}")

# ===== 对照：修复前会炸的「简化形」复现旧 bug =====
bad_assistant = {
    "role": "assistant",
    "content": "",
    "tool_calls": [{"id": tc["id"], "name": tc["function"]["name"], "arguments": json.loads(tc["function"]["arguments"])}]
}
s3, b3 = post("/llm/deepseek", {"messages": round1_msgs + [bad_assistant, tool_msg], "tools": tools, "stream": False})
print(f"\n[Control-旧格式] HTTP {s3}")
print(f"  旧格式 {'仍会 400（说明修复方向正确）' if s3 >= 400 else '居然通过？！'}: {b3[:200]}")
