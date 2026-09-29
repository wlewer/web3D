/**
 * 手机端 m14 冒烟（一次性，2026-09-28）：验证 www/viewer.html 入口确实把 __wbM14 置为 true，
 * 且打包进 www/index.js 的 m14-wb-core 在手机端 WebView 下**默认启用**（桌面 index.html 则是默认关闭）。
 *
 * 用法：
 *   node scripts/serve.mjs 5050 &        # 另开一个终端
 *   node scripts/_smoke-m14.mjs
 *
 * 断言（任一不满足即 exit 1）：
 *   1. `window.__wbM14 === true`
 *   2. 控制台出现 `[wb:core] ✅ 已启用`（说明 core 判定 enabled 为真）
 *   3. `window.__wbCore && window.__wbCore.enabled === true`
 * 反向断言（防止污染桌面）：
 *   4. `?wb=0` 时 `window.__wbM14 === false` ⇒ 桌面/临时排查可一键关闭
 */
// ★ 从 monorepo 根 node_modules 解析（playwright / playwright-core 都 hoist 在根），
//   不要写死 %TEMP% 下的路径（旧 _verify.mjs 就是死路径，跑一次就失效）。
const { chromium } = await import('playwright').catch(() => import('playwright-core'));

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5050';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
    '--no-sandbox', '--disable-dev-shm-usage'],
});

let result = true;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? '  ✅' : '  ❌'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!ok) result = false;          // ★ 用「累积失败」而不是 `a && b` 短路：短路写法一旦某轮 ok
  return true;                      //   为 false 就会把整条链静默压成同一个 false，退出码看不出是哪一轮挂的
};

for (const [label, query, want] of [
  ['默认（手机端应开启）', '', true],
  ['回退（?wb=0 应关闭）', '?wb=0', false],
]) {
  console.log(`\n── ${label} ──`);
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const logs = [];
  page.on('console', (m) => logs.push(m.text()));
  page.on('pageerror', (e) => logs.push(`PAGEERROR ${e.message}`));

  // ★ 不能 .catch(() => {}) 吞掉 goto 失败：静默继续会让后面所有断言都拿到 undefined，
  //   表现为「一堆红字但退出码还是 0」这种最难查的假象（第一次跑就是这样）。
  const resp = await page.goto(`${BASE}/viewer.html${query}`, { waitUntil: 'domcontentloaded', timeout: 25000 })
    .catch((e) => { check('页面可加载', false, e.message.split('\n')[0]); return null; });
  if (!resp) { await ctx.close(); continue; }
  check('页面可加载', resp.status() === 200, `status=${resp.status()}`);
  await sleep(4000);

  const flag = await page.evaluate(() => window.__wbM14).catch(() => null);
  const coreOn = await page.evaluate(() => !!(window.__wbCore && window.__wbCore.enabled === true)).catch(() => false);
  const coreLog = logs.find((t) => t.includes('[wb:core]')) || '(未捕获)';

  check(`window.__wbM14 === ${want}`, flag === want, `实际 ${flag}`);
  check(`__wbCore.enabled === ${want}`, coreOn === want, `实际 ${coreOn}`);
  check(`console: ${want ? '已启用' : '未启用'}`, coreLog.includes(want ? '已启用' : '未启用'), coreLog.trim());
  if (!want) {
    // ★ 判据是「日志说了没做」，不是「没有日志」：禁用时两个模块本来就会各打一条
    //   「⏸ 未启用…」——那是**正确行为**的证据。真正要抓的是它们是否**宣布自己动手了**
    //   （「已激活」「字节重排完成」「shader 显形闸门已注入」）。
    const quiet = logs.filter((t) => t.includes('[wb:order]') || t.includes('[wb:reveal]'));
    const noisy = quiet.filter((t) => /已激活|字节重排完成|闸门已注入/.test(t));
    check('禁用：order 不发布「已激活/重排完成」', !noisy.some((t) => t.includes('[wb:order]')), quiet.filter((t) => t.includes('[wb:order]')).join(' | ') || '(无)');
    check('禁用：reveal 不发布「已激活/闸门已注入」', !noisy.some((t) => t.includes('[wb:reveal]')), quiet.filter((t) => t.includes('[wb:reveal]')).join(' | ') || '(无)');
  }
  await ctx.close();
}

