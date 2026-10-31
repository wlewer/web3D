/**
 * 语音导览（P0）运行时取证探针
 * ============================================================================
 * 目的：证明 🔊 按钮在**真实展厅页面**上按设计出现/不出现（jsdom 单测证明不了真实链路）。
 *
 * 验证矩阵（含阴性对照）：
 *   ① 空态「空间介绍」有 room.description ⇒ 出「空间讲解」按钮
 *   ② 有 summary/tagline 的商品（毛绒标志）⇒ 商品介绍页签出按钮
 *   ③ ★ 阴性对照：无 summary/tagline 的商品（悟空）⇒ **不出**按钮
 *   ④ 标注有正文（汉堡包）⇒ 标注卡内出按钮
 *
 * ★ 环境事实：swiftshader 软渲染下 5 个高斯模型会占满主线程，导致
 *   Playwright 的 actionability 等待（box 稳定）与 locator.evaluate 全部超时。
 *   对策：① 轮询「主线程是否响应」再操作（waitResponsive）；② 用 DOM 级点击绕开 actionability。
 *
 * 用法：MSYS_NO_PATHCONV=1 node scripts/_probe_audio_guide.mjs [sceneId]
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const SCENE = process.argv[2] || 'ad221af8-2f36-4106-a33a-bc299ed518c1';
const BASE = 'http://localhost:5173';
const OUT = 'D:/HBuilderProjects/web3D/outputs';
fs.mkdirSync(OUT, { recursive: true });

const log = (...a) => console.log(...a);

const shot = async (cdp, name) => {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const p = path.join(OUT, `audio-guide-${name}.png`);
  fs.writeFileSync(p, Buffer.from(data, 'base64'));
  log(`  📷 ${p}`);
};

/**
 * 轮询等待主线程可响应（3D 解码期间页面完全不响应 evaluate）。
 * @returns {Promise<boolean>} 是否在限定次数内恢复响应
 */
