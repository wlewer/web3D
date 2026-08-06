import { chromium } from 'playwright';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
await p.goto('http://localhost:5175/annotation-editor', { waitUntil: 'networkidle' });
await p.waitForTimeout(1500);
const box = await p.locator('button:has-text("进入编辑"), button:has-text("Edit")').first().boundingBox();
console.log('editBtn box:', JSON.stringify(box));
const topEl = await p.evaluate((b) => {
  const el = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
  if (!el) return 'none';
  const chain = [];
  let e = el;
  for (let i = 0; i < 6 && e; i++) {
    chain.push((e.className || e.tagName) + (e.id ? '#' + e.id : ''));
    e = e.parentElement;
  }
  return chain.join(' > ');
}, box);
console.log('elementFromPoint chain at editBtn:', topEl);
// 列出所有覆盖全屏的 absolute 元素
const overlays = await p.evaluate(() => {
  const res = [];
  document.querySelectorAll('*').forEach(el => {
    const cs = getComputedStyle(el);
    if (cs.position === 'absolute' && cs.zIndex && parseInt(cs.zIndex) > 10) {
      res.push((el.className || el.tagName) + ' z=' + cs.zIndex);
    }
  });
  return res;
});
console.log('high-z absolute overlays:', JSON.stringify(overlays));
// 打印 ann-v2-canvas 的子元素结构
const canvasChildren = await p.evaluate(() => {
  const c = document.querySelector('.ann-v2-canvas');
  if (!c) return 'no canvas';
  const dump = (el, d) => d > 3 ? '...' : (el.tagName + (el.className ? '.' + el.className : '') + (el.id ? '#' + el.id : '') + (el.children.length ? ' > [' + Array.from(el.children).map(ch => dump(ch, d + 1)).join(', ') + ']' : ''));
  return dump(c, 0);
});
console.log('ann-v2-canvas structure:', canvasChildren);
// 检查 .ann-v2-canvas 的 computed position
const canvasPos = await p.evaluate(() => {
  const c = document.querySelector('.ann-v2-canvas');
  const cs = getComputedStyle(c);
  const r = c.getBoundingClientRect();
  return { position: cs.position, overflow: cs.overflow, top: Math.round(r.top), height: Math.round(r.height) };
});
console.log('ann-v2-canvas css:', JSON.stringify(canvasPos));
// 检查 iframe src 是否含 noui
const iframeSrc = await p.evaluate(() => {
  const f = document.querySelector('iframe.ann-v2-viewer');
  return f ? f.src : 'no-iframe';
});
console.log('iframe src:', iframeSrc);
// 检查 #ui 是否有 hidden class
const uiHidden = await p.evaluate(() => {
  const f = document.querySelector('iframe.ann-v2-viewer');
  if (!f) return 'no-iframe';
  try {
    const ui = f.contentDocument.querySelector('#ui');
    return ui ? ('hidden=' + ui.classList.contains('hidden') + ' display=' + getComputedStyle(ui).display) : 'no #ui';
  } catch { return 'cross-origin'; }
});
console.log('iframe #ui:', uiHidden);
// 查 editBtn 位置的 elementFromPoint + z-index 比较
const interceptInfo = await p.evaluate((b) => {
  const el = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
  if (!el) return 'none';
  const cs = getComputedStyle(el);
  const topbar = document.querySelector('.ann-v2-topbar');
  const tbCs = topbar ? getComputedStyle(topbar) : null;
  return {
    interceptClass: el.className || el.tagName,
    interceptZ: cs.zIndex,
    interceptPos: cs.position,
    topbarZ: tbCs ? tbCs.zIndex : 'n/a',
    topbarPos: tbCs ? tbCs.position : 'n/a',
  };
}, box);
console.log('intercept at editBtn:', JSON.stringify(interceptInfo));
// 打印拦截 DIV 的完整 outerHTML（前500字符）
const interOuter = await p.evaluate((b) => {
  const el = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
  return el ? el.outerHTML.slice(0, 400) : 'none';
}, box);
console.log('intercept outerHTML:', interOuter);
// 侧边栏容器 z-index
const sidebarZ = await p.evaluate(() => {
  const divs = Array.from(document.querySelectorAll('div')).filter(d => {
    const cs = getComputedStyle(d);
    return cs.position === 'fixed' && cs.zIndex === '800';
  });
  return divs.map(d => ({ z: getComputedStyle(d).zIndex, top: getComputedStyle(d).top, children: d.children.length }));
});
console.log('sidebar(fixed,z800) containers:', JSON.stringify(sidebarZ));
// topbar 容器实际 z-index
const tbZ = await p.evaluate(() => {
  const t = document.querySelector('.ann-v2-topbar');
  return t ? getComputedStyle(t).zIndex : 'none';
});
console.log('topbar container z-index:', tbZ);
// 诊断第7步：图层 Tab 点击拦截
const ltBtn = p.locator('.ann-v2-panel-tab:has-text("图层"), .ann-v2-panel-tab:has-text("Layers")').first();
const ltBox = await ltBtn.boundingBox().catch(() => null);
console.log('layerTab box:', JSON.stringify(ltBox));
if (ltBox) {
  const inter = await p.evaluate((b) => {
    const el = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
    return el ? (el.tagName + '.' + (el.className || '') + ' rect=' + JSON.stringify((() => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top), left: Math.round(r.left), w: Math.round(r.width), h: Math.round(r.height) }; })())) : 'none';
  }, ltBox);
  console.log('layerTab intercept:', inter);
}
const rightPanelInfo = await p.evaluate(() => {
  const r = document.querySelector('.ann-v2-right');
  if (!r) return 'no right panel';
  const cs = getComputedStyle(r);
  const rect = r.getBoundingClientRect();
  return { pos: cs.position, z: cs.zIndex, rect: { top: Math.round(rect.top), left: Math.round(rect.left), w: Math.round(rect.width), h: Math.round(rect.height) } };
});
console.log('right panel:', JSON.stringify(rightPanelInfo));
// 验证图层 Tab 切换
const layersBtnInfo = await p.evaluate(() => {
  const btns = Array.from(document.querySelectorAll('button')).filter(b => /图层|Layers/.test(b.textContent || ''));
  return btns.map(b => ({ text: (b.textContent || '').trim().slice(0, 20), class: b.className, disabled: b.disabled }));
});
console.log('layers buttons:', JSON.stringify(layersBtnInfo));
if (layersBtnCount > 0) {
  await p.locator('button:has-text("图层"), button:has-text("Layers")').first().click();
  await p.waitForTimeout(400);
  const searchCount = await p.locator('.ann-v2-search').count();
  console.log('after click layers, .ann-v2-search count:', searchCount);
  const panelTabActive = await p.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button'));
    const t = btns.find(b => /图层|Layers/.test(b.textContent || ''));
    return t ? t.className : 'none';
  });
  console.log('layers tab button class after click:', panelTabActive);
}
// 找出 canvas 直接子元素中不是 iframe 的那个 DIV 的来源
const mysteryDiv = await p.evaluate(() => {
  const c = document.querySelector('.ann-v2-canvas');
  const kids = Array.from(c.children);
  const nonIframe = kids.filter(k => k.tagName !== 'IFRAME');
  return nonIframe.map(k => ({
    tag: k.tagName, class: k.className, id: k.id,
    ownerIsSameDoc: k.ownerDocument === document,
    outer: k.outerHTML.slice(0, 200),
    rect: (() => { const r = k.getBoundingClientRect(); return { top: Math.round(r.top), left: Math.round(r.left), w: Math.round(r.width), h: Math.round(r.height) }; })(),
  }));
});
console.log('non-iframe canvas children:', JSON.stringify(mysteryDiv, null, 2));
await b.close();
