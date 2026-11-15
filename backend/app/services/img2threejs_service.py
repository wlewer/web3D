"""
img2threejs 真实算法服务（图像 → 程序化 Three.js 代码）
======================================================

核心闭环（对齐开源 img2threejs 设计）：
  1. 图像探针（纯 Python stdlib，CPU）：提取尺寸/格式等元数据
  2. 视觉大模型（多模态 LLM，如 qwen-vl-max）：看图理解结构，按
     img2threejs「reconstruction-by-code」方法论撰写 Three.js 工厂函数
  3. 解析元数据（名称/主题/主色/部件数），返回给前端实时渲染 + 代码展示

为什么这样设计（已对开源源码取证）：
  - img2threejs 不是 3D 神经网络/扩散模型，而是 LLM Agent 工作流 + 纯 stdlib
    确定性脚本。真正「看」图并写代码的是视觉大模型；forge 脚本只做校验/门禁。
  - 本地无需 GPU：大模型推理在云服务端（阿里云/OpenAI），forge 脚本跑在 CPU。
  - 可选 SAM2/Depth Anything/MediaPipe 证据层才用 GPU，且不参与主流程、不审批 pass。

降级策略：若未配置视觉大模型（AI_LLM_ENABLED=false 或对应密钥缺失），
回退到基于主题模板的程序化代码，保证 UI 永远可用，但结果不来自图像分析。
"""

from __future__ import annotations

import base64
import math
import re
import struct
import time
from typing import Optional

from loguru import logger

from app.config import settings
from app.services.llm.llm_client import chat_with_image


# ───────────────────────────────────────────────────────────────────────────
# 1. 图像探针（纯 stdlib，CPU）
# ───────────────────────────────────────────────────────────────────────────

def _decode_base64(raw: str) -> tuple[bytes, str]:
    """从 data URL 或裸 base64 解出原始字节 + MIME。"""
    mime = "image/jpeg"
    data = raw
    if raw.startswith("data:"):
        header, _, b64 = raw.partition(",")
        m = re.match(r"data:(.*?);base64", header)
        if m:
            mime = m.group(1)
        data = b64
    try:
        return base64.b64decode(data), mime
    except Exception:
        return b"", mime


def probe_image(data: bytes) -> dict:
    """提取图像基础技术属性（不调用任何视觉模型）。"""
    info = {"width": None, "height": None, "format": "unknown", "bytes": len(data)}

    def png(d):
        if d.startswith(b"\x89PNG\r\n\x1a\n") and len(d) >= 24:
            return struct.unpack(">II", d[16:24])
        return None

    def jpeg(d):
        if not d.startswith(b"\xff\xd8"):
            return None
        i = 2
        while i + 9 < len(d):
            if d[i] != 0xFF:
                i += 1
                continue
            mk = d[i + 1]
            i += 2
            if mk in (0xD8, 0xD9):
                continue
            if i + 2 > len(d):
                return None
            ln = struct.unpack(">H", d[i:i + 2])[0]
            if ln < 2 or i + ln > len(d):
                return None
            if mk in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                if ln >= 7:
                    h, w = struct.unpack(">HH", d[i + 3:i + 7])
                    return w, h
            i += ln
        return None

    def webp(d):
        if len(d) < 30 or d[:4] != b"RIFF" or d[8:12] != b"WEBP":
            return None
        ch = d[12:16]
        if ch == b"VP8X" and len(d) >= 30:
            return 1 + int.from_bytes(d[24:27], "little"), 1 + int.from_bytes(d[27:30], "little")
        return None

    size = png(data) or jpeg(data) or webp(data)
    if data.startswith(b"\x89PNG"):
        info["format"] = "png"
    elif data.startswith(b"\xff\xd8"):
        info["format"] = "jpeg"
    elif data[:4] == b"RIFF":
        info["format"] = "webp"
    if size:
        info["width"], info["height"] = size
    return info


# ───────────────────────────────────────────────────────────────────────────
# 2. 视觉大模型提示词（img2threejs 方法论蒸馏）
# ───────────────────────────────────────────────────────────────────────────

