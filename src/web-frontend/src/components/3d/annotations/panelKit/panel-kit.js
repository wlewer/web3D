// 面板模板内核：一份模板 JSON → 两种渲染（DOM 平面规范面板 / Canvas 世界坐标面板）。
// 这是可移植性的关键：内容层与渲染层彻底解耦，后台模板与 registered_components 注册表同构，
// 新增一个区块只改注册表，2D 与 3D 同时获得它。
import * as THREE from 'three';

/* ------------------------------------------------------------------ 皮肤 */

export const SKINS = {
  ink: { label: '宣纸水墨', bg: '#f3ece0', bg2: '#e3d8c4', fg: '#2b2620', dim: '#6c6255', accent: '#8a6a2f', rule: 'rgba(43,38,32,.18)', frame: '#cbbfa6', css: 'theme-ink', warn: '#a8443a'},
  glass: { label: '玻璃拟态', bg: 'rgba(14,20,32,.9)', bg2: 'rgba(20,28,44,.9)', fg: '#e9eefb', dim: '#9fb0cc', accent: '#7ab8ff', rule: 'rgba(150,190,255,.25)', frame: 'rgba(150,190,255,.45)', css: 'theme-glass', warn: '#ff8f8f'},
  gold: { label: '暗金文博', bg: '#171208', bg2: '#0d0a05', fg: '#f0e2c4', dim: '#a8916a', accent: '#e8c37a', rule: 'rgba(214,163,74,.35)', frame: 'rgba(214,163,74,.55)', css: 'theme-gold', warn: '#c98a5a'},
};

