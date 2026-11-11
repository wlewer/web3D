/** 数据源真值 E2E：建公网 REST 源 → /dashboard/frames 按字段取值 → 清理 */
import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--window-size=1400,900'] });
const ctx = await b.newContext({ viewport: { width: 1360, height: 860 } });
const p = await ctx.newPage();
await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(900);
const q = p.locator('text=快速登录').first(); if (await q.count()) { await q.click(); await p.waitForTimeout(1600); }

const out = await p.evaluate(async () => {
  const token = localStorage.getItem('token') || localStorage.getItem('access_token') || sessionStorage.getItem('token') || '';
  const H = { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  const base = '/api/v1';
  const created = await fetch(`${base}/datasources`, {
    method: 'POST', headers: H,
    body: JSON.stringify({ name: '联调-传感器(公网JSON)', type: 'rest', config: { endpoint: 'https://jsonplaceholder.typicode.com/todos/1', method: 'GET' }, refresh_interval: 5 }),
  });
  const createdBody = await created.json().catch(() => ({}));
  const id = createdBody.id || (createdBody.data && createdBody.data.id) || '';
  if (!id) return { stage: 'create', status: created.status, body: createdBody };

  const fields = encodeURIComponent(JSON.stringify({ 温度: 'title', 完成: 'completed' }));
  const fr = await fetch(`${base}/dashboard/frames?datasource_id=${id}&fields=${fields}`, { headers: H });
  const frame = await fr.json().catch(() => ({}));

  await fetch(`${base}/datasources/${id}`, { method: 'DELETE', headers: H });
  return { stage: 'done', token: !!token, id, framesStatus: fr.status, frame };
});
console.log(JSON.stringify(out, null, 1).slice(0, 1200));
await b.close();
