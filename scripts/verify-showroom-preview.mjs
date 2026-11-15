/**
 * 前台预览链路验证（一次性诊断脚本）
 *
 * 覆盖用户四个诉求：
 *   ① 预览体现编辑内容（草稿直通）          ② 预览不倒立（modelTransform 带上）
 *   ③ 右栏预览卡右上角两个按钮 + 全屏独立预览 ④ 切换商品不重建渲染器（画布复用）
 *
 * 用法：node scripts/verify-showroom-preview.mjs
 */
import { chromium } from 'playwright-core';

const API = 'http://localhost:8000';
const APP = 'http://localhost:5173';

const login = await fetch(`${API}/api/v1/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
}).then((r) => r.json());
const token = login.data.access_token;

const list = await fetch(`${API}/api/v1/scenes`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json());
const scene = (list.data ?? list.items)[0];
const doc = await fetch(`${API}/api/v1/scenes/${scene.id}`, { headers: { Authorization: `Bearer ${token}` } })
  .then((r) => r.json())
  .then((r) => r.data ?? r);

console.log('scene =', scene?.name, '| instances =', doc.instances?.length);
console.log('room.overrideTransform =', JSON.stringify(doc.room?.overrideTransform ?? null));

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));

await page.goto(`${APP}/showroom?preview=1`, { waitUntil: 'domcontentloaded' });
await page.evaluate((d) => sessionStorage.setItem('showroom:preview-doc', JSON.stringify({ doc: d })), doc);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(9000);

// 选中第 1 件商品
await page.evaluate(() => {
  const cards = document.querySelectorAll('.sr-card');
  cards[0]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
});
await page.waitForTimeout(8000);

const first = await page.evaluate(() => {
  const stage = document.querySelector('.sr-viewer__stage');
  const canvas = stage?.querySelector('canvas');
  if (canvas) canvas.__mark = 'KEEP';
  return {
    右栏标题: document.querySelector('.sr-right__title')?.textContent?.trim() ?? null,
    操作按钮数: document.querySelectorAll('.sr-viewer__op').length,
    四视图: [...document.querySelectorAll('.sr-viewer__view')].map((e) => e.textContent.trim()),
    预览canvas存在: !!canvas,
    画布标记: canvas?.__mark ?? null,
  };
});
console.log('=== 选中第 1 件 ===');
console.log(JSON.stringify(first, null, 1));

// 切到第 2 件商品 → 检查画布是否复用（标记是否保留）
await page.evaluate(() => {
  const cards = document.querySelectorAll('.sr-card');
  cards[1]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
});
await page.waitForTimeout(7000);

const second = await page.evaluate(() => {
  const stage = document.querySelector('.sr-viewer__stage');
  const canvas = stage?.querySelector('canvas');
  return {
    右栏标题: document.querySelector('.sr-right__title')?.textContent?.trim() ?? null,
    画布数量: stage?.querySelectorAll('canvas').length ?? 0,
    画布标记: canvas?.__mark ?? null, // 期望 'KEEP' = 未重建渲染器
  };
});
console.log('=== 切到第 2 件（验证不重复加载）===');
console.log(JSON.stringify(second, null, 1));

// 打开全屏独立预览
await page.evaluate(() => {
  const ops = document.querySelectorAll('.sr-viewer__op');
  ops[1]?.click();
});
await page.waitForTimeout(8000);

const fs = await page.evaluate(() => ({
  全屏层: !!document.querySelector('.sr-fs'),
  顶栏标题: document.querySelector('.sr-fs__title')?.textContent?.trim() ?? null,
  全屏视图按钮: [...document.querySelectorAll('.sr-fs__vbtn')].map((e) => e.textContent.trim()),
  全屏canvas: !!document.querySelector('.sr-fs__stage canvas'),
  底部读数: document.querySelector('.sr-fs__stats')?.textContent?.trim() ?? null,
  底部摘要: document.querySelector('.sr-fs__meta')?.textContent?.trim() ?? null,
}));
console.log('=== 全屏独立预览 ===');
console.log(JSON.stringify(fs, null, 1));

await browser.close();
console.log('DONE');
