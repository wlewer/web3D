#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成 00_索引_总览.html：模块总览 + vendor 分区 + 消息协议 + 二次开发点 + 读写指引。"""
import json
import os

BASE = "/Coze/Drive/扣子/index.js模块拆分"
DATA = json.load(open(os.path.join(BASE, "_module_data.json"), encoding="utf-8"))

# ---- 数据 ----
VENDOR = [
    ("1~780", "核心工具平台", "事件派发、异步工具、日志、内存分配等引擎基础设施"),
    ("809~3500", "数学库", "Vec2/3/4、Mat3/4、Quat、Color、曲线等向量与矩阵运算"),
    ("3681~6300", "图形格式枚举", "纹理格式、像素格式、顶点格式等图形常量定义"),
    ("6290~14200", "GPU后端", "WebGPU/WebGL2 设备抽象、缓冲区、着色器、管线状态"),
    ("15846~20200", "设备创建与渲染资源", "图形设备创建、渲染目标、纹理、FrameBuffer 等"),
    ("20795~27713", "渲染管线", "相机、绘制队列、材质着色、光照、投影与渲染流程"),
    ("28046~34861", "几何与材质", "网格、材质、模型、边界、变形器与资源定义"),
    ("35128~37037", "GS排序内核", "高斯溅射 Gaussian Splat 排序与绘制内核"),
    ("37375~47492", "资源与组件系统", "资源加载、场景图、脚本组件、实体与层级管理"),
    ("47771~56078", "引擎应用与组件", "AppBase、Application、组件基类与生命周期"),
    ("56346~62462", "GSplat渲染组件", "高斯溅射渲染组件、LOD、缓冲区管理"),
    ("62910~67966", "GLTF/GLB解析", "glTF 场景/网格/材质/动画解析与加载"),
    ("67966~73123", "GS数据与纹理解析", "Basis/KTX 纹理压缩、GS 数据解码与上传"),
    ("73556~78291", "后处理与相机帧", "后处理特效、相机渲染目标与帧管理"),
]

CMDS = [
    ("ping", "就绪探测，iframe 向父页面回报可用性"),
    ("capture-thumbnail / save-camera / viewer:save-camera", "截取缩略图 / 保存当前相机视角"),
    ("frame / viewer:frame", "加载 / 切换到指定帧（模型帧号）"),
    ("load-camera / viewer:load-camera / restore-camera", "按配置加载相机视角"),
    ("pick", "拾取：点击位置回传世界坐标"),
    ("camera:subscribe", "订阅相机状态广播"),
    ("media:upsert / media:remove", "媒体标注（图片/视频）新增或移除"),
    ("annotation:sync", "标注数据同步"),
    ("focus", "聚焦到某标注 / 世界坐标"),
    ("worldToScreen", "世界坐标 → 屏幕坐标转换"),
    ("background", "背景设置：color / gradient / skybox / image"),
    ("decoration", "装饰设置：fog 雾 / light 灯光 / particle 粒子 / halo 光晕"),
]

EVTS = [
    ("viewer:ready / viewer:progress", "查看器就绪 / 加载进度回报"),
    ("pong", "ping 响应"),
    ("pick:result / hover / done / enabled / disabled / error", "拾取结果 / 悬停 / 完成 / 开关 / 错误"),
    ("camera:state / camera:subscribe:done", "相机状态广播 / 订阅完成"),
    ("media:done / error", "媒体标注完成 / 错误"),
    ("focus:done / error", "聚焦完成 / 错误"),
    ("worldToScreen:result / error", "坐标转换结果 / 错误"),
    ("annotation:sync:done / error", "标注同步完成 / 错误"),
    ("background:done / error", "背景设置完成 / 错误"),
    ("decoration:done / error / event", "装饰设置完成 / 错误 / 事件"),
    ("rgbp", "RGBP 相关数据广播"),
]