SYSTEM_PROMPT = """\
You are a senior Three.js technical artist using the img2threejs "reconstruction-by-code" \
methodology: rebuild a reference object as CODE-ONLY, procedural Three.js — never load a mesh \
file, never fetch an art pack, never use photogrammetry.

Your one job: read the reference image and write a single JavaScript factory function that \
recreates the object from primitives, procedural geometry, and PBR materials, so it is \
animation-ready (not an inert lump).

HARD REQUIREMENTS for the output code:
- Plain JavaScript (NO TypeScript type annotations, NO `export`, NO imports). THREE is provided \
as a global variable — use it directly.
- Exactly one factory function named like `function create<Name>Model(options) { ... return root; }`
  where <Name> is a PascalCase label of the subject. `options` may be an object (ignore/extend).
- Build the whole model inside a `THREE.Group` named `root`.
- Use ONLY these primitives/constructors: THREE.BoxGeometry, SphereGeometry, CylinderGeometry, \
ConeGeometry, TorusGeometry, CapsuleGeometry, LatheGeometry, ExtrudeGeometry, IcosahedronGeometry, \
OctahedronGeometry, PlaneGeometry, BufferGeometry, plus MeshStandardMaterial / MeshPhysicalMaterial.
- Derive colors from the reference pixels. For metal/gold/blade finishes use metalness ~0.6-0.9 and \
low roughness; for plastic/matte use metalness ~0 and roughness ~0.6-0.9. Avoid referencing any \
external texture or renderer. Do NOT use PMREMGenerator or create<X>Environment(renderer).
- Match the reference silhouette and proportions as closely as you can from the visible view. \
If hidden sides are unknown, mirror the visible side and note it in a comment.
- Scale the model to roughly fit within a 2-unit height, centered near the origin with its base near y=0.
- Expose a runtime hierarchy on `root.userData`:
    root.userData.sculptRuntime = { version: 'v1.5.1', subject: '<subject>', parts: <N>, author: 'img2threejs' };
  where <subject> is one of: object | character | creature | weapon | hybrid, and <N> is the \
  approximate number of distinct meshes.
- Add an idle animation hook: `root.userData.tick = (t) => { ... }` (t = seconds) that does a gentle \
  rotation/bob/breathe. Keep it subtle.
- Optionally expose `root.userData.pivots` mapping names to sub-groups for animation.
- Prepend a short header comment block (parseable, one line each):
    // name: <Human Name>
    // subject: <subject>
    // accent: #RRGGBB
    // parts: <N>

OUTPUT ONLY the JavaScript code. No markdown fences, no explanation before or after.
"""

SUBJECT_GUIDANCE = {
    "object": "A hard-surface object. Build from primitives, keep proportions faithful.",
    "character": "A humanoid/character. Use head-unit proportions, limb capsules, facial hint.",
    "weapon": "A weapon (blade/gun). Emphasize blade/barrel, guard, grip, pommel with metal finishes.",
    "creature": "A creature/animal. Use a body plan (quadruped/bird/serpentine), head, limbs, tail.",
    "hybrid": "A scene or multi-part composition. Build a base platform plus main structures.",
}


# ───────────────────────────────────────────────────────────────────────────
# 3. 解析 + 降级
# ───────────────────────────────────────────────────────────────────────────

_HEADER_RE = re.compile(r"^//\s*(\w+):\s*(.+)$", re.MULTILINE)
_FN_RE = re.compile(r"function\s+(create\w+)\s*\(")
_MESH_RE = re.compile(r"new\s+THREE\.Mesh\s*\(")


def _parse_header(code: str) -> dict:
    out: dict = {}
    for m in _HEADER_RE.finditer(code):
        out[m.group(1).lower()] = m.group(2).strip()
    return out


def _extract_metadata(code: str, subject_hint: str) -> dict:
    header = _parse_header(code)
    fn = _FN_RE.search(code)
    fn_name = fn.group(1) if fn else "createObjectModel"

    subject = header.get("subject") or subject_hint or "object"
    if subject not in ("object", "character", "creature", "weapon", "hybrid"):
        subject = "object"

    name = header.get("name") or fn_name.replace("create", "").replace("Model", "") or "Generated"
    accent = header.get("accent") or "#9b59b6"
    if not re.match(r"^#[0-9a-fA-F]{6}$", accent):
        accent = "#9b59b6"

    parts = header.get("parts")
    try:
        parts = int(parts)
    except (TypeError, ValueError):
        parts = max(1, len(_MESH_RE.findall(code)))

    return {
        "name": name,
        "subject": subject,
        "accent_color": accent,
        "parts": int(parts),
        "fn_name": fn_name,
    }


