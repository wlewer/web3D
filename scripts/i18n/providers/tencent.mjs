/**
 * 腾讯云机器翻译（TMT）provider —— 可选，仅在配置了密钥且用户选择 tencent/auto 时使用
 *
 * 免费额度：文本翻译 500 万字符/月（自然月重置），超出 58 元/百万字符。
 * 为了不产生意外费用，本 provider 自带三道闸：
 *   1) 单次运行字符预算（默认 60 万，远低于免费额度）——超预算直接停；
 *   2) 未配置密钥时返回 not-configured，由调用方降级到本地（缓存/术语/中文）；
 *   3) 只翻「本地没有的」文案，命中缓存零调用。
 *
 * ★ 开通与授权（照这个顺序做，缺一步都会报 AuthFailure.UnauthorizedOperation）
 *   1) 开通服务：https://console.cloud.tencent.com/tmt  →「文本翻译」开通（不是"端到端图片翻译"）
 *   2) CAM 授权：https://console.cloud.tencent.com/cam
 *      给 backend/.env 里 HUNYUAN3D_SECRET_ID / TENCENT_SECRET_ID 对应的子账号
 *      附加策略 QcloudTMTFullAccess（最小权限也可自定义：只放 tmt:TextTranslate）
 *   3) 术语库（可选）：https://console.cloud.tencent.com/tmt →「术语库」建库后把 ID 填到
 *      backend/.env 的 TENCENT_TMT_GLOSSARY_ID，本 provider 会带 TermRepoIDList 调用
 *
 * 为什么要开通/授权：TMT 是**文本翻译**服务，按字符计费；未开通或子账号无 tmt:TextTranslate
 * 权限时，接口会直接拒绝（tmt 资源无权限），本地模型只能兜底，质量会明显下降。
 *
 * 环境变量：TENCENT_SECRET_ID / TENCENT_SECRET_KEY
 * 可选：I18N_TENCENT_REGION（默认 ap-guangzhou）、I18N_TENCENT_BUDGET（本次运行字符上限）
 *       TENCENT_TMT_GLOSSARY_ID（术语库 ID，逗号分隔可多个）
 *       I18N_TMT_SOURCE（翻译源语言，默认 zh；用 --from=en-US 时应传 en）
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { WEB_ROOT } from '../engine.mjs';

const HOST = 'tmt.tencentcloudapi.com';
const SERVICE = 'tmt';
const ACTION = 'TextTranslate';
const VERSION = '2018-03-21';
const REGION = process.env.I18N_TENCENT_REGION || 'ap-guangzhou';

/** 项目语言代码 → TMT Target 参数（TMT 支持联合国六语 + 日韩等） */
const TMT_LANG = {
  'zh-CN': 'zh', 'en-US': 'en', 'ja-JP': 'ja', 'ko-KR': 'ko',
  'fr-FR': 'fr', 'ru-RU': 'ru', 'es-ES': 'es', 'ar-SA': 'ar',
  'de-DE': 'de', 'pt-BR': 'pt',
};

const sha256hex = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const hmac = (key, msg) => crypto.createHmac('sha256', key).update(msg, 'utf8').digest();
const hmacHex = (key, msg) => crypto.createHmac('sha256', key).update(msg, 'utf8').digest('hex');

function authorization(secretId, secretKey, payload, timestamp) {
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const canonicalRequest = [
    'POST', '/', '', `content-type:application/json; charset=utf-8\nhost:${HOST}\n`, 'content-type;host', sha256hex(payload),
  ].join('\n');
  const scope = `${date}/${SERVICE}/tc3_request`;
  const stringToSign = ['TC3-HMAC-SHA256', String(timestamp), scope, sha256hex(canonicalRequest)].join('\n');
  const kSigning = hmac(hmac(hmac(`TC3${secretKey}`, date), SERVICE), 'tc3_request');
  const signature = hmacHex(kSigning, stringToSign);
  return `TC3-HMAC-SHA256 Credential=${secretId}/${scope}, SignedHeaders=content-type;host, Signature=${signature}`;
}

function readEnv() {
  const p = path.join(WEB_ROOT, 'backend/.env');
  const out = {};
  if (!fs.existsSync(p)) return out;
  // .env 是 CRLF：按换行切分即可（不要写正则，避免转义踩坑）
  for (const line of fs.readFileSync(p, 'utf8').split(String.fromCharCode(10))) {
    const raw = line.split(String.fromCharCode(13)).join('');
    const eq = raw.indexOf('=');
    if (eq > 0) {
      const k = raw.slice(0, eq).trim();
      const v = raw.slice(eq + 1).trim();
      if (/^[A-Z0-9_]+$/.test(k) && v) out[k] = v;
    }
  }
  return out;
}

