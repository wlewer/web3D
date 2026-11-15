/**
 * 各后台页面 JS 堆实测（用于定位"谁在吃内存"）
 * 用法：node scripts/probe-page-memory.mjs [每页等待秒数=14]
 * 产出：控制台表格（强制 GC 后测量，避免把未回收垃圾当泄漏）
 */
import { chromium } from 'playwright';

const BASE = 'http://localhost:5173';
const API = 'http://127.0.0.1:8000';
const WAIT = Number(process.argv[2] || 14) * 1000;
const ROUTES = [
  '/admin', '/admin/models', '/admin/templates', '/admin/settings/schema-dict',
  '/admin/settings/platform-health', '/admin/ai/assistant',
  '/admin/annotation-editor', '/admin/spatial-composer', '/admin/scene-composer',
];

const main = async () => {
  const lr = await fetch(`${API}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
  });
  const token = (await lr.json())?.data?.access_token;
  const b = await chromium.launch({ args: ['--enable-precise-memory-info'] });
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage();
  await p.addInitScript(({ t }) => {
    localStorage.setItem('access_token', t); localStorage.setItem('refresh_token', t);
  }, { t: token });
  const cdp = await ctx.newCDPSession(p);

  const rows = [];
  for (const route of ROUTES) {
    await p.goto(BASE + route, { waitUntil: 'domcontentloaded' });
    await p.waitForTimeout(WAIT);
    await cdp.send('HeapProfiler.collectGarbage').catch(() => {});
    await p.waitForTimeout(600);
    const mb = await p.evaluate(() => Math.round((performance.memory?.usedJSHeapSize || 0) / 1048576));
    rows.push({ route, mb });
    console.log(String(mb).padStart(6) + ' MB  ' + route);
  }
  await b.close();
  const heavy = rows.filter((r) => r.mb > 500);
  console.log('\n>500MB 的页面：', heavy.length ? JSON.stringify(heavy) : '无');
};

main().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
