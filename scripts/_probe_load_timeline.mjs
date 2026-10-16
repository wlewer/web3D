// 探针：4 个模型的加载时间线 —— 商品是否被底模阻塞？
// 同时抓每个模型的首个加载日志时刻（相对页面开始）与首个网络请求时刻
import { chromium } from 'playwright';

const URL = 'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const MODELS = {
  底模_巨石阵: '23a91fd3',
  悟空_sog: '4aa7e495',
  蝴蝶_spz: 'butterfly.spz',
  女武士_streaming: '3566a345',
};

const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const p = await b.newPage();
const t0 = Date.now();
const rel = () => ((Date.now() - t0) / 1000).toFixed(1) + 's';
const firstLog = {};
const firstReq = {};
const allLogs = [];

p.on('request', (r) => {
  const u = r.url();
  for (const [k, pat] of Object.entries(MODELS)) {
    if (u.includes(pat) && !firstReq[k]) firstReq[k] = rel();
  }
});
p.on('console', (m) => {
  const t = m.text();
  allLogs.push({ t: rel(), m: t });
  for (const [k, pat] of Object.entries(MODELS)) {
    if (t.includes(pat) && !firstLog[k]) firstLog[k] = rel();
  }
});

await p.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
if (await p.waitForSelector('input[type=password]', { timeout: 8000 }).then(() => true).catch(() => false)) {
  await p.fill('#login_username', 'admin');
  await p.fill('#login_password', 'Admin123456');
  await p.click('form button[type=submit]').catch(() => {});
  await p.waitForFunction(() => !document.querySelector('#login_password'), { timeout: 15000 }).catch(() => {});
  await p.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
}

// 关键节点
const marks = {};
await p.waitForSelector('canvas', { state: 'attached', timeout: 60000 }).then(() => { marks.canvas = rel(); }).catch(() => {});
const iv = setInterval(() => {
  for (const [k, pat] of Object.entries(MODELS)) {
    if (!firstLog[k] && allLogs.some((l) => l.m.includes(pat))) firstLog[k] = rel();
  }
  // 记录底模完成时刻
  if (!marks.bottomDone) {
    const hit = allLogs.find((l) => /真高斯渐现完成|骨架退场/.test(l.m));
    if (hit) marks.bottomDone = hit.t;
  }
}, 500);

await p.waitForTimeout(170000);
clearInterval(iv);

console.log('=== 加载时间线（相对页面加载）===');
console.log('画布出现          :', marks.canvas ?? '-');
console.log('底模满画质        :', marks.bottomDone ?? '未完成');
console.log('');
console.log('模型                首条日志      首个请求');
for (const k of Object.keys(MODELS)) {
  console.log(`  ${k.padEnd(18)} ${String(firstLog[k] ?? '未出现').padEnd(12)} ${firstReq[k] ?? '未出现'}`);
}

// 商品首个「加载」类日志的精确时刻
console.log('');
console.log('=== 商品加载启动日志 ===');
allLogs
  .filter((l) => /开始加载模型|检测到 SOG|渐进骨架|走 PCSOGS|骨架退场|渐现完成/.test(l.m))
  .slice(0, 24)
  .forEach((l) => console.log(`  ${l.t.padStart(7)}  ${l.m.slice(0, 150)}`));

console.log('');
console.log('TOTAL_LOGS', allLogs.length);
await b.close();