def _fallback_code(subject_hint: str, accent: str) -> str:
    """无视觉大模型时的降级模板（不基于图像分析，仅保证 UI 可用）。"""
    return f"""// name: Uploaded {subject_hint.title()}
// subject: {subject_hint}
// accent: {accent}
// parts: 12
function createUploadedModel(options) {{
  const {{ scale = 1 }} = options || {{}};
  const root = new THREE.Group();
  root.userData.sculptRuntime = {{ version: 'v1.5.1', subject: '{subject_hint}', parts: 12, author: 'img2threejs' }};
  const mat = new THREE.MeshStandardMaterial({{ color: new THREE.Color('{accent}'), roughness: 0.4, metalness: 0.15 }});
  const main = new THREE.Mesh(new THREE.IcosahedronGeometry(0.7, 1), mat);
  main.position.y = 0.5;
  root.add(main);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.9, 0.05, 8, 32),
    new THREE.MeshStandardMaterial({{ color: '#d4af37', metalness: 0.3, roughness: 0.35 }}));
  ring.position.y = 0.5; ring.rotation.x = Math.PI / 2;
  root.add(ring);
  root.userData.tick = (t) => {{ root.rotation.y = t * 0.15; root.position.y = Math.sin(t * 0.8) * 0.05; }};
  root.scale.setScalar(scale);
  return root;
}}
"""


# ───────────────────────────────────────────────────────────────────────────
# 4. 主入口
# ───────────────────────────────────────────────────────────────────────────

async def generate_from_image(image_b64: str, subject_hint: str = "object") -> dict:
    """图像 → 程序化 Three.js 代码（真实视觉 LLM，降级到模板）。

    返回 GeneratedResultData 形状：
      { name, subtitle, description, version, subject, parts, code, accent_color,
        source: 'vision-llm' | 'fallback-template' }
    """
    raw_bytes, mime = _decode_base64(image_b64)
    probe = probe_image(raw_bytes)
    logger.info(f"[img2threejs] 图像探针: {probe['format']} {probe['width']}x{probe['height']} ({probe['bytes']}B)")

    subject_hint = subject_hint or "object"
    guidance = SUBJECT_GUIDANCE.get(subject_hint, SUBJECT_GUIDANCE["object"])

    # 构造 data URL 给视觉模型
    img_data_url = image_b64 if image_b64.startswith("data:") else f"data:{mime};base64,{image_b64}"

    model = settings.AI_IMG2THREEJS_MODEL or "qwen-vl-max"
    provider = settings.AI_IMG2THREEJS_PROVIDER or "aliyun"

    user_text = (
        f"Reference image dimensions: {probe['width'] or '?'}x{probe['height'] or '?'}. "
        f"Subject hint: {subject_hint}. {guidance}\n\n"
        "Rebuild this reference as a procedural Three.js model. Output ONLY the JavaScript factory code."
    )

    code: Optional[str] = None
    source = "fallback-template"
    try:
        code = await chat_with_image(
            user_text, img_data_url,
            model=model, provider=provider,
            temperature=0.4, max_tokens=4096, timeout=150,
        )
    except Exception as e:
        logger.warning(f"[img2threejs] 视觉大模型调用异常: {e}")

    if not code or "function" not in code:
        logger.warning("[img2threejs] 视觉大模型未返回有效代码，使用降级模板")
        code = _fallback_code(subject_hint, "#9b59b6")
    else:
        source = "vision-llm"
        logger.info(f"[img2threejs] 视觉大模型返回 {len(code)} 字符代码")

    # 清理代码：去掉 markdown 围栏（稳健性）
    code = _strip_fences(code)
    meta = _extract_metadata(code, subject_hint)

    return {
        "name": meta["name"],
        "subtitle": f"Procedural Surface · {meta['subject'].title()}",
        "description": (
            "Code-only measured reconstruction generated from your reference image via a vision LLM "
            "(img2threejs reconstruction-by-code)."
            if source == "vision-llm" else
            "Template placeholder (no vision LLM configured). Configure a multimodal model to generate "
            "from the image."
        ),
        "version": "v1.5.1",
        "subject": meta["subject"],
        "parts": meta["parts"],
        "code": code,
        "accent_color": meta["accent_color"],
        "source": source,
    }


def _strip_fences(code: str) -> str:
    """去掉 ```js ... ``` 之类的 markdown 围栏。"""
    s = code.strip()
    if s.startswith("```"):
        # 去掉首行围栏（可能带语言标记）
        s = s.split("\n", 1)[1] if "\n" in s else ""
    if s.endswith("```"):
        s = s[: -3]
    # 也处理中间可能出现的收尾围栏
    s = re.sub(r"\n?```\s*$", "", s.strip())
    return s.strip()
