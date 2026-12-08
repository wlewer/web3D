// 骨骼动态体系 E2E 探针（v2 写实动捕库）
// 退出码 0=全部就绪，1=缺失
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const fail = [];
const ok = [];

const glbPath = path.join(root, 'src/web-frontend/public/skeleton/michelle-full.glb');
const jsonPath = path.join(root, 'src/web-frontend/public/skeleton/motions.json');
if (!fs.existsSync(glbPath)) fail.push(`GLB missing: ${glbPath}`);
if (!fs.existsSync(jsonPath)) fail.push('motions.json missing');
if (!fail.length) {
  const metas = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const byCat = {};
  metas.forEach((m) => { byCat[m.category] = (byCat[m.category] || 0) + 1; });
  const cats = ['locomotion', 'kungfu', 'combat', 'daily', 'taichi', 'radiogym'];
  cats.forEach((c) => { if (!byCat[c]) fail.push(`category missing: ${c}`); else ok.push(`${c}=${byCat[c]}`); });
  const secs = metas.map((m) => m.frames / (m.fps || 30));
  const tooShort = secs.filter((v) => v < 1).length;
  const tooLong = secs.filter((v) => v > 30.5).length;
  if (tooShort) fail.push(`clips <1s: ${tooShort}`); else ok.push('all>=1s');
  if (tooLong) fail.push(`clips >30.5s: ${tooLong}`); else ok.push('all<=30s');
  const long = secs.filter((v) => v >= 10).length;
  if (long < 3) fail.push(`>=10s clips only ${long} (<3)`); else ok.push(`longClips=${long}`);
  const buf = fs.readFileSync(glbPath);
  const j = JSON.parse(buf.slice(20, 20 + buf.readUInt32LE(12)));
  const names = new Set(j.animations.map((a) => a.name));
  const miss = metas.filter((m) => !names.has(m.id));
  if (miss.length) fail.push(`manifest ids not in GLB: ${miss.length}`); else ok.push(`anims=${names.size} all-in-GLB`);
  const skin = j.skins && j.skins[0].joints.length;
  if (!skin) fail.push('no skinned joints'); else ok.push(`joints=${skin}`);
  if (!j.textures?.length) fail.push('no textures (not realistic skin!)'); else ok.push(`textures=${j.textures.length}`);
}

const reg = fs.readFileSync(path.join(root, 'src/web-frontend/src/admin/core/menu/registry.ts'), 'utf8');
if (!reg.includes('/admin/media/skeleton-motion')) fail.push('route not registered'); else ok.push('route registered');

try {
  const dbPath = [path.join(root, 'web3d.db'), path.join(root, 'backend/web3d.db')].find((p) => fs.existsSync(p));
  if (!dbPath) fail.push('web3d.db not found');
  else {
    const db = fs.readFileSync(dbPath);
    if (!db.includes(Buffer.from('/admin/media/skeleton-motion'))) fail.push('nav_menus row missing'); else ok.push('nav_menus seeded');
  }
} catch (e) { fail.push(`db check error: ${e.message}`); }

console.log(JSON.stringify({ ok, fail }, null, 1));
if (fail.length) { console.log('PROBE FAIL'); process.exit(1); }
console.log('PROBE PASS');
