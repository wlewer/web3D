/**
 * 手机端「制作」页 v3 取证（2026-10-11）
 *
 * 【测什么】
 *   本轮改动两件事：① 删掉没必要显示的控件；② 把必须完善的功能接通到理想状态。
 *     1. 死控件已消失：页头「中」语言按钮（从未绑定事件）、面板里重复的后端 <details>
 *     2. 私有事实源已收敛：不再自建 web3d_admin_token / 手写 '/api/v1' 拼接，全部走 AppConfig
 *     3. 新增「后端连接」卡片：地址 + Admin Token + /system/ping 自检 + 页头状态徽标
 *     4. 联网功能前置守卫：未配后端时不放行，直达连接卡片（不再撞网络错误）
 *     5. AI 生成 / 上传云端 全链路仍跑得通（mock 后端）
 *     6. 上传补格式白名单：不支持的后缀被就地拦下，不发请求
 *
 * 【阴性对照（改脚本时必让断言变红）】
 *   · NET_MODULES 守卫删掉 ⇒ 「未配置时仍进入 AI 面板」断言红
 *   · 上传格式白名单删掉 ⇒ 「不支持 .txt 被拦截」断言红
 *   · 自动运行时 AUTO_VERIFY=1 会临时注入反向补丁，验证判据真的有效
 *
 * 用法：node scripts/_verify-mobile-create.mjs [--no-auto]
 */
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { writeFileSync, readFileSync } from 'node:fs';
import { join, extname } from 'node:path';
import { createRequire } from 'node:module';

const PROJECT = 'D:/HBuilderProjects/web3D';
const WWW = join(PROJECT, 'mobile-apps/capacitor-app/www');
const CREATE_HTML = join(WWW, 'create.html');
const PORT = 5058;
const feRequire = createRequire(join(PROJECT, 'src/web-frontend/package.json'));
const { chromium, devices } = feRequire('playwright');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg' };

