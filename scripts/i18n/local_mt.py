# -*- coding: utf-8 -*-
"""本地离线翻译引擎（Marian / M2M100，CPU，零 API）

模型选择（按目标语言）：
  fr/ru/es/ar/de -> Helsinki-NLP/opus-mt-en-XX（MarianMT，英->单语，质量好、速度快）
  pt            -> Helsinki-NLP/opus-mt-en-roa（罗曼语族，需 ">>por " 前缀）
  其它/缺失      -> facebook/m2m100_418M（多语言兜底）

模型目录：.cache/mt/{opus-en-fr, ..., m2m100}
源语言建议用英文（--source=en）：Marian/M2M100 的英->欧语训练量远大于中->欧语。

用法：python scripts/i18n/local_mt.py --lang=fr --source=en --in=in.json --out=out.json
"""
import argparse
import json
import os
import re
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MT_DIR = ROOT / '.cache' / 'mt'

# 注意：opus-mt-en-ar 实测对短词大量返回空/乱码，阿语改走 M2M100（实测可用）
MARIAN = {
    'fr': 'opus-en-fr', 'ru': 'opus-en-ru', 'es': 'opus-en-es',
    'de': 'opus-en-de', 'pt': 'opus-en-roa',
}
ROA_PREFIX = {'pt': '>>por '}
M2M_LANG = {'fr': 'fr', 'ru': 'ru', 'es': 'es', 'ar': 'ar', 'de': 'de',
            'pt': 'pt', 'ja': 'ja', 'ko': 'ko', 'en': 'en'}

# NLLB-200-distilled-600M：短 UI 文案质量明显优于 M2M100（尤其 ar/ja/ko），本地离线
NLLB_LANG = {'en': 'eng_Latn', 'fr': 'fra_Latn', 'ru': 'rus_Cyrl', 'es': 'spa_Latn',
             'ar': 'arb_Arab', 'de': 'deu_Latn', 'pt': 'por_Latn', 'ja': 'jpn_Jpan',
             'ko': 'kor_Hang', 'zh': 'zho_Hans'}


def _load_marian(lang):
    name = MARIAN.get(lang)
    if not name:
        return None
    d = MT_DIR / name
    if not (d / 'pytorch_model.bin').is_file():
        return None
    from transformers import MarianMTModel, MarianTokenizer
    tok = MarianTokenizer.from_pretrained(str(d))
    model = MarianMTModel.from_pretrained(str(d))
    model.eval()
    return tok, model


def _load_m2m():
    d = MT_DIR / 'm2m100'
    if not (d / 'pytorch_model.bin').is_file():
        return None
    from transformers import M2M100ForConditionalGeneration, M2M100Tokenizer
    tok = M2M100Tokenizer.from_pretrained(str(d))
    model = M2M100ForConditionalGeneration.from_pretrained(str(d))
    model.eval()
    return tok, model


