/**
 * LLM 翻译 provider（OpenAI 兼容网关）—— 复用项目 backend/.env 里已配置的模型
 *
 * 为什么用它：项目已经付过费的 DeepSeek/阿里云网关就在本地配置里，翻译量小（~2 千条短文本），
 * 一次性跑完把结果写进本地语言包 + translation-cache.json，之后运行时零依赖。
 * 只有「本地没有的」文案才会送过来，命中缓存/术语表的一律不调用。
 *
 * 读取顺序：环境变量 > backend/.env
 *   I18N_LLM_BASE_URL / I18N_LLM_API_KEY / I18N_LLM_MODEL
 *   或复用 AI_DEEPSEEK_BASE_URL / AI_DEEPSEEK_API_KEY / AI_DEEPSEEK_MODEL
 */
import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns';
import { WEB_ROOT } from '../engine.mjs';

// 部分云网关（如阿里云 MaaS）解析出 IPv6，本机走 IPv6 会 connect timeout
// （curl 正常、Node fetch 超时的典型症状）⇒ 强制 IPv4 优先。
dns.setDefaultResultOrder('ipv4first');

const LANG_NAME = { 'en-US': 'English', 'ja-JP': 'Japanese', 'ko-KR': 'Korean' };

/**
 * POST JSON。优先用系统 curl（Windows 自带），规避 Node undici 在本机对该云网关
 * 「curl 通、fetch 一直 CONNECT_TIMEOUT」的传输层问题；curl 不可用时回退 fetch。
 */
async function postJson(url, headers, body) {
  const os = await import('node:os');
  const { spawnSync } = await import('node:child_process');
  const tmp = path.join(os.tmpdir(), `i18n-${process.pid}-${Date.now()}.json`);
  fs.writeFileSync(tmp, body, 'utf8');
  const args = [
    '-s', '-S', '--max-time', '180', '-X', 'POST', url,
    ...Object.entries(headers).flatMap(([k, v]) => ['-H', `${k}: ${v}`]),
    '--data-binary', `@${tmp}`,
  ];
  const r = spawnSync('curl', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  if (!r.error && r.status === 0 && r.stdout) return r.stdout;

  // 回退：Node fetch
  const res = await fetch(url, { method: 'POST', headers, body });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
  return text;
}

function readBackendEnv() {
  const p = path.join(WEB_ROOT, 'backend/.env');
  if (!fs.existsSync(p)) return {};
  const out = {};
  // 注意：.env 是 CRLF，必须按 /\r?\n/ 切行；否则行尾 \r 会让 /(.*)$/ 失配（. 不匹配 \r）
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    // 空值不覆盖已有值：.env 里常有「模板空行」写在后面，直接覆盖会把可用配置清空
    if (m && m[2].trim()) out[m[1]] = m[2].trim();
  }
  return out;
}

