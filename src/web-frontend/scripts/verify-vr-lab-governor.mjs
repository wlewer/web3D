#!/usr/bin/node
/**
 * VRLab Governor e2e（Stage 3 门禁）
 * ---------------------------------------------------------------------------
 * 验证三件事（任一失败即非零退出）：
 *   ① 确定性注入：喂 60ms（>3×目标）⇒ 直跳最低档 + 记 emergency
 *   ② 恢复通路：喂 5ms 并等够 1.5s 确认窗 ⇒ 档位逐级回升
 *   ③ 真实闭环：把目标设成不可能达到的 1ms ⇒ 1 秒轮询自动降档（level ≥ 1）
 * 另：HUD 必须显示"自动降档 ON"，不得报 console 错误。
 *
 * 用法：node src/web-frontend/scripts/verify-vr-lab-governor.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fails = [];
const need = (c, m) => { if (!c) fails.push(m); };

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

async function open(query) {
  await page.goto(`${BASE}/vr-lab?${query}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForFunction(() => window.__vrLab?.ready === true && !window.__vrLab?.stale, undefined, { timeout: 180_000 });
  await sleep(800);
}

// ── ① 熔断注入 ────────────────────────────────────────────────
await open('vr=1&lod=0&auto=0&orbit=1&target=16.7'); // auto=0：关掉真实轮询，保证注入可确定
const before = await page.evaluate(() => window.__vrLab.governor());
const emerg = await page.evaluate(() => window.__vrLab.governorStep(60));
console.log(`注入 60ms（目标 16.7）⇒ action=${emerg.action} level=${emerg.level} switches=${emerg.switches}`);
need(emerg.action === 'emergency', `未触发熔断（action=${emerg.action}）`);
need(emerg.level === 3, `熔断未到最低档（level=${emerg.level}）`);
const afterEmerg = await page.evaluate(() => window.__vrLab.governor());
need(afterEmerg.emergencies >= 1, `emergencies 未计数（${afterEmerg.emergencies}）`);

// ── ② 恢复通路 ────────────────────────────────────────────────
let lastLevel = emerg.level;
for (let i = 0; i < 5; i += 1) {
  await sleep(650); // 跨过 300ms 冻结窗，累计 >1.5s 恢复确认
  const r = await page.evaluate(() => window.__vrLab.governorStep(5));
  console.log(`  恢复采样 #${i + 1}: action=${r.action} level=${r.level}`);
  lastLevel = r.level;
  if (r.level === 0) break;
}
need(lastLevel < emerg.level, `恢复通路未生效（仍在 level=${lastLevel}）`);

// ── ③ 真实闭环：目标 1ms（不可能达到）→ 自动降档 ─────────────
await open('vr=1&lod=0&auto=1&orbit=1&target=1');
await sleep(4200); // 1s 轮询 × ~4 次
const auto = await page.evaluate(() => window.__vrLab.governor());
const hudText = await page.evaluate(() => document.body.innerText);
console.log(`真实闭环（target=1ms）：${JSON.stringify(auto)}`);
need(auto.auto === true, 'governor().auto 不为 true');
need(auto.level >= 1, `自动降档未生效（level=${auto.level}）`);
// HUD 行里带 ⓘ 图标（其文本是 i），所以用宽松匹配：同一行内出现 自动降档 … ON
need(/自动降档[^\\n]{0,8}ON/.test(hudText.replace(/\\r/g, '')), 'HUD 未显示「自动降档 ON」');

await page.screenshot({ path: resolve(OUT, 'governor-auto.png') });
await browser.close();

const report = { before, emerg, afterEmerg, recoveredLevel: lastLevel, auto, errors, fails };
writeFileSync(resolve(OUT, `vrlab-governor-${Date.now()}.json`), JSON.stringify(report, null, 2));
need(errors.length === 0, `console/page 错误 ${errors.length} 条：${errors.slice(0, 3).join(' | ')}`);

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ Governor 门禁通过：熔断直达最低档 + 恢复逐级回升 + 真实闭环自动降档 + HUD 显示 + 无 console 错误');



