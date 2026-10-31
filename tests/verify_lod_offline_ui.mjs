// verify_lod_offline_ui.mjs — LOD 离线包【UI 真实交互闭环】验证（规则210：合并单跑）
// 与 verify_lod_offline.mjs 的区别：本脚本不调内部 API，走用户真实操作流——
//   点「导入 LOD 包」→ 文件选择框 setInputFiles → 等"导入完成" → 清单出现 → 点「打开」
//   → viewer octree 渲染断言 + 截图 → 回列表「删」→ 条目消失。
// 并覆盖两种打包格式：store（推荐）与 deflate（普通压缩软件默认）。
// 前置：python scripts/pack_lod_zip.py tests/out/mobile-probe-assets/lodtest tests/out/lodtest.zip
//       python -c "import zipfile,os;src='tests/out/mobile-probe-assets/lodtest';
//                  z=zipfile.ZipFile('tests/out/lodtest-deflate.zip','w',zipfile.ZIP_DEFLATED);
//                  [z.write(os.path.join(r,f),os.path.relpath(os.path.join(r,f),src).replace(chr(92),'/'))
//                   for r,ds,fs in os.walk(src) for f in fs if os.path.basename(f)!='status.json' and os.path.basename(f)!='input.ply'];z.close()"
// 运行：node tests/verify_lod_offline_ui.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = path.resolve('mobile-apps/capacitor-app/www');
const PORT = 8097;
const ZIP_STORE = path.resolve('tests/out/lodtest.zip');
const ZIP_DEFL = path.resolve('tests/out/lodtest-deflate.zip');
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.webp': 'image/webp', '.png': 'image/png'
};

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  if (/\/models\/|lodtest/.test(p)) { res.writeHead(503); res.end('OFFLINE'); return; } // 模拟断网
  const fp = path.join(ROOT, p);
  fs.readFile(fp, (err, data) => {
    if (err) { res.writeHead(404); res.end('404'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
    res.end(data);
  });
});
await new Promise(r => server.listen(PORT, r));

const browser = await chromium.launch({
  headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
    '--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--enable-features=Vulkan']
});
const page = await browser.newPage();
const results = [];
const ok = (name, cond, detail) => { results.push({ name, pass: !!cond, detail: String(detail || '').slice(0, 160) }); };
// 崩溃/超时时也能打印已收集结果（hook 最早注册）
process.on('exit', () => {
  try {
    console.log('\n══════ UI 闭环验证结果（含中断） ══════');
    for (const r of results) console.log((r.pass ? '✅' : '❌') + ' ' + r.name + (r.detail ? '  → ' + r.detail : ''));
    console.log('\n══════ 全量关键日志（末 25 行） ══════');
    console.log(logs.slice(-25).join('\n'));
  } catch (e) {}
});

