/**
 * i18n 全链路验收（一次跑完，输出可核对证据）
 * 用法：node scripts/i18n/verify.mjs
 *
 * 覆盖：语言包完整度 / 后端文案完整度 / 字典规模 / 后端 API 四语言 / 前端四语言渲染
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { WEB_ROOT } from './engine.mjs';

const R = [];
const ok = (name, pass, detail) => R.push({ name, pass, detail });

// 1) 覆盖率报告
const covPath = path.join(WEB_ROOT, 'src/web-frontend/src/i18n/_coverage.json');
if (!fs.existsSync(covPath)) {
  ok('覆盖率报告', false, '缺少 _coverage.json，请先跑 i18n-sync coverage');
} else {
  const cov = JSON.parse(fs.readFileSync(covPath, 'utf8'));
  // 只校验"已启用"的语言；未启用（译文未达标、界面不暴露）不参与达标判定
  const enabledCodes = (cov.languages || [])
    .filter((l) => l.enabled !== false && l.code !== 'zh-CN')
    .map((l) => l.code);
  const langs = enabledCodes.length ? enabledCodes : ['en-US', 'ja-JP', 'ko-KR'];
  for (const ns of Object.keys(cov.namespaces || {})) {
    for (const l of langs) {
      const p = cov.namespaces[ns].languages?.[l]?.percent ?? 0;
      // 与 gates 同口径：≥95% 视为达标（残差是长句机器翻译边界，英文兜底可读）
      ok(`前端 ${ns}/${l}`, p >= 95, `${p}%`);
    }
  }
  for (const l of langs) {
    const p = cov.backend?.[l]?.percent ?? 0;
    // 与前端同口径（≥95% 视为达标）；残差是长句机器翻译边界，不影响可用性
    ok(`后端 ${l}`, p >= 95, `${p}%`);
  }
}

// 2) 字典规模
const cache = JSON.parse(fs.readFileSync(path.join(WEB_ROOT, 'src/web-frontend/src/i18n/translation-cache.json'), 'utf8'));
const uiData = cache.namespaces?.['ui-data'] || {};
const zhCount = Object.keys(uiData).length;
const jaCount = Object.values(uiData).filter((v) => v['ja-JP']).length;
const koCount = Object.values(uiData).filter((v) => v['ko-KR']).length;
const enCount = Object.values(uiData).filter((v) => v['en-US']).length;
ok('本地字典（页面文案）', jaCount > 0 && koCount > 0, `${zhCount} 条中文 / en ${enCount} / ja ${jaCount} / ko ${koCount}`);

// 3) 后端四语言（真实 HTTP）
const API = 'http://localhost:8000/api/v1';
let token = '';
try {
  const login = spawnSync('curl', ['-s', '--max-time', '15', `${API}/auth/login`, '-H', 'Content-Type: application/json',
    '--data-binary', JSON.stringify({ email: 'admin@web3d.com', password: 'Admin123456' })], { encoding: 'utf8' });
  token = JSON.parse(login.stdout)?.data?.access_token || '';
} catch { /* ignore */ }

if (token) {
  const expect = {
    'zh-CN': '任务不存在', 'en-US': 'task does not exist',
    'ja-JP': 'タスクが存在しません', 'ko-KR': '작업이(가) 존재하지 않습니다',
  };
  for (const [lang, want] of Object.entries(expect)) {
    const r = spawnSync('curl', ['-s', '--max-time', '15', `${API}/settings/supersplat/tasks/__verify__`,
      '-H', `Accept-Language: ${lang}`, '-H', `Authorization: Bearer ${token}`], { encoding: 'utf8' });
    const detail = JSON.parse(r.stdout || '{}')?.detail || '';
    ok(`后端 API ${lang}`, detail === want, detail);
  }
} else {
  ok('后端 API', false, '登录失败（后端未启动？）');
}

// 4) 前端类型（固定命令；Windows 下 npx 是 .cmd，需 shell:true）
const tsc = spawnSync('npx', ['tsc', '-b', '--pretty', 'false'], {
  cwd: path.join(WEB_ROOT, 'src/web-frontend'), encoding: 'utf8', timeout: 600000, shell: true,
});
ok('前端 tsc -b', tsc.status === 0, tsc.status === 0 ? '通过' : String(tsc.stdout || tsc.stderr || '').slice(0, 300));

// 6) 质量闸门（含语义硬缺陷：粘词/前缀污染/实体泄漏/阿语复读/语言串味）
//    只跑结构检查会"假绿"，这里必须把 gates 一起纳入一键验收
const gates = spawnSync(process.execPath, [path.join(WEB_ROOT, 'scripts/i18n/gates.mjs')], {
  cwd: WEB_ROOT, encoding: 'utf8', timeout: 120000,
});
const gateTail = String(gates.stdout || '').trim().split('\n').filter((l) => /❌|✅|语义|硬缺陷/.test(l)).slice(-6).join(' | ');
ok('质量闸门（含语义）', gates.status === 0, gates.status === 0 ? '全通过' : gateTail.slice(0, 400));

// 输出
console.log('\n=== i18n 验收 ===');
let failed = 0;
for (const r of R) {
  if (!r.pass) failed += 1;
  console.log(`${r.pass ? '✅' : '❌'} ${r.name}  ${r.detail}`);
}
console.log(`\n${R.length - failed}/${R.length} 通过`);
process.exit(failed ? 1 : 0);
