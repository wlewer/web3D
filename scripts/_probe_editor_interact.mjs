// 场景编辑器「定向交互验证」探针
// 把静态审计的 4 条结论放到真实交互里验证：
//   V1 底模位置是否被安全域钳制（S-P0-1）
//   V2 「重置该变换」对默认选中的底模是否空操作（B9）
//   V3 文本输入每字符是否写一条撤销记录（P0-3）
//   V4 「N 项需处理」的具体体检项 + 体检清单是否存在（B1）
import { chromium } from 'playwright';

const SCENE = process.argv[2] || '7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const URL = `http://localhost:5173/admin/scene-composer?scene=${SCENE}`;
const out = (...a) => console.log(...a);

const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 1680, height: 950 } });
const page = await ctx.newPage();
const logs = [];
let saveCount = 0;
const saveUrls = [];
page.on('console', (m) => logs.push(`${m.type()}|${m.text().slice(0, 200)}`));
page.on('request', (r) => {
  const m = r.method();
  if ((m === 'PUT' || m === 'POST' || m === 'PATCH') && /\/scenes(\/|$|\?)/.test(r.url())) {
    saveCount += 1;
    saveUrls.push(`${m} ${r.url().replace(/[a-f0-9-]{8,}/i, 'ID').slice(0, 90)}`);
  }
});

await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
if (await page.waitForSelector('input[type=password]', { timeout: 8000 }).then(() => true).catch(() => false)) {
  await page.fill('#login_username', 'admin');
  await page.fill('#login_password', 'Admin123456');
  await page.click('form button[type=submit]').catch(() => {});
  await page.click('button:has-text("登录")').catch(() => {});
  await page.press('#login_password', 'Enter').catch(() => {});
  await page.waitForFunction(() => !document.querySelector('#login_password'), { timeout: 15000 }).catch(() => {});
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
}
await page.waitForSelector('canvas', { state: 'attached', timeout: 60000 });
await page.waitForTimeout(12000);

