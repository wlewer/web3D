#!/usr/bin/node
/**
 * VRLab 模型库 e2e（Stage 0 的"换模型"通路验收）
 * ---------------------------------------------------------------------------
 * 验证（任一失败即非零退出）：
 *   ① 「模型库」按钮能打开面板
 *   ② 面板能从 /api/v1/models/public 拉到列表（数量 > 内置 3 条）
 *   ③ 搜索生效（输入 spz 后条目数下降且 >0）
 *   ④ 点选内置「机器人头」→ URL 的 model 参数变更 + 引擎重载成功 + activeSplats > 0
 *   ⑤ 面板内"不可加载"条目必须是 disabled（不允许点了没反应）
 *   ⑥ 全程无 console/page error
 *
 * 用法：BASE_URL=http://localhost:5173 node src/web-frontend/scripts/verify-vr-lab-library.mjs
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
const need = (cond, msg) => { if (!cond) fails.push(msg); };

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 860 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

/**
 * 取"是否真的加载出高斯"的稳健信号。
 * ★ 不能用 spark.activeSplats：它是**排序后**才写入的，固定机位（orbit=0）下不会重排 ⇒ 恒为 0，
 *   会误判"画面为空"（2026-10-30 首次跑就踩到）。
 */
const renderedSplats = () => page.evaluate(() => {
  const l = window.__vrLab;
  if (!l) return 0;
  const fromMeshes = (l.meshes ?? []).reduce((n, m) => n + (m?.packedSplats?.numSplats ?? 0), 0);
  const fromDisplay = l.spark?.display?.numSplats ?? 0;
  return Math.max(fromMeshes, fromDisplay);
});

const url = `${BASE}/vr-lab?vr=1&lod=0&orbit=0&model=${encodeURIComponent('/models/butterfly-ai.spz')}`;
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
await page.waitForFunction(() => window.__vrLab?.ready === true && !window.__vrLab?.stale, undefined, { timeout: 120_000 });
const modelBefore = await page.evaluate(() => window.__vrLab?.config?.model ?? null);
const activeBefore = await renderedSplats();
console.log(`初始模型 ${modelBefore} · 加载高斯 ${activeBefore}`);

// ① 打开模型库
await page.getByRole('button', { name: '模型库' }).click();
await page.waitForSelector('[role="dialog"][aria-label="模型库"]', { timeout: 15_000 });
await sleep(1500); // 等接口返回

const panel = page.locator('[role="dialog"][aria-label="模型库"]');
const items = panel.locator('button[title]');
const total = await items.count();
const disabled = await panel.locator('button[disabled]').count();
const loadable = total - disabled;
console.log(`面板条目 ${total}（可加载 ${loadable} / 禁用 ${disabled}）`);
// 面板打开态截图（人眼核对用）
await page.screenshot({ path: resolve(OUT, 'vrlab-library-open.png') });
need(total > 3, `模型库条目过少（${total}）——接口可能未拉到数据`);
need(loadable > 3, `可加载条目过少（${loadable}）`);

// ③ 搜索生效
const search = panel.locator('input[placeholder*="搜索"]');
await search.fill('spz');
await sleep(300);
const filtered = await items.count();
need(filtered > 0 && filtered < total, `搜索未生效（${total} → ${filtered}）`);
await search.fill('');
await sleep(300);

// ⑤ 禁用项确认（若存在不可加载格式）
if (disabled > 0) {
  const firstDisabled = panel.locator('button[disabled]').first();
  const title = await firstDisabled.getAttribute('title');
  need(!!title, '不可加载条目缺少原因提示（title 为空）');
}

// ④ 选内置「机器人头」→ 重载
const target = panel.locator('button', { hasText: '机器人头' }).first();
await target.click();
await page.waitForFunction(
  (prev) => window.__vrLab?.ready === true && !window.__vrLab?.stale && window.__vrLab?.config?.model !== prev,
  modelBefore,
  { timeout: 120_000 },
);
const modelAfter = await page.evaluate(() => window.__vrLab?.config?.model ?? null);
const activeAfter = await renderedSplats();
const urlHasModel = page.url().includes('robot-head');
console.log(`换模型后 ${modelAfter} · 加载高斯=${activeAfter} · URL含robot-head=${urlHasModel}`);

need(modelAfter !== modelBefore, '换模型后 config.model 未变化');
need(String(modelAfter).includes('robot-head'), `模型未切到机器人头（实际 ${modelAfter}）`);
need(activeAfter > 0, `换模型后 加载高斯=${activeAfter}（画面可能为空）`);
need(urlHasModel, 'URL 未同步 model 参数（无法分享/复现）');

// 面板应已关闭
const dialogGone = await page.locator('[role="dialog"][aria-label="模型库"]').count();
need(dialogGone === 0, '选完模型后面板未关闭（会挡住画面）');

// ⑦ 再从**官网库**（非内置）挑一个可加载模型，证明"库里的真模型"能跑
await page.getByRole('button', { name: '模型库' }).click();
await page.waitForSelector('[role="dialog"][aria-label="模型库"]', { timeout: 15_000 });
await sleep(1000);
const libPanel = page.locator('[role="dialog"][aria-label="模型库"]');
const libItems = libPanel.locator('button[title]:not([disabled])');
const libCount = await libItems.count();
let picked = null;
for (let i = 3; i < Math.min(libCount, 40); i += 1) {
  const btn = libItems.nth(i);
  const title = await btn.getAttribute('title');
  if (title && /\.(sog|spz|splat|ply|ksplat|rad)(\?|$)/i.test(title)) {
    picked = { index: i, title, label: (await btn.innerText()).split('\n')[0] };
    break;
  }
}
need(!!picked, '官网模型库里找不到可加载条目（分类逻辑可能过严）');
let libSplats = 0;
if (picked) {
  const before = await page.evaluate(() => window.__vrLab?.config?.model ?? null);
  await libItems.nth(picked.index).click();
  await page.waitForFunction(
    (prev) => window.__vrLab?.ready === true && !window.__vrLab?.stale && window.__vrLab?.config?.model !== prev,
    before,
    { timeout: 180_000 },
  );
  libSplats = await renderedSplats();
  console.log(`库模型「${picked.label}」→ ${picked.title}\n  加载高斯=${libSplats}`);
  need(libSplats > 0, `官网库模型加载后高斯数=${libSplats}（点了没渲染）`);
}

await sleep(800);
const shot = resolve(OUT, 'vrlab-library-after-pick.png');
await page.screenshot({ path: shot });
await browser.close();

need(errors.length === 0, `console/page 错误 ${errors.length} 条：${errors.slice(0, 3).join(' | ')}`);

const report = { modelBefore, modelAfter, activeBefore, activeAfter, libPicked: picked, libSplats, total, loadable, disabled, filtered, urlHasModel, errors, fails, shot };
writeFileSync(resolve(OUT, `vrlab-library-${Date.now()}.json`), JSON.stringify(report, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ 模型库门禁通过：面板可开 / 接口有数据 / 搜索生效 / 点选即换模型且画面非空 / URL 可复现 / 无 console 错误');


