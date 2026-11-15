#!/usr/bin/node
/**
 * 视频抽帧（参考观感分析用）：把用户提供的参考视频按等间隔抽成 PNG，供逐步目视比对。
 *
 * 用法：
 *   node scripts/extract-video-frames.mjs <视频路径> [帧数]
 * 输出：test-artifacts/vid-f00.png, vid-f01.png, ...
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const VIDEO = process.argv[2];
const N = Number(process.argv[3] || 6);
if (!VIDEO) { console.error('用法: node scripts/extract-video-frames.mjs <视频路径> [帧数]'); process.exit(2); }
const OUT_DIR = resolve('test-artifacts');
mkdirSync(OUT_DIR, { recursive: true });

const browser = await pw.chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 720, height: 900 } });
const url = pathToFileURL(VIDEO).href;
await page.setContent(`<html><body style="margin:0;background:#000">
<video id="v" src="${url}" style="width:720px" muted playsinline></video>
<canvas id="c" width="720" height="900"></canvas></body></html>`);

const meta = await page.evaluate(async () => {
  const v = document.getElementById('v');
  await new Promise((res) => { if (v.readyState >= 1) res(); else v.addEventListener('loadedmetadata', () => res()); });
  return { dur: v.duration, w: v.videoWidth, h: v.videoHeight };
});
console.log(`视频：${meta.dur.toFixed(2)}s · ${meta.w}x${meta.h}`);

for (let i = 0; i < N; i += 1) {
  const t = (meta.dur * (i + 0.5)) / N;
  const dataUrl = await page.evaluate(async (tt) => {
    const v = document.getElementById('v');
    const c = document.getElementById('c');
    await new Promise((res) => { v.addEventListener('seeked', () => res(), { once: true }); v.currentTime = tt; });
    const ctx = c.getContext('2d');
    ctx.drawImage(v, 0, 0, c.width, c.height);
    return c.toDataURL('image/png');
  }, t);
  const buf = Buffer.from(dataUrl.split(',')[1], 'base64');
  const p = resolve(OUT_DIR, `vid-f${String(i).padStart(2, '0')}.png`);
  writeFileSync(p, buf);
  console.log(`  t=${t.toFixed(2)}s → ${p}`);
}
await browser.close();
