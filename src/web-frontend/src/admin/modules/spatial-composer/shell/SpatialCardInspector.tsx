/**
 * 右栏 · 标签卡属性（空间编辑器专用壳）
 *
 * ★ 为什么要有这一份（2026-11-10 审查结论）：
 *   空间编辑器右栏是**深色玻璃 + sp-* 控件**（`.sp-prop / .sp-field / .sp-input / .sp-kv`），
 *   而原先把 scene-composer 的 `CardInspector`（浅色 `.sc-*` + antd 小尺寸控件）直接塞进来，
 *   结果是「选中卡片，右栏突然变成一块白底表单（24px 高的小控件 + 8 处 .sc-field）」——
 *   实测 15 个 antd 控件、23 处白底块，与面板/底模/航点的右栏完全不是一套。
 *   所以这里只重写**壳**（同一套 sp-* 标记与页签），字段语义/写盘口径完全复用：
 *   `KIND_LABEL` 来自 scene-composer/CardInspector，坐标换算用 types 里的 cardWorldAnchor /
 *   worldToInstanceAnchor，patch 走同一个 `updateCard`。
 *
 * 结构规范与面板一致：页签（内容 / 呈现）→ 分组（对象 → 内容 → 读数 / 尺寸与呈现）→ 底部操作条。
 */
import { useEffect, useRef, useState } from 'react';
import { KIND_LABEL } from '../../scene-composer/components/CardInspector';
import { SpatialCoords } from './SpatialCoords';
import { cardWorldAnchor, worldToInstanceAnchor, MAX_CARDS_PER_INSTANCE, type SceneCard, type SceneCardKind, type SceneInstance } from '../../scene-composer/types';
import { tf } from '@/i18n/dict';

const KIND_OPTIONS = Object.keys(KIND_LABEL) as SceneCardKind[];

type Tab = 'object' | 'content' | 'presentation';

