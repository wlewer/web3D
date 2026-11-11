import { chromium } from 'playwright';
const BASE = 'http://localhost:5173', API = 'http://127.0.0.1:8000';
const res = await fetch(`${API}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'Admin123456' }) });
const b0 = await res.json(); const token = b0?.data?.access_token;
const now = Date.now();
const turns = [
  { id: 'u1', role: 'user', text: '平台巡检发现问题：类型 运行时异常（runtime_error），对象「runtime」，级别 medium。详情：近 24h 有 5 类未处理运行时异常（累计 25 次；来源 前端 4 / 后端 1）；另有 135 类慢请求（perf，单列不计入异常）。请先调用 health.issues 核对现状，再给出可能原因与最小风险的处理步骤；证据不足请直说。', createdAt: now - 600000 },
  { id: 'a1', role: 'assistant', text: '我先核对巡检现状与底层异常数据，并确认前端网络错误对应的异常条目。\n\n## 现状\n\n| 指标 | 数值 | 说明 |\n| --- | --- | --- |\n| 未处理异常 | 4 | 前端 3 / 后端 1 |\n| 慢请求(perf) | 135 | 单列统计，不计入异常 |\n| 已静默 | 1 | 到期时间 2026-12-01 |\n\n**Top 指纹**\n\n- `[frontend]api@/admin/ai/models×1`（网络错误 GET /system/health/history）\n- `[backend]backend@/api/v1/xx×21`（boom）\n\n```ts\n// 证据：error.recent 返回的聚合结果\n{ kind: "runtime_error", count: 25, sources: { frontend: 4, backend: 1 } }\n```\n\n建议按指纹归因后再决定是否静默；证据不足的部分我不会下结论。', createdAt: now - 590000, tools: ['health.issues', 'error.recent', 'health.diagnoses', 'error.recent'], durationMs: 12400 },
  { id: 'u2', role: 'user', text: '把前端那条网络错误先静默 3 天，理由写清楚，然后给我一份整改清单。', createdAt: now - 400000 },
  { id: 'a2', role: 'assistant', text: '已按你的要求处理，并把每一步都写进执行日志，可在右上角「执行日志」追溯。\n\n1. 静默 `[frontend]api@/admin/ai/models` 至 2026-11-14（理由：模型列表接口在切页时被取消，属噪声）。\n2. 保留后端 `boom` 异常为待处理，给出最小风险整改步骤：先补空值判断，再回归 `/system/health/history`。\n3. 诊断卡已存档，指纹沿用上一条。\n\n> 注意：静默到期后会自动恢复计入，不会永久掩盖。', createdAt: now - 390000, tools: ['health.silence', 'health.saveDiagnosis'], durationMs: 6800 },
];
const session = { id: 's1', title: '运行时异常归因与静默', createdAt: now - 900000, updatedAt: now - 60000, turns };
const session2 = { id: 's2', title: '碰撞覆盖复核', createdAt: now - 86400000, updatedAt: now - 86400000, turns: turns.slice(0, 2) };
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1500, height: 950 } });
await p.addInitScript(({ t, u, s, s2 }) => {
  localStorage.setItem('access_token', t); localStorage.setItem('refresh_token', t);
  localStorage.setItem('user_info', JSON.stringify(u)); localStorage.setItem('ai-chats-v1', JSON.stringify([s, s2]));
}, { t: token, u: b0?.data?.user || {}, s: session, s2: session2 });
await p.goto(`${BASE}/admin/ai/assistant`, { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(2000);
await p.locator('text=运行时异常归因与静默').first().click();
await p.waitForTimeout(900);
await p.screenshot({ path: 'docs/04-开发文档/assets/model-test-ui/_review-top.png' });
// hover rail tick
const ticks = p.locator('button[aria-label^="定位到第"]');
const n = await ticks.count();
if (n) { await ticks.nth(Math.max(0, n - 1)).hover(); await p.waitForTimeout(500); }
await p.screenshot({ path: 'docs/04-开发文档/assets/model-test-ui/_review-hover.png' });
const info = await p.evaluate(() => {
  const q = (s) => document.querySelector(s);
  const sc = [...document.querySelectorAll('div')].find((d) => d.scrollHeight > d.clientHeight + 100 && d.querySelector('[id^="ai-msg-"]'));
  return { ticks: document.querySelectorAll('button[aria-label^="定位到第"]').length, scroller: !!sc, width: window.innerWidth, aside: q('aside')?.getBoundingClientRect().width, main: q('main')?.getBoundingClientRect().width };
});
console.log(JSON.stringify(info));
await b.close();
