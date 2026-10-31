/**
 * probe-showcase-cam-1017.mjs —— 真机 showcase 路径：艺术展的镜头到底有没有传进 iframe
 * 抓：① iframe 真实 src 里的 ?camera= 是否存在/内容是否正确
 *     ② 打开后相机:state 轨迹是否稳定（验证 showcase→引擎 整条链路）
 */
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const KEYWORD = '诚品生活艺术展';
const OUT = join('d:', 'HBuilderProjects', 'web3D', 'tests', 'out', 'showcase-cam-1017');
mkdirSync(OUT, { recursive: true });
const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs'] });
const page = await b.newPage({ viewport: { width: 1280, height: 800 } });
const logs = [];
page.on('console', (m) => { const t = `[${m.type()}] ${m.text()}`; if (/camera|fit|wb:|engine|restore/i.test(t)) logs.push(t.slice(0, 200)); });
await page.addInitScript(() => { try { localStorage.setItem('wb:mode', '1'); } catch {} });
await page.route('**/api/v1/models/public**', async (route) => {
  try {
    const url = new URL(route.request().url());
    url.searchParams.set('page_size', '100');
    const fp = async (p) => { url.searchParams.set('page', String(p)); const r = await route.fetch({ url: url.toString() }); return (await r.json())?.data || []; };
    let items = await fp(1);
    if (!items.some((m) => String(m.name || '').includes(KEYWORD)) && items.length >= 100) items = items.concat(await fp(2));
    const idx = items.findIndex((m) => String(m.name || '').includes(KEYWORD));
    if (idx > 0) { const [it] = items.splice(idx, 1); items.unshift(it); }
    await route.fulfill({ response: await route.fetch(), json: { data: items } });
  } catch { await route.continue(); }
});
await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded' });

// 读卡片上的相机字段（showcase 列表里模型对象是否带 camera_params / cameraParams）
const cardInfo = await page.evaluate((kw) => {
  const cards = [...document.querySelectorAll('.showcase-card')];
  const c = cards.find((e) => (e.innerText || '').includes(kw));
  if (!c) return { found: false };
  // 试着从 React fiber 拿模型对象
  const fiber = (el) => { let n = el; while (n) { if (n.__reactProps$) return n.__reactProps$; if (n._reactInternalFiber) return n._reactInternalFiber; n = n.parentNode; } return null; };
  const fp = fiber(c);
  const model = fp && (fp.model || fp.item || (fp.children && fp.children.props && fp.children.props.model));
  return { found: true, keys: model ? Object.keys(model).filter(k => /cam|name|stream|url/i.test(k)) : null, cameraParams: model ? model.cameraParams ?? model.camera_params : 'no-model' };
}, KEYWORD).catch(() => ({ found: false }));

// 定位并点击
const locate = () => page.locator('.showcase-card').filter({ has: page.locator(`img[alt*="${KEYWORD}"]`) }).or(page.locator('.showcase-card', { hasText: KEYWORD })).first();
await page.waitForSelector('.showcase-card', { timeout: 25000 }).catch(() => {});
let card = locate();
for (let i = 0; (await card.count()) === 0 && i < 6; i++) { await page.mouse.wheel(0, 2500); await page.waitForTimeout(900); card = locate(); }
if ((await card.count()) === 0) { console.log('卡片未找到'); await b.close(); process.exit(1); }
await card.click();
await page.waitForSelector('.sg-modal-iframe', { timeout: 20000 });
await page.waitForTimeout(1500);
const iframeSrc = await page.getAttribute('.sg-modal-iframe', 'src');
const camParam = (() => { try { return new URLSearchParams(new URL(iframeSrc, 'http://x').search).get('camera'); } catch { return null; } })();
console.log('iframe src 含 camera 参数:', !!camParam);
console.log('camera 参数内容:', camParam ? camParam.slice(0, 160) : '（无）');
console.log('卡片模型 cameraParams 字段:', JSON.stringify(cardInfo).slice(0, 240));

// 相机轨迹（camera:state 经父页桥接）
await page.evaluate(() => { window.__camLog = []; window.addEventListener('message', (ev) => { const d = ev?.data; if (d && d.type === 'camera:state') { const p = d.camPos || (d.payload && d.payload.camPos); if (p) window.__camLog.push(p); } }); });
const fr = page.frames().find((f) => /supersplat-viewer26/.test(f.url()));
if (fr) await fr.evaluate(() => window.parent.postMessage({ type: 'camera:subscribe', enable: true }, '*')).catch(() => {});
const samp = [];
for (let i = 0; i < 60; i++) { await page.waitForTimeout(500); const cl = await page.evaluate(() => window.__camLog || []); if (cl.length) samp.push(cl[cl.length - 1]); }
const uniq = [...new Set(samp.map((p) => JSON.stringify(p.map(v => +v.toFixed(2)))))];
console.log(`相机轨迹采样=${samp.length} 去重机位数=${uniq.length} ${uniq.length > 1 ? '⚠ 机位在变(可能瞬态)' : '✅ 机位稳定'}`);
console.log('首/尾机位:', JSON.stringify(samp[0]?.map(v => +v.toFixed(2))), '→', JSON.stringify(samp[samp.length - 1]?.map(v => +v.toFixed(2))));
writeFileSync(join(OUT, 'console.log'), logs.join('\n'));
writeFileSync(join(OUT, 'result.json'), JSON.stringify({ iframeHasCamera: !!camParam, camParam: camParam?.slice(0, 200), cardInfo, camSamples: samp.length, uniqPositions: uniq.length }, null, 1));
await page.screenshot({ path: join(OUT, 'showcase-open.png'), timeout: 15000 }).catch(() => {});
await b.close();
console.log('DONE →', OUT);