/* ------------------------------------------------------------------ 区块注册表 */

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 每个区块提供三个出口：dom（HTML 字符串）、canvas（画到 2D 上下文并返回占用矩形）、height（布局前测量）
export const BLOCKS = {
  title: {
    f: 0.072,
    weight: 600,
    family: '"PingFang SC","Microsoft YaHei",serif',
    dom: (b) => `<div class="cp-title">${esc(b.text)}</div>`,
    canvas: (ctx, b, r) => {
      ctx.fillStyle = b.color;
      ctx.font = `600 ${r.fs}px ${b.family}`;
      ctx.fillText(b.text || '', b.x, b.y + r.fs * 0.82);
      return { x: b.x, y: b.y, w: r.w - b.x * 2, h: r.fs * 1.15 };
    },
  },
  subtitle: {
    f: 0.036,
    weight: 400,
    family: '"PingFang SC","Microsoft YaHei",sans-serif',
    colorKey: 'dim',
    dom: (b) => `<div class="cp-sub">${esc(b.text)}</div>`,
    canvas: (ctx, b, r) => {
      ctx.fillStyle = b.color;
      ctx.font = `400 ${r.fs}px ${b.family}`;
      ctx.fillText(b.text || '', b.x, b.y + r.fs * 0.9);
      return { x: b.x, y: b.y, w: r.w - b.x * 2, h: r.fs * 1.3 };
    },
  },
  poster: {
    dom: (b) => `<img class="cp-image" src="${esc(b.src)}" alt="" />`,
    canvas: async (ctx, b, r) => {
      const img = await r.loadImg(b.src);
      const h = r.h * 0.34;
      if (img) {
        const s = Math.max(r.w / img.width, h / img.height);
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, b.y, r.w, h);
        ctx.clip();
        ctx.drawImage(img, (r.w - img.width * s) / 2, b.y + (h - img.height * s) / 2, img.width * s, img.height * s);
        ctx.restore();
      }
      return { x: 0, y: b.y, w: r.w, h };
    },
  },
  video: {
    dom: (b) => `<video class="cp-video" src="${esc(b.src)}" poster="${esc(b.poster || '')}" controls autoplay muted loop playsinline></video>`,
    // 世界面板里视频是独立子网格（VideoTexture），canvas 只留位置
    canvas: (ctx, b, r) => {
      const h = (r.w - b.x * 2) * (9 / 16);
      ctx.fillStyle = 'rgba(0,0,0,.55)';
      ctx.fillRect(b.x, b.y, r.w - b.x * 2, h);
      return { x: b.x, y: b.y, w: r.w - b.x * 2, h };
    },
  },
  text: {
    f: 0.04,
    weight: 400,
    family: '"PingFang SC","Microsoft YaHei",sans-serif',
    maxLines: 6,
    dom: (b) => `<div class="cp-text">${esc(b.text)}</div>`,
    canvas: (ctx, b, r) => {
      ctx.fillStyle = b.color;
      ctx.font = `400 ${r.fs}px ${b.family}`;
      return wrapDraw(ctx, b.text, b.x, b.y, r.w - b.x * 2, r.fs * 1.45, b.maxLines || 6);
    },
  },
  chapters: {
    dom: (b) => `<div class="cp-chips">${(b.items || []).map((c, i) => `<button data-ch="${i}" class="${i === b.active ? 'on' : ''}">${esc(c.label)}</button>`).join('')}</div>`,
  },
  chapterBody: {
    f: 0.036,
    dom: (b) => `<div class="cp-chapter">${esc(b.text)}</div>`,
    canvas: (ctx, b, r) => {
      const pad = r.w * 0.028;
      const boxH = r.fs * 1.5 * (b.lines || 2) + pad * 2;
      ctx.fillStyle = b.ruleBg || 'rgba(255,255,255,.05)';
      ctx.fillRect(b.x - pad, b.y - pad * 0.4, r.w - (b.x - pad) * 2, boxH);
      ctx.fillStyle = b.color;
      ctx.font = `400 ${r.fs}px ${b.family}`;
      wrapDraw(ctx, b.text, b.x, b.y + r.fs * 0.9, r.w - b.x * 2, r.fs * 1.5, 4);
      return { x: b.x, y: b.y, w: r.w - b.x * 2, h: boxH };
    },
  },
  links: {
    dom: (b) => `<div class="cp-links">${(b.items || []).map((l) => `<a href="${esc(l.href || '#')}">${esc(l.label)}</a>`).join('')}</div>`,
    canvas: (ctx, b, r) => {
      ctx.font = `400 ${r.fs}px "PingFang SC",sans-serif`;
      let x = b.x;
      const h = r.fs * 1.9;
      for (const l of b.items || []) {
        const tw = ctx.measureText(l.label).width;
        const pw = tw + r.fs * 1.2;
        ctx.strokeStyle = b.color;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x, b.y, pw, h * 0.72);
        ctx.fillStyle = b.color;
        ctx.fillText(l.label, x + r.fs * 0.6, b.y + h * 0.5);
        x += pw + r.fs * 0.5;
        if (x > r.w - b.x - pw) break;
      }
      return { x: b.x, y: b.y, w: r.w - b.x * 2, h };
    },
  },
  voicebar: {
    dom: (b) => `<div class="cp-voice ${b.speaking ? 'on' : 'off'}" id="cp-voice">
        <span class="bars"><i></i><i></i><i></i><i></i></span>
        <span id="cp-voice-text">${esc(b.statusText)}</span>
        <span class="sp"></span>
        <button class="ghost" data-act="speak">重新播报</button>
      </div>`,
    canvas: (ctx, b, r) => {
      const h = r.fs * 1.9;
      ctx.fillStyle = b.accentSoft;
      ctx.fillRect(b.x, b.y, r.w - b.x * 2, h);
      ctx.fillStyle = b.color;
      for (let i = 0; i < 4; i++) {
        const bh = (b.speaking ? 0.35 + 0.65 * Math.abs(Math.sin(Date.now() / 260 + i)) : 0.22) * h * 0.6;
        ctx.fillRect(b.x + r.fs * 0.4 + i * r.fs * 0.28, b.y + h * 0.8 - bh, r.fs * 0.16, bh);
      }
      ctx.font = `400 ${r.fs * 0.85}px "PingFang SC",sans-serif`;
      ctx.fillText(b.statusText || '', b.x + r.fs * 1.9, b.y + h * 0.62);
      return { x: b.x, y: b.y, w: r.w - b.x * 2, h };
    },
  },
  distance: {
    f: 0.03,
    dom: (b) => `<span class="dim cp-dist-live">${esc(b.text)}</span>`,
    canvas: (ctx, b, r) => {
      ctx.fillStyle = b.color;
      ctx.font = `400 ${r.fs}px "PingFang SC",sans-serif`;
      ctx.fillText(b.text || '', b.x, b.y + r.fs);
      return { x: b.x, y: b.y, w: r.w - b.x * 2, h: r.fs * 1.4 };
    },
  },
  divider: {
    dom: () => '<hr class="cp-rule" />',
    canvas: (ctx, b, r) => {
      ctx.strokeStyle = b.color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(b.x, b.y);
      ctx.lineTo(r.w - b.x, b.y);
      ctx.stroke();
      return { x: b.x, y: b.y, w: r.w - b.x * 2, h: r.w * 0.012 };
    },
  },
  // ── 以下五个是本轮为"多套布局随时选"新增的区块。每个都必须同时有 dom 与 canvas：
  //    少一个出口，就等于该版式只在 2D 或只在世界坐标里存在，模板复用立刻分裂。
  kv: {
    f: 0.034,
    dom: (b) => `<dl class="cp-kv">${(b.items || []).map((it) => `<div><dt>${esc(it.k)}</dt><dd>${esc(it.v)}</dd></div>`).join('')}</dl>`,
    canvas: (ctx, b, r) => {
      const items = b.items || [];
      const lh = r.fs * 1.55;
      const colW = (r.w - b.x * 2) * 0.38;
      ctx.font = `400 ${r.fs}px "PingFang SC",sans-serif`;
      items.forEach((it, i) => {
        const y = b.y + i * lh + r.fs * 0.9;
        ctx.fillStyle = b.dim || b.color;
        ctx.fillText(String(it.k ?? ''), b.x, y);
        ctx.fillStyle = b.color;
        ctx.fillText(String(it.v ?? ''), b.x + colW, y);
        if (i) {
          ctx.strokeStyle = b.accentSoft;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(b.x, b.y + i * lh - lh * 0.18);
          ctx.lineTo(r.w - b.x, b.y + i * lh - lh * 0.18);
          ctx.stroke();
        }
      });
      return { x: b.x, y: b.y, w: r.w - b.x * 2, h: items.length * lh };
    },
  },
  tags: {
    f: 0.03,
    dom: (b) => `<div class="cp-tags">${(b.items || []).map((t) => `<span>${esc(typeof t === 'string' ? t : t.label)}</span>`).join('')}</div>`,
    canvas: (ctx, b, r) => {
      ctx.font = `400 ${r.fs}px "PingFang SC",sans-serif`;
      let x = b.x;
      let row = 0;
      const h = r.fs * 1.7;
      for (const t of b.items || []) {
        const label = typeof t === 'string' ? t : String(t?.label ?? '');
        const pw = ctx.measureText(label).width + r.fs * 1.1;
        if (x + pw > r.w - b.x) { x = b.x; row++; }
        ctx.fillStyle = b.accentSoft;
        ctx.fillRect(x, b.y + row * h, pw, h * 0.72);
        ctx.fillStyle = b.color;
        ctx.fillText(label, x + r.fs * 0.55, b.y + row * h + h * 0.5);
        x += pw + r.fs * 0.4;
      }
      return { x: b.x, y: b.y, w: r.w - b.x * 2, h: (row + 1) * h };
    },
  },
  timeline: {
    f: 0.03,
    dom: (b) => `<ol class="cp-timeline">${(b.items || []).map((it) => `<li><b>${esc(it.year)}</b><span>${esc(it.label)}</span></li>`).join('')}</ol>`,
    canvas: (ctx, b, r) => {
      const items = b.items || [];
      const lh = r.fs * 1.9;
      const railX = b.x + r.fs * 0.5;
      ctx.strokeStyle = b.accentSoft;
      ctx.lineWidth = Math.max(1.5, r.fs * 0.08);
      ctx.beginPath();
      ctx.moveTo(railX, b.y + lh * 0.35);
      ctx.lineTo(railX, b.y + items.length * lh - lh * 0.4);
      ctx.stroke();
      items.forEach((it, i) => {
        const cy = b.y + i * lh + lh * 0.5;
        ctx.fillStyle = b.accent || b.color;
        ctx.beginPath();
        ctx.arc(railX, cy, r.fs * 0.22, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = `600 ${r.fs}px "PingFang SC",sans-serif`;
        ctx.fillStyle = b.color;
        ctx.fillText(String(it.year ?? ''), railX + r.fs * 0.9, cy + r.fs * 0.35);
        ctx.font = `400 ${r.fs * 0.9}px "PingFang SC",sans-serif`;
        ctx.fillStyle = b.dim || b.color;
        ctx.fillText(String(it.label ?? ''), railX + r.fs * 3.6, cy + r.fs * 0.35);
      });
      return { x: b.x, y: b.y, w: r.w - b.x * 2, h: items.length * lh };
    },
  },
  gallery: {
    dom: (b) => `<div class="cp-gallery">${(b.items || []).map((u) => `<img src="${esc(typeof u === 'string' ? u : u.src)}" alt="" />`).join('')}</div>`,
    canvas: async (ctx, b, r) => {
      const items = (b.items || []).slice(0, 3);
      const gap = r.w * 0.02;
      const cw = (r.w - b.x * 2 - gap * (items.length - 1)) / Math.max(1, items.length);
      const ch = cw * 0.72;
      for (let i = 0; i < items.length; i++) {
        const url = typeof items[i] === 'string' ? items[i] : items[i]?.src;
        const img = await r.loadImg(url);
        const x = b.x + i * (cw + gap);
        ctx.fillStyle = b.accentSoft;
        ctx.fillRect(x, b.y, cw, ch);
        if (img) {
          const s = Math.max(cw / img.width, ch / img.height);
          ctx.save();
          ctx.beginPath();
          ctx.rect(x, b.y, cw, ch);
          ctx.clip();
          ctx.drawImage(img, x + (cw - img.width * s) / 2, b.y + (ch - img.height * s) / 2, img.width * s, img.height * s);
          ctx.restore();
        }
      }
      return { x: b.x, y: b.y, w: r.w - b.x * 2, h: ch };
    },
  },
  kpi: {
    f: 0.03,
    dom: (b) => `<div class="cp-kpi">${(b.items || []).map((it) => `<div class="k"><span>${esc(it.label)}</span><b>${esc(it.value)}</b>${it.delta ? `<i class="${String(it.delta).startsWith('-') ? 'dn' : 'up'}">${esc(it.delta)}</i>` : ''}</div>`).join('')}</div>`,
    canvas: (ctx, b, r) => {
      const items = (b.items || []).slice(0, 4);
      if (!items.length) return { x: b.x, y: b.y, w: 0, h: 0 };
      const gap = b.x;
      const cw = (r.w - gap * (items.length + 1)) / items.length;
      const ch = r.fs * 3.4;
      items.forEach((it, i) => {
        const x = gap + i * (cw + gap);
        ctx.fillStyle = b.accentSoft;
        ctx.fillRect(x, b.y, cw, ch);
        ctx.font = `400 ${r.fs * 0.78}px "PingFang SC",sans-serif`;
        ctx.fillStyle = b.dim || b.color;
        ctx.fillText(String(it.label ?? ''), x + r.fs * 0.4, b.y + r.fs * 0.95);
        ctx.font = `600 ${r.fs * 1.5}px "PingFang SC",sans-serif`;
        ctx.fillStyle = b.color;
        ctx.fillText(String(it.value ?? ''), x + r.fs * 0.4, b.y + r.fs * 2.25);
        if (it.delta) {
          ctx.font = `400 ${r.fs * 0.72}px "PingFang SC",sans-serif`;
          ctx.fillStyle = String(it.delta).trim().startsWith('-') ? (b.warn || b.accent) : b.accent;
          ctx.fillText(String(it.delta), x + r.fs * 0.4, b.y + r.fs * 3.05);
        }
      });
      return { x: gap, y: b.y, w: r.w - gap * 2, h: ch };
    },
  },
  steps: {
    f: 0.03,
    dom: (b) => `<ol class="cp-steps">${(b.items || []).map((it, i) => `<li><i>${i + 1}</i><div><b>${esc(it.title)}</b>${it.text ? `<p>${esc(it.text)}</p>` : ''}</div></li>`).join('')}</ol>`,
    canvas: (ctx, b, r) => {
      const items = b.items || [];
      const lh = r.fs * 2.15;
      const rad = r.fs * 0.62;
      items.forEach((it, i) => {
        const y = b.y + i * lh + r.fs;
        ctx.strokeStyle = b.accentSoft;
        ctx.lineWidth = 1;
        if (items.length > 1 && i < items.length - 1) {
          ctx.beginPath();
          ctx.moveTo(b.x + rad, y + rad * 0.6);
          ctx.lineTo(b.x + rad, y + lh - rad * 0.4);
          ctx.stroke();
        }
        ctx.fillStyle = i === 0 ? b.accent : b.accentSoft;
        ctx.beginPath();
        ctx.arc(b.x + rad, y, rad, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = i === 0 ? (r.bg || '#000') : b.color;
        ctx.font = `600 ${r.fs * 0.72}px "PingFang SC",sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillText(String(i + 1), b.x + rad, y + r.fs * 0.26);
        ctx.textAlign = 'left';
        ctx.fillStyle = b.color;
        ctx.font = `600 ${r.fs}px "PingFang SC",sans-serif`;
        ctx.fillText(String(it.title ?? ''), b.x + rad * 2 + r.fs * 0.5, y + r.fs * 0.3);
        if (it.text) {
          ctx.fillStyle = b.dim || b.color;
          ctx.font = `400 ${r.fs * 0.85}px "PingFang SC",sans-serif`;
          ctx.fillText(String(it.text).slice(0, 40), b.x + rad * 2 + r.fs * 0.5, y + r.fs * 1.25);
        }
      });
      return { x: b.x, y: b.y, w: r.w - b.x * 2, h: items.length * lh };
    },
  },
  compare: {
    f: 0.032,
    dom: (b) => `<div class="cp-compare"><section><h4>${esc(b.left?.title)}</h4><p>${esc(b.left?.text)}</p></section><section><h4>${esc(b.right?.title)}</h4><p>${esc(b.right?.text)}</p></section></div>`,
    canvas: (ctx, b, r) => {
      const half = (r.w - b.x * 2 - r.fs * 0.8) / 2;
      const sides = [[b.left, b.x], [b.right, b.x + half + r.fs * 0.8]];
      let maxH = 0;
      for (const [col, x] of sides) {
        if (!col) continue;
        ctx.fillStyle = b.accent;
        ctx.font = `600 ${r.fs * 1.05}px "PingFang SC",sans-serif`;
        ctx.fillText(String(col.title ?? ''), x, b.y + r.fs);
        ctx.fillStyle = b.color;
        ctx.font = `400 ${r.fs}px "PingFang SC",sans-serif`;
        const rect = wrapDraw(ctx, col.text, x, b.y + r.fs * 2.1, half, r.fs * 1.45, 5);
        maxH = Math.max(maxH, rect.h + r.fs * 2.1);
      }
      ctx.strokeStyle = b.accentSoft;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(b.x + half + r.fs * 0.4, b.y);
      ctx.lineTo(b.x + half + r.fs * 0.4, b.y + maxH);
      ctx.stroke();
      return { x: b.x, y: b.y, w: r.w - b.x * 2, h: maxH };
    },
  },
};

export function registerBlock(name, def) {
  BLOCKS[name] = def;
}

/**
 * 区块中文名：后台「面板管理」和编辑器的区块下拉都读这里。
 * 单独一张表而不是塞进 BLOCKS 定义，是为了让"加一个区块"仍然只需要改注册表本身，
 * 也让缺标签时能安全回落到英文键（不会因为忘了写中文名就让下拉空白）。
 */
export const BLOCK_LABELS = {
  kpi: '指标卡', steps: '步骤流程',
  title: '标题', subtitle: '副标题', poster: '海报图', video: '视频', text: '正文段落',
  chapters: '章节按钮行', chapterBody: '章节正文', links: '相关链接', voicebar: '播报条',
  distance: '实时距离', divider: '分隔线',
  kv: '参数表（名称：值）', tags: '标签行', timeline: '年代时间轴', gallery: '图集横条', compare: '双栏对比',
};
export function blockLabel(name) {
  return BLOCK_LABELS[name] || name;
}

export function listBlocks() {
  return Object.keys(BLOCKS);
}

/* ------------------------------------------------------------------ 模板注册表 */

export const TEMPLATES = {
  doc: { label: '文档式（默认）', skin: 'glass', blocks: ['poster', 'title', 'subtitle', 'divider', 'voicebar', 'chapters', 'chapterBody', 'links', 'distance'], size: [1.35, 1.0] },
  hero: { label: '大图海报式', skin: 'gold', blocks: ['poster', 'title', 'subtitle', 'text', 'links', 'voicebar', 'distance'], size: [0.9, 1.25] },
  media: { label: '视频优先', skin: 'glass', blocks: ['video', 'title', 'subtitle', 'divider', 'voicebar', 'chapters', 'chapterBody', 'distance'], size: [1.5, 1.05] },
  placard: { label: '展签（贴墙）', skin: 'ink', blocks: ['title', 'subtitle', 'divider', 'text', 'voicebar', 'distance'], size: [1.4, 0.9] },
  minimal: { label: '极简', skin: 'ink', blocks: ['title', 'subtitle', 'voicebar', 'distance'], size: [0.9, 0.5] },
  // ── 本轮新增六套：版式差异体现在**区块顺序与配重**上，不是换颜色；
  //    每套都同时被 2D 面板（renderDom）和世界坐标展签（renderCanvas）吃到。
  exhibit: { label: '图注展板（大图+参数）', skin: 'ink', blocks: ['poster', 'title', 'subtitle', 'divider', 'kv', 'text', 'voicebar', 'distance'], size: [1.05, 1.5] },
  spec: { label: '参数表优先', skin: 'glass', blocks: ['title', 'subtitle', 'kv', 'divider', 'text', 'voicebar', 'distance'], size: [1.1, 0.85] },
  chronicle: { label: '年代时间轴', skin: 'gold', blocks: ['title', 'subtitle', 'timeline', 'divider', 'text', 'voicebar', 'distance'], size: [1.15, 0.95] },
  versus: { label: '双栏对比', skin: 'glass', blocks: ['title', 'subtitle', 'compare', 'divider', 'tags', 'distance'], size: [1.5, 0.85] },
  strip: { label: '图集横条', skin: 'gold', blocks: ['gallery', 'title', 'subtitle', 'text', 'tags', 'voicebar', 'distance'], size: [1.6, 0.95] },
  digest: { label: '标签速览', skin: 'ink', blocks: ['title', 'tags', 'text', 'voicebar', 'distance'], size: [0.95, 0.6] },
  kpi: { label: '指标卡（KPI）', skin: 'glass', blocks: ['title', 'subtitle', 'kpi', 'divider', 'text', 'voicebar', 'distance'], size: [1.25, 0.78] },
  editorial: { label: '编辑双栏（长文）', skin: 'ink', blocks: ['poster', 'title', 'subtitle', 'divider', 'text', 'kv', 'links', 'voicebar', 'distance'], size: [1.0, 1.45] },
  steps: { label: '步骤流程（工艺/修缮）', skin: 'gold', blocks: ['title', 'subtitle', 'steps', 'divider', 'voicebar', 'distance'], size: [1.15, 1.05] },
};

/** 模板自带尺寸（米）：版式的形状本身就是设计的一部分 */
export function templateSize(name) {
  const t = TEMPLATES[name];
  return t && Array.isArray(t.size) ? t.size : null;
}

export function registerTemplate(name, def) {
  TEMPLATES[name] = def;
}

/* ------------------------------------------------------------------ 扁平文本 → 结构化内容
 *
 * 放在内核而不是某个渲染器里：编辑器（2D）与世界坐标管理器（Canvas）必须用**同一套解析规则**，
 * 否则就会出现"运营在属性面板填了参数表，2D 看得到、贴墙展签上没有"这种分裂 ——
 * 本轮实测踩过：解析只写在 cardType.tsx 时，六个新版式在三维侧全部被当作"没数据"整块丢掉。
 */

/** 「名称：值」逐行（兼容中英文冒号/分号） */
export function parsePairs(s) {
  if (!s) return null;
  const items = String(s).split(/[\n;；]+/).map((l) => l.trim()).filter(Boolean).map((l) => {
    const m = l.split(/[：:]/);
    return { k: (m[0] || '').trim(), v: m.slice(1).join('：').trim() };
  }).filter((it) => it.k);
  return items.length ? items : null;
}
/**
 * 列表解析。刻意"有换行就只按换行分"：
 * 实测逗号分隔会把 data-URI（hsl(205,60%,45%) 里就有逗号）从中间劈开，
 * 结果图片全部 ERR_INVALID_URL —— 分隔符与内容冲突时，必须让内容优先。
 */
export function parseList(s) {
  if (!s) return null;
  const raw = String(s);
  const parts = /[\n；;]/.test(raw) ? raw.split(/[\n；;]+/) : raw.split(/[,，]+/);
  const arr = parts.map((v) => v.trim()).filter(Boolean);
  return arr.length ? arr : null;
}
/** 「年份 说明」逐行 */
export function parseTimeline(s) {
  if (!s) return null;
  const items = String(s).split(/[\n;；]+/).map((l) => l.trim()).filter(Boolean).map((l) => {
    const m = l.split(/[：:\s]+/);
    return { year: m[0] || '', label: m.slice(1).join(' ') };
  }).filter((it) => it.year);
  return items.length ? items : null;
}
/** 两行「标题｜正文」→ 左右两栏 */
export function parseCompare(s) {
  if (!s) return null;
  const rows = String(s).split(/[\n;；]+/).map((l) => l.trim()).filter(Boolean);
  if (rows.length < 2) return null;
  const side = (row) => {
    const [t, ...rest] = row.split(/[|｜]/);
    return { title: (t || '').trim(), text: rest.join('|').trim() };
  };
  return { left: side(rows[0]), right: side(rows[1]) };
}

/** 「名称：数值｜同比」逐行 → KPI 指标（同比可省） */
export function parseKpi(s) {
  if (!s) return null;
  const items = String(s).split(/[;；\u000A]+/).map((l) => l.trim()).filter(Boolean).map((l) => {
    const [kv, ...rest] = l.split(/[：:]/);
    const body = rest.join('：').split(/[|｜]/);
    return { label: (kv || '').trim(), value: (body[0] || '').trim(), delta: (body[1] || '').trim() || undefined };
  }).filter((it) => it.label && it.value);
  return items.length ? items : null;
}
/** 「标题｜说明」逐行 → 步骤 */
export function parseSteps(s) {
  if (!s) return null;
  const items = String(s).split(/[;；\u000A]+/).map((l) => l.trim()).filter(Boolean).map((l) => {
    const [t, ...rest] = l.split(/[|｜]/);
    return { title: (t || '').trim(), text: rest.join('|').trim() || undefined };
  }).filter((it) => it.title);
  return items.length ? items : null;
}

/** 卡片数据缺结构化字段时，从标注的扁平文本字段兜底解析（两种渲染共用） */
export function resolveCardContent(ann, out = {}) {
  const pick = (structured, text, parser) => (structured && structured.length !== 0 ? structured : (text ? parser(text) : null));
  return {
    ...out,
    meta: pick(ann.cardMeta, ann.cardMetaText, parsePairs),
    tags: pick(ann.cardTags, ann.cardTagsText, parseList),
    timeline: pick(ann.cardTimeline, ann.cardTimelineText, parseTimeline),
    gallery: pick(ann.cardGallery, ann.cardGalleryText, parseList),
    compare: ann.cardCompare || (ann.cardCompareText ? parseCompare(ann.cardCompareText) : null),
    kpi: pick(ann.cardKpi, ann.cardKpiText, parseKpi),
    steps: pick(ann.cardSteps, ann.cardStepsText, parseSteps),
  };
}

/**
 * 世界展签的安装参数：嵌套 `panel3d` 与编辑器扁平字段都接受，扁平字段只做补充，
 * 不覆盖已经写好的嵌套值（后台/旧数据里 panel3d 是权威形状）。
 * 为什么必须有扁平这条路：编辑器 FieldRenderer 只认一级 key，
 * 没有扁平入口时"贴墙 / 朝向 / 展板尺寸 / 读不了要不要退回 2D"只能手改 JSON。
 */
export function resolvePanel3d(ann, out = {}) {
  const p3 = ann?.panel3d || {};
  const num = (v) => {
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? n : undefined;
  };
  const vec = (v) => {
    if (Array.isArray(v)) return v.map(num).filter((x) => x !== undefined);
    if (typeof v === 'string' && v.trim()) return v.split(/[,，\s]+/).map(num).filter((x) => x !== undefined);
    return [];
  };
  const size = Array.isArray(p3.size) && p3.size.length === 2
    ? p3.size
    : [num(ann?.cardPanelW), num(ann?.cardPanelH)];
  const normal = vec(p3.normal).length ? vec(p3.normal) : vec(ann?.cardPanelNormal);
  return {
    ...out,
    mount: p3.mount || ann?.cardPanelMount || 'wall',
    normal: normal.length ? normal : [0, 0, 1],
    offsetM: p3.offsetM ?? num(ann?.cardPanelOffsetM) ?? 0.22,
    size: size[0] && size[1] ? [size[0], size[1]] : undefined,
    // 只有显式选择"退回 2D"才允许把牌子挤出三维；空值按世界坐标优先
    fallback: p3.fallback ?? (ann?.cardPanelFallback === undefined ? undefined : String(ann.cardPanelFallback) === 'true' || ann.cardPanelFallback === true),
  };
}

export function listTemplates() {
  return Object.keys(TEMPLATES);
}

/* ------------------------------------------------------------------ 数据 → 布局 */

const BLOCK_DEFAULTS = {
  title: (d) => ({ text: d.title }),
  subtitle: (d) => ({ text: d.subtitle }),
  poster: (d) => ({ src: d.poster }),
  video: (d) => ({ src: d.video, poster: d.poster }),
  text: (d) => ({ text: d.narration?.text || '' }),
  chapters: (d) => ({ items: d.chapters || [] }),
  chapterBody: (d, ctx) => ({ text: d.chapters?.[ctx.chapter || 0]?.body || '' }),
  links: (d) => ({ items: d.links || [] }),
  voicebar: (d, ctx) => ({ speaking: !!ctx.speaking, statusText: ctx.statusText || '' }),
  distance: (d, ctx) => ({ text: ctx.distText || '' }),
  divider: {},
  kv: (d) => ({ items: d.meta }),
  tags: (d) => ({ items: d.tags }),
  timeline: (d) => ({ items: d.timeline }),
  gallery: (d) => ({ items: d.gallery }),
  compare: (d) => ({ left: d.compare?.left, right: d.compare?.right }),
  kpi: (d) => ({ items: d.kpi }),
  steps: (d) => ({ items: d.steps }),
};

/** 把卡片数据 + 模板名展开成中立的块序列（两种渲染器共用同一份）。
 *  opts.blocks 可给出行内布局覆盖（用户在编辑器里增删/排序就是改这个）。 */
export function buildSpec(card, { template, skin, blocks, chapter = 0, speaking, statusText, distText } = {}) {
  const tpl = TEMPLATES[template] || TEMPLATES.doc;
  const sk = SKINS[skin || tpl.skin] || SKINS.glass;
  const ctx = { chapter, speaking, statusText, distText };
  const out = [];
  for (const name of blocks || tpl.blocks) {
    const def = BLOCKS[name];
    if (!def) continue;
    const base = typeof BLOCK_DEFAULTS[name] === 'function' ? BLOCK_DEFAULTS[name](card, ctx) : { ...(BLOCK_DEFAULTS[name] || {}) };
    const empty = (v) => v === undefined || v === null || v === '';
    if (name !== 'divider' && name !== 'voicebar' && name !== 'distance') {
      const has = !empty(base.text) || !empty(base.src) || (Array.isArray(base.items) && base.items.length)
        || !empty(base.left) || !empty(base.right); // compare 这类块没有 text/src/items，靠左右两栏判断有没有内容
      if (!has) continue; // 数据缺失的区块自动不占位，模板可以安全复用
    }
    out.push({ kind: name, ...base, color: def.colorKey ? sk[def.colorKey] : sk.fg, accent: sk.accent });
  }
  return { skin: sk, template: template || 'doc', blocks: out };
}

/* ------------------------------------------------------------------ DOM 出口 */

const MEDIA_KINDS = new Set(['poster', 'video']);

/** 返回 { css, media, body }：开头连续的媒体块进 .cp-media 槽，其余按模板顺序进正文 */
export function renderDom(spec) {
  const blocks = spec.blocks;
  let split = 0;
  while (split < blocks.length && MEDIA_KINDS.has(blocks[split].kind)) split++;
  const html = (list) => list.map((b) => BLOCKS[b.kind]?.dom?.(b) ?? '').join('');
  return { css: spec.skin.css, media: html(blocks.slice(0, split)), body: html(blocks.slice(split)) };
}

/* ------------------------------------------------------------------ Canvas 出口 */

const imgCache = new Map();
export function loadImg(url) {
  if (!url) return Promise.resolve(null);
  if (!imgCache.has(url)) {
    imgCache.set(url, new Promise((res) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => res(img);
      img.onerror = () => res(null);
      img.src = url;
    }));
  }
  return imgCache.get(url);
}

function wrapDraw(ctx, text, x, y, maxW, lineH, maxLines) {
  const chars = String(text || '').split('');
  let line = '';
  let cy = y;
  let used = 0;
  for (const ch of chars) {
    if (ctx.measureText(line + ch).width > maxW) {
      ctx.fillText(line, x, cy);
      used++;
      cy += lineH;
      line = ch;
      if (used >= maxLines) {
        ctx.fillText('…', x, cy);
        return { x, y, w: maxW, h: cy + lineH - y };
      }
    } else line += ch;
  }
  if (line) {
    ctx.fillText(line, x, cy);
    cy += lineH;
    used++;
  }
  void used;
  return { x, y, w: maxW, h: cy - y };
}

/**
 * 世界面板出口：按模板顺序纵向布局并绘制，返回每个块占用的矩形（canvas 像素坐标）。
 * 视频子网格用返回的 rect 精确对位，避免"贴图内容"和"真实视频面"打架。
 */
export async function renderCanvas(spec, ctx, W, H, opts = {}) {
  const sk = spec.skin;
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, sk.bg);
  g.addColorStop(1, sk.bg2);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = sk.frame;
  ctx.lineWidth = Math.max(2, W * 0.006);
  ctx.strokeRect(ctx.lineWidth / 2, ctx.lineWidth / 2, W - ctx.lineWidth, H - ctx.lineWidth);

  const pad = Math.round(W * 0.055);
  const r = { w: W, h: H, loadImg };
  const rects = {};
  let y = pad * 0.6;
  for (const b of spec.blocks) {
    const def = BLOCKS[b.kind];
    if (!def?.canvas) {
      y += H * 0.01;
      continue;
    }
    const fs = Math.round(W * (def.f || 0.04));
    b.x = b.kind === 'poster' || b.kind === 'video' ? 0 : pad;
    b.y = y;
    b.fs = fs;
    b.family = def.family || 'sans-serif';
    b.maxLines = def.maxLines;
    b.ruleBg = 'rgba(0,0,0,.06)';
    b.accentSoft = sk.rule;
    b.warn = sk.warn;
    if (b.kind === 'chapterBody') b.lines = 2;
    const rect = await def.canvas(ctx, b, r);
    rects[b.kind + (rects[b.kind] ? '#' + Object.keys(rects).filter((k) => k.startsWith(b.kind)).length : '')] = rect;
    y += rect.h + H * 0.022;
    if (y > H - pad * 0.4) break;
  }
  return rects;
}