export function SpatialCardInspector({
  card,
  total,
  instances = [],
  onPatch,
  onSnap,
  onDelete,
}: {
  card: SceneCard;
  total: number;
  instances?: SceneInstance[];
  onPatch: (patch: Partial<SceneCard>) => void;
  /** ★ 2026-11-26：把圆点吸到卡片附近的真实表面（与卡上 pin 图标同一执行器） */
  onSnap?: () => void;
  onDelete: () => void;
}) {
  const [tab, setTab] = useState<Tab>('object');
  const tabsRef = useRef<HTMLDivElement | null>(null);
  // 切卡/切页签后回到顶部：右栏 body 是滚动容器，子组件自己负责这一步
  useEffect(() => {
    const body = tabsRef.current?.closest('.sp-panel__body') as HTMLElement | null;
    if (body) body.scrollTop = 0;
  }, [tab, card.id]);
  // ★ 就地编辑会直接改文档；标题框必须跟着文档走，否则右栏还显示旧标题（2026-11-13 实测）
  const [titleDraft, setTitleDraft] = useState(card.title ?? '');
  useEffect(() => { setTitleDraft(card.title ?? ''); }, [card.title, card.id]);
  const supportsText = card.kind === 'text' || card.kind === 'reminder' || card.kind === 'alert';
  const isGauge = card.kind === 'gauge';
  const isTableish = card.kind === 'table' || card.kind === 'entity';
  const rowsText = (card.content?.rows ?? []).map((r) => r.cells.join(' | ')).join('\n');

  /** 挂载切换：先取当前世界坐标再换算口径 —— 视觉不动（与内核 CardInspector 同一语义） */
  const changeMount = (value: string) => {
    const world = cardWorldAnchor(card, instances);
    const inst = value === '__scene__' ? null : instances.find((it) => it.instanceId === value) ?? null;
    onPatch({ instanceId: inst ? inst.instanceId : null, anchor: worldToInstanceAnchor(world, inst) });
  };

  const seg = <T extends string>(opts: Array<{ value: T; label: string }>, cur: T, onPick: (v: T) => void) => (
    <div className="sp-seg">
      {opts.map((o) => (
        <button
          key={o.value}
          type="button"
          className={`sp-chipbtn${cur === o.value ? ' is-on' : ''}`}
          aria-pressed={cur === o.value}
          onClick={() => onPick(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );

  return (
    <>
      <div className="sp-rpane-tabs sp-rpane-tabs--panel" ref={tabsRef} role="tablist" aria-label={tf('标签卡页签')}>
        {([['object', '对象'], ['content', '内容'], ['presentation', '呈现']] as Array<[Tab, string]>).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className="sp-rpane-tab" onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
        <span className="sp-rpane-ctx" title={tf('当前场景卡片数 / 上限')}>{tf('标签卡')} {total}/240</span>
      </div>

      {tab === 'object' && (
        <>
          <SpatialCoords cardId={card.id} defaultOpen />
          <div className="sp-prop">
            <div className="sp-prop__t">{tf('对象')}</div>
            <div className="sp-field">
              <label>{tf('类型')}</label>
              <select className="sp-input" value={card.kind} onChange={(e) => onPatch({ kind: e.target.value as SceneCardKind })}>
                {KIND_OPTIONS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
              </select>
            </div>
            <div className="sp-field">
              <label>{tf('标题')}</label>
              <input
                className="sp-input"
                value={titleDraft}
                placeholder={tf('留空则不显示标题条')}
                maxLength={32}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={() => { const v = titleDraft; if (v !== (card.title ?? '')) onPatch({ title: v }); }}
                onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
              />
            </div>
            <div className="sp-field">
              <label>{tf('挂载')}</label>
              <select className="sp-input" value={card.instanceId ?? '__scene__'} onChange={(e) => changeMount(e.target.value)}>
                <option value="__scene__">{tf('场景级（固定在世界坐标）')}</option>
                {instances.map((it) => <option key={it.instanceId} value={it.instanceId}>{`${it.alias || tf('未命名设备')}（${tf('跟随设备')}）`}</option>)}
              </select>
            </div>
            {card.instanceId && <p className="sp-coord__hint" title={tf('坐标是实例局部坐标，移动设备时卡片跟随。')}>{tf('挂实例：坐标随设备移动。')}</p>}
          </div>
        </>
      )}

      {tab === 'content' && (
        <>
          {(supportsText || isTableish || isGauge) && (
            <div className="sp-prop">
              <div className="sp-prop__t">{isGauge ? tf('读数') : isTableish ? tf('内容行') : tf('正文')}</div>
              {supportsText && (
                <div className="sp-field">
                  <label>{tf('正文')}</label>
                  <textarea
                    className="sp-textarea"
                    value={card.text ?? ''}
                    placeholder={tf('卡片正文')}
                    onChange={(e) => onPatch({ text: e.target.value })}
                    onBlur={(e) => { if (e.target.value !== (card.text ?? '')) onPatch({ text: e.target.value }); }}
                  />
                </div>
              )}
              {isGauge && (
                <>
                  <div className="sp-field">
                    <label>{tf('单位')}</label>
                    <input
                      className="sp-input"
                      defaultValue={card.unit ?? ''}
                      placeholder="℃ / % / t"
                      maxLength={8}
                      onBlur={(e) => { if (e.target.value !== (card.unit ?? '')) onPatch({ unit: e.target.value }); }}
                      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                    />
                  </div>
                  {/* ★ 两个阈值各占一行（此前挤在一行用 "!" / "!!" 当轴标，看不懂） */}
                  {([['注意阈值', 0, 'warn'], ['异常阈值', 1, 'fault']] as Array<[string, 0 | 1, string]>).map(([label, idx, key]) => (
                    <div className="sp-field" key={key}>
                      <label>{tf(label)}</label>
                      <input
                        className="sp-input"
                        type="text"
                        inputMode="decimal"
                        defaultValue={String(card.content?.thresholds?.[idx] ?? '')}
                        key={`th${idx}-${card.id}`}
                        onBlur={(e) => {
                          const v = Number(e.target.value);
                          if (!Number.isFinite(v)) return;
                          const th = card.content?.thresholds;
                          onPatch({
                            content: {
                              ...(card.content ?? {}),
                              thresholds: idx === 0 ? [v, th?.[1] ?? v] : [th?.[0] ?? v, v],
                            },
                          });
                        }}
                        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                      />
                    </div>
                  ))}
                </>
              )}
              {isTableish && (
                <>
                  <div className="sp-field">
                    <label>{tf('每行一条（列用竖线 | 分隔）')}</label>
                    <textarea
                      className="sp-textarea"
                      style={{ minHeight: 96 }}
                      value={rowsText}
                      placeholder={'序号 | 点检标准名称 | 设备名称 | 状态\n1 | 辊道电机异音检查 | R2后侧导辊 | 正常'}
                      onChange={(e) => {
                        const rows = e.target.value
                          .split('\n')
                          .map((line) => line.split('|').map((cell) => cell.trim()))
                          .filter((cells) => cells.some((c) => c))
                          .map((cells) => ({ cells }));
                        onPatch({ content: { ...(card.content ?? {}), rows } });
                      }}
                    />
                  </div>
                  <p className="sp-coord__hint" title={tf('状态列写「正常 / 注意 / 异常」会自动上四色胶囊。')}>{tf('状态列填 正常/注意/异常 会自动上色。')}</p>
                </>
              )}
            </div>
          )}
        </>
      )}

      {tab === 'presentation' && (
        <>
          <div className="sp-prop">
            <div className="sp-prop__t">{tf('尺寸与呈现')}</div>
            <div className="sp-field">
              <label title={tf('屏幕像素尺寸，恒定清晰（不随距离变糊）')}>{tf('尺寸（像素）')}</label>
              <div className="sp-coord__row">
                <span className="sp-coord__cells">
                  <span className="sp-cell">
                    <input
                      type="text" inputMode="numeric"
                      defaultValue={String(card.sizePx.w)}
                      key={`w-${card.id}`}
                      onBlur={(e) => { const v = Math.round(Number(e.target.value)); if (Number.isFinite(v)) onPatch({ sizePx: { ...card.sizePx, w: Math.max(24, Math.min(1200, v)) } }); }}
                      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                      aria-label={tf('宽')}
                    />
                    <span className="sp-cell__ax">{tf('宽')}</span>
                  </span>
                  <span className="sp-cell">
                    <input
                      type="text" inputMode="numeric"
                      defaultValue={String(card.sizePx.h)}
                      key={`h-${card.id}`}
                      onBlur={(e) => { const v = Math.round(Number(e.target.value)); if (Number.isFinite(v)) onPatch({ sizePx: { ...card.sizePx, h: Math.max(24, Math.min(1200, v)) } }); }}
                      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                      aria-label={tf('高')}
                    />
                    <span className="sp-cell__ax">{tf('高')}</span>
                  </span>
                </span>
              </div>
            </div>
            <div className="sp-field">
              <label title={tf('数值越大，拥挤时越优先占位')}>{tf('优先级')}</label>
              <input
                className="sp-input"
                type="number" min={0} max={100} step={5}
                defaultValue={String(card.priority)}
                key={`p-${card.id}`}
                onBlur={(e) => { const v = Math.round(Number(e.target.value)); if (Number.isFinite(v)) onPatch({ priority: Math.max(0, Math.min(100, v)) }); }}
                onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
              />
            </div>
            <div className="sp-field">
              <label>{tf('定位')}</label>
              {seg<SceneCard['placement']>([
                { value: 'world', label: tf('固定（贴墙）') },
                { value: 'billboard', label: tf('跟随镜头') },
                { value: 'screen-edge', label: tf('屏幕边缘') },
              ], card.placement, (v) => onPatch({ placement: v }))}
              {onSnap && (
                <button className="sp-btn sp-btn--ghost" style={{ marginTop: 8 }} onClick={onSnap} title={tf('把引线圆点吸到卡片附近的模型表面（卡的位置不变）')}>
                  {tf('把圆点吸到模型表面')}
                </button>
              )}
              {/* ★ 2026-11-26 语义更新：固定 = 卡片中心钉在**世界**同一侧（偏移写 offsetWorld），
                  转镜头有视差；三态差别仍在可见性（遮挡/背后/贴边）。 */}
              <p className="sp-coord__hint" style={{ marginTop: 6 }}>
                固定＝卡片钉在模型的同一侧，转镜头有视差（不再绕圆点摆）；跟随镜头＝无视遮挡、转到模型背后也始终可见；屏幕边缘＝锚点出画面时贴边显示并引线指回。
              </p>
            </div>
            <div className="sp-field">
              <label>{tf('被挡时')}</label>
              {card.placement === 'billboard' ? (
                <p className="sp-coord__hint" style={{ margin: 0 }}>
                  {tf('「跟随镜头」无视遮挡，此项不生效')}
                </p>
              ) : (
                seg<SceneCard['occlusion']>([
                  { value: 'dim', label: tf('淡显') },
                  { value: 'hide', label: tf('收起') },
                  { value: 'none', label: tf('不动') },
                ], card.occlusion, (v) => onPatch({ occlusion: v }))
              )}
            </div>
            <p className="sp-coord__hint" title={tf('遮挡只对真实网格/墙体/设备包围盒生效；纯点云不写深度，挡不住卡片（物理边界）。')}>{tf('仅对网格/墙体生效（点云不写深度）。')}</p>
          </div>
        </>
      )}

      <div className="sp-prop sp-prop--foot">
        {/* ★ 2026-11-13 右栏收敛：去掉"共 N 张卡/小技巧"两段叙述（卡上已有操作提示），
            只留**可操作**的告警；删除改成右下角小字按钮，避免和"改内容"混在一起 */}
        {!card.text && !card.content && (
          <p className="sp-coord__hint" style={{ marginBottom: 8 }}>
            ⚠ {tf('这张卡还没有内容/绑定：发布时会被剔除。')}
          </p>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="sp-btn sp-btn--ghost"
            style={{ width: 'auto', flex: 'none', height: 26, padding: '0 10px', fontSize: 12, color: 'var(--sp-danger, #ef4444)', borderColor: 'transparent' }}
            onClick={onDelete}
            title={`${tf('删除卡片（Ctrl+Z 可撤销）')} · ${tf('单实例上限')} ${MAX_CARDS_PER_INSTANCE}`}
          >
            {tf('删除卡片')}
          </button>
        </div>
      </div>
    </>
  );
}
