#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
merge_back.py — 将 index.js 模块切片（M01~M12）合并回原始 bundle

用法:
    python3 merge_back.py <原始index.js> [输出文件]
    例: python3 merge_back.py "index - 副本_....js" index_merged.js

原理:
    每个模块切片文件头部注释中记录了「原始范围: 第 X ~ Y 行」。
    本脚本读取所有 M*.js 切片，跳过头部注释块，用切片正文替换原始文件的
    [X, Y] 行区间。行数可以不同（增删行会自动偏移）。
    为保证行号不因替换而错位，按 start 从大到小依次替换。

注意:
    - 切片正文必须保持 JS 语法完整（括号配对），否则合并结果无法运行。
    - 合并后请自行用 node --check 或实际运行验证。
"""
import re, sys, os, glob

def parse_header(path):
    """从切片文件头部注释提取原始行号区间"""
    with open(path, encoding='utf-8', newline='') as f:
        head = f.read(3000)
    m = re.search(r"原始范围\s*:\s*index\.js\s*第\s*(\d+)\s*~\s*(\d+)", head)
    if not m:
        return None
    return int(m.group(1)), int(m.group(2))

def extract_body(path):
    """跳过头部注释块，返回正文行（保留行尾）"""
    with open(path, encoding='utf-8', newline='') as f:
        content = f.read()
    # 头部注释块以 /* 开始，到第一个独立的 */ 结束；正文 = 头部之后全部内容
    m = re.search(r"/\*.*?\*/\r?\n?", content, flags=re.S)
    if m:
        return content[m.end():], content
    return content, content

def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    src = sys.argv[1]
    out = sys.argv[2] if len(sys.argv) > 2 else "index_merged.js"
    if not os.path.exists(src):
        print(f"[错误] 找不到原始文件: {src}")
        sys.exit(1)
    lines = open(src, encoding='utf-8', errors='replace', newline='').read().split('\n')
    # 收集所有切片
    segs = []
    for p in sorted(glob.glob(os.path.join(os.path.dirname(os.path.abspath(__file__)), "M*.js"))):
        rng = parse_header(p)
        if not rng:
            print(f"[跳过] 无法解析头部范围: {os.path.basename(p)}")
            continue
        body, _ = extract_body(p)
        blines = body.split('\n')
        # 去掉结尾多余空行（与原始区间行数无关，按实际替换）
        segs.append((rng[0], rng[1], blines, os.path.basename(p)))
    if not segs:
        print("[错误] 未找到任何 M*.js 切片")
        sys.exit(1)
    # 从大到小替换，避免行号错位
    segs.sort(key=lambda s: s[0], reverse=True)
    for lo, hi, blines, name in segs:
        if lo < 1 or hi > len(lines) or lo > hi:
            print(f"[错误] {name} 行号区间越界 {lo}~{hi}（文件共 {len(lines)} 行）")
            sys.exit(1)
        # 去掉正文尾部与原始区间末尾对齐时空行（可选，保留即可）
        lines[lo-1:hi] = blines
        print(f"[合并] {name}: 替换行 {lo}~{hi} → {len(blines)} 行")
    with open(out, 'w', encoding='utf-8', newline='') as f:
        f.write('\n'.join(lines))
    print(f"\n[完成] 已写出: {out} （共 {len(lines)} 行）")

if __name__ == '__main__':
    main()