// ── 2b. 手机端 L1~L3 四层分段（m15-wb-skeleton）真的在跑 ──
//   只验 flag 不够：`__wbSkeleton.installed === true` 也可能是一个永不推进的空壳，
//   所以这里真正加载一个模型，等四层时间轴走完（wall.splat 80088 点：L1 1.33s + span 9.45s）。
//   ★ 判据取「终态」而非「中间态」：运行时长受设备拖慢影响大，中途样本不稳定。
console.log(`\n── m15 四层分段（载入 ${process.env.MODEL_URL || '/models/butterfly.ply'}，等时间轴走完）──`);
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  const logs = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); logs.push(m.text()); });

  // ★ 必须取 www/ 下**本服务目录内**的模型：serve.mjs 只服务 capacitor-app/www，
  //   写后端路径（如 /app/_progressive-test/wall.splat）会 404 ⇒ 引擎加载不到任何 splat
  //   ⇒ `this.__wbCount` 恒 0 ⇒ m15 永远不标定，冒烟假红（第一版就是这么挂的）。
  const MODEL = process.env.MODEL_URL || '/models/butterfly.ply';
  // ★ 预热页：同一 browser 里第一个页面必黑（2026-09-28 取证），手机壳同样适用。
  //   这里本轮已经是第二个 context，但 model 的**首个请求**仍可能撞上冷启 ⇒ 先空跑一页。
  const warm = await ctx.newPage();
  await warm.goto(`${BASE}/viewer.html?content=${encodeURIComponent(MODEL)}&webgl=1&noui=1&aa=0`,
    { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => { });
  await sleep(9000);
  await warm.close();

  const resp = await page.goto(
    `${BASE}/viewer.html?content=${encodeURIComponent(MODEL)}&webgl=1&noui=1&aa=0`,
    { waitUntil: 'domcontentloaded', timeout: 25000 })
    .catch((e) => { check('m15：页面可加载', false, e.message.split('\n')[0]); return null; });
  if (resp) {
    check('m15：页面可加载', resp.status() === 200, `status=${resp.status()}`);
    // wall.splat：L1 1.33s + L2 9.45s ⇒ 留到 20s 覆盖慢设备
    await sleep(20000);
    const st = await page.evaluate(() => (window.__wbSkeleton && window.__wbSkeleton.state()) || null).catch(() => null);
    const rv = await page.evaluate(() => (window.__wbReveal && window.__wbReveal.state()) || null).catch(() => null);
    console.log(`  ${st ? `phase=${st.phase} el=${st.el}ms tone=${st.tone} skelK=${st.skelK}/${st.count} revealK=${rv ? rv.revealK : '?'}` : '(无 __wbSkeleton)'}`);
    check('m15：已激活（installed）', !!(st && st.installed), st ? '' : '未注册 window.__wbSkeleton');
    check('m15：时间轴已标定（ready）', !!(st && st.ready) && st.count > 0, st ? `count=${st.count}` : '');
    check('m15：走到 L4 终态（done）', !!(st && st.done), st ? `phase=${st.phase}` : '');
    check('m15：终态显形 = 全量（终态红线）',
      !!(rv && rv.revealK === st.count), `revealK=${rv ? rv.revealK : '?'} count=${st ? st.count : '?'}`);
    check('m15：终态色调补满 1.0', !!(st && st.tone > 0.999), `tone=${st ? st.tone : '?'}`);
    const skelLog = logs.find((t) => t.includes('[wb:skeleton]') && t.includes('时间轴标定')) || '(未捕获)';
    check('m15：日志宣布时间轴标定', skelLog.includes('时间轴标定'), skelLog.trim());
    // ★ 只算**真正的** pageerror / 资源错误：favicon 的 404 在 console 里会伪装成
    //   pageerror 条目，不加过滤会让这条永远假红、掩盖真错误（与验收脚本同口径）。
    const realErrs = errs.filter((t) => !/favicon|Failed to load resource.*\b404\b/i.test(t));
    check('m15：无真实 pageerror', realErrs.length === 0, realErrs.slice(0, 2).join(' | ') || '(仅 favicon 404)');
  }
  await ctx.close();
}

await browser.close();
console.log(`\n═══ 冒烟 ${result ? 'PASS' : 'FAIL'} ═══`);
process.exit(result ? 0 : 1);
