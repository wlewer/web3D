/**
 * 本地离线翻译 provider（M2M100-418M，CPU，零 API、零费用）
 *
 * 定位：TMT / LLM 都不可用时的兜底通道。质量中等（短 UI 文案可用），
 *       但**完全本地**，符合"翻译完落本地、不长依赖 API"的目标。
 *
 * 依赖：.cache/mt/m2m100（hf-mirror 下载）+ python transformers/torch
 * 用法：i18n-sync / dict-extend 传 --provider=local-mt
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { WEB_ROOT } from '../engine.mjs';

const MODEL_BIN = path.join(WEB_ROOT, '.cache/mt/m2m100/pytorch_model.bin');
const NLLB_BIN = path.join(WEB_ROOT, '.cache/mt/nllb600/pytorch_model.bin');
const PY_SCRIPT = path.join(WEB_ROOT, 'scripts/i18n/local_mt.py');

export function createLocalMtProvider() {
  let chars = 0;
  return {
    name: 'local-mt',
    configured: fs.existsSync(MODEL_BIN) || fs.existsSync(NLLB_BIN),
    get used() { return chars; },

    async translate(items, lang) {
      if (!items.length) return {};
      const py = process.env.PYTHON_EXE || 'python';
      const tmpIn = path.join(os.tmpdir(), `mt-in-${process.pid}-${Date.now()}.json`);
      const tmpOut = path.join(os.tmpdir(), `mt-out-${process.pid}-${Date.now()}.json`);
      fs.writeFileSync(tmpIn, JSON.stringify(items.map((i) => ({ id: i.id, text: i.masked }))), 'utf8');

      const r = spawnSync(py, [
        PY_SCRIPT, `--lang=${String(lang).split('-')[0]}`, `--source=${process.env.I18N_SOURCE || 'zh'}`,
        `--in=${tmpIn}`, `--out=${tmpOut}`,
      ], { encoding: 'utf8', timeout: 6 * 3600 * 1000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });

      let out = {};
      try {
        if (fs.existsSync(tmpOut)) {
          const rows = JSON.parse(fs.readFileSync(tmpOut, 'utf8'));
          rows.forEach((row) => { if (row && row.id != null) out[String(row.id)] = String(row.text || ''); });
        }
      } catch { /* 解析失败按未翻译处理 */ }
      try { fs.unlinkSync(tmpIn); } catch { /* ignore */ }
      try { fs.unlinkSync(tmpOut); } catch { /* ignore */ }

      if (r.status !== 0 && Object.keys(out).length === 0) {
        throw new Error(`local-mt 失败：${(r.stderr || r.stdout || '').slice(-300)}`);
      }
      chars += items.reduce((a, i) => a + String(i.masked || '').length, 0);
      return out;
    },
  };
}