def _load_nllb():
    d = MT_DIR / 'nllb600'
    if not (d / 'pytorch_model.bin').is_file():
        return None
    from transformers import AutoModelForSeq2SeqLM, AutoTokenizer
    tok = AutoTokenizer.from_pretrained(str(d))
    model = AutoModelForSeq2SeqLM.from_pretrained(str(d))
    model.eval()
    return tok, model


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--lang', required=True)
    ap.add_argument('--source', default='en')
    ap.add_argument('--in', dest='inp', required=True)
    ap.add_argument('--out', dest='outp', required=True)
    ap.add_argument('--batch', type=int, default=16)
    ap.add_argument('--beams', type=int, default=2)
    # auto=优先 Marian（短文案更准）；m2m=强制 M2M100（roa 前缀模型对短词失效时用）
    ap.add_argument('--engine', default='auto', choices=['auto', 'marian', 'nllb', 'm2m'])
    args = ap.parse_args()

    lang = args.lang
    if lang not in M2M_LANG:
        print('不支持的目标语言: ' + lang, file=sys.stderr)
        return 2
    # ★ 源语言白名单：本地模型只有 en→X 权重。传 zh 会被静默当成 en（实测输出 δ/日日/مو），
    #   必须先跑 en-US 再翻目标语言（dict-extend --from=en-US / i18n-sync 同款约定）。
    if args.source not in M2M_LANG or args.source == 'zh':
        print('不支持的源语言: %s（本地模型只支持 en→X；中文请先落 en-US 再翻）' % args.source, file=sys.stderr)
        return 2
    if args.source == lang:
        print('源语言与目标语言相同: ' + lang, file=sys.stderr)
        return 2

    items = json.loads(Path(args.inp).read_text(encoding='utf-8'))
    if not items:
        Path(args.outp).write_text('[]', encoding='utf-8')
        return 0

    import torch

    loaded = _load_marian(lang) if args.engine in ('auto', 'marian') else None
    engine = 'marian'
    # pt 的 roa 前缀模型对短词直接失效（返回 "por"/"de"），ar/ja/ko 也没有 Marian 权重
    # ⇒ auto 模式下这几门走 NLLB-200（本地、质量更稳），其余仍用对应的 opus 专用模型
    if loaded is None or lang in ('pt', 'ar', 'ja', 'ko'):
        nllb = _load_nllb() if args.engine != 'm2m' else None
        if nllb is not None:
            loaded, engine = nllb, 'nllb'
    if loaded is None:
        loaded = _load_m2m()
        engine = 'm2m100'
        if loaded is None:
            print('没有可用的本地模型（.cache/mt）', file=sys.stderr)
            return 2
    tok, model = loaded
    torch.set_num_threads(max(1, (os.cpu_count() or 4) - 1))

    # ★ 前缀只给 Marian 的 roa 模型用；M2M100 自己认语言 id，加前缀会被当原文照抄
    prefix = ROA_PREFIX.get(lang, '') if engine == 'marian' else ''
    bos = None
    if engine == 'm2m100':
        tok.src_lang = M2M_LANG.get(args.source, 'en')
        bos = tok.get_lang_id(M2M_LANG.get(lang, 'en'))
    elif engine == 'nllb':
        # NLLB 用 lang code token 指定目标语言（必须在编码前设 src_lang）
        tok.src_lang = NLLB_LANG.get(args.source, 'eng_Latn')
        bos = tok.convert_tokens_to_ids(NLLB_LANG.get(lang, 'eng_Latn'))

    out = []
    t0 = time.time()
    for i in range(0, len(items), args.batch):
        batch = items[i:i + args.batch]
        texts = [prefix + str(x.get('text', '')) for x in batch]
        enc = tok(texts, return_tensors='pt', padding=True, truncation=True, max_length=256)
        # 按原文长度自适应上限（长文本才给大预算），显著提速且不截断
        longest = max((len(t) for t in texts), default=8)
        budget = min(256, max(32, int(longest * 2.2) + 16))
        kwargs = {'max_new_tokens': budget, 'num_beams': args.beams}
        if engine == 'nllb':
            # NLLB 偶发词/标点复读（实测阿语整串 "الل الل الل…"），禁用 3-gram 重复
            kwargs['no_repeat_ngram_size'] = 3
        if bos is not None:
            kwargs['forced_bos_token_id'] = bos
        with torch.no_grad():
            gen = model.generate(**enc, **kwargs)
        dec = tok.batch_decode(gen, skip_special_tokens=True)
        for src, txt in zip(batch, dec):
            clean = re.sub(r'^>>\w+\s*', '', str(txt)).strip()
            if prefix:
                # roa 模型会把目标语前缀当原文照抄（实测 ">>por 模型日志" → "porpor"）
                clean = re.sub(r'^(?:por){2,}', '', clean, flags=re.I).strip()
                # 仅有译文时才剥掉首尾被照抄的孤立前缀 "por"
                if len(clean) > 4:
                    clean = re.sub(r'^por\s+(?=[A-ZÀ-Ýa-z])', '', clean).strip()
                    clean = re.sub(r'\s+por$', '', clean).strip()
            out.append({'id': src.get('id'), 'text': clean})
        done = min(i + args.batch, len(items))
        if done % (args.batch * 6) == 0 or done == len(items):
            el = time.time() - t0
            print('  . %s(%s) %d/%d (%.1f/s)' % (lang, engine, done, len(items), done / max(el, 1e-6)), flush=True)

    Path(args.outp).write_text(json.dumps(out, ensure_ascii=False), encoding='utf-8')
    return 0


if __name__ == '__main__':
    sys.exit(main())
