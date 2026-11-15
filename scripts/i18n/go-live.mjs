#!/usr/bin/env node
/**
 * 一键上线（翻译通道恢复后执行）
 *
 * 做四件事，全部带闸门，任何一步不达标就停：
 *   1) 探测可用翻译通道（腾讯 TMT → 项目 LLM → 本地）；
 *   2) 对目标语言跑 sync（译完写本地语言包 + 译文库）；
 *   3) gates 体检（结构/空值/同形/英文兜底/RTL/页面字典）；
 *   4) 逐个 enable-language（只启用真正达标的语言）。
 *
 * 用法：
 *   node scripts/i18n/go-live.mjs                       # 默认 fr/ru/es/ar/de/pt
 *   node scripts/i18n/go-live.mjs --langs=fr-FR         # 指定语言
 *   node scripts/i18n/go-live.mjs --dry                 # 只探测通道，不跑翻译
 */
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { WEB_ROOT } from './engine.mjs';
import { createTencentProvider } from './providers/tencent.mjs';
import { createLlmProvider } from './providers/llm.mjs';
import { createLocalMtProvider } from './providers/local-mt.mjs';

const [, , ...rest] = process.argv;
const argv = Object.fromEntries(rest.map((a) => {
  const [k, v = 'true'] = a.replace(/^--/, '').split('=');
  return [k, v];
}));
const LANGS = String(argv.langs || 'fr-FR,ru-RU,es-ES,ar-SA,de-DE,pt-BR').split(',').map((s) => s.trim()).filter(Boolean);
const DRY = argv.dry === 'true';

const run = (script, args = []) => {
  const r = spawnSync(process.execPath, [path.join(WEB_ROOT, 'scripts/i18n', script), ...args], {
    cwd: WEB_ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: 'inherit',
  });
  return r.status ?? 1;
};

// 1) 探测通道
console.log('\n[1/4] 探测翻译通道…');
const tencent = createTencentProvider();
const llm = createLlmProvider();
const localMt = createLocalMtProvider();
let provider = null;
let label = '';
if (tencent.configured) {
  try {
    await tencent.translate([{ id: 'probe', masked: '模型' }], LANGS[0]);
    provider = 'tencent'; label = '腾讯云 TMT';
  } catch (e) {
    console.log(`  · 腾讯云 TMT 已配置但不可用：${e.message.slice(0, 100)}`);
  }
}
if (!provider && localMt.configured) {
  try {
    const out = await localMt.translate([{ id: 'probe', masked: '模型' }], LANGS[0]);
    if (out && out.probe) { provider = 'local-mt'; label = '本地离线模型 M2M100'; }
  } catch (e) {
    console.log(`  · 本地模型不可用：${e.message.slice(0, 100)}`);
  }
}
if (!provider && llm.configured) {
  try {
    const out = await llm.translate([{ id: 'probe', masked: '模型' }], LANGS[0]);
    if (out && out.probe) { provider = 'llm'; label = '项目 LLM 网关'; }
  } catch (e) {
    console.log(`  · LLM 网关不可用：${e.message.slice(0, 100)}`);
  }
}

if (!provider) {
  console.log('\n❌ 当前没有可用的翻译通道，无法上线。');
  console.log('   任选一种开通后再跑本脚本：');
  console.log('   ① 腾讯云 TMT：https://console.cloud.tencent.com/tmt 立即开通；');
  console.log('      再到 CAM（https://console.cloud.tencent.com/cam/user）给子账号关联 QcloudTMTFullAccess；');
  console.log('      每月 500 万字符免费，本项目全量约 21.7 万字符（占 4.3%）。');
  console.log('   ② 或把可用的 TENCENT_SECRET_ID/KEY 写进 backend/.env；');
  console.log('   ③ 或充值项目 LLM 额度（deepseek-v4.1-flash）。');
  console.log('\n   架构已就绪：语言包骨架、RTL、闸门、切换器都已就位，通道一通即可上线。');
  process.exit(1);
}
console.log(`  ✅ 使用通道：${label}`);
if (DRY) { console.log('\n（dry-run）通道可用，未执行翻译。'); process.exit(0); }

// 2) 翻译（写本地语言包 + 译文库）
console.log(`\n[2/4] 翻译语言包：${LANGS.join(', ')}`);
const s1 = run('i18n-sync.mjs', ['sync', `--langs=${LANGS.join(',')}`, `--provider=${provider}`]);
if (s1 !== 0) { console.error('❌ 语言包同步失败'); process.exit(s1); }

// 2b) 页面文案字典（tf 用的 ui-data）
console.log('\n[2b] 翻译页面文案字典…');
for (const lang of LANGS) {
  const s = run('dict-extend.mjs', [`--provider=${provider}`, `--langs=${lang}`]);
  if (s !== 0) console.warn(`  ⚠️ ${lang} 字典同步未完全成功，稍后可重跑 dict-extend`);
}

// 2c) 后端固定文案（HTTPException.detail + 成功响应 message）：先重抽真源，再按语言同步
console.log('\n[2c] 后端固定文案…');
run('backend-extract.mjs');
const s2c = run('backend-sync.mjs', [`--provider=${provider}`, `--langs=${LANGS.join(',')}`]);
if (s2c !== 0) console.warn('  ⚠️ 后端文案同步未完全成功，稍后可重跑 backend-sync');

// 3) 闸门
console.log('\n[3/4] 质量闸门…');
const s3 = run('gates.mjs');
if (s3 !== 0) {
  console.error('❌ 闸门未通过，停止上线（详细原因见上）。补齐后可重跑本脚本。');
  process.exit(s3);
}

// 4) 逐个启用
console.log('\n[4/4] 逐个启用达标语言…');
for (const lang of LANGS) {
  const s = run('enable-language.mjs', [lang]);
  if (s !== 0) console.warn(`  ⚠️ ${lang} 未达到启用标准，保持隐藏（可稍后补译）。`);
}

// 收尾校验
console.log('\n[收尾] 刷新覆盖率 + 全链路验收…');
run('i18n-sync.mjs', ['coverage']);
const s5 = run('verify.mjs');
console.log(s5 === 0 ? '\n✅ 上线完成。重启前端（或硬刷新）即可在语言下拉看到新语言。' : '\n⚠️ 验收未全绿，请查看上面输出。');
process.exit(s5);
