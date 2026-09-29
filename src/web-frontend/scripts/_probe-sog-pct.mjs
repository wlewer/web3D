// W3 P1-7 验收探针：SOG 加载进度序列必须「单调不减」
// 背景（审计）：loadSogs 三处 Stage 各自起算 ⇒ ① 剪影快路径报 92 → 填充循环按 90+×8
//   起算 ⇒ 肉眼可见 92 倒回 90；② 目录两段式 doFetch 各自 doneCount 从 0 起算 ⇒
//   第二段开头从 ≈40 掉回接近 0。
// 修复：单一真源出口 reportPct（严格更大才放行）+ doFetch 按【段区间】映射。
// 本脚本读取调试出口 __wbPctSeq，断言整条序列单调不减。
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

const PAGE_URL = 'http://localhost:5173/test/spark-lod-demo';
const OUT = 'D:/HBuilderProjects/web3D/src/web-frontend/scripts/_quality-shots/';
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  args: ['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

const errs = [];
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));

await page.goto(PAGE_URL, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('button:has-text("SOG包 西红柿首富")', { timeout: 30000 });

// 加载开始前清空序列，避免页面可能的前置自动加载污染断言
await page.evaluate(() => { window.__wbPctSeq = []; });
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('SOG包 西红柿首富'));
  btn?.click();
});
console.log('[pct] 已触发 SOG 加载，等待完成…');

let done = false;
const deadline = Date.now() + 180000;
while (Date.now() < deadline) {
  done = await page.evaluate(() => window.__wbRamp?.done === true).catch(() => false);
  if (done) break;
  await new Promise((r) => setTimeout(r, 1000));
}
console.log('[pct] 加载完成标志 =', done);

// 多等 1s 收尾（100% 可能在上报后的一帧）
await new Promise((r) => setTimeout(r, 1000));

const seq = await page.evaluate(() => window.__wbPctSeq ?? []);
const viol = [];
for (let i = 1; i < seq.length; i += 1) {
  if (seq[i] < seq[i - 1]) viol.push({ i, prev: seq[i - 1], cur: seq[i] });
}
const monotonic = viol.length === 0;

console.log('[pct] 序列长度 =', seq.length);
console.log('[pct] 序列 =', JSON.stringify(seq));
console.log(monotonic ? '[pct] ✅ 进度单调不减，无回退' : '[pct] ❌ 存在回退：' + JSON.stringify(viol.slice(0, 10)));
console.log('[pct] console error 数 =', errs.length);

const result = {
  note: 'W3 P1-7 SOG 进度单调性验收',
  seq,
  len: seq.length,
  monotonic,
  violations: viol,
  consoleErrors: errs,
};
writeFileSync(OUT + 'sog-pct-mono.json', JSON.stringify(result, null, 2));
console.log('[pct] 结果已写入', OUT + 'sog-pct-mono.json');

await browser.close();
process.exit(monotonic && errs.length === 0 ? 0 : 1);
