/**
 * TwinBigScreen - 数字孪生大屏 HUD（山海鲸/DataEase 式 · 场景覆盖层）
 *
 * ★ 面板绝对定位在 3D 画布上，数据驱动。
 * ★ 交互（对齐 DataEase）：
 *   - 点击面板 → 显示 **8 个八角圆点**（四角/四边缩放）
 *   - 右侧 **放大 / 查看数据 / ⋯**(三点菜单：复制/放大/查看数据/导出为/隐藏/删除)
 *   - 标题栏拖拽移动
 */
import React, { useRef, useState } from 'react';
import { exportAnnotation } from '../exportAnnotation';
import * as echarts from '@/utils/echartsCore';
import { useBindingData } from '../binding';
import { getHudPanel } from './dashboardPanels';
import { getDataset, datasetToBinding } from '../dataset/datasetRegistry';
import { DASHBOARD_TEMPLATES, templateIndexUrl } from '../../../../admin/modules/dashboard-templates/dashboardTemplates';
import { useEditorStore } from './editorStore';
import { useShallow } from 'zustand/react/shallow';

/** 8 个八角手柄（方向 / 位置 / 光标 / 拖动时如何改变 尺寸） */
const HANDLES: { dir: string; x: number; y: number; cursor: string; moveTop: boolean; moveLeft: boolean; isCorner: boolean }[] = [
  { dir: 'nw', x: 0, y: 0, cursor: 'nwse-resize', moveTop: true, moveLeft: true, isCorner: true },
  { dir: 'n', x: 0.5, y: 0, cursor: 'ns-resize', moveTop: true, moveLeft: false, isCorner: false },
  { dir: 'ne', x: 1, y: 0, cursor: 'nesw-resize', moveTop: true, moveLeft: false, isCorner: true },
  { dir: 'e', x: 1, y: 0.5, cursor: 'ew-resize', moveTop: false, moveLeft: false, isCorner: false },
  { dir: 'se', x: 1, y: 1, cursor: 'nwse-resize', moveTop: false, moveLeft: false, isCorner: true },
  { dir: 's', x: 0.5, y: 1, cursor: 'ns-resize', moveTop: false, moveLeft: false, isCorner: false },
  { dir: 'sw', x: 0, y: 1, cursor: 'nesw-resize', moveTop: false, moveLeft: true, isCorner: true },
  { dir: 'w', x: 0, y: 0.5, cursor: 'ew-resize', moveTop: false, moveLeft: true, isCorner: false },
];

/**
 * ★ P0-8 已删除 `TwinPanelCard`（原 80 行）与仅供它使用的
 * `TwinPanel` 类型、`usePanelChart`、`PANEL_CSS`/`BORDER_CSS` 常量。
 *
 * 删除理由（代码级证据）：该卡片的渲染入口由 `panels` state 驱动，而 `panels` 初值恒为 `[]`，
 * 且**只有它自己的回调**会修改（onMove/onResize/onClose/onDuplicate 全部作用于已存在项），
 * **不存在任何"新增面板"的入口** → 该组件运行时永不渲染 = 纯死代码。
 * 附带问题：其菜单项「隐藏」实际执行的是 `onClose`（=删除），语义混用。
 *
 * 真正在用的「HUD 屏显态看板卡片」见下方 `HudScreenCard`（由标注 `screenMode==='hud'` 驱动）。
 */

