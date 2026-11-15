/**
 * ★ 大 SOG 配额轮提速酸测（2026-10-04，一次性探针）
 *
 * 背景：173 万点 SOG 上轮实测「卡 92% 十分钟」——根因是配额加密轮对同一批 si
 * 反复 decodePosColor（纯冗余重算）。修复后配额轮只读常驻 centers[]。
 * 本探针用大包量「重载 → 骨架退场」总耗时，与上轮基线（>10min）对比。
 * 用法：node scripts/_probe-sog-big.mjs   （需 vite :5173 已起、大包在本地）
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';
const SOG = process.env.SOG_URL || '/models/converted/2026国庆/meta.json';
const TIMEOUT_S = Number(process.env.MAX_S || 420);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await pw.chromium.launch({
  channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 620 } });
  await page.goto(`${BASE}/test/spark-lod-demo`, { waitUntil: 'domcontentloaded' });
  await sleep(3000);
  await page.fill('input[placeholder="或输入任意 /models/xxx.ply"]', SOG);
  await sleep(300);
  const t0 = Date.now();
  await page.getByRole('button', { name: /重新加载/ }).click();
  const readLogs = () => page.evaluate(() => (document.body.innerText || '')
    .split('\n').map((x) => x.trim()).filter((x) => /^\[\d+\.\d+s\]/.test(x)));
  let logs = [];
  for (let i = 0; i < TIMEOUT_S; i += 1) {
    await sleep(1000);
    logs = await readLogs();
    if (logs.some((l) => /骨架退场/.test(l))) break;
    if (i % 30 === 29) {
      const last = logs[logs.length - 1] || '(no log)';
      console.log(`  …${i + 1}s last: ${last.slice(0, 110)}`);
    }
  }
  const done = logs.some((l) => /骨架退场/.test(l));
  const sil = logs.find((l) => /轮廓先行/.test(l)) || '';
  const fill = logs.find((l) => /真高斯渐现完成/.test(l)) || '';
  console.log(`\n════ 大 SOG 酸测（${SOG}）════`);
  logs.slice(-8).forEach((l) => console.log('  ' + l));
  console.log(`${done ? '✅' : '❌'} 重载→骨架退场 总耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s（上轮基线 >600s 卡死）`);
  console.log(`${sil ? '✅' : '❌'} 剪影一次成型上屏: ${sil.slice(0, 110)}`);
  console.log(`${fill ? '✅' : '❌'} 真高斯渐现完成: ${fill.slice(0, 110)}`);
  process.exit(done ? 0 : 1);
} catch (e) {
  console.log(`FATAL ${e && e.stack}`);
  process.exit(1);
} finally {
  await browser.close().catch(() => {});
}