async function openPanel() {
  // FAB 是 toggle：面板已开时再点会关闭（实测踩坑导致后续 setInputFiles 被跳过）
  const vis = await page.isVisible('#wbLodPanel').catch(() => false);
  if (!vis) {
    await page.click('#wbLodFab');
    await page.waitForSelector('#wbLodPanel', { state: 'visible', timeout: 5000 });
  }
}
async function importViaUI(zipPath) {
  await openPanel();
  await page.setInputFiles('#wbLodFile', zipPath); // 真实文件选择流
  await page.waitForFunction(() => {
    const el = document.getElementById('wbLodStatus');
    return el && /导入完成|❌/.test(el.textContent || '');
  }, { timeout: 30000 });
  return await page.evaluate(() => document.getElementById('wbLodStatus').textContent);
}
async function openFirstItemAndAssert(tag) {
  await page.waitForSelector('#wbLodList .item', { timeout: 5000 });
  await page.click('#wbLodList .item .op'); // 点「打开」
  await page.waitForURL(/viewer\.html\?content=%2Fconverted%2F/, { timeout: 8000 }); // content 是 encodeURIComponent 后的
  await page.waitForTimeout(15000);
  const diag = await page.evaluate(() => {
    const r = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
    const prog = window.__wbProgressive && window.__wbProgressive.state ? window.__wbProgressive.state() : null;
    return { fx: r ? { renderers: r.renderers, count: r.count, coarseReady: r.coarseReady, phase: r.phase, progress: r.progress } : null, live: window.__wbLiveSplats || 0, prog };
  }).catch(e => ({ err: e.message }));
  ok(tag + ': octree 渲染器就绪', diag.fx && diag.fx.renderers >= 1, JSON.stringify(diag.fx));
  ok(tag + ': 点数>0（zip 切片喂给引擎）', diag.fx && diag.fx.count > 0, 'count=' + (diag.fx && diag.fx.count) + ' live=' + diag.live);
  // 截图（隐藏🐞面板）
  try {
    await page.evaluate(() => {
      document.querySelectorAll('div').forEach(d => {
        const t = (d.textContent || '') + (d.id || '');
        if (/真机调试日志|debug-panel/i.test(t) && d.offsetWidth > 200) {
          const cs = getComputedStyle(d);
          if (cs.position === 'fixed' || cs.position === 'absolute') d.style.display = 'none';
        }
      });
    }).catch(() => {});
    const client = await page.context().newCDPSession(page);
    const shot = await client.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync('tests/out/verify_lod_offline_ui_' + tag + '.png', Buffer.from(shot.data, 'base64'));
  } catch (e) { /* 截图失败不影响断言 */ }
  // 回首页做删除验证（版本 reload 窗口已过，无需长等）
  await page.goto(`http://localhost:${PORT}/index.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(600);
  // 清单读取必须回 index 页（__wbLodImport 只在该页存在）
  const listState = await page.evaluate(() => window.__wbLodImport && window.__wbLodImport.list()).catch(e => 'err:' + e.message);
  ok(tag + ': 清单含该记录', Array.isArray(listState) && listState.length >= 1, String(JSON.stringify(listState)).slice(0, 120));
}

// ── 主流程 ──
await page.goto(`http://localhost:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
// ★ index.html 的版本化 reload 是【异步延迟触发】（实测 >3s），窗口内启动导入会被
//   reload 吃掉（导入异步链中断、记录丢失——实测踩坑）。主动 reload 一次预热：
//   reload 时版本标记已写好 ⇒ 之后不再刷新。真机用户同理：首次打开 APP 后稍等
//   数秒再导入；根治需把版本 reload 改为无感替换（产品侧待办，不阻塞本功能）。
await page.waitForTimeout(800);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1500);

// 1. UI 元素在
ok('UI: 「导入 LOD 包」入口存在', await page.$('#wbLodFab') !== null);
await openPanel();
ok('UI: 面板可开', await page.isVisible('#wbLodPanel'));

// 2. store 包导入（真实文件选择）
const stStore = await importViaUI(ZIP_STORE).catch(e => 'EXC:' + e.message);
ok('UI: store 包导入完成', /导入完成/.test(stStore), stStore);
ok('UI: 清单出现条目', await page.$('#wbLodList .item') !== null);
const listStore = await page.evaluate(() => window.__wbLodImport.list());
ok('UI: 清单记录 count=26 文件', listStore[0] && listStore[0].count === 26, JSON.stringify(listStore[0] || {}));

// 3. store 包打开 → 渲染断言 + 截图
await dumpDiag('store导入后');
await openFirstItemAndAssert('store').catch(async e => { ok('store: 打开流程异常', false, e.message); await dumpDiag('store打开时'); });

// 4. deflate 包（普通压缩软件默认格式）导入 + 打开
const stDefl = await importViaUI(ZIP_DEFL).catch(e => 'EXC:' + e.message);
ok('UI: deflate 包导入完成', /导入完成/.test(stDefl), stDefl);
await openFirstItemAndAssert('deflate').catch(async e => { ok('deflate: 打开流程异常', false, e.message); await dumpDiag('deflate打开时'); });

// 5. 删除（清掉两条，验证 IDB delete + 清单更新）
for (let i = 0; i < 2; i++) {
  const items = await page.$$('#wbLodList .item');
  if (!items.length) break;
  await items[0].$eval('.del', b => b.click());
  await page.waitForTimeout(500);
}
const listAfter = await page.evaluate(() => window.__wbLodImport.list());
ok('UI: 删除后清单清空', listAfter.length === 0, '剩余=' + listAfter.length);

// ── 汇总 ──
async function dumpDiag(tag) {
  const d = await page.evaluate(() => ({
    status: (document.getElementById('wbLodStatus') || {}).textContent || '',
    listHtml: ((document.getElementById('wbLodList') || {}).innerHTML || '').slice(0, 200),
    ls: localStorage.getItem('wb:lodzip:list'),
    lsOk: (() => { try { localStorage.setItem('__t', '1'); return true; } catch (e) { return false; } })()
  })).catch(e => 'diag-err:' + e.message);
  console.log('[诊断:' + tag + ']', JSON.stringify(d).slice(0, 400));
}
console.log('\n══════ UI 闭环验证结果 ══════');
let pass = 0;
for (const r of results) {
  console.log((r.pass ? '✅' : '❌') + ' ' + r.name + (r.detail ? '  → ' + r.detail : ''));
  if (r.pass) pass++;
}
console.log(`══════ ${pass}/${results.length} 通过 ══════`);
console.log('截图: tests/out/verify_lod_offline_ui_store.png / verify_lod_offline_ui_deflate.png');

await browser.close();
server.close();
process.exit(pass === results.length ? 0 : 1);
