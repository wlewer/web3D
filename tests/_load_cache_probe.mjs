/**
 * 底模加载：到底多久、卡在哪一步、编辑器的画面多快「看得见摸得着」（2026-10-29，真实 Chrome）
 *
 * 用户问题（看图说话）：编辑器里「步骤 2/4 · 加载模型数据… 90%」这张卡挂很久，
 *   底模真需要这么久吗？为什么分 4 步？编辑器后台要的是「尽快能编辑」。
 *
 * 拆成三笔可对的账：
 *   ① 网络：模型相关资源的 resource timing（transferSize=0 且 decoded>0 ⇒ 命中缓存）
 *   ② 编排：应用自己的阶段日志（目录拉取 / 骨架先行 / 早取景 / 写实填充 / 真高斯渐现）
 *   ③ 遮挡：居中四步卡与海报 <img> 各在屏幕上挂了多久（= 用户看得见真画面之前被挡的时长）
 * 冷/热各一遍（同一上下文二次导航）⇒ 回答「二次进入是否更快、快在哪」。
 *
 * 用法：PROBE_HEADED=1 node tests/_load_cache_probe.mjs
 */
import fs from 'node:fs';
import { openProbePage } from './_browser_channel.mjs';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/out/load-cache';
fs.mkdirSync(OUT, { recursive: true });

const { kind, page, logs, close } = await openProbePage({});
console.log('CHANNEL =', kind);

// 全部页面内自采：addInitScript 每次导航重跑 ⇒ 天然按「一次加载」分桶
await page.addInitScript(() => {
  const W = window;
  W.__card = { rows: [], goneAt: null, posterOn: null, posterOff: null, usableAt: null, navAt: performance.now() };
  W.__marks = [];
  const mark = (t) => W.__marks.push({ at: +(performance.now() - W.__card.navAt).toFixed(0), t });
  const oc = console.log.bind(console);
  console.log = (...a) => {
    const s = typeof a[0] === 'string' ? a[0] : '';
    if (/骨架先行|早取景完成|写实填充完成|真高斯渐现完成|目录文件拉取完成|渐进骨架管线|控制器已启用/.test(s)) {
      mark(s.slice(0, 58));
    }
    return oc(...a);
  };
  const readCard = () => {
    const txt = document.body ? document.body.innerText : '';
    const m = txt.match(/步骤 (\d)\/4[^\n]*\n[^\n]*?(\d+)\s*%/);
    if (m) return `步骤 ${m[1]}/4 · ${m[2]}%`;
    // 编辑器档改版后没有居中卡：改读顶部阶段胶囊（阶段文案一致，无百分比）
    const pill = txt.match(/(初始化场景|加载模型数据|处理模型数据|渲染3D视图)/);
    return pill ? `细进度 · ${pill[1]}` : null;
  };
  const tick = () => {
    const c = W.__card;
    const at = +(performance.now() - c.navAt).toFixed(0);
    // ★ 「可操作时刻」：控制器真正交还用户的瞬间（编辑器改造前它等于全量加载完成）。
    //   只看 enabled 还不够，下方 run() 另在全固定 +5s 打一次真滚轮做交叉验证。
    if (c.usableAt == null && W.__editorControls && W.__editorControls.enabled === true) c.usableAt = at;
    const txt = readCard();
    const poster = !!document.querySelector('.base-3d-viewer img');
    if (poster && c.posterOn == null) c.posterOn = at;
    if (!poster && c.posterOn != null && c.posterOff == null) c.posterOff = at;
    if (txt) {
      const last = c.rows[c.rows.length - 1];
      if (!last || last.txt !== txt) c.rows.push({ at, txt });
      c.goneAt = null;
    } else if (c.rows.length && c.goneAt == null) {
      c.goneAt = at;
    }
    setTimeout(tick, 100);
  };
  setTimeout(tick, 100);
});

const BIG = /\.(webp|ply|splat|spz|json)(\?|$)/i;

const readout = () => page.evaluate((re) => {
  const res = performance.getEntriesByType('resource')
    .filter((r) => re.test(r.name) && (r.transferSize > 200000 || r.encodedBodySize > 200000))
    .map((r) => ({
      url: r.name.split('/').pop().slice(0, 30),
      totalMs: Math.round(r.duration),
      wireKB: Math.round(r.transferSize / 1024),
      decodedKB: Math.round(r.encodedBodySize / 1024),
      cached: r.transferSize === 0 && r.encodedBodySize > 0,
    }));
  const c = window.__card;
  return { card: c.rows, cardGoneAt: c.goneAt, posterOn: c.posterOn, posterOff: c.posterOff, usableAt: c.usableAt, marks: window.__marks, resources: res };
}, BIG);

/**
 * ★ 体验判据（不是「加载完」而是「能动手」）：在**控制器交还用户之后**（早取景落位 +900ms，
 *   避开那条 700ms 取景动画）打一次真滚轮，看相机到 target 的距离是否真的变。
 *   为什么不能像上一版那样固定 +5s 打：那一枪落在了自动取景动画里，距离 4m→462m 是动画
 *   不是用户 —— 分不清「输入生效」和「相机自己在动」的读数一律作废。
 *   同时回读 enabled 实态：与 usableAt（enabled 翻转时刻）互为交叉验证。
 */