/** HUD 屏显态看板卡片：屏幕空间可拖/缩放（8 角），看板内容（模板真实大屏 / 单面板图表） */
const HudScreenCard: React.FC<{ ann: any; index: number; isZh: boolean }> = ({ ann, index, isZh }) => {
  const { updateAnnotationUndo, deleteAnnotation, setSelectedIds, duplicateSelected } = useEditorStore(useShallow((s) => ({
    updateAnnotationUndo: s.updateAnnotationUndo,
    deleteAnnotation: s.deleteAnnotation,
    setSelectedIds: s.setSelectedIds,
    duplicateSelected: s.duplicateSelected,
  })));
  // ★ 几何体合并为单个 state：避免拖拽闭包读「渲染时旧值」导致"拖不动"（旧的增量式 setX 有 stale closure bug）
  const [geo, setGeo] = useState<{ x: number; y: number; w: number; h: number }>(() => ({
    x: ann.hudX ?? 28 + index * 24,
    y: ann.hudY ?? 60 + index * 20,
    w: ann.hudW ?? 300,
    h: ann.hudH ?? 190,
  }));
  const [selected, setSelected] = useState(false);
  const [fullscreen, setFullscreen] = useState(!!ann.screenTemplateId); // 模板大屏默认撑满画布
  const [more, setMore] = useState(false);
  const [showData, setShowData] = useState(false);
  // ★ persistGeo 在拖拽过程中逐帧调用，刻意不走 updateAnnotationUndo（否则每帧一条撤销记录）。
  //   整段拖拽的撤销由 startDrag 在松手时统一 pushUndo 一次。
  const persistGeo = (g: { x: number; y: number; w: number; h: number }) => useEditorStore.getState().updateAnnotation(ann.id, { hudX: g.x, hudY: g.y, hudW: g.w, hudH: g.h } as any);
  // ★ HUD 卡选中时同步到 store（让 ContextBar/PropertiesPanel 同步显示，且 duplicateSelected 能复制此 ann）
  const toggleSelected = (next?: boolean) => setSelected((s) => {
    const ns = typeof next === 'boolean' ? next : !s;
    setSelectedIds(ns ? new Set([ann.id]) : new Set());
    return ns;
  });
  const ref = useRef<HTMLDivElement>(null);
  const template = DASHBOARD_TEMPLATES.find((t) => t.id === ann.screenTemplateId);
  const def = getHudPanel(ann.screenType || 'line');
  const binding = React.useMemo(() => (ann.datasetId && getDataset(ann.datasetId) ? datasetToBinding(getDataset(ann.datasetId)!) : undefined), [ann.datasetId]);
  const { rows } = useBindingData(binding, 5000);
  const data = React.useMemo(() => {
    const nums = rows.map((r) => Number(r.raw)).filter((n) => Number.isFinite(n));
    return nums.length ? nums.slice(0, 7) : [86, 42, 128, 64, 95, 71, 60];
  }, [rows]);
  const option = React.useMemo(() => def?.buildOption(data, isZh) ?? null, [def, data, isZh]);
  React.useEffect(() => {
    if (!ref.current || !option || template) return;
    const inst = echarts.getInstanceByDom(ref.current) || echarts.init(ref.current);
    inst.setOption(option, true);
    const onResize = () => inst.resize();
    window.addEventListener('resize', onResize);
    return () => { window.removeEventListener('resize', onResize); };
  }, [ref, option, template]);

  /**
   * ★ 启动一次拖拽（标题栏移动 / 8 角缩放共用）。
   *   拖拽前抓一份 annotations 快照，松手时若真的移动过就 pushUndo —— 
   *   此前 HUD 看板拖动/缩放完全不进撤销栈，用户拖错了只能手动拖回去（第 22 轮修复）。
   */
  const startDrag = (e: React.MouseEvent, onDelta: (dx: number, dy: number) => void) => {
    e.stopPropagation();
    const snapshot = useEditorStore.getState().annotations.slice();
    let lx = e.clientX, ly = e.clientY;
    let moved = false;
    const move = (ev: MouseEvent) => {
      const dx = ev.clientX - lx, dy = ev.clientY - ly;
      if (dx || dy) moved = true;
      onDelta(dx, dy);
      lx = ev.clientX; ly = ev.clientY;
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      if (moved) useEditorStore.getState().pushUndo(snapshot);
    };
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
  };

  return (
    <div onClick={() => toggleSelected()} style={fullscreen ? { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, background: '#020a16', border: '1px solid rgba(64,158,255,0.4)', zIndex: 90, display: 'flex', flexDirection: 'column' } : { position: 'absolute', left: geo.x, top: geo.y, width: geo.w, height: geo.h, background: 'rgba(11,40,78,0.78)', border: `1px solid ${selected ? '#36cfc9' : 'rgba(64,158,255,0.5)'}`, boxShadow: selected ? '0 0 0 2px rgba(54,207,201,0.4)' : '0 4px 18px rgba(0,0,0,0.45)', borderRadius: 8, display: 'flex', flexDirection: 'column', zIndex: 20, userSelect: 'none' }}>
      <div onClick={(e) => e.stopPropagation()} onMouseDown={(e) => startDrag(e, (dx, dy) => setGeo((g) => { const nx = Math.max(0, g.x + dx), ny = Math.max(0, g.y + dy); const ng = { ...g, x: nx, y: ny }; persistGeo(ng); return ng; }))} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '5px 8px', background: 'rgba(8,28,56,0.8)', color: '#8fd3ff', fontSize: 12, fontWeight: 600, cursor: 'move' }}>
        <span style={{ width: 4, height: 12, background: '#36cfc9', borderRadius: 2, display: 'inline-block' }} />
        <span style={{ flex: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{ann.title || template?.name || def?.labelZh || '看板'}</span>
        {/* ★ 标题栏三按钮：放大 / 查看数据 / 三点菜单（与 TwinPanelCard 对齐；删除走菜单） */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 3, color: '#8fd3ff' }} onClick={(e) => e.stopPropagation()}>
          <button title={isZh ? '放大' : 'Zoom'} style={{ background: 'transparent', border: 'none', color: '#8fd3ff', fontSize: 13, cursor: 'pointer', padding: '0 3px' }} onClick={(e) => { e.stopPropagation(); setFullscreen((v) => !v); }}>{fullscreen ? '⤡' : '⤢'}</button>
          <button title={isZh ? '查看数据' : 'View data'} style={{ background: 'transparent', border: 'none', color: '#8fd3ff', fontSize: 13, cursor: 'pointer', padding: '0 3px' }} onClick={(e) => { e.stopPropagation(); setShowData(true); }}>⊟</button>
          <div style={{ position: 'relative' }}>
            <button title="⋯" style={{ background: 'transparent', border: 'none', color: '#8fd3ff', fontSize: 14, cursor: 'pointer', padding: '0 3px', lineHeight: 1 }} onClick={(e) => { e.stopPropagation(); setMore((v) => !v); }}>⋯</button>
            {more && (
              <div style={{ position: 'absolute', right: 0, top: 20, background: '#0a1e38', border: '1px solid rgba(64,158,255,0.5)', borderRadius: 6, padding: 4, minWidth: 120, zIndex: 60, boxShadow: '0 6px 20px rgba(0,0,0,0.5)' }}
                onClick={(e) => e.stopPropagation()}>
                {([
                  [isZh ? '复制' : 'Copy', () => duplicateSelected()],
                  [isZh ? '放大' : 'Zoom', () => setFullscreen((v) => !v)],
                  [isZh ? '查看数据' : 'View data', () => setShowData(true)],
                  [isZh ? '导出为' : 'Export as', () => exportAnnotation(ann)],
                  [isZh ? '隐藏' : 'Hide', () => updateAnnotationUndo(ann.id, { visible: false } as any, 'visible')],
                  [isZh ? '删除' : 'Delete', () => deleteAnnotation(ann.id)],
                ] as [string, () => void][]).map(([label, fn]) => (
                  <div key={label} onClick={() => { fn(); setMore(false); }} style={{ color: label === (isZh ? '删除' : 'Delete') ? '#ff6b6b' : '#d6ecff', fontSize: 12, padding: '5px 8px', borderRadius: 4, cursor: 'pointer', whiteSpace: 'nowrap' }}
                    onMouseEnter={(e) => (e.currentTarget.style.background = 'rgba(64,158,255,0.2)')}
                    onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}>
                    {label}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
      <div style={{ flex: 1, minHeight: 0, overflow: 'hidden', position: 'relative' }}>
        {showData ? (
          <div style={{ position: 'absolute', inset: 0, padding: 8, overflow: 'auto', color: '#cfe6ff', fontSize: 11 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <span style={{ color: '#8fd3ff', fontWeight: 600 }}>{isZh ? '数据' : 'Data'}</span>
              <button title={isZh ? '返回图表' : 'Back to chart'} style={{ background: 'transparent', border: '1px solid rgba(64,158,255,0.35)', color: '#8fd3ff', fontSize: 10, padding: '1px 6px', borderRadius: 3, cursor: 'pointer' }} onClick={(e) => { e.stopPropagation(); setShowData(false); }}>← {isZh ? '图表' : 'Chart'}</button>
            </div>
            {rows.length === 0 ? <div style={{ color: '#8fa3cc' }}>{isZh ? '暂无绑定数据(用 mock)' : 'No bound data (mock)'}</div>
              : (<table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <tbody>
                    {rows.slice(0, 14).map((r: any, i: number) => (
                      <tr key={i}>
                        <td style={{ padding: '2px 4px', color: '#8fa3cc' }}>{r.label}</td>
                        <td style={{ padding: '2px 4px', color: '#36cfc9', textAlign: 'right' }}>{r.value}{r.unit ? ` ${r.unit}` : ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>)}
          </div>
        ) : template
          ? <iframe src={templateIndexUrl(template)} title={template.name} style={{ width: '100%', height: '100%', border: 'none' }} />
          : <div ref={ref} style={{ position: 'absolute', inset: 0 }} />}
      </div>
      {/* ★ 8 个八角圆点手柄（选中时显示，四角/四边缩放）★ 函数式 setGeo 修复拖不动 */}
      {selected && HANDLES.map((hh) => (
        <div
          key={hh.dir}
          onClick={(e) => e.stopPropagation()} // 防手柄点击把选中态翻掉（手柄消失）
          onMouseDown={(e) => startDrag(e, (dx, dy) => setGeo((g) => {
            let { x: nx, y: ny, w: nw, h: nh } = g;
            if (hh.moveTop) { ny += dy; nh -= dy; }
            if (hh.moveLeft) { nx += dx; nw -= dx; }
            if (hh.dir.includes('s')) nh += dy;
            if (hh.dir.includes('e')) nw += dx;
            if (nw < 120) nw = 120; if (nh < 80) nh = 80;
            if (nx < 0) nx = 0; if (ny < 0) ny = 0;
            const ng = { x: nx, y: ny, w: nw, h: nh };
            persistGeo(ng);
            return ng;
          }))}
          style={{ position: 'absolute', left: `${hh.x * 100}%`, top: `${hh.y * 100}%`, width: 10, height: 10, marginLeft: -5, marginTop: -5, background: '#fff', border: '2px solid #36cfc9', borderRadius: '50%', cursor: hh.cursor, boxShadow: '0 0 6px rgba(0,0,0,0.6)', zIndex: 10 }}
        />
      ))}
    </div>
  );
};

/**
 * 数字孪生大屏 HUD 覆盖层。
 *
 * ★ P0-8：移除 `binding` / `datasetId` 两个 prop——它们原先只被已删除的
 * `TwinPanelCard` 消费（`dsBinding`/`rows`/`data` 全为死路径），移除后调用方
 * （EditorCanvas）也不再需要传参，消除"传了没用的 prop"这一隐性契约。
 * HUD 卡片的数据取自各自标注（`ann`）自身的绑定/数据集。
 */
export const TwinBigScreen: React.FC<{ isZh?: boolean }> = ({ isZh = true }) => {
  /**
   * ★ P0-8：已移除「浮动面板」整条死路径。
   * 原 `panels` state 初值恒为 `[]`，且**只有 TwinPanelCard 自身的回调**会改它
   * （onMove/onResize/onClose/onDuplicate 全部作用于已存在项），**没有任何入口能新增面板**
   * → `views` 恒为空 → `TwinPanelCard` 与其工具条（⤢/⊗/⋯/菜单/8 手柄）**运行时永不渲染**，
   * 属纯死代码（且「隐藏」菜单项还误接了删除语义）。现只保留真正在用的 HUD 屏显态卡片。
   */
  // ★ HUD 屏显态看板：读取标注中 screenMode='hud' 的看板，渲染为屏幕空间可拖/缩放卡片
  const { annotations } = useEditorStore(useShallow((s) => ({ annotations: s.annotations })));
  const hudScreens = annotations.filter((a) => (a as any).type === 'screen' && (a as any).screenMode === 'hud');

  return (
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden', zIndex: 40 }}>
      {/* HUD 屏显态看板（屏幕空间可拖/缩放卡片）★ 必须包 pointerEvents:auto 否则被外层 none 吞掉鼠标事件 */}
      {hudScreens.map((a, i) => (
        <div key={a.id} style={{ pointerEvents: 'auto' }}>
          <HudScreenCard ann={a} index={i} isZh={isZh} />
        </div>
      ))}
    </div>
  );
};

export default TwinBigScreen;