// ── 工具：读右栏所有 InputNumber / Input / TextArea 的「标签 → 值」 ──
const readFields = () => page.evaluate(() => {
  const res = [];
  const right = document.querySelector('.sc-col--right') || document.body;
  const rows = Array.from(right.querySelectorAll('.ant-row, .sc-field, [class*="field"]'));
  // 退化方案：直接抓所有 input/textarea，取最近的 label 文本
  const inputs = Array.from(right.querySelectorAll('input, textarea'));
  for (const el of inputs) {
    const lab = el.closest('label, .ant-form-item, .sc-row, div');
    let label = '';
    if (lab) {
      const l = lab.querySelector('label, [class*="label"], span');
      label = (l?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    }
    res.push({
      tag: el.tagName.toLowerCase(),
      type: el.type,
      label,
      value: (el.value ?? '').slice(0, 30),
      placeholder: el.placeholder?.slice(0, 30) || '',
      disabled: el.disabled,
    });
  }
  return { rowCount: rows.length, inputs: res };
});

// ── V1 / V2：底模位置 + 重置该变换 ──
const posBefore = await readFields();
const numBefore = posBefore.inputs.filter((i) => i.type === 'number');
out('=== V1 底模/当前选中对象的数值字段（加载后）===');
numBefore.slice(0, 8).forEach((f, i) => out(`  #${i} [${f.label || f.placeholder}] = ${f.value}`));

// 找「重置该变换」并点击
const resetBtn = page.locator('button:has-text("重置该变换")').first();
const resetVisible = await resetBtn.count();
out('RESET_BTN_COUNT', resetVisible, 'DISABLED', resetVisible ? await resetBtn.isDisabled() : null);

let posAfter = null;
if (resetVisible) {
  await resetBtn.click({ timeout: 5000 }).catch((e) => out('RESET_CLICK_ERR', String(e).slice(0, 120)));
  await page.waitForTimeout(1500);
  const f2 = await readFields();
  posAfter = f2.inputs.filter((i) => i.type === 'number').slice(0, 8);
  out('=== V2 点击「重置该变换」后 ===');
  posAfter.forEach((f, i) => out(`  #${i} [${f.label || f.placeholder}] = ${f.value}`));
  const changed = JSON.stringify(numBefore.slice(0, 8).map((f) => f.value)) !== JSON.stringify(posAfter.map((f) => f.value));
  out('V2_VERDICT', changed ? '数值发生了变化' : '★ 数值零变化 —— 空操作已实锤（但仍提示成功）');
  // 是否弹了成功提示
  const toast = await page.locator('.ant-message').innerText().catch(() => '');
  out('V2_TOAST', JSON.stringify(toast.replace(/\s+/g, ' ').trim().slice(0, 120)));
}

// ── V3：文本输入撤销粒度 ──
out('');
out('=== V3 文本输入撤销粒度 ===');
const ta = page.locator('.sc-col--right textarea').first();
const taCount = await ta.count();
let ORIGINAL = '';
if (taCount) {
  ORIGINAL = await ta.inputValue();
  out('  TA_ORIGINAL', JSON.stringify(ORIGINAL.slice(0, 60)), 'len', ORIGINAL.length);
  const saveBefore = saveCount;
  await ta.click();
  // 逐字符输入 12 个字符（观察每字符是否触发保存/渲染）
  for (const ch of 'ABCDEFGHIJKL') {
    await page.keyboard.type(ch);
    await page.waitForTimeout(120);
  }
  await page.waitForTimeout(1500);
  out('  TA_AFTER_12CHARS', JSON.stringify((await ta.inputValue()).slice(0, 60)));
  out('  SAVE_DURING_TYPING', saveCount - saveBefore, '（12 个字符期间的保存请求数；0 = 防抖生效未落库）');
  // ★ 精确还原：清空后写回原值，并等自动保存落库
  await ta.fill(ORIGINAL);
  await page.waitForTimeout(3000);
  const restored = await ta.inputValue();
  out('  TA_RESTORED', restored === ORIGINAL ? 'OK 已精确还原' : `MISMATCH now=${JSON.stringify(restored.slice(0, 60))}`, '| 保存请求累计', saveCount);
} else {
  out('  未找到 textarea');
}

// ── V4：体检项 ──
out('');
out('=== V4 体检项 ===');
const health = await page.evaluate(() => {
  const right = document.querySelector('.sc-col--right');
  const t = (right?.innerText || '').replace(/\s+/g, ' ');
  // 抓取所有 Tag 文本
  const tags = Array.from(right?.querySelectorAll('.ant-tag') || []).map((x) => x.innerText.replace(/\s+/g, ' ').trim());
  // 是否存在体检清单（按商品聚合的列表）
  const listLike = Array.from(right?.querySelectorAll('ul, ol') || []).map((x) => x.innerText.replace(/\s+/g, ' ').trim().slice(0, 200));
  return { tags, listLike, hasUl: (right?.querySelectorAll('ul,ol') || []).length, rightLen: t.length };
});
out('  TAGS', JSON.stringify(health.tags));
out('  UL_COUNT', health.hasUl, 'LIST', JSON.stringify(health.listLike));

// 点「发布」看体检弹窗内容（不确认）
const pubBtn = page.locator('button:has-text("发布")').first();
if (await pubBtn.count()) {
  await pubBtn.click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const modal = await page.locator('.ant-modal').first().innerText().catch(() => '');
  out('  PUBLISH_MODAL', JSON.stringify(modal.replace(/\s+/g, ' ').trim().slice(0, 700)));
  await page.locator('.ant-modal button:has-text("知道了"), .ant-modal button:has-text("取消")').first().click().catch(() => {});
  await page.waitForTimeout(800);
  // 关掉弹窗后右栏是否有清单
  const afterClose = await page.evaluate(() => {
    const right = document.querySelector('.sc-col--right');
    const uls = Array.from(right?.querySelectorAll('ul,ol') || []).map((x) => x.innerText.replace(/\s+/g, ' ').trim().slice(0, 200));
    return { ulCount: uls.length, uls, text: (right?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 400) };
  });
  out('  AFTER_CLOSE_MODAL', JSON.stringify(afterClose));
}

// ── 实例清单（修正选择器） ──
out('');
out('=== 左栏实例清单（全量 DOM 兜底）===');
const leftDump = await page.evaluate(() => {
  const left = document.querySelector('.sc-col--left');
  const t = (left?.innerText || '').replace(/\n+/g, ' | ').trim();
  const btns = Array.from(left?.querySelectorAll('button') || []).map((b) => b.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean);
  return { text: t.slice(0, 900), buttons: btns.slice(0, 20) };
});
out('  LEFT_TEXT', JSON.stringify(leftDump.text));
out('  LEFT_BUTTONS', JSON.stringify(leftDump.buttons));

out('');
out('=== 关键日志（相机/加载/安全域相关）===');
const keys = logs.filter((l) => /相机|安全|钳|clamp|bounds|重置|commit|撤销|SogsSplat|逆|加载失败|error/i.test(l));
keys.slice(0, 25).forEach((l) => out('  ', l.slice(0, 180)));

await page.screenshot({ path: 'D:/HBuilderProjects/web3D/outputs/editor-interact.png' });
await browser.close();
