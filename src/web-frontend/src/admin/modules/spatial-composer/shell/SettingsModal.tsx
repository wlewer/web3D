/**
 * 设置弹窗：通用 / 外观主题 / 快捷键
 * —— 设计依据：OK编辑器核心设计 §3.6
 * ★ 主题色只改 CSS 变量（--sp-accent），画布网格色由渲染层读同一变量之外的实现决定，
 *   本版先保证 UI 侧一致；画布网格跟随留给渲染层钩子（见实施方案 §5.4 备注）。
 */
import { useState } from 'react';
import { Ic } from './icons';
import { useComposer } from '../../scene-composer/store';
import { tf } from '@/i18n/dict';

interface Props {
  open: boolean;
  theme: 'dark' | 'light';
  accent: string;
  onTheme: (t: 'dark' | 'light') => void;
  onAccent: (c: string) => void;
  /** 渲染档（本机偏好；不写场景、不影响发布） */
  renderQuality: 'performance' | 'quality';
  detailQuality: 'full' | 'fast';
  onRenderQuality: (q: 'performance' | 'quality') => void;
  onDetailQuality: (q: 'full' | 'fast') => void;
  /** ★ 画布背景配色盘（后台 /settings/editor-appearance 下发；本机只记 id） */
  bgPalette: Array<{ id: string; label: string; color: string; transparent?: boolean }>;
  bgId: string;
  onBgId: (id: string) => void;
  /** ★ 底模点数（真实统计）：渲染页签据此给出"规模/预计流畅度"，避免把"千万点掉帧"当成编辑器坏了 */
  getPointCount?: () => number;
  onClose: () => void;
}

const COLORS = ['#3b82f6', '#10b981', '#f97316', '#8b5cf6'];
const SHORTCUTS: Array<[string, string]> = [
  ['移动物体', 'W'], ['旋转物体', 'E'], ['缩放物体', 'R'],
  ['聚焦选中（镜头飞过去）', 'F'], ['取消选中 / 退出落位', 'Esc'],
  ['撤销', 'Ctrl+Z'], ['重做', 'Ctrl+Shift+Z'],
];