export function createLlmProvider() {
  const env = readBackendEnv();
  const baseUrl = (process.env.I18N_LLM_BASE_URL || env.AI_DEEPSEEK_BASE_URL || '').replace(/\/$/, '');
  const apiKey = process.env.I18N_LLM_API_KEY || env.AI_DEEPSEEK_API_KEY || '';
  // 注意：backend/.env 里的 AI_DEEPSEEK_MODEL=deepseek-v3 在该网关上不存在（会报 Model not exist），
  // 实测可用且快的是 deepseek-v4.1-flash；可用 I18N_LLM_MODEL 覆盖。
  const model = process.env.I18N_LLM_MODEL || 'deepseek-v4.1-flash';
  const batchSize = Number(process.env.I18N_LLM_BATCH || 60);
  let chars = 0;
  let calls = 0;

  /** 单批翻译：items [{ id, masked }] → { [id]: text } */
  async function translateBatch(items, lang, glossaryTerms) {
    const langName = LANG_NAME[lang];
    const termHint = glossaryTerms.length
      ? `\n必须使用以下既定译法（术语表）：\n${glossaryTerms.map(([zh, tgt]) => `- ${zh} → ${tgt}`).join('\n')}`
      : '';
    const payload = {
      model,
      temperature: 0,
      messages: [
        {
          role: 'system',
          content:
            `You are a professional software UI localizer for a 3D Gaussian-Splatting platform. ` +
            `Translate each value from Simplified Chinese to ${langName}.\n` +
            `Rules:\n` +
            `1. Output STRICT JSON only: {"translations":[{"id":"<id>","text":"<translated>"}]} — same ids, same count, same order.\n` +
            `2. Never merge/split items, never add explanations, never translate the id.\n` +
            `3. Keep placeholders like \\u2063N\\u2063, {name}, {{count}}, %s, <tag> untouched.\n` +
            `4. Keep product/tech names (Web3D, SuperSplat, PlayCanvas, Spark, PLY, SPZ, GLB, API, GPU, LOD, 3D, AI) as-is.\n` +
            `5. UI labels must be concise (button/menu style), no trailing punctuation unless source has it.${termHint}`,
        },
        {
          role: 'user',
          content: JSON.stringify(items.map((i) => ({ id: i.id, text: i.masked }))),
        },
      ],
    };

    const resBody = await postJson(`${baseUrl}/chat/completions`, {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    }, JSON.stringify(payload));
    chars += JSON.stringify(items).length;
    calls += 1;
    const data = JSON.parse(resBody);
    if (data?.error) throw new Error(`LLM 返回错误: ${data.error.message || JSON.stringify(data.error).slice(0, 200)}`);
    const content = data?.choices?.[0]?.message?.content || '';
    let parsed;
    try {
      parsed = JSON.parse(content);
    } catch {
      const m = content.match(/\{[\s\S]*\}/);
      if (!m) throw new Error('LLM 返回非 JSON');
      parsed = JSON.parse(m[0]);
    }
    const list = parsed.translations || parsed.items || parsed.data || [];
    const out = {};
    for (const row of list) {
      if (row && row.id != null && typeof row.text === 'string' && row.text.trim()) out[String(row.id)] = row.text.trim();
    }
    return out;
  }

  return {
    name: 'llm-deepseek',
    configured: Boolean(baseUrl && apiKey),
    get used() { return chars; },
    get calls() { return calls; },

    async translate(items, lang, glossary, onProgress) {
      const glossaryTerms = Object.entries(glossary?.terms || {})
        .map(([zh, v]) => [zh, v?.[lang]])
        .filter(([, tgt]) => tgt);
      const out = {};
      const done = new Set();
      let remaining = items.slice();

      // 最多 3 轮：模型偶尔会漏返回若干 id，对漏掉的再请求一次（小批更稳）
      for (let round = 0; round < 3 && remaining.length; round += 1) {
        const missing = [];
        for (let i = 0; i < remaining.length; i += batchSize) {
          const batch = remaining.slice(i, i + batchSize);
          let got = {};
          for (let attempt = 0; attempt < 2; attempt += 1) {
            try {
              got = await translateBatch(batch, lang, glossaryTerms);
              break;
            } catch (e) {
              if (attempt === 1) console.warn(`  ⚠️ LLM 批次失败（${batch.length} 条）：${e.message}`);
              else await new Promise((r) => setTimeout(r, 800));
            }
          }
          for (const item of batch) {
            if (got[item.id]) { out[item.id] = got[item.id]; done.add(item.id); }
            else missing.push(item);
          }
          // 每批回调（调用方据此增量落盘，进程中断不丢已翻译成果）
          if (onProgress) { try { onProgress(out); } catch { /* 回调异常不影响翻译 */ } }
          process.stdout.write(`\r  · ${lang} 进度 ${done.size}/${items.length}`);
        }
        remaining = missing;
      }
      process.stdout.write('\n');
      if (remaining.length) console.warn(`  ⚠️ ${lang} 仍有 ${remaining.length} 条模型未返回，本轮按未翻译处理`);
      return out;
    },
  };
}
