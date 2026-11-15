#!/usr/bin/env node
/**
 * TMT 就绪自检：一条 2 字符的请求就能确认"能不能用"，并把报错翻译成"该去哪儿点什么"
 *
 * 用法：node scripts/i18n/tmt-check.mjs
 * 退出码：0 可用；2 未授权/未开通（附带修复步骤）
 */
import { createTencentProvider } from './providers/tencent.mjs';

const p = createTencentProvider();
const GUIDE = [
  '① 开通文本翻译：https://console.cloud.tencent.com/tmt （注意是"文本翻译"，不是"端到端图片翻译"）',
  '② CAM 授权：https://console.cloud.tencent.com/cam → 找到 backend/.env 里密钥对应的子账号 → 附加策略 QcloudTMTFullAccess',
  '   （最小权限也可自定义策略，只放 tmt:TextTranslate 即可）',
  '③ 术语库（可选）：https://console.cloud.tencent.com/tmt →「术语库」建库 → 把 ID 填到 backend/.env 的 TENCENT_TMT_GLOSSARY_ID',
  '④ 改完 .env 重新跑本脚本；仍失败就把下面 request id 发腾讯云工单',
];

console.log('密钥：' + (p.configured ? '已配置' : '未配置（TENCENT_SECRET_ID/KEY 或 HUNYUAN3D_SECRET_ID/KEY）'));
if (p.glossaryIds?.length) console.log('术语库：' + p.glossaryIds.join(','));
if (!p.configured) { console.log('\n❌ 未配置密钥'); process.exit(2); }

try {
  const t0 = Date.now();
  const out = await p.translate([{ id: 'a', masked: '确定' }, { id: 'b', masked: '上传模型' }], 'en-US');
  console.log(`\n✅ TMT 可用（${Date.now() - t0}ms）：确定→${out.a}；上传模型→${out.b}`);
  console.log('现在可以跑：node scripts/i18n/i18n-sync.mjs sync --provider=tencent');
  process.exit(0);
} catch (e) {
  console.log('\n❌ TMT 不可用：' + e.message);
  if (/AuthFailure|UnauthorizedOperation/.test(e.message)) {
    console.log('\n这是"有密钥但没有调用权限/未开通服务"，按下面顺序处理：');
  } else if (/FailedOperation|NoFreeAmount|ResourceOutOfStock/i.test(e.message)) {
    console.log('\n这是"服务未开通或免费额度用尽"，按下面顺序处理：');
  } else {
    console.log('\n按下面顺序排查：');
  }
  GUIDE.forEach((g) => console.log('  ' + g));
  process.exit(2);
}