export function SettingsModal({ open, theme, accent, onTheme, onAccent, renderQuality, onRenderQuality, detailQuality, onDetailQuality, bgPalette, bgId, onBgId, getPointCount, onClose }: Props) {
  const { doc, sceneId, commit } = useComposer();
  const [tab, setTab] = useState<'general' | 'render' | 'theme' | 'keys'>('general');
  if (!open) return null;

  return (
    <div className="sp-mask" onClick={onClose} role="presentation">
      <div className="sp-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={tf('编辑器设置')}>
        <div className="sp-modal__hd">
          编辑器设置
          <button className="sp-ibtn" style={{ marginLeft: 'auto' }} onClick={onClose} aria-label={tf('关闭')}>
            <Ic name="close" />
          </button>
        </div>

        <div className="sp-modal__bd">
          <div className="sp-modal__tabs" role="tablist">
            {([['general', '通用设置'], ['render', '渲染画质'], ['theme', '外观主题'], ['keys', '快捷键']] as const).map(([k, label]) => (
              <button
                key={k}
                type="button"
                role="tab"
                className="sp-modal__tab"
                aria-selected={tab === k}
                onClick={() => setTab(k)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="sp-modal__pane">
            {tab === 'general' && (
              <>
                <div className="sp-prop__t">{tf('文档')}</div>
                <div className="sp-kv"><span>{tf('场景')}</span><b>{doc.name}</b></div>
                <div className="sp-kv"><span>{tf('实例数')}</span><b>{doc.instances.length}</b></div>
                <div className="sp-kv"><span>{tf('连接状态')}</span><b>{sceneId ? '服务端场景（自动保存）' : '本地草稿'}</b></div>
                <p className="sp-coord__hint" style={{ marginTop: 10 }}>
                  自动保存、版本冲突、发布闸门沿用原编排器的同一套流程（同一份文档、同一套接口），
                  本页不重复实现，避免出现「两套保存」。
                </p>

                {/* ★ 2026-11-13 用户：指引线可编辑长短粗细，并随模型大小自动放大 */}
                {(() => {
                  const leader = ((doc.data?.overlay as { leader?: { width?: number; dash?: number; gap?: number; auto?: boolean } } | undefined)?.leader) ?? {};
                  const patch = (p: Partial<{ width: number; dash: number; gap: number; auto: boolean }>) => {
                    commit((d) => {
                      const data = d.data ?? {};
                      const overlay = (data.overlay ?? {}) as Record<string, unknown>;
                      const next = {
                        ...overlay,
                        leader: { ...((overlay.leader as object) ?? {}), ...p },
                      } as NonNullable<typeof data.overlay>;
                      return { ...d, data: { ...data, overlay: next } };
                    });
                  };
                  const row = (label: string, key: 'width' | 'dash' | 'gap', min: number, max: number, stepv: number, dflt: number, unit: string) => (
                    <label className="sp-field" style={{ display: 'grid', gridTemplateColumns: '72px 1fr 52px', alignItems: 'center', gap: 8 }}>
                      <span>{tf(label)}</span>
                      <input
                        type="range" min={min} max={max} step={stepv}
                        aria-label={tf(label)}
                        value={typeof leader[key] === 'number' ? (leader[key] as number) : dflt}
                        onChange={(e) => patch({ [key]: Number(e.target.value) } as Record<string, number>)}
                      />
                      <b style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>
                        {(typeof leader[key] === 'number' ? (leader[key] as number) : dflt).toFixed(1)}{unit}
                      </b>
                    </label>
                  );
                  return (
                    <div style={{ marginTop: 14 }}>
                      <div className="sp-prop__t">{tf('指引线（卡片/面板 → 锚点）')}</div>
                      <label className="sp-field sp-field--inline" style={{ marginBottom: 6 }}>
                        <span>{tf('随模型大小自动放大')}</span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={leader.auto !== false}
                          aria-label={tf('随模型大小自动放大')}
                          className={`sp-toggle${leader.auto !== false ? ' is-on' : ''}`}
                          onClick={() => patch({ auto: leader.auto === false })}
                        />
                      </label>
                      {row('粗细', 'width', 0.6, 6, 0.2, 1.4, 'px')}
                      {row('虚线段长', 'dash', 1, 24, 1, 5, '')}
                      {row('虚线间隔', 'gap', 1, 24, 1, 4, '')}
                      <p className="sp-coord__hint">{tf('大场景/远看发虚时调大；开启自动放大后会按场景尺寸再乘一档。')}</p>
                    </div>
                  );
                })()}
              </>
            )}

            {tab === 'render' && (
              <>
                {/* ★ 2026-11-12：底模规模 → 预计流畅度（包络来自 15 个底模实测） */}
                {(() => {
                  const n = Math.max(0, getPointCount?.() ?? 0);
                  if (!n) return null;
                  const tier = n <= 300000 ? { txt: '流畅（≈60fps）', tone: 'ok' }
                    : n <= 1500000 ? { txt: '良好（30~60fps）', tone: 'ok' }
                      : n <= 3000000 ? { txt: '可接受（25~35fps）', tone: 'warn' }
                        : { txt: '环绕约 10~20fps（逐点计算量受限）', tone: 'warn' };
                  return (
                    <div style={{ marginBottom: 14, padding: '8px 10px', borderRadius: 8, background: 'rgba(59,130,246,.08)', border: '1px solid rgba(59,130,246,.28)' }}>
                      <div style={{ fontSize: 12 }}>
                        {tf('底模点数')}：<b style={{ fontVariantNumeric: 'tabular-nums' }}>{n.toLocaleString('en-US')}</b>
                        {' · '}
                        {tf('预计流畅度')}：<b style={{ color: tier.tone === 'ok' ? '#22c55e' : '#f59e0b' }}>{tier.txt}</b>
                      </div>
                      {tier.tone === 'warn' && (
                        <div className="sp-coord__hint" style={{ marginTop: 4 }}>
                          {tf('点数越大越吃 GPU；实测降分辨率只能快 ~40%（瓶颈在逐点计算）。可切「省电（更流畅）」或改用分块 LOD 模型。')}
                        </div>
                      )}
                    </div>
                  );
                })()}
                {/* ★ 2026-11-10：画质设置统一用"页签"规范（与主标签同一套 pill），不再混在通用里 */}
                <div className="sp-prop__t">{tf('渲染档位')}</div>
                <p className="sp-coord__hint" style={{ marginBottom: 8 }}>
                  只影响本机编辑器：画质优先按展示档每帧出图；流畅优先改按需渲染（静止不重画）。
                  两者都不改模型文件、不写场景、不影响保存与发布。
                </p>
                <div className="sp-modal__tabs sp-modal__tabs--sub" role="tablist" aria-label={tf('渲染档位')}>
                  {([['performance', '流畅优先'], ['quality', '画质优先']] as const).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      role="tab"
                      className="sp-modal__tab"
                      aria-selected={renderQuality === k}
                      onClick={() => onRenderQuality(k)}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="sp-prop__t" style={{ marginTop: 18 }}>3D 画质细节（高斯参数）</div>
                <p className="sp-coord__hint" style={{ marginBottom: 8 }}>
                  完整 = 与展厅 / showcase 同一套参数（√5、minAlpha 0.008、blur 0.12、锐化 0.6）；
                  省电 = 编辑器快档（√3、0.5/255、无模糊、锐化 0.3），仅建议超大模型掉帧时手切。
                  只影响本机预览，保存与发布不携带任何画质参数。
                </p>
                <div className="sp-modal__tabs sp-modal__tabs--sub" role="tablist" aria-label={tf('画质细节')}>
                  {([['full', '完整（与展厅一致）'], ['fast', '省电（更流畅）']] as const).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      role="tab"
                      className="sp-modal__tab"
                      aria-selected={detailQuality === k}
                      onClick={() => onDetailQuality(k)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </>
            )}

            {tab === 'theme' && (
              <>
                <div className="sp-prop__t">{tf('界面主题')}</div>
                <p className="sp-coord__hint" style={{ marginBottom: 10 }}>
                  只影响编辑器外壳（面板/工具栏/时间轴）。3D 空间里的屏幕与标注保持自身配色，模拟真实设备。
                </p>
                <div className="sp-theme-row">
                  <button
                    type="button"
                    className="sp-theme-card sp-theme-card--dark"
                    aria-pressed={theme === 'dark'}
                    onClick={() => onTheme('dark')}
                  >
                    <span className="sp-theme-card__preview" />
                    <span>{tf('深色')}</span>
                  </button>
                  <button
                    type="button"
                    className="sp-theme-card sp-theme-card--light"
                    aria-pressed={theme === 'light'}
                    onClick={() => onTheme('light')}
                  >
                    <span className="sp-theme-card__preview" />
                    <span>{tf('浅色')}</span>
                  </button>
                </div>

                <div className="sp-prop__t" style={{ marginTop: 18 }}>{tf('画布背景')}</div>
                <p className="sp-coord__hint" style={{ marginBottom: 10 }}>
                  配色由后台「编辑器外观」统一维护（黑白 + 彩色）；这里只选本机喜好，
                  不写入场景、不影响发布；后台调整色值后刷新即生效。
                </p>
                <div className="sp-bggrid" role="radiogroup" aria-label={tf('画布背景色')}>
                  {bgPalette.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      role="radio"
                      aria-checked={bgId === b.id}
                      aria-label={`背景 ${b.label}`}
                      title={b.label}
                      className="sp-bgswatch"
                      style={{ background: b.transparent
                        ? 'radial-gradient(120px 70px at 50% 30%, rgba(59,130,246,.35), transparent 60%), linear-gradient(180deg,#121a2b,#0d1524)'
                        : b.color }}
                      onClick={() => onBgId(b.id)}
                    >
                      <span className="sp-bgswatch__lb">{b.label}</span>
                    </button>
                  ))}
                </div>

                <div className="sp-prop__t" style={{ marginTop: 18 }}>{tf('强调色')}</div>
                <p className="sp-coord__hint" style={{ marginBottom: 12 }}>
                  影响按钮、选中框、高亮与时间轴播放头等 UI 元素。
                </p>
                <div className="sp-colors">
                  {COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className="sp-color"
                      style={{ background: c }}
                      aria-pressed={accent === c}
                      aria-label={`主题色 ${c}`}
                      onClick={() => onAccent(c)}
                    />
                  ))}
                </div>
              </>
            )}

            {tab === 'keys' && (
              <>
                <div className="sp-prop__t">{tf('空间操作')}</div>
                {SHORTCUTS.map(([label, key]) => (
                  <div className="sp-kbdrow" key={key}>
                    <span>{label}</span>
                    <code>{key}</code>
                  </div>
                ))}
              </>
            )}
          </div>
        </div>

        <div className="sp-modal__ft">
          <button className="sp-tbtn sp-tbtn--primary" onClick={onClose}>{tf('完成')}</button>
        </div>
      </div>
    </div>
  );
}
