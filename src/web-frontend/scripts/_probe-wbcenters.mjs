/**
 * 临时探针（P3 前置）：确认引擎栈能不能拿到**逐点位置**，供 radial/noise/heart 策略用。
 * 目标路径（推自 vendor-engine.js）：
 *   getApplication() → app.root.findComponents('gsplat') → comp.gsplat|comp → .resource → .centers
 *   （:34649 `this._centers = gsplatData.getCenters()`，:68808 prepareCenters 默认 true）
 * 同时抓：resource.numSplats、format.resourceStreams 名、aabb，顺带看 centers 是不是 logit 空间。
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require('C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';
const MODEL = process.env.MODEL || '/static-models/butterfly.spz';
const URL_ = `${BASE}/app/supersplat-viewer26/index.html?wb=1&wfbo=0&content=${encodeURIComponent(MODEL)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await pw.chromium.launch({
    channel: 'chrome',
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
    const warm = await browser.newPage({ viewport: { width: 640, height: 480 } });
    await warm.goto(URL_, { waitUntil: 'domcontentloaded' }).catch(() => {});
    await sleep(8000);
    await warm.close();

    const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
    page.on('console', (m) => { const t = m.text(); if (/wb:|error|Error/i.test(t)) console.log(`[${m.type()}] ${t.slice(0, 240)}`); });
    page.on('pageerror', (e) => console.log(`[pageerror] ${String(e).slice(0, 240)}`));

    console.log(`goto ${URL_}`);
    await page.goto(URL_, { waitUntil: 'domcontentloaded' });
    await sleep(12000);

    const info = await page.evaluate(() => {
        const out = { hasGetApplication: typeof getApplication === 'function' };
        try {
            const gaf = (typeof getApplication === 'function') ? getApplication
                : (typeof window.getApplication === 'function' ? window.getApplication : null);
            if (!gaf) { out.err = 'no getApplication'; return out; }
            const app = gaf();
            out.appOk = !!(app && app.root);
            if (!app || !app.root) return out;
            const comps = app.root.findComponents('gsplat') || [];
            out.componentCount = comps.length;
            const comp = comps[0];
            if (!comp) { out.err = 'no gsplat component'; return out; }
            const c = comp.gsplat || comp;
            out.compKeys = Object.keys(c).slice(0, 60);
            const res = c.resource || c.gsplatData || null;
            out.resourceKeys = res ? Object.keys(res).slice(0, 60) : null;
            const centers = res && res.centers;
            out.centers = null;
            if (centers && centers.length) {
                const n = centers.length / 3;
                out.centers = {
                    ctor: centers.constructor.name, len: centers.length,
                    numSplats: res.numSplats, expect: n,
                    sample: Array.from(centers.slice(0, 9)).map((v) => +v.toFixed(4)),
                    min: [0, 1, 2].map((k) => +Math.min(centers[0], centers.length, 1e9).toFixed(2)),
                    first6: Array.from(centers.slice(0, 6)).map((v) => +v.toFixed(4)),
                    last6: Array.from(centers.slice(-6)).map((v) => +v.toFixed(4))
                };
                out.aabb = res.aabb ? {
                    c: [res.aabb.center.x, res.aabb.center.y, res.aabb.center.z].map((v) => +v.toFixed(3)),
                    h: [res.aabb.halfExtents.x, res.aabb.halfExtents.y, res.aabb.halfExtents.z].map((v) => +v.toFixed(3))
                } : null;
                out.streams = (res.format && res.format.resourceStreams) ? res.format.resourceStreams.map((s) => s.name + ':' + s.format) : null;
            }
        } catch (e) {
            out.err = String(e && e.stack || e).slice(0, 400);
        }
        return out;
    }).catch((e) => ({ err: String(e) }));
    console.log('INFO ' + JSON.stringify(info, null, 2));
} finally {
    await browser.close().catch(() => {});
}
