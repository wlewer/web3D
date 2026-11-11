/**
 * 右栏页签化探针：底模 / 环绕 / 概览 + 概览卡片"标题在上、数字在下"
 * 只读用户调试场景（583d145a），不改任何数据。
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1';
const SCENE = process.env.SCENE || '583d145a-e61b-4f02-84ef-09a9bdcc2e49';
let pass = 0; let fail = 0;
const assert = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1560,940'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 880 } })).newPage();
try {
  await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  const q = p.locator('text=快速登录').first();
  if (await q.count()) { await q.click(); await p.waitForTimeout(1500); }
  await p.evaluate(() => {
    const k = 'web3d:scene-composer:editorPrefs:v1';
    let cur = {}; try { cur = JSON.parse(localStorage.getItem(k) || '{}'); } catch { /* ignore */ }
    localStorage.setItem(k, JSON.stringify({ ...cur, renderQuality: 'quality' }));
  });
  await p.goto(`http://localhost:5173/spatial-editor?scene=${SCENE}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 50; i++) {
    await p.waitForTimeout(1500);
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const s = v?.getStats?.(); return !!(v && s?.loaded && s?.progress >= 100); });
    if (ok) break;
  }
  await p.waitForTimeout(2500);

  const tabs = await p.evaluate(() => {
    const t = [...document.querySelectorAll('.sp-rpane-tab')].map((el) => ({ text: el.textContent?.trim(), sel: el.getAttribute('aria-selected') }));
    return t;
  });
  assert('右栏出现三个页签（底模/环绕/概览）', tabs.length === 3, JSON.stringify(tabs));
  assert('默认选中「底模」（第一个）', tabs[0]?.text === '底模' && tabs[0]?.sel === 'true', JSON.stringify(tabs[0]));
  const baseVisible = await p.getByText('底模信息').count();
  const orbitVisible = await p.getByText('环绕范围（防镜头出屋）').count();
  assert('底模页签显示底模信息、不显示环绕', baseVisible > 0 && orbitVisible === 0, `base=${baseVisible} orbit=${orbitVisible}`);
  await p.screenshot({ path: 'tests/out/spatial/R1-right-tab-base.png' });

  await p.locator('.sp-rpane-tab', { hasText: '环绕' }).click();
  await p.waitForTimeout(500);
  const orbitNow = await p.getByText('环绕范围（防镜头出屋）').count();
  const baseNow = await p.getByText('底模信息').count();
  assert('切到「环绕」后只显示环绕设置', orbitNow > 0 && baseNow === 0, `orbit=${orbitNow} base=${baseNow}`);
  await p.screenshot({ path: 'tests/out/spatial/R2-right-tab-orbit.png' });

  await p.locator('.sp-rpane-tab', { hasText: '概览' }).click();
  await p.waitForTimeout(500);
  const ov = await p.evaluate(() => {
    const cards = [...document.querySelectorAll('.sp-ovcard')].map((el) => {
      const k = el.querySelector('.sp-ovcard__k')?.getBoundingClientRect();
      const v = el.querySelector('.sp-ovcard__v')?.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return {
        w: Math.round(r.width),
        stacked: !!k && !!v && k.bottom <= v.top + 2,   // 标题在数字上方
        label: el.querySelector('.sp-ovcard__k')?.textContent,
      };
    });
    return { cards, kvRows: document.querySelectorAll('.sp-panel--r .sp-kv').length };
  });
  assert('概览有 4 张指标卡', ov.cards.length === 4, JSON.stringify(ov.cards.map((c) => c.label)));
  assert('每张卡「标题在上、数字在下」', ov.cards.every((c) => c.stacked), JSON.stringify(ov.cards));
  assert('卡片是网格、不再左右拉满的 KV 行', ov.cards.every((c) => c.w < 180) && ov.kvRows === 0, `w=${ov.cards.map((c) => c.w)} kv=${ov.kvRows}`);
  await p.screenshot({ path: 'tests/out/spatial/R3-right-tab-overview.png' });
} finally {
  console.log(`\n== ${pass} PASS / ${fail} FAIL ==`);
  await b.close();
}
