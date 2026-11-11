/**
 * VRLab · 模型库面板（与 /app/supersplat 的模型库同源数据）
 * ---------------------------------------------------------------------------
 * 交互：点标题栏「模型库」→ 左侧滑出 → 搜索 / 分组（内置 · 官网模型库）→ 点选即换模型。
 * 安全：不写 localStorage、不改 URL 参数以外的东西；不可加载的条目禁用并**显示原因**。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BUILTIN_MODELS,
  fetchLibraryModels,
  filterModels,
  formatBytes,
  sortForLab,
  type VrModelItem,
} from './modelLibrary';
import { tf } from '@/i18n/dict';

export interface ModelLibraryPanelProps {
  open: boolean;
  onClose: () => void;
  /** 当前正在渲染的 URL（用于高亮） */
  currentUrl: string;
  /**
   * 选中某模型：交回页面去换模型。
   * `cameraParams` 是库里的镜头原串；`modelTransform` 是朝向变换（不套会倒立/翻转）。
   */
  onPick: (item: VrModelItem) => void;
}

const box: React.CSSProperties = {
  position: 'fixed',
  top: 0,
  left: 0,
  bottom: 0,
  width: 380,
  zIndex: 30,
  background: 'rgba(12,16,24,0.96)',
  borderRight: '1px solid rgba(120,160,220,0.25)',
  color: '#dfe6f2',
  font: '12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace',
  display: 'flex',
  flexDirection: 'column',
  backdropFilter: 'blur(8px)',
};

const inputStyle: React.CSSProperties = {
  width: '100%',
  padding: '6px 8px',
  background: 'rgba(255,255,255,0.06)',
  border: '1px solid rgba(120,160,220,0.3)',
  borderRadius: 6,
  color: '#dfe6f2',
  font: 'inherit',
  outline: 'none',
};

/** 小徽标样式工厂（只出样式，文字由调用处给） */
const badge = (color = '#7fb3ff'): React.CSSProperties => ({
  fontSize: 10,
  padding: '0 4px',
  borderRadius: 4,
  color,
  border: `1px solid ${color}55`,
  background: `${color}18`,
});

export default function ModelLibraryPanel({ open, onClose, currentUrl, onPick }: ModelLibraryPanelProps) {
  const [items, setItems] = useState<VrModelItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const fetchedRef = useRef(false);

  useEffect(() => {
    if (!open || fetchedRef.current) return;
    fetchedRef.current = true;
    setLoading(true);
    fetchLibraryModels()
      .then((list) => setItems(sortForLab(list)))
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, [open]);

  const all = useMemo(() => [...BUILTIN_MODELS, ...items], [items]);
  const filtered = useMemo(() => filterModels(all, q), [all, q]);
  const loadableCount = all.filter((m) => m.loadable).length;

  if (!open) return null;

  return (
    <div style={box} role="dialog" aria-label={tf('模型库')}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', borderBottom: '1px solid rgba(120,160,220,0.18)' }}>
        <b style={{ flex: 1 }}>{tf('模型库')}</b>
        <span style={{ opacity: 0.6 }}>{loadableCount}/{all.length} 可加载</span>
        <button
          onClick={onClose}
          style={{ background: 'transparent', border: '1px solid rgba(120,160,220,0.35)', color: '#dfe6f2', borderRadius: 6, cursor: 'pointer', padding: '2px 8px' }}
        >
          关闭
        </button>
      </div>

      <div style={{ padding: '8px 12px' }}>
        <input
          style={inputStyle}
          placeholder={tf('搜索名称 / 格式（如 sog、spz）')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {loading && <div style={{ marginTop: 6, opacity: 0.7 }}>{tf('加载官网模型库…')}</div>}
        {err && <div style={{ marginTop: 6, color: '#ff9a9a' }}>模型库接口失败：{err}（内置模型仍可用）</div>}
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: '0 12px 12px' }}>
        {filtered.map((m) => {
          const active = m.url && m.url === currentUrl;
          return (
            <button
              key={m.key}
              disabled={!m.loadable}
              title={m.loadable ? m.url : (m.reason ?? '不可加载')}
              onClick={() => m.loadable && onPick(m)}
              style={{
                display: 'flex',
                gap: 8,
                width: '100%',
                textAlign: 'left',
                alignItems: 'center',
                marginBottom: 6,
                padding: 6,
                borderRadius: 8,
                cursor: m.loadable ? 'pointer' : 'not-allowed',
                opacity: m.loadable ? 1 : 0.45,
                color: '#dfe6f2',
                background: active ? 'rgba(90,140,220,0.25)' : 'rgba(255,255,255,0.04)',
                border: active ? '1px solid rgba(120,160,220,0.7)' : '1px solid rgba(255,255,255,0.06)',
              }}
            >
              <span
                style={{
                  width: 56,
                  height: 42,
                  flex: '0 0 56px',
                  borderRadius: 6,
                  overflow: 'hidden',
                  background: 'rgba(255,255,255,0.06)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 10,
                  opacity: 0.8,
                }}
              >
                {m.thumb ? (
                  <img src={m.thumb} alt="" loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                ) : (
                  m.format
                )}
              </span>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span
                  style={{
                    display: 'block',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {m.label}
                  {active ? ' · 当前' : ''}
                </span>
                <span style={{ display: 'flex', gap: 4, marginTop: 2, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span style={badge(m.format)}>{m.format}</span>
                  <span style={{ opacity: 0.65 }}>{formatBytes(m.bytes)}</span>
                  {m.cameraParams && <span style={badge('#c9a3ff')}>{tf('含镜头')}</span>}
                  {m.modelTransform && <span style={badge('#9fe0d8')}>{tf('含朝向')}</span>}
                  {m.source === 'builtin' && <span style={badge('#8fe0a8')}>{tf('内置')}</span>}
                  {m.hasLod && <span style={badge('#f0c674')}>{tf('有 LoD')}</span>}
                  {!m.loadable && <span style={badge('#ff9a9a')}>{tf('不可用')}</span>}
                </span>
              </span>
            </button>
          );
        })}
        {!loading && filtered.length === 0 && <div style={{ opacity: 0.6 }}>{tf('没有匹配的模型')}</div>}
      </div>

      <div style={{ padding: '8px 12px', borderTop: '1px solid rgba(120,160,220,0.18)', opacity: 0.65 }}>
        数据源 /api/v1/models/public（与 /app/supersplat 模型库同源）· Streamed SOG 空间树 Spark 不读，已标为不可用
      </div>
    </div>
  );
}


