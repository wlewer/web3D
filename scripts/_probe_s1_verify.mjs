// 探针：验证 S1-1（R3'）商品挂载解底模串行阻塞
// 抓每个模型「📦 开始加载模型」的首次日志时刻；修复后商品应 ≈2s 启动，而非 67s。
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
const allLogs = [];

p.on('console', (m) => {
  const t = m.text();
  allLogs.push({ t: rel(), m: t });
  for (const [k, pat] of Object.entries(MODELS)) {
    if (t.includes('开始加载模型') && t.includes(pat) && !firstLog[k]) firstLog[k] = rel();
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

await p.waitForSelector('canvas', { state: 'attached', timeout: 60000 }).catch(() => {});

// 等待 35s：足够 hostReady(~2s) 后商品启动加载；不等待 SOG 满解包（那是 R3''/S2）
await p.waitForTimeout(35000);

console.log('=== S1-1 验证：各模型「开始加载模型」首次日志时刻（相对页面加载）===');
console.log('（修复前基线：3 个商品均在 ~67.5s；底模 ~2.8s）');
console.log('');
console.log('模型'.padEnd(20), '首条加载日志');
for (const k of Object.keys(MODELS)) {
  console.log(k.padEnd(20), firstLog[k] ?? '未出现');
}

console.log('');
console.log('=== 全部「开始加载模型」日志（带时刻）===');
allLogs.filter((l) => l.m.includes('开始加载模型')).slice(0, 30).forEach((l) => console.log(`  ${l.t.padStart(7)}  ${l.m.slice(0, 160)}`));

console.log('');
console.log('TOTAL_LOGS', allLogs.length);
await b.close();
