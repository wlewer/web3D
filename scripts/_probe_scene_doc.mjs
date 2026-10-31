// 读取后端场景文档：UI 登录 → 读 localStorage token → GET scene → 打印实例坐标
import { chromium } from 'playwright';
const SCENE = process.argv[2] || '7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const URL = `http://localhost:5173/admin/scene-composer?scene=${SCENE}`;
const base = 'http://localhost:8000';
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext();
const page = await ctx.newPage();
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
if (await page.waitForSelector('input[type=password]', { timeout: 8000 }).then((x) => !!x).catch(() => false)) {
  await page.fill('#login_username', 'admin');
  await page.fill('#login_password', 'Admin123456');
  await page.press('#login_password', 'Enter').catch(() => {});
  await page.waitForFunction(() => !document.querySelector('#login_password'), { timeout: 15000 }).catch(() => {});
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 }); // 登录后回到编辑器
}
await page.waitForSelector('canvas', { state: 'attached', timeout: 60000 });
await page.waitForTimeout(6000);
const token = await page.evaluate(() => {
  for (const k of Object.keys(localStorage)) {
    const v = localStorage.getItem(k) || '';
    if (v.includes('.') && v.split('.').length === 3) return v; // JWT
  }
  return null;
});
console.log('TOKEN', token ? 'OK(len=' + token.length + ')' : 'NULL');
if (token) {
  const doc = await page.evaluate(async ({ b, t, sid }) => {
    const res = await fetch(`${b}/api/v1/scenes/${sid}`, { headers: { Authorization: `Bearer ${t}` } });
    return res.json();
  }, { b: base, t: token, sid: SCENE });
  const data = doc?.data || doc;
  console.log('SCENE_NAME', data?.name);
  const insts = data?.instances || data?.doc?.instances || [];
  console.log('INSTANCE_COUNT', insts.length);
  for (const it of insts) {
    const p = it?.transform?.position || it?.position;
    const r = it?.transform?.rotation || it?.rotation;
    console.log(`  ${String(it.instanceId || '').slice(0,8)} name=${it.name || it.assetName || '?'} pos=`, JSON.stringify(p), 'rot=', JSON.stringify(r));
  }
  const room = data?.room || data?.doc?.room;
  if (room) console.log('ROOM_TRANSFORM', JSON.stringify(room.model?.transform || room.transform), 'url=', room.model?.url);
}
await browser.close();