const waitResponsive = async (page, tries = 40, label = '') => {
  for (let i = 0; i < tries; i++) {
    try {
      await page.evaluate(() => 1, { timeout: 3000 });
      if (i > 0) log(`  ⏳ ${label}主线程恢复响应（第 ${i} 次轮询）`);
      return true;
    } catch {
      if (i % 5 === 0) log(`  … ${label}主线程忙，等待中（${i * 3}s）`);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  log(`  ❌ ${label}主线程持续无响应`);
  return false;
};

const countAudio = async (page) => page.locator('.sr-audio__btn').count();

/** DOM 级点击（绕开 actionability 等待） */
const domClick = async (page, selector, hasText) => {
  const loc = hasText ? page.locator(selector, { hasText }).first() : page.locator(selector).first();
  await loc.waitFor({ state: 'attached', timeout: 60000 });
  await loc.evaluate((el) => el.click());
};

const run = async () => {
  const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  page.setDefaultTimeout(120000);

  // 捕获音频请求：用来证明点 🔊 走的是 **P1 文件通道**（真实下载 MP3），
  // 而不是 P0 实时朗读（朗读不发任何网络请求，靠断言「无请求」即可反证）。
  const audioReqs = [];
  page.on('request', (r) => {
    if (r.url().includes('/audio-guide/') && r.url().endsWith('.mp3')) audioReqs.push(r.url());
  });
  const cdp = await page.context().newCDPSession(page);
  const url = `${BASE}/showroom?scene=${SCENE}`;
  log(`▶ ${url}`);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });

  await page.waitForSelector('.sr-card', { timeout: 90000 });
  await waitResponsive(page, 40, '初始加载：');
  await page.waitForTimeout(2000);

  const results = [];
  const rec = (name, pass, detail) => {
    results.push({ name, pass, detail });
    log(`  ${pass ? '✅' : '❌'} ${name} — ${detail}`);
  };

  // ── ① 空态空间介绍 ─────────────────────────────────────────────
  log('\n① 空态：空间介绍（room.description 存在）');
  const spaceBtn = page.locator('.sr-right__audio .sr-audio__btn');
  const spaceCount = await spaceBtn.count();
  const spaceText = spaceCount ? (await spaceBtn.first().innerText()).replace(/\s+/g, ' ') : '(无)';
  rec('空间介绍出按钮', spaceCount > 0, `按钮数=${spaceCount} 文案="${spaceText}"`);
  await shot(cdp, '1-space-intro');

  // ── ② 有正文的商品 ─────────────────────────────────────────────
  log('\n② 有 summary/tagline 的商品（毛绒标志）');
  await domClick(page, '.sr-card', '毛绒标志');
  await waitResponsive(page, 40, '选中毛绒标志：');
  await page.waitForTimeout(2000);
  const rightTitle = await page.locator('.sr-right__title').first().innerText().catch(() => '(无)');
  const tabsCount = await page.locator('.ant-tabs-tab-btn').count();
  log(`  🔎 右栏标题="${rightTitle.replace(/\s+/g, ' ')}" 页签数=${tabsCount}`);

  if (tabsCount > 0) {
    await domClick(page, '.ant-tabs-tab-btn', '商品介绍');
    await waitResponsive(page, 30, '切商品介绍：');
    await page.waitForTimeout(1500);
    const c2 = await countAudio(page);
    rec('商品介绍出按钮', c2 > 0, `.sr-audio__btn 数=${c2}（期望 >0）`);
    await shot(cdp, '2-product-intro');

    // ★ P1 文件通道实证：点击 🔊 ⇒ 必须真实发起 MP3 请求
    const beforeReq = audioReqs.length;
    await domClick(page, '.sr-audio__btn');
    await waitResponsive(page, 25, '点击语音按钮：');
    await page.waitForTimeout(3000);
    const gained = audioReqs.slice(beforeReq);
    rec(
      'P1 文件通道：点击后真实下载 MP3',
      gained.length > 0,
      gained.length
        ? `捕获 ${gained.length} 条音频请求：${gained.map((u) => u.split('/').pop()).join(', ')}`
        : '未捕获任何 /audio-guide/*.mp3 请求（说明仍走 P0 朗读或按钮未接线）',
    );
  } else {
    rec('商品介绍出按钮', false, `未找到页签（右栏标题=${rightTitle}）`);
  }

  // ── ③ 阴性对照：无正文的商品 ────────────────────────────────────
  log('\n③ ★ 阴性对照：无 summary/tagline 的商品（悟空）');
  await domClick(page, '.sr-card', '悟空');
  await waitResponsive(page, 40, '选中悟空：');
  await page.waitForTimeout(2000);
  const tabs3 = await page.locator('.ant-tabs-tab-btn').count();
  if (tabs3 > 0) {
    await domClick(page, '.ant-tabs-tab-btn', '商品介绍');
    await waitResponsive(page, 30, '切商品介绍：');
    await page.waitForTimeout(1500);
  }
  const c3 = await countAudio(page);
  rec('无正文商品不出按钮', c3 === 0, `.sr-audio__btn 数=${c3}（期望 0）`);
  await shot(cdp, '3-negative-no-summary');

  // ── ④ 标注有正文 ───────────────────────────────────────────────
  log('\n④ 标注有正文（汉堡包）');
  await domClick(page, '.sr-card', '汉堡包');
  await waitResponsive(page, 40, '选中汉堡包：');
  await page.waitForTimeout(2000);
  const chip = page.locator('.sr-notes__chip').first();
  const chipCount = await chip.count();
  if (chipCount > 0) {
    await chip.evaluate((el) => el.click());
    await waitResponsive(page, 30, '展开标注：');
    await page.waitForTimeout(1200);
    const noteAudio = await page.locator('.sr-note-card__audio .sr-audio__btn').count();
    rec('标注卡出按钮', noteAudio > 0, `.sr-note-card__audio 按钮数=${noteAudio}（期望 >0）`);
    await shot(cdp, '4-note-card');
  } else {
    rec('标注卡出按钮', false, '未找到 .sr-notes__chip');
  }

  const failed = results.filter((r) => !r.pass);
  log(`\n===== 结果：${results.length - failed.length}/${results.length} 通过 =====`);
  failed.forEach((f) => log(`  ❌ ${f.name}: ${f.detail}`));
  await browser.close();
  process.exit(failed.length ? 1 : 0);
};

run().catch((e) => {
  console.error('探针异常：', e);
  process.exit(2);
});