export function createTencentProvider() {
  const env = readEnv();
  // 优先 TENCENT_SECRET_ID/KEY；回退项目已有的 HUNYUAN3D 密钥（同一腾讯云账号）
  const secretId = process.env.TENCENT_SECRET_ID || env.TENCENT_SECRET_ID || env.HUNYUAN3D_SECRET_ID || '';
  const secretKey = process.env.TENCENT_SECRET_KEY || env.TENCENT_SECRET_KEY || env.HUNYUAN3D_SECRET_KEY || '';
  const budget = Number(process.env.I18N_TENCENT_BUDGET || 600000);
  // 术语库：控制台 https://console.cloud.tencent.com/tmt →「术语库」创建后把 ID 填进 backend/.env
  const glossaryIds = String(process.env.TENCENT_TMT_GLOSSARY_ID || env.TENCENT_TMT_GLOSSARY_ID || '')
    .split(',').map((s) => s.trim()).filter(Boolean);
  const srcLang = process.env.I18N_TMT_SOURCE || env.I18N_TMT_SOURCE || 'zh';
  let used = 0;

  return {
    name: 'tencent-tmt',
    configured: Boolean(secretId && secretKey),
    budget,
    glossaryIds,
    get used() { return used; },

    /** 可用性探针：有密钥 ≠ 有权限（未开通/CAM 未授权都会 AuthFailure），探一次再决定要不要用它 */
    async verify() {
      if (this._ok !== undefined) return this._ok;
      try {
        await this.translate([{ id: 'probe', masked: '确定' }], 'en-US');
        this._ok = true;
      } catch (e) {
        this._ok = false;
        this.lastError = e.message;
      }
      return this._ok;
    },

    /** items: [{ id, masked }] → { [id]: translated } */
    async translate(items, lang) {
      const target = TMT_LANG[lang];
      if (!target) throw new Error(`未支持的 TMT 目标语言: ${lang}`);
      const out = {};
      // TMT 单次文本上限保守按 1000 字符一批
      let batch = [];
      let size = 0;
      const callApi = async (text, withGlossary) => {
        const body = {
          SourceText: text,
          Source: srcLang,
          Target: target,
          ProjectId: 0,
        };
        if (withGlossary && glossaryIds.length) body.TermRepoIDList = glossaryIds;
        const payload = JSON.stringify(body);
        const timestamp = Math.floor(Date.now() / 1000);
        const res = await fetch(`https://${HOST}`, {
          method: 'POST',
          headers: {
            Authorization: authorization(secretId, secretKey, payload, timestamp),
            'Content-Type': 'application/json; charset=utf-8',
            Host: HOST,
            'X-TC-Action': ACTION,
            'X-TC-Version': VERSION,
            'X-TC-Timestamp': String(timestamp),
            'X-TC-Region': REGION,
          },
          body: payload,
        });
        const data = await res.json();
        const err = data?.Response?.Error;
        if (err) {
          // 术语库参数不被接受时不要让整批失败：去掉术语库重试一次
          if (withGlossary && /InvalidParameter|UnsupportedOperation|LimitExceeded/i.test(err.Code || '')) {
            console.warn(`  ⚠️ TMT 术语库参数被拒（${err.Code}），本批改为不带术语库重试`);
            return callApi(text, false);
          }
          throw new Error(`TMT ${err.Code}: ${err.Message}`);
        }
        return String(data?.Response?.TargetText || '');
      };
      const flush = async () => {
        if (!batch.length) return;
        if (used + size > budget) throw new Error(`超出本次字符预算 ${budget}，已停止调用（已用 ${used}）`);
        const text = batch.map((x) => x.masked).join('\n\u0001\n');
        const targetText = await callApi(text, true);
        const parts = targetText.split(/\n\u0001\n/);
        if (parts.length !== batch.length) {
          throw new Error(`TMT 批量返回条数不符（${parts.length} != ${batch.length}），已放弃本批以免错位`);
        }
        batch.forEach((item, i) => { out[item.id] = parts[i]; });
        used += size;
        batch = [];
        size = 0;
      };
      for (const item of items) {
        const len = item.masked.length;
        if (size + len > 1000) await flush();
        batch.push(item);
        size += len;
      }
      await flush();
      return out;
    },
  };
}
