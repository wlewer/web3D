// 探针：3 个商品实例到底有没有发起加载请求？
import { chromium } from 'playwright';

const URL = 'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const reqs = [];
const all = [];

const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const p = await b.newPage();
p.on('request', (r) => {
  const u = r.url();
  if (/meta\.json|lod-meta|\.sog|\.ply|\.spz|\.splat|\.webp|\.ksplat|scenes\//i.test(u)) {
    reqs.push(u.replace('http://localhost:5173', '').slice(0, 160));
  }
});
p.on('console', (m) => all.push(m.text().slice(0, 180)));

await p.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
if (await p.waitForSelector('input[type=password]', { timeout: 8000 }).then(() => true).catch(() => false)) {
  await p.fill('#login_username', 'admin');
  await p.fill('#login_password', 'Admin123456');
  await p.click('form button[type=submit]').catch(() => {});
  await p.waitForFunction(() => !document.querySelector('#login_password'), { timeout: 15000 }).catch(() => {});
  await p.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
}
await p.waitForSelector('canvas', { state: 'attached', timeout: 60000 });

// 分三个时间点采样，观察实例是否「迟迟不加载」
for (const wait of [20000, 40000, 60000]) {
  await p.waitForTimeout(wait);
  const uniq = [...new Set(reqs)];
  console.log(`--- T+${(wait / 1000)}s 采样：模型类请求 ${uniq.length} 条 ---`);
  uniq.slice(0, 30).forEach((u) => console.log('   ', u));
}

console.log('--- 全部日志（后 30 条）---');
all.slice(-30).forEach((h) => console.log('  ', h));
console.log('TOTAL_LOGS', all.length, 'TOTAL_MODEL_REQS', new Set(reqs).size);
await b.close();