DEVS = [
    ("81678", "M03 界面UI与本地化", "加载条 100% 兜底隐藏", "加载完成后强制隐藏加载条的兜底逻辑，首次接触加载流程的入口"),
    ("84501", "M06 相机管理与镜头捕获", "相机三种格式识别与还原", "兼容引擎 snapshot 简写 / captureCameraState / 前端 CameraConfig 三种相机格式"),
    ("88633", "M10 渲染后处理与主查看器", "标注总是初始化", "强制标注系统在 noui 模式下也初始化，保证标注可视化"),
    ("88741", "M10 渲染后处理与主查看器", "LOD 锁定", "性能预算与 LOD 策略锁定，改动直接影响加载性能"),
    ("88760", "M10 渲染后处理与主查看器", "保存镜头应用", "save-camera / 镜头恢复的应用逻辑"),
    ("89926", "M12 主入口与消息协议", "loadGsplat", "GS 模型加载入口，业务对接起点"),
    ("90099~90759", "M12 主入口与消息协议", "业务消息处理区", "相机状态广播 / 拾取 / 背景 / 装饰 / 媒体标注 / 焦点 / 坐标转换等大量业务 postMessage 处理"),
]

# ---- 工具函数 ----
def esc(s):
    return (str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;"))

def module_rows():
    rows = []
    for m in DATA:
        rows.append(f"""<tr>
<td><span class="badge m-{m['id'].lower()}">{m['id']}</span></td>
<td><a href="#{m['id'].lower()}">{esc(m['name'])}</a></td>
<td>{esc(m['level'])}</td>
<td class="num">{m['start']}~{m['end']}</td>
<td class="num">{m['lines']}</td>
<td class="num">{m['decl_total']}</td>
<td>{esc(m['dev'])}</td>
</tr>""")
    return "\n".join(rows)

def module_details():
    blocks = []
    for m in DATA:
        decls = "、".join(m["decls"]) if m["decls"] else "（模块内以函数/表达式为主，无顶层命名声明，详见源码）"
        blocks.append(f"""<details id="{m['id'].lower()}" class="mod">
<summary><span class="badge m-{m['id'].lower()}">{m['id']}</span> <strong>{esc(m['name'])}</strong> <span class="range">{m['start']}~{m['end']} 行 · {m['lines']} 行</span></summary>
<div class="mod-body">
<p class="desc">{esc(m['desc'])}</p>
<table class="kv">
<caption>模块 {m['id']} · {esc(m['name'])} 关键信息</caption>
<tr><th>层级</th><td>{esc(m['level'])}</td></tr>
<tr><th>原始行号</th><td>{m['start']} ~ {m['end']}（共 {m['lines']} 行）</td></tr>
<tr><th>主要声明</th><td><code>{esc(decls)}</code></td></tr>
<tr><th>依赖</th><td>{esc(m['dep'])}</td></tr>
<tr><th>供谁使用</th><td>{esc(m['used_by'])}</td></tr>
<tr><th>二次开发点</th><td>{esc(m['dev'])}</td></tr>
<tr><th>对应文件</th><td><code>{m['id']}_{esc(m['name'])}.js</code></td></tr>
</table>
</div>
</details>""")
    return "\n".join(blocks)

def vendor_rows():
    rows = []
    for i, (rng, name, desc) in enumerate(VENDOR, 1):
        rows.append(f"""<tr>
<td class="num">{i}</td>
<td class="num">{rng}</td>
<td><strong>{esc(name)}</strong></td>
<td>{esc(desc)}</td>
</tr>""")
    return "\n".join(rows)

def cmds_rows():
    rows = []
    for name, desc in CMDS:
        rows.append(f"<tr><td><code>{esc(name)}</code></td><td>{esc(desc)}</td></tr>")
    return "\n".join(rows)

def evts_rows():
    rows = []
    for name, desc in EVTS:
        rows.append(f"<tr><td><code>{esc(name)}</code></td><td>{esc(desc)}</td></tr>")
    return "\n".join(rows)

def devs_rows():
    rows = []
    for line, mod, title, desc in DEVS:
        rows.append(f"""<tr>
<td class="num">{line}</td>
<td>{esc(mod)}</td>
<td><strong>{esc(title)}</strong></td>
<td>{esc(desc)}</td>
</tr>""")
    return "\n".join(rows)

# ---- HTML ----
HTML = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>index.js 模块化索引总览 · SuperSplat 查看器</title>
<style>
:root {{
  --bg: #F6F8FB;
  --card: #FFFFFF;
  --text: #152033;
  --sub: #637089;
  --brand: #2F6BFF;
  --green: #16A37B;
  --line: #E6EAF2;
  --code-bg: #F1F4FA;
  --warn: #B25E09;
}}
* {{ box-sizing: border-box; }}
html {{ scroll-behavior: smooth; }}
body {{
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  line-height: 1.65;
}}
.wrap {{ max-width: 1080px; margin: 0 auto; padding: 28px 20px 80px; }}
header.hero {{
  background: linear-gradient(135deg, #2F6BFF 0%, #5B8CFF 100%);
  color: #fff;
  border-radius: 14px;
  padding: 34px 36px;
  margin-bottom: 26px;
}}
header.hero h1 {{ margin: 0 0 8px; font-size: 26px; letter-spacing: .5px; }}
header.hero p {{ margin: 4px 0; opacity: .95; font-size: 14px; }}
header.hero .meta {{ margin-top: 14px; font-size: 12px; opacity: .85; display: flex; flex-wrap: wrap; gap: 8px 18px; }}
.badge {{
  display: inline-block; padding: 2px 9px; border-radius: 20px;
  font-size: 12px; font-weight: 600; color: #fff; vertical-align: middle;
}}
.m-m01 {{ background:#2F6BFF; }} .m-m02 {{ background:#4E5AA0; }} .m-m03 {{ background:#7A5CD6; }}
.m-m04 {{ background:#2E8F7B; }} .m-m05 {{ background:#16A37B; }} .m-m06 {{ background:#1FA8A0; }}
.m-m07 {{ background:#C07A2E; }} .m-m08 {{ background:#D98E32; }} .m-m09 {{ background:#C9533C; }}
.m-m10 {{ background:#B63B6B; }} .m-m11 {{ background:#8E4F8E; }} .m-m12 {{ background:#37475A; }}
nav.toc {{
  position: sticky; top: 12px; z-index: 10;
  background: var(--card); border: 1px solid var(--line); border-radius: 12px;
  padding: 12px 16px; margin-bottom: 24px; box-shadow: 0 2px 8px rgba(21,32,51,.05);
}}
nav.toc a {{ color: var(--brand); text-decoration: none; font-size: 14px; margin-right: 18px; white-space: nowrap; }}
nav.toc a:hover {{ text-decoration: underline; }}
a:focus-visible, summary:focus-visible {{
  outline: 2px solid var(--brand); outline-offset: 2px; border-radius: 4px;
}}
section {{ margin-bottom: 30px; scroll-margin-top: 70px; }}
details.mod {{ scroll-margin-top: 70px; }}
h2 {{
  font-size: 20px; border-left: 4px solid var(--brand); padding-left: 12px;
  margin: 0 0 14px; color: var(--text);
}}
.card {{
  background: var(--card); border: 1px solid var(--line); border-radius: 12px;
  padding: 18px 20px; margin-bottom: 14px;
}}
table {{ width: 100%; border-collapse: collapse; font-size: 13.5px; }}
caption {{
  caption-side: top; text-align: left; font-size: 13px; color: var(--sub);
  padding: 6px 2px 10px; font-weight: 600;
}}
th, td {{ border-bottom: 1px solid var(--line); padding: 9px 10px; text-align: left; vertical-align: top; }}
th {{ background: #F3F6FC; color: #33415C; font-weight: 600; white-space: nowrap; }}
tr:last-child td {{ border-bottom: none; }}
td.num, th.num {{ text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }}
code {{
  background: var(--code-bg); border-radius: 5px; padding: 1px 6px;
  font-family: "SF Mono", Consolas, Menlo, monospace; font-size: 12.5px; color: #1F3A93;
}}
.range {{ color: var(--sub); font-size: 12.5px; margin-left: 8px; font-weight: 400; }}
details.mod {{ border: 1px solid var(--line); border-radius: 10px; margin-bottom: 10px; background: var(--card); overflow: hidden; }}
details.mod summary {{ padding: 13px 18px; cursor: pointer; font-size: 14.5px; background: #FAFCFF; }}
details.mod summary:hover {{ background: #F1F6FF; }}
details.mod[open] summary {{ border-bottom: 1px solid var(--line); }}
.mod-body {{ padding: 16px 20px; }}
.mod-body .desc {{ margin: 0 0 12px; color: #33415C; }}
table.kv th {{ width: 110px; background: #F7F9FE; }}
.legend {{
  display: flex; flex-wrap: wrap; gap: 8px 20px; font-size: 12.5px; color: var(--sub);
  background: #EEF3FF; border: 1px dashed #BFD0FF; border-radius: 10px; padding: 10px 16px; margin-bottom: 14px;
}}
.legend b {{ color: var(--text); }}
.warnbox {{
  background: #FFF7EC; border: 1px solid #F2D3A8; color: var(--warn);
  border-radius: 10px; padding: 12px 16px; font-size: 13.5px; margin-bottom: 16px;
}}
.steps {{ padding-left: 22px; margin: 8px 0; }}
.steps li {{ margin-bottom: 8px; }}
@media print {{
  nav.toc {{ position: static; }}
  header.hero {{ -webkit-print-color-adjust: exact; print-color-adjust: exact; }}
  .badge, th {{ -webkit-print-color-adjust: exact; print-color-adjust: exact; }}
}}
@media (max-width: 640px) {{
  header.hero {{ padding: 24px 20px; }}
  header.hero h1 {{ font-size: 21px; }}
  nav.toc {{ overflow-x: auto; white-space: nowrap; }}
  .wrap {{ padding: 16px 12px 60px; }}
  table {{ font-size: 12.5px; }}
  th, td {{ padding: 7px 6px; }}
  table.kv th {{ width: 84px; }}
}}
</style>
</head>
<body>
<main class="wrap">

<header class="hero">
  <h1>index.js 模块化索引总览</h1>
  <p>SuperSplat（PlayCanvas 2.20.6 + gsplat）3D 高斯查看器构建产物 · 代码结构与模块定位手册</p>
  <div class="meta">
    <span>源文件行数：90,976 行</span><span>总字节：3,063,245</span>
    <span>业务模块：12 个（M01~M12）</span><span>引擎内核：1 段（L0，14 分区）</span>
  </div>
</header>

<div class="warnbox">
  <strong>⚠ 重要说明：</strong>本文件是<strong>构建产物</strong>（单文件 bundle），全部代码运行在同一个全局闭包作用域内。12 个模块文件是<strong>「查阅切片」</strong>——仅用于查阅与定位代码，<strong>不能脱离源文件独立运行</strong>。修改模块后请用 <code>merge_back.py</code> 合并回原文件再使用。
</div>

<nav class="toc" aria-label="页面导航">
  <a href="#overview">模块总览</a>
  <a href="#detail">模块详情</a>
  <a href="#vendor">L0 引擎分区</a>
  <a href="#protocol">消息协议</a>
  <a href="#dev">二次开发点</a>
  <a href="#guide">读写指引</a>
</nav>

<section id="overview">
<h2>一、模块总览</h2>
<div class="legend">
  <span><b>L1</b> 基础能力层（M01~M03）</span>
  <span><b>L2</b> 核心功能层（M04~M09）</span>
  <span><b>L3</b> 查看器主体层（M10~M11）</span>
  <span><b>L4</b> 入口层（M12）</span>
  <span><b>L0</b> 引擎内核（不拆，14 分区索引）</span>
</div>
<div class="card">
<table>
<caption>表 1 · 12 个业务模块一览（行号区间为源文件原始行号）</caption>
<thead>
<tr><th>模块</th><th>名称</th><th>层级</th><th class="num">行号区间</th><th class="num">行数</th><th class="num">声明数</th><th>二次开发点</th></tr>
</thead>
<tbody>
{module_rows()}
</tbody>
</table>
</div>
</section>

<section id="detail">
<h2>二、模块详情（折叠）</h2>
{module_details()}
</section>

<section id="vendor">
<h2>三、L0 引擎内核分区索引（1 ~ 78,330 行 · 不拆分）</h2>
<div class="card">
<p style="margin-top:0;color:var(--sub);font-size:13.5px;">前 78,330 行（约占 86%）为第三方引擎与渲染库构建代码（PlayCanvas + gsplat），复制阅读价值低，<strong>不单独拆文件</strong>。仅按逻辑功能划分 14 个分区，方便按需定位。</p>
<table>
<caption>表 2 · 引擎内核 14 个逻辑分区</caption>
<thead>
<tr><th class="num">#</th><th class="num">行号区间</th><th>功能分区</th><th>内容说明</th></tr>
</thead>
<tbody>
{vendor_rows()}
</tbody>
</table>
</div>
</section>

<section id="protocol">
<h2>四、消息协议（iframe 与父页面通信）</h2>
<div class="card">
<table>
<caption>表 3 · 命令（父页面 → iframe，M12 行 90490 起分发）</caption>
<thead><tr><th>命令</th><th>用途</th></tr></thead>
<tbody>
{cmds_rows()}
</tbody>
</table>
</div>
<div class="card">
<table>
<caption>表 4 · 事件（iframe → 父页面）</caption>
<thead><tr><th>事件</th><th>用途</th></tr></thead>
<tbody>
{evts_rows()}
</tbody>
</table>
</div>
</section>

<section id="dev">
<h2>五、★ 二次开发点（7 处）</h2>
<div class="card">
<p style="margin-top:0;color:var(--sub);font-size:13.5px;">以下位置是构建产物中标记/推断的<strong>业务定制痕迹</strong>，是后续修改优先关注的位置。</p>
<table>
<caption>表 5 · 二次开发点清单</caption>
<thead><tr><th class="num">行号</th><th>所属模块</th><th>开发点</th><th>说明</th></tr></thead>
<tbody>
{devs_rows()}
</tbody>
</table>
</div>
</section>

<section id="guide">
<h2>六、读写指引（怎么用这套模块）</h2>
<div class="card">
<p style="margin-top:0;"><strong>1. 想读懂某段代码（查阅）</strong></p>
<ol class="steps">
<li>在本页「模块总览 / 模块详情」里根据功能或行号定位到对应 <strong>Mxx</strong>。</li>
<li>打开 <code>index.js模块拆分/Mxx_名称.js</code>——文件头部备注写明了该模块的层级、行号、功能、声明、依赖、供谁使用。</li>
<li>对照源文件对应行号阅读；需要看引擎底层（如某个数学函数）时，查「L0 引擎分区」表定位。</li>
</ol>
<p><strong>2. 想改某段代码（修改后合回）</strong></p>
<ol class="steps">
<li>在模块切片文件里修改对应逻辑。</li>
<li>运行 <code>python3 merge_back.py</code>——脚本读取每个模块头部记录的原始行号区间，自动替换回原文件。</li>
<li>脚本支持行数增减（替换区间长度可变），完成后会提示合并结果；建议合并前后做一次整体测试。</li>
</ol>
<p><strong>3. 想找业务自定义逻辑</strong></p>
<p>优先看「二次开发点」表（7 处）与 <strong>M12 主入口与消息协议</strong>（业务 postMessage 全部在此）。</p>
<p><strong>4. 常见功能快速入口</strong></p>
<ul style="margin:8px 0 4px;padding-left:22px;font-size:13.5px;">
<li>加载 GS 模型 / 业务对接 → <strong>M12</strong>（loadGsplat 89926、createApp、main）</li>
<li>相机视角 / 截图 / 镜头保存 → <strong>M06</strong>（Capture、CameraManager）</li>
<li>相机移动控制（环绕/飞行/行走）→ <strong>M05</strong></li>
<li>点击拾取世界坐标 → <strong>M09</strong>（Picker）+ <strong>M08</strong>（NavInteraction）</li>
<li>标注（hotspot / 导航）→ <strong>M04</strong>（Annotation/Annotations）</li>
<li>背景 / 装饰 / 媒体标注 / 焦点 / 坐标转换 → <strong>M12</strong> 消息处理区（90099~90759）</li>
<li>碰撞 / 行走模式 → <strong>M02</strong>（碰撞系统）+ <strong>M05</strong>（WalkController）</li>
<li>UI 文案 / 语言切换 → <strong>M03</strong>（本地化词典）</li>
</ul>
</div>
</section>

<footer style="text-align:center;color:var(--sub);font-size:12px;margin-top:30px;border-top:1px solid var(--line);padding-top:16px;">
index.js 模块化拆分交付 · 模块文件仅供查阅切片，修改后请用 merge_back.py 合回源文件
</footer>
</main>
<script>
document.addEventListener("click", function (e) {{
  var a = e.target.closest('a[href^="#"]');
  if (!a) return;
  var t = document.querySelector(a.getAttribute("href"));
  if (t) {{ e.preventDefault(); t.scrollIntoView({{ behavior: "smooth", block: "start" }}); }}
}});
</script>
</body>
</html>"""

out = os.path.join(BASE, "00_索引_总览.html")
with open(out, "w", encoding="utf-8") as f:
    f.write(HTML)
print("OK ->", out, os.path.getsize(out), "bytes")
