/**
 * canvasTextKit —— Canvas2D 文本/圆角小工具（单一真源）
 * ============================================================================
 * 消费方：panelSurfaceRenderer（数据面板/海报/视频/展签）与 noteSignRenderer（标注展签）。
 * 此前 roundRect 在两个渲染器各写一份、wrapText/ellipsis/setLetterSpacing 漂移——
 * 2026-09-21 展签面板接入时收口为本套件（改一处即两处生效）。
 * @date 2026-09-21
 */

/** 圆角矩形路径（不填充不描边，由调用方决定） */
export function roundRect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

/** 字距（canvas letterSpacing，Chromium 99+ 生效；旧浏览器静默忽略） */
export function setLetterSpacing(c: CanvasRenderingContext2D, v: string): void {
  try {
    (c as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = v;
  } catch {
    /* ignore */
  }
}

/** 单行省略（超宽才加 …；调用前先 set font） */
export function ellipsis(c: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (c.measureText(text).width <= maxW) return text;
  let s = text;
  while (s.length > 1 && c.measureText(`${s}…`).width > maxW) s = s.slice(0, -1);
  return `${s}…`;
}

/** 多行折行 + 行数上限（内容被截断时最后一行以省略号收尾；调用前先 set font/fillStyle） */
export function wrapText(
  c: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxW: number,
  lineH: number,
  maxLines: number,
): void {
  const paragraphs = text.split(/\r?\n/);
  let line = 0;
  for (let pi = 0; pi < paragraphs.length && line < maxLines; pi++) {
    const chars = paragraphs[pi];
    let cur = '';
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      if (c.measureText(cur + ch).width > maxW && cur) {
        // 还有剩余内容但行数将尽 → 最后一行省略号收尾（不让正文被"硬切"）
        if (line === maxLines - 1 && (i < chars.length - 1 || pi < paragraphs.length - 1)) {
          c.fillText(ellipsis(c, cur, maxW), x, y + line * lineH);
          return;
        }
        c.fillText(cur, x, y + line * lineH);
        line += 1;
        cur = ch;
        if (line >= maxLines) return;
      } else {
        cur += ch;
      }
    }
    if (pi < paragraphs.length - 1 && line === maxLines - 1) {
      c.fillText(ellipsis(c, cur, maxW), x, y + line * lineH);
      return;
    }
    c.fillText(cur, x, y + line * lineH);
    line += 1;
  }
}