const server = http.createServer(async (req, res) => {
  const p = decodeURIComponent((req.url || '/').split('?')[0]);
  const f = join(WWW, p === '/' ? 'index.html' : p.replace(/^\//, ''));
  try {
    const i = await stat(f);
    if (i.isDirectory()) { res.writeHead(404); res.end(); return; }
    const b = await readFile(f);
    res.writeHead(200, { 'Content-Type': MIME[extname(f).toLowerCase()] || 'application/octet-stream', 'Content-Length': b.length });
    res.end(b);
  } catch { res.writeHead(404); res.end(); }
});

let pass = 0, fail = 0; const failures = [];
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; failures.push(name + (extra ? ` — ${extra}` : '')); console.log(`  ❌ ${name}${extra ? ' — ' + extra : ''}`); }
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const AUTO_VERIFY = !process.argv.includes('--no-auto');

/** 临时把源码改成"改坏的版本"，验证判据会红；然后必须还原 */
async function withBrokenVariant(label, patch, run) {
  const orig = readFileSync(CREATE_HTML, 'utf8');
  if (patch(orig) === orig) { console.log(`  ⚠️ 补丁未命中，跳过 ${label}`); return; }
  writeFileSync(CREATE_HTML, patch(orig), 'utf8');
  try { await run(); } finally { writeFileSync(CREATE_HTML, orig, 'utf8'); }
}

async function main() {
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  const base = `http://127.0.0.1:${PORT}`;
  const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });

  console.log('\n=== 0. 静态：不必要的控件已消失、事实源已收敛 ===');
  const src = readFileSync(CREATE_HTML, 'utf8');
  ok('★ 页头「中」语言死按钮已移除', !/id="langBtn"/.test(src));
  // 注释里说明"旧键叫什么"是必要的历史留痕，判据要去注释后再数，否则必是一条永远绿的假断言
  const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  const codeOnly = stripComments(src);
  ok('★ 代码里只剩「迁移常量」一处旧键引用',
    (codeOnly.match(/web3d_admin_token/g) || []).length <= 1, String((codeOnly.match(/web3d_admin_token/g) || []).length));
  // 迁移函数里"读一次旧键"是刻意的（存量用户不丢配置）；禁止的是继续往旧键写
  // 迁移函数里对旧键「读一次 + 删一次」是刻意的（存量用户不丢配置）⇒ 声明/读/删 共 3 处；
  // 禁止的是第 4 次出现（通常是有人又往旧键写值 ⇒ 双套事实源复辟）。
  const legacyUses = (codeOnly.match(/LEGACY_TOK_KEY/g) || []).length;
  ok('★ 旧私有键仅用于一次性迁移（声明/读/删 共 3 处，无写入）',
    !/localStorage\.setItem\(\s*LEGACY_TOK_KEY/.test(codeOnly) && legacyUses === 3, String(legacyUses));
  ok('★ 业务 URL 全部走 AppConfig（页面不再手写 /api/v1 拼接）',
    !/["']\/api\/v1/.test(codeOnly), (codeOnly.match(/["']\/api\/v1[^"']*/g) || []).join(' , ').slice(0, 120));
  ok('★ 面板内重复的后端 <details> 已移除', !/backend-settings/.test(src) && !/id="saveBackend"/.test(src));
  ok('AppConfig URL 工厂已启用（apiUrl/convertUrl/mediaUrl/modelUrl）',
    /CFG\.apiUrl\(/.test(src) && /CFG\.convertUrl\(/.test(src) && /CFG\.mediaUrl\(/.test(src) && /CFG\.modelUrl\(/.test(src));
  ok('★ 深链支持 ?panel=（连接 UI 单一真源）', /panel=/.test(src) && /openSubPageById\(deep\[1\]\)/.test(src));

  // ── 全壳一致性：App 所有页面不得再手写 /api/v1、不得引用已删除的 UI 文案 ──
  const shellFiles = ['index.html', 'me.html', 'create.html', 'upload-client.js', 'app-config.js', 'app-config.json'];
  // app-config.js 是 API_PREFIX 的**唯一定义处**，它写 '/api/v1' 是对的；
  // 其余任何页面（含 index/me 的曾经写法）都不许再抄一份 —— 这正是这次要根除的双套事实源。
  for (const f of shellFiles) {
    const raw = readFileSync(join(WWW, f), 'utf-8');
    const s = stripComments(raw);
    const hits = (s.match(/["']\/api\/v1/g) || []).length;
    const allowed = f === 'app-config.js' ? 1 : 0;   // 唯一定义处允许 1 次
    ok(`「${f}」的 /api/v1 出现 ${hits} 次（允许 ${allowed}）`, hits === allowed, String(hits));
    ok(`「${f}」不再指向已删除的「后端连接设置」`, !/后端连接设置/.test(raw), f);
  }
  ok('★ 「我的」页提供后端连接入口但不含第二份配置表单',
    /create\.html\?panel=service/.test(readFileSync(join(WWW, 'me.html'), 'utf-8')) &&
    !/svcBase/.test(readFileSync(join(WWW, 'me.html'), 'utf-8')));

  // ── 资源漂移：www 必须已同步到 Android / 鸿蒙（否则手机上跑的还是旧版，且不会报错）──
  {
    const { execFileSync } = await import('node:child_process');
    let syncOut = '', syncCode = 0;
    try {
      syncOut = execFileSync(process.execPath, [join(PROJECT, 'scripts', 'sync-mobile-assets.mjs'), '--check'],
        { encoding: 'utf-8', cwd: PROJECT });
    } catch (e) { syncOut = String(e.stdout || e.message); syncCode = e.status ?? 1; }
    ok('★ www 与 Android/鸿蒙资源零漂移（改了真的能到手机上）', syncCode === 0, syncOut.trim().split('\n').pop());
  }

  const iphone = devices['iPhone 13'] || { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };
  const ctx = await browser.newContext({ ...iphone });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 160)));
  page.on('dialog', (d) => d.accept().catch(() => {}));

  // 关键：让 app-config.json 返回「未配置」，才能测出前置守卫的行为
  await ctx.route('**/app-config.json', (route) => route.fulfill({ status: 200, contentType: 'application/json',
    body: JSON.stringify({ apiBase: '', webBase: '', useBackend: true, fallbackToLocal: true }) }));

  let genPollCount = 0, uploadHits = 0, apiHits = [];
  page.on('request', (r) => { const u = r.url(); if (/\/api\/v1\//.test(u)) apiHits.push(u); });

  await ctx.route('**/api/v1/system/ping', (route) => route.fulfill({ status: 200, contentType: 'application/json',
    body: JSON.stringify({ ok: true, message: 'pong', version: 'test' }) }));
  await ctx.route('**/api/v1/generation/**', async (route) => {
    const u = route.request().url();
    if (u.includes('/status/')) {
      genPollCount++;
      const done = genPollCount >= 2;
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ status: done ? 'completed' : 'processing',
          message: done ? '生成完成' : '正在生成中', progress: done ? 100 : 50 }) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ uid: 'hunyuan_test123', status: 'processing', message: 'started' }) });
  });
  await ctx.route('**/api/v1/models/upload', (route) => { uploadHits++;
    return route.fulfill({ status: 201, contentType: 'application/json',
      body: JSON.stringify({ id: 'model_test', display_name: '手机上传测试', format: 'glb', status: 'approved' }) }); });

  await page.goto(`${base}/create.html`, { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(600);

  console.log('\n=== 1. 分组与卡片清单 ===');
  const grid = await page.evaluate(() => {
    const g = document.getElementById('createGrid');
    return {
      groups: [...g.querySelectorAll('.create-group')].map((x) => x.querySelector('.cg-title').textContent.trim()),
      cards: [...g.querySelectorAll('.module-card')].map((c) => ({
        id: c.dataset.id, type: c.getAttribute('data-type'),
        title: c.querySelector('.mc-title').textContent.trim(),
        clipped: c.querySelector('.mc-title').scrollWidth > c.querySelector('.mc-title').clientWidth + 1,
      })),
    };
  });
  console.log('  分组:', JSON.stringify(grid.groups));
  console.log('  卡片:', grid.cards.map((c) => `${c.id}(${c.type})`).join(', '));
  ok('分组恰好 3 个', grid.groups.length === 3, JSON.stringify(grid.groups));
  ok('分组名正确（连接与服务 / 创作流水线 / 本地工具）', grid.groups.join('|') === '连接与服务|创作流水线|本地工具', JSON.stringify(grid.groups));
  ok('★ 卡片总数 = 7（6 个能力 + 1 个连接）', grid.cards.length === 7, String(grid.cards.length));
  ok('★ 无「精选展示」重复入口', !grid.cards.some((c) => c.id === 'showcase'));
  ok('★ 新增「后端连接」卡且为内联', grid.cards.some((c) => c.id === 'service' && c.type === 'inline'));
  ok('★ 无卡片标题被截断（Ellipsis）', !grid.cards.some((c) => c.clipped),
    grid.cards.filter((c) => c.clipped).map((c) => c.title).join(','));
  for (const id of ['frame', 'ai-gen', 'convert', 'upload']) {
    ok(`「${id}」为内联面板`, grid.cards.some((c) => c.id === id && c.type === 'inline'));
  }

  console.log('\n=== 2. 未配置后端 ⇒ 前置守卫生效（阴性对照敏感项）===');
  const badge0 = await page.evaluate(() => ({
    txt: document.getElementById('cbTxt').textContent.trim(),
    dot: document.getElementById('cbDot').className,
  }));
  ok('页头徽标初始为「未连接」红点', badge0.txt === '未连接' && /bad/.test(badge0.dot), JSON.stringify(badge0));

  apiHits = [];
  await page.click('.module-card[data-id="ai-gen"]');
  await page.waitForTimeout(400);
  const guard = await page.evaluate(() => ({
    subVisible: !document.getElementById('subPage').classList.contains('hidden'),
    title: (document.getElementById('subTitle') || {}).textContent || '',
    hasEngineGrid: !!document.querySelector('.engine-grid'),
    hasSvcForm: !!document.querySelector('#svcBase'),
    toast: (document.getElementById('toast') || {}).textContent || '',
  }));
  ok('★ 未配后端时不放行进入 AI 面板', !guard.hasEngineGrid, JSON.stringify(guard));
  ok('★ 被引导到「后端连接」面板', guard.subVisible && guard.hasSvcForm, JSON.stringify(guard));
  ok('★ 未发出任何 /api/v1 请求（不会再撞莫名失败）', apiHits.length === 0, apiHits.join(' | ').slice(0, 120));
  ok('提示文案指向根因', /后端地址/.test(guard.toast), guard.toast);

  console.log('\n=== 3. 后端连接卡片：填写 → 保存 → 自检 ===');
  ok('连接面板含后端地址输入', await page.$('#svcBase') !== null);
  ok('连接面板含 Admin Token 输入', await page.$('#svcToken') !== null);
  ok('连接面板含测试连接按钮', await page.$('#svcPing') !== null);
  ok('连接面板含保存按钮', await page.$('#svcSave') !== null);
  await page.fill('#svcBase', base);
  await page.fill('#svcToken', 'tok_test');
  await page.click('#svcSave');
  await page.waitForTimeout(200);
  const stored = await page.evaluate(() => ({
    b: localStorage.getItem('web3d_api_base'), t: localStorage.getItem('web3d_api_token'),
    legacy: localStorage.getItem('web3d_admin_token'),
  }));
  ok('★ 地址写入统一键 web3d_api_base', stored.b === base, String(stored.b));
  ok('★ Token 写入统一键 web3d_api_token（不再是私有键）', stored.t === 'tok_test', String(stored.t));
  ok('旧私有键未被再写入', stored.legacy === null, String(stored.legacy));

  await page.click('#svcPing');
  await page.waitForSelector('#svcStatus.ok', { timeout: 15000 }).catch(() => {});
  const afterPing = await page.evaluate(() => ({
    status: (document.getElementById('svcStatus') || {}).textContent || '',
    cls: (document.getElementById('svcStatus') || {}).className || '',
    badgeTxt: document.getElementById('cbTxt').textContent.trim(),
    badgeDot: document.getElementById('cbDot').className,
  }));
  ok('★ 自检命中 /system/ping 并显示成功', /ok/.test(afterPing.cls) && /往返/.test(afterPing.status), JSON.stringify(afterPing));
  ok('★ 页头徽标随自检变为「已连接」绿点', afterPing.badgeTxt === '已连接' && /ok/.test(afterPing.badgeDot), JSON.stringify(afterPing));

  console.log('\n=== 4. 已配置 ⇒ 各面板正常打开 + 均有连接横幅 ===');
  for (const m of ['service', 'frame', 'convert', 'local', 'ai-gen', 'upload']) {
    const before = errors.length;
    await page.click('#subBack').catch(() => {});
    await page.waitForTimeout(200);
    await page.click(`.module-card[data-id="${m}"]`);
    await page.waitForTimeout(350);
    const st = await page.evaluate(() => ({
      opened: !document.getElementById('subPage').classList.contains('hidden'),
      len: (document.getElementById('subBody').textContent || '').trim().length,
      banner: !!document.querySelector('.conn-banner'),
    }));
    ok(`卡片「${m}」打开面板且有内容`, st.opened && st.len > 30, `opened=${st.opened} len=${st.len}`);
    ok(`卡片「${m}」打开过程无 JS 报错`, errors.length === before, errors.slice(before).join(' | '));
    if (['frame', 'convert', 'ai-gen', 'upload'].includes(m)) {
      ok(`「${m}」含统一连接横幅（可一键回到连接卡片）`, st.banner);
    }
  }
  await page.click('#subBack');
  await page.waitForTimeout(250);
  ok('返回按钮可用（历史 ReferenceError 回归防线）',
    await page.evaluate(() => document.getElementById('subPage').classList.contains('hidden')));

  console.log('\n=== 5. AI 生成全链路（mock 后端）===');
  await page.click('.module-card[data-id="ai-gen"]');
  await page.waitForTimeout(300);
  const engines = await page.$$eval('.engine-opt', (els) => els.map((e) => e.dataset.engine));
  ok('引擎可选且为 5 个', engines.length === 5, JSON.stringify(engines));
  await page.click('.engine-opt[data-engine="sf3d"]');
  await page.waitForTimeout(150);
  ok('引擎可切换', (await page.$eval('.engine-opt.active', (e) => e.dataset.engine)) === 'sf3d');
  await page.click('.engine-opt[data-engine="hunyuan3d"]');
  await page.setInputFiles('#aiFile', { name: 'test.png', mimeType: 'image/png', buffer: PNG });
  await page.waitForSelector('#aiResult .result-card', { timeout: 15000 }).catch(() => {});
  const ai = await page.evaluate(() => {
    const rc = document.querySelector('#aiResult .result-card');
    return { has: !!rc, text: rc ? rc.textContent : '',
      hasView: !!document.querySelector('#aiView'),
      hasToConv: !!document.querySelector('#aiToConv'),
      dl: (document.querySelector('#aiResult a[download]') || {}).href || '',
      status: (document.getElementById('aiStatus') || {}).textContent || '' };
  });
  ok('★ AI 生成跑通到「结果卡片」', ai.has, ai.status);
  ok('结果含任务 ID', /hunyuan_test123/.test(ai.text), ai.text.slice(0, 120));
  ok('提供「预览模型」按钮', ai.hasView);
  ok('提供 GLB 下载链接', /\/api\/v1\/generation\/download\//.test(ai.dl), ai.dl);
  ok('★ 结果提供「转换为 LOD 流式」跨面板下一步', ai.hasToConv);
  await page.click('#aiToConv');
  await page.waitForTimeout(300);
  ok('跨面板跳转落到「格式转换」',
    (await page.evaluate(() => (document.getElementById('subTitle') || {}).textContent || '')).includes('格式转换'));

  console.log('\n=== 6. 上传云端：格式白名单 + 全链路 ===');
  await page.click('#subBack');
  await page.waitForTimeout(250);
  await page.click('.module-card[data-id="upload"]');
  await page.waitForTimeout(300);
  const upForm = await page.evaluate(() => ({
    hasName: !!document.querySelector('#upName'),
    cats: [...document.querySelectorAll('#upCat option')].length,
    accept: (document.querySelector('#upFile') || {}).accept || '',
  }));
  ok('上传面板含模型名称输入', upForm.hasName);
  ok('上传面板含分类选择（8 项）', upForm.cats === 8, String(upForm.cats));
  ok('accept 与白名单同源（9 种后缀）', upForm.accept.split(',').length === 9, upForm.accept);

  // 阴性对照：不支持的后缀必须被就地拦下，不得发出请求
  const hitsBefore = uploadHits;
  await page.setInputFiles('#upFile', { name: 'bad.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
  await page.waitForTimeout(500);
  const blocked = await page.evaluate(() => ({
    status: (document.getElementById('upStatus') || {}).textContent || '',
    toast: (document.getElementById('toast') || {}).textContent || '',
    resultEmpty: !(document.querySelector('#upResult') || {}).textContent,
  }));
  ok('★ 不支持的格式被拦截（不发请求）', uploadHits === hitsBefore, `hits=${uploadHits - hitsBefore}`);
  ok('拦截原因明确告知用户', /不支持/.test(blocked.toast) || /不支持/.test(blocked.status), JSON.stringify(blocked));

  await page.setInputFiles('#upFile', { name: 'm.glb', mimeType: 'model/gltf-binary', buffer: PNG });
  await page.waitForSelector('#upResult .result-card', { timeout: 15000 }).catch(() => {});
  const up = await page.evaluate(() => {
    const rc = document.querySelector('#upResult .result-card');
    return { has: !!rc, text: rc ? rc.textContent : '',
      hasGoto: !!document.querySelector('#upGoto'),
      hasNext: !!document.querySelector('#upResult .next-step'),
      status: (document.getElementById('upStatus') || {}).textContent || '' };
  });
  ok('★ 上传跑通到「结果卡片」', up.has, up.status);
  ok('结果含模型 ID 与格式', /model_test/.test(up.text) && /glb/.test(up.text), up.text.slice(0, 160));
  ok('提供「去画廊查看」按钮', up.hasGoto);
  ok('结果含 LOD 下一步引导', up.hasNext);

  console.log('\n=== 6b. 跨入口：我的页 → 深链到连接面板 / 拍摄前软提示 ===');
  await page.goto(`${base}/me.html`, { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(500);
  const meLine = await page.evaluate(() => ({
    line: (document.getElementById('connStatusLine') || {}).textContent || '',
    href: (document.querySelector('a[href*="panel=service"]') || {}).getAttribute?.('href') || '',
    hasForm: !!document.querySelector('#svcBase'),
  }));
  ok('「我的」页显示后端连接状态', /已配置|未配置/.test(meLine.line), JSON.stringify(meLine));
  ok('「我的」页只有入口、没有第二份配置表单', meLine.href.includes('panel=service') && !meLine.hasForm, JSON.stringify(meLine));
  await page.click('a[href*="panel=service"]');
  await page.waitForTimeout(700);
  const deep = await page.evaluate(() => ({
    opened: !document.getElementById('subPage')?.classList.contains('hidden'),
    hasSvcForm: !!document.querySelector('#svcBase'),
    title: (document.getElementById('subTitle') || {}).textContent || '',
  }));
  ok('★ 深链 ?panel=service 自动打开连接面板', deep.opened && deep.hasSvcForm, JSON.stringify(deep));

  // 拍摄软提示：不该指望 toast —— 它会被跳转冲掉。警告必须常驻在**拍摄页**教学区。
  await page.evaluate(() => localStorage.removeItem('web3d_api_base'));
  await page.goto(`${base}/create.html`, { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(450);
  await page.click('.module-card[data-id="capture-guide"]');
  await page.waitForSelector('#teachHint', { timeout: 15000 });
  await page.waitForTimeout(600);
  const guide = await page.evaluate(() => ({
    hint: (document.getElementById('teachHint') || {}).textContent || '',
    url: location.pathname,
  }));
  ok('★ 未配后端 ⇒ 拍摄页常驻警告（不是一闪而过的 toast）',
    /后端未配置/.test(guide.hint), JSON.stringify(guide));

  // 反向：配好后警告消失（同一处 UI 两种状态，避免"永远红"的假提示）
  await page.goto(`${base}/video-guide.html`, { waitUntil: 'load', timeout: 60000 });
  await page.evaluate((b) => localStorage.setItem('web3d_api_base', b), base);
  await page.goto(`${base}/video-guide.html`, { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(600);
  const guide2 = await page.evaluate(() => (document.getElementById('teachHint') || {}).textContent || '');
  ok('★ 配好后警告消失（同一处 UI 两态都成立，非"永远红"）', !/后端未配置/.test(guide2), guide2);
  await page.goto(`${base}/create.html`, { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(400);

  console.log('\n=== 7. 全程 JS 错误 ===');
  ok('全程无 pageerror', errors.length === 0, errors.join(' | '));

  if (AUTO_VERIFY) {
    // 阴性对照的语义：把改动撤销 ⇒ 主断言所依赖的现象必须消失。
    // 若撤了改动现象还在，说明那条断言是"永远绿"的假判据（红线 #7）。
    console.log('\n=== 8. 阴性对照：把改好的地方改回去，现象必须消失 ===');
    const cfg = async () => {
      await page.goto(`${base}/create.html`, { waitUntil: 'load', timeout: 60000 });
      await page.waitForTimeout(450);
    };

    // ① 移除联网前置守卫 ⇒ 未配后端时 AI 面板应重新被放行
    await withBrokenVariant('移除 NET_MODULES 守卫', (s) => s.replace(
      "var NET_MODULES = ['frame', 'ai-gen', 'convert', 'upload'];", "var NET_MODULES = [];"), async () => {
      await cfg();
      await page.evaluate(() => localStorage.removeItem('web3d_api_base'));
      await cfg();
      await page.click('.module-card[data-id="ai-gen"]');
      await page.waitForTimeout(350);
      const r = await page.evaluate(() => ({
        hasEngineGrid: !!document.querySelector('.engine-grid'),
        hasSvcForm: !!document.querySelector('#svcBase'),
      }));
      ok('★ 阴性对照①：移除守卫后 AI 面板被放行（主断言对此敏感）',
        r.hasEngineGrid === true && r.hasSvcForm === false, JSON.stringify(r));
    });

    // ② 移除上传格式白名单 ⇒ 不支持的后缀应真的发出请求
    await withBrokenVariant('移除上传格式白名单', (s) => s.replace(
      "if (UP_EXTS.indexOf(ext) < 0) {", "if (false) {"), async () => {
      await cfg();
      await page.evaluate((b) => localStorage.setItem('web3d_api_base', b), base);
      await cfg();
      await page.click('.module-card[data-id="upload"]');
      await page.waitForTimeout(300);
      const before2 = uploadHits;
      await page.setInputFiles('#upFile', { name: 'bad.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
      await page.waitForTimeout(800);
      ok('★ 阴性对照②：移除白名单后 .txt 真的发出上传请求（主断言对此敏感）',
        uploadHits > before2, `hits=${uploadHits - before2}`);
    });

    await cfg();   // 回到干净页面（源码已由 withBrokenVariant 的 finally 还原）
    const restored = await page.evaluate(() => document.querySelectorAll('.module-card').length);
    ok('源码已自动还原（7 张卡片仍在）', restored === 7, String(restored));
  }

  await browser.close();
  server.close();
  console.log(`\n${'='.repeat(56)}\n结果：通过 ${pass} / 失败 ${fail}`);
  if (fail) { console.log('失败项：'); failures.forEach((f) => console.log('  - ' + f)); process.exit(1); }
  console.log('全部通过 ✅');
}
main().catch((e) => { console.error('脚本异常:', e); server.close(); process.exit(1); });
