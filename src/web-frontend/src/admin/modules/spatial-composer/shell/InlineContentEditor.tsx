/**
 * 卡片 / 展签「就地改内容」浮层（编辑器专用，展厅只读）。
 *
 * 为什么不是把输入框直接塞进 3D 贴片：展签是 CanvasTexture，活输入框进不了纹理；
 * 卡片虽然本身是 DOM，但卡内点击要留给「选中/展开」等自己的交互。
 * 折中：双击 → 在点击位置弹出与卡片同风格的编辑浮层，保存即写回文档并即时重绘。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { tf } from '@/i18n/dict';

export interface InlineContentEditorProps {
  kind: 'card' | 'sign';
  /** 触发点（视口坐标）；组件自行夹到可视区内 */
  at: { x: number; y: number };
  title: string;
  body: string;
  bodyLabel: string;
  /** 标题长度上限（与右栏检查器同口径；缺省不限） */
  titleMaxLength?: number;
  /** 保存 / 取消（Esc 等同取消） */
  onSave: (v: { title: string; body: string }) => void;
  onClose: () => void;
}

const W = 340;
const H = 300;

export function InlineContentEditor({ kind, at, title, body, bodyLabel, titleMaxLength, onSave, onClose }: InlineContentEditorProps) {
  const [t, setT] = useState(title);
  const [b, setB] = useState(body);
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);

  // 打开即聚焦正文（标题多数留用；要改标题再点一下即可）
  useEffect(() => { bodyRef.current?.focus(); }, []);

  const pos = useMemo(() => {
    const vw = typeof window === 'undefined' ? 1280 : window.innerWidth;
    const vh = typeof window === 'undefined' ? 800 : window.innerHeight;
    return {
      left: Math.max(8, Math.min(at.x, vw - W - 8)),
      top: Math.max(8, Math.min(at.y, vh - H - 8)),
    };
  }, [at]);

  const save = () => { onSave({ title: t.trim(), body: b.replace(/\r/g, '') }); };

  return (
    <div
      className="sp-inlineed"
      style={{ left: pos.left, top: pos.top, width: W }}
      role="dialog"
      aria-label={kind === 'card' ? tf('编辑卡片内容') : tf('编辑展签内容')}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); onClose(); }
        else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
      }}
    >
      <div className="sp-inlineed__hd">
        <span>{kind === 'card' ? tf('编辑卡片内容') : tf('编辑展签内容')}</span>
        <button type="button" className="sp-inlineed__x" onClick={onClose} aria-label={tf('取消（Esc）')}>×</button>
      </div>
      <label className="sp-inlineed__f">
        <span>{tf('标题')}</span>
        <input
          className="sp-input"
          value={t}
          onChange={(e) => setT(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); bodyRef.current?.focus(); } }}
          placeholder={tf('显示在卡片顶部')}
          maxLength={titleMaxLength}
        />
      </label>
      <label className="sp-inlineed__f sp-inlineed__f--grow">
        <span>{bodyLabel}</span>
        <textarea
          ref={bodyRef}
          className="sp-input sp-inlineed__ta"
          value={b}
          onChange={(e) => setB(e.target.value)}
          placeholder={kind === 'card' ? tf('卡片正文（每行一条）') : tf('展签正文')}
        />
      </label>
      <div className="sp-inlineed__ft">
        <span className="sp-hint">{tf('Ctrl+Enter 保存 · Esc 取消')}</span>
        <div className="sp-inlineed__btns">
          <button type="button" className="sp-tbtn" onClick={onClose}>{tf('取消')}</button>
          <button type="button" className="sp-tbtn sp-tbtn--primary" onClick={save}>{tf('保存')}</button>
        </div>
      </div>
    </div>
  );
}
