/**
 * 回归验证：场景编排页「后台 60s 释放 3D 内存 + 切回自动重载」
 * ------------------------------------------------------------------
 * 背景（2026-11-12）：整场高斯底模让本页常驻 ~1.2GB 堆，后台不释放会把 15.7GB 的机器顶到 73%+，
 * 渲染进程被按内存压力回收 → 用户看到「喔唷，崩溃啦（RESULT_CODE_KILLED）」。
 * 本脚本用伪造 visibilityState 模拟"切到别的标签"，验证：
 *   ① 模型加载完成后堆 > 800MB；
 *   ② 隐藏 60s 后画布卸载、模型缓存被清，强制 GC 后堆 < 500MB；
 *   ③ 切回前台后 3D 画布重新挂载并重新加载模型（堆回到 > 500MB 且 canvas 存在）。
 *
 * 用法：node scripts/verify-hidden-release.mjs
 */
import { chromium } from 'playwright';

const BASE = 'http://localhost:5173';
// 被测页面（默认展厅编排；也可 ROUTE=admin/spatial-composer）
const ROUTE = '/' + String(process.env.ROUTE || 'admin/scene-composer').split('Git/').pop().replace(/^\/+/, '');
const API = 'http://127.0.0.1:8000';
const heapMB = (page) => page.evaluate(() => Math.round((performance.memory?.usedJSHeapSize || 0) / 1048576));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const main = async () => {
  const lr = await fetch(`${API}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
  });
  const token = (await lr.json())?.data?.access_token;
  if (!token) throw new Error('登录失败（后端 8000 是否在跑？）');

  const b = await chromium.launch({ args: ['--enable-precise-memory-info'] });
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage();
  await p.addInitScript(({ t }) => {
    localStorage.setItem('access_token', t);
    localStorage.setItem('refresh_token', t);
    // Playwright 下页面永远 visible，这里提供开关模拟"切到别的标签"
    let hiddenFlag = false;
    Object.defineProperty(document, 'visibilityState', { get: () => (hiddenFlag ? 'hidden' : 'visible') });
    Object.defineProperty(document, 'hidden', { get: () => hiddenFlag });
    window.__setHidden = (v) => { hiddenFlag = !!v; document.dispatchEvent(new Event('visibilitychange')); };
  }, { t: token });
  const cdp = await ctx.newCDPSession(p);
  // usedJSHeapSize 含未回收垃圾，量之前必须强制 GC
  const measure = async () => { await cdp.send('HeapProfiler.collectGarbage').catch(() => {}); await sleep(600); return heapMB(p); };

  const fails = [];
  await p.goto(BASE + ROUTE, { waitUntil: 'domcontentloaded' });

  // ① 等模型真正加载完（堆 > 800MB，最多 60s）
  let loaded = 0;
  for (let i = 0; i < 30; i++) { await sleep(2000); loaded = await measure(); if (loaded > 800) break; }
  console.log(`① 打开 ${ROUTE} 并加载完成：heap=${loaded}MB`);
  if (loaded <= 800) fails.push('模型未加载到位（heap 未到 800MB）');

  // ② 隐藏 60s+，等占位出现 + 堆回落
  await p.evaluate(() => window.__setHidden(true));
  let suspended = loaded, placeholder = false;
  for (let i = 0; i < 20; i++) {
    await sleep(5000);
    placeholder = await p.evaluate(() => !!document.querySelector('.sc-canvas-suspended'));
    suspended = await measure();
    if (placeholder && suspended < 500) break;
  }
  console.log(`② 后台 60s+：placeholder=${placeholder} heap=${suspended}MB（释放 ${loaded - suspended}MB）`);
  if (!placeholder) fails.push('后台未出现"已释放"占位');
  if (suspended >= 500) fails.push(`后台堆未回落到 <500MB（${suspended}MB）`);

  // ③ 切回前台：重新挂载 + 重新加载
  await p.evaluate(() => window.__setHidden(false));
  let resumed = suspended, canvas = 0;
  for (let i = 0; i < 20; i++) {
    await sleep(2000);
    canvas = await p.evaluate(() => document.getElementsByTagName('canvas').length);
    resumed = await measure();
    if (canvas >= 1 && resumed > 500) break;
  }
  const placeholderGone = await p.evaluate(() => !document.querySelector('.sc-canvas-suspended'));
  console.log(`③ 切回：canvas=${canvas} placeholderGone=${placeholderGone} heap=${resumed}MB`);
  if (canvas < 1) fails.push('切回后 3D 画布没有重新挂载');
  if (!placeholderGone) fails.push('切回后占位没有消失');
  if (resumed <= 500) fails.push('切回后模型没有重新加载（heap 未回到 500MB+）');

  await b.close();
  if (fails.length) { console.error('❌ FAIL: ' + fails.join(' | ')); process.exit(1); }
  console.log('✅ PASS：后台释放生效，切回可自动恢复');
};

main().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
