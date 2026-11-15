// 快探：模型列表为何未渲染（后端/接口/错误）
import { chromium } from 'playwright';
const BASE = process.env.BASE_URL ?? 'http://localhost:5192';
const b = await chromium.launch({ headless: true });
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
const errs = [];
const reqs = [];
p.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
p.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text().slice(0, 160)); });
p.on('response', (r) => {
  const u = r.url();
  if (!/\.(js|css|png|webp|jpg|jpeg|woff2?|svg|ico|map)(\?|$)/.test(u)) reqs.push(r.status() + ' ' + u.replace(BASE, '').slice(0, 110));
});
await p.goto(BASE + '/test/spark-lod-demo', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(9000);
const info = await p.evaluate(() => {
  const txt = document.body.innerText;
  return {
    hasSofa: /其域/.test(txt),
    hasCat: /小猫/.test(txt),
    lines: txt.split('\n').filter((l) => l.trim()).slice(0, 16),
    oneline: txt.replace(/\s+/g, ' ').slice(0, 300),
    sofaNodes: Array.from(document.querySelectorAll('*'))
      .filter((e) => e.children.length === 0 && /其域/.test(e.textContent || ''))
      .map((e) => JSON.stringify({ tag: e.tagName, text: (e.textContent || '').trim().slice(0, 40), cls: (e.className || '').toString().slice(0, 40) })),
    catNodes: Array.from(document.querySelectorAll('*'))
      .filter((e) => e.children.length === 0 && /小猫/.test(e.textContent || ''))
      .map((e) => JSON.stringify({ tag: e.tagName, text: (e.textContent || '').trim().slice(0, 40) })),
  };
});
console.log('接口/请求：');
reqs.slice(-18).forEach((r) => console.log('  ' + r));
console.log('\n页面文本（前 16 行）：');
info.lines.forEach((l) => console.log('  ' + l));
console.log('\n含"其域":', info.hasSofa, '| 含"小猫":', info.hasCat);
console.log('单行摘要:', info.oneline);
console.log('\n含"其域"的叶子节点：');
info.sofaNodes.slice(0, 10).forEach((l) => console.log('  ' + l));
console.log('含"小猫"的叶子节点：');
info.catNodes.slice(0, 5).forEach((l) => console.log('  ' + l));
console.log('\n错误：', errs.length ? errs.slice(0, 6) : '无');
await b.close();
