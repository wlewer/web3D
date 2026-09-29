/**
 * 一次性诊断（09-29 猫 7→17s 等待归因）：干净浏览器同源下载计时。
 * 对照用户会话的「下载尾段衰减」——若本探针快（<2s），服务端/Vite 无责，
 * 慢在用户浏览器会话（系统代理 bypass / 扩展 / 标签页负载）。
 */
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();
await page.goto('http://localhost:5173/test/spark-lod-demo', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 2; i += 1) {
    const r = await page.evaluate(async () => {
        const t0 = performance.now();
        const resp = await fetch('/models/cat-new.ply');
        const total = Number(resp.headers.get('content-length') || 0);
        const reader = resp.body.getReader();
        let received = 0;
        const marks = [];
        for (;;) {
            const { done, value } = await reader.read();
            if (value) {
                received += value.length;
                const frac = received / total;
                if (!marks.length || frac - marks[marks.length - 1].f >= 0.25) {
                    marks.push({ f: +frac.toFixed(2), t: +((performance.now() - t0) / 1000).toFixed(2) });
                }
            }
            if (done) break;
        }
        return { secs: +((performance.now() - t0) / 1000).toFixed(2), mb: +(received / 1048576).toFixed(1), marks };
    });
    const line = r.marks.map((m) => m.f + '@' + m.t + 's').join(' ');
    console.log('run' + (i + 1) + ': ' + r.secs + 's ' + r.mb + 'MB  25/50/75/100% 时刻: ' + line);
}
await browser.close();
