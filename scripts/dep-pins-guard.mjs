/**
 * 依赖安全基线守卫：不许把已修的漏洞依赖"降回去"。
 *
 * 背景（2026-11-23 用户批准升级）：
 *   · Pillow 10.1.0 有 2 CRITICAL + 13 HIGH（OSV 去重 53 条），而 `POST /models/{id}/thumbnail`
 *     **无需登录**、把不可信图片字节喂给 `Image.open` ⇒ 升级到 13.0.0 后 OSV 归零。
 *   · python-multipart 0.0.6 解析不可信 multipart 上传（去重 9 条）⇒ 0.0.34 归零。
 * 只要 requirements 里的下限低于安全版本，本守卫就失败（防止未来有人按旧锁回退）。
 *
 * 运行：node scripts/dep-pins-guard.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const checks = [];
const ok = (name, cond, info = '') => {
  checks.push({ name, ok: !!cond });
  console.log(`${cond ? '✅' : '❌'} ${name}${info ? `  (${info})` : ''}`);
};
const cmp = (a, b) => {
  const pa = String(a).split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b).split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
};
const pinOf = (text, name) => {
  const m = text.match(new RegExp(`^${name}\\s*==\\s*([0-9][^\\s;#]*)`, 'im'));
  return m ? m[1] : '';
};

const req = read('backend/requirements.txt');
const pillow = pinOf(req, 'Pillow');
const multipart = pinOf(req, 'python-multipart');

ok('requirements 固定了 Pillow 版本', !!pillow, pillow || '未找到');
ok('Pillow ≥ 13.0.0（10.1.0 有 2 CRITICAL/13 HIGH，免登录海报上传可触发）',
  !!pillow && cmp(pillow, '13.0.0') >= 0, `当前 ${pillow}`);
ok('requirements 固定了 python-multipart 版本', !!multipart, multipart || '未找到');
ok('python-multipart ≥ 0.0.34（0.0.20 仍有 14 条公告）',
  !!multipart && cmp(multipart, '0.0.34') >= 0, `当前 ${multipart}`);

const thumb = read('backend/app/api/v1/models.py');
ok('免登录海报上传仍走 _normalize_thumb_bytes（升级回归面在此）',
  /def _normalize_thumb_bytes/.test(thumb) && /Image\.open/.test(thumb));

const failed = checks.filter((c) => !c.ok);
console.log(`\n==== dep-pins guard：${checks.length - failed.length}/${checks.length} 通过 ====`);
if (failed.length) {
  console.log('❌ 未通过：\n' + failed.map((f) => '  - ' + f.name).join('\n'));
  process.exit(1);
}
console.log('✅ 依赖安全基线未被降级');