const operabilityAfterUsable = async (settleMs) => {
  await page.waitForFunction(() => !!window.__card && window.__card.usableAt != null,
    null, { timeout: 90000 }).catch(() => {});
  const atUsable = await page.evaluate(() => (window.__card ? window.__card.usableAt : null));
  await page.waitForTimeout(settleMs);
  const at = await page.evaluate(() => (window.__card ? Math.round(performance.now() - window.__card.navAt) : null));
  const box = await page.locator('canvas').first().boundingBox({ timeout: 20000 }).catch(() => null);
  if (!box) {
    const where = await page.evaluate(() => `${location.pathname} | ${(document.body?.innerText || '').slice(0, 90).replace(/\s+/g, ' ')}`);
    return { atUsable, atMs: at, error: `canvas 未挂载 ⇒ 本轮读数作废 @ ${where}` };
  }
  const dist = () => page.evaluate(() => {
    const c = window.__editorCam; const o = window.__editorControls;
    if (!c || !o) return null;
    return { d: +c.position.distanceTo(o.target).toFixed(3), enabled: o.enabled === true };
  });
  const before = await dist();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -260);
  await page.waitForTimeout(600);
  const after = await dist();
  const delta = before && after ? +(before.d - after.d).toFixed(3) : null;
  return { atUsable, atMs: at, settleMs, enabledAtWheel: before?.enabled ?? null,
    before: before?.d ?? null, after: after?.d ?? null, delta,
    moved: delta != null && Math.abs(delta) > 0.01 };
};

const run = async (pass) => {
  let navAt = Date.now();
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(1500);
  if (page.url().includes('/admin/login')) {
    await page.getByRole('button', { name: /快速登录/ }).first().click({ timeout: 15000 }).catch(() => {});
    for (let i = 0; i < 40; i += 1) {
      await page.waitForTimeout(500);
      if (!page.url().includes('/admin/login')) break;
    }
    await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
    navAt = Date.now();
  }
  // 等到「真高斯渐现完成」这条阶段标记出现（= 全量泼溅接管），上限 120s
  // 同时并行做页面时钟 +5.0s 的可操作性实测（两件事互不等待，否则会互相污染时序读数）
  // ★ .catch 必须在这里就挂上：挂晚了 Node 会把这条在途拒绝判成 unhandled 直接崩进程。
  const oper5s = operabilityAfterUsable(900).catch((e) => ({ error: String(e).slice(0, 90) }));
  await page.waitForFunction(
    () => (window.__marks || []).some((m) => m.t.includes('真高斯渐现完成')),
    null, { timeout: 120000, polling: 500 },
  ).catch((e) => console.log('WAIT-TIMEOUT', pass, String(e.message).split('\n')[0]));
  const operable = await oper5s;
  const r = await readout();
  console.log(`\n===== ${pass} =====  导航→全量就绪 ${Date.now() - navAt}ms`);
  console.log('CARD  加载指示轨迹（居中卡=遮挡；细进度=不遮挡）：');
  for (const row of r.card) console.log(`   +${String(row.at).padStart(6)}ms  ${row.txt}`);
  console.log('COVER 海报垫图在场：', r.posterOn, '→', r.posterOff ?? '(未退场)', 'ms');
  console.log('USABLE 控制器交还用户：', r.usableAt, 'ms   |  落位+900ms 真滚轮缩放：', JSON.stringify(operable));
  console.log('MARK  应用阶段日志：');
  for (const m of r.marks) console.log(`   +${String(m.at).padStart(6)}ms  ${m.t}`);
  console.log('NET   模型资源：');
  for (const x of r.resources) console.log('   ', JSON.stringify(x));
  return { pass, ...r, operable };
};

let cold;
let warm;
try {
  cold = await run('COLD（新 profile，缓存空）');
  await page.screenshot({ path: `${OUT}/cold-final.png` }).catch(() => {});
  warm = await run('WARM（同上下文二次进入）');
  await page.screenshot({ path: `${OUT}/warm-final.png` }).catch(() => {});
  console.log('\n对比 全量就绪：COLD', cold.marks[cold.marks.length - 1]?.at, 'ms → WARM', warm.marks[warm.marks.length - 1]?.at, 'ms');
  console.log('对比 可操作时刻：COLD', cold.usableAt, 'ms → WARM', warm.usableAt, 'ms   (落位后真滚轮：COLD', cold.operable?.moved, '/ WARM', warm.operable?.moved, ')');
  fs.writeFileSync(`${OUT}/report.json`, JSON.stringify({ cold, warm }, null, 2));
  fs.writeFileSync(`${OUT}/console.log`, logs.join('\n'));
  console.log('WROTE', `${OUT}/report.json`);
} finally {
  await close();
}
