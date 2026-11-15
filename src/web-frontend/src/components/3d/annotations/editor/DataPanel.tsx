/**
 * DataPanel - 「数据看板」Tab（页签：单块看板 / 模板大屏）
 *
 * ★ 单块看板：那 6 块看板（维保工单趋势/监控概况/维保分析/实时监控/访客趋势/设备告警），
 *   左右布局卡片 + 真实小图预览，可拖拽到画布。
 * ★ 模板大屏：/admin/dashboard-templates 总库（可滚动，模板多能左右滑）。
 * ★ 3D世界坐标：在标注「高级」页签开启（跟随鼠标定位+点击锁定）。
 */
import React, { useRef, useState } from 'react';
import * as echarts from '@/utils/echartsCore';
import { useEditorStore } from './editorStore';
import { useShallow } from 'zustand/react/shallow';
import { getHudPanel, listHudPanels, type HudPanelDef } from './dashboardPanels';
import { useBindingData } from '../binding';
import { getDataset, listDatasets, datasetToBinding } from '../dataset/datasetRegistry';
import { DASHBOARD_TEMPLATES, templatePosterUrl } from '../../../../admin/modules/dashboard-templates/dashboardTemplates';
import { tf } from '@/i18n/dict';

/** 6 块单块看板模板（title + 图表类型 + 数据源） */
const SINGLE_BOARDS: { title: string; type: string; datasetId?: string }[] = [
  { title: tf('维保工单新增趋势'), type: 'line', datasetId: 'maintenance' },
  { title: tf('监控设备概况'), type: 'donut', datasetId: 'device-monitor' },
  { title: tf('维保情况分析'), type: 'bar', datasetId: 'maintenance' },
  { title: tf('实时监控'), type: 'gauge', datasetId: 'device-monitor' },
  { title: tf('访客趋势'), type: 'bar', datasetId: 'visitor-flow' },
  { title: tf('设备告警趋势'), type: 'donut', datasetId: 'device-monitor' },
];

/** 单块小图（自含 hook，保证循环安全） */
const MiniBoard: React.FC<{ title: string; type: string; datasetId?: string }> = ({ type, datasetId }) => {
  const ref = useRef<HTMLDivElement>(null);
  const binding = React.useMemo(() => (datasetId && getDataset(datasetId) ? datasetToBinding(getDataset(datasetId)!) : undefined), [datasetId]);
  const { rows } = useBindingData(binding, 5000);
  const nums = rows.map((r: any) => Number(r.raw)).filter((n: number) => Number.isFinite(n));
  const data = React.useMemo(() => (nums.length ? nums.slice(0, 7) : [86, 42, 128, 64, 95, 71, 60]), [rows]);
  const def: HudPanelDef | undefined = getHudPanel(type);
  const option = React.useMemo(() => def?.buildOption(data, true) ?? null, [def, data]);
  React.useEffect(() => {
    if (!ref.current || !option) return;
    const inst = echarts.getInstanceByDom(ref.current) || echarts.init(ref.current);
    inst.setOption(option, true);
    const onResize = () => inst.resize();
    window.addEventListener('resize', onResize);
    return () => { window.removeEventListener('resize', onResize); };
  }, [ref, option]);
  return <div ref={ref} style={{ width: '100%', height: 74, minHeight: 0 }} />;
};

export const DataPanel: React.FC = () => {
  const { isZh, addHudScreen, annotations, selectedIds, updateAnnotationUndo } = useEditorStore(useShallow((s) => ({
    isZh: s.isZh, addHudScreen: s.addHudScreen, annotations: s.annotations, selectedIds: s.selectedIds, updateAnnotationUndo: s.updateAnnotationUndo,
  })));
  const [tab, setTab] = useState<'boards' | 'templates'>('boards');
  const selectedScreen = annotations.find((a) => a.id === Array.from(selectedIds)[0] && a.type === 'screen');

  // ★ 看板默认 HUD 可编辑覆盖卡（8角+全屏）；世界锚定在「高级」开启
  const beginBoard = (b: { title: string; type: string; datasetId?: string }) => addHudScreen({ screenType: b.type, datasetId: b.datasetId, title: b.title }, { x: 120, y: 90 });
  const beginTemplate = (id: string) => addHudScreen({ screenTemplateId: id, title: DASHBOARD_TEMPLATES.find((t) => t.id === id)?.name }, { x: 120, y: 90 });

  const card: React.CSSProperties = { borderRadius: 6, padding: 6, cursor: 'grab', color: '#d6ecff', display: 'flex', flexDirection: 'column', gap: 3, border: '1px solid rgba(64,158,255,0.35)', background: 'rgba(20,44,80,0.55)', transition: 'all .15s', userSelect: 'none' };
  const tabBtn = (on: boolean): React.CSSProperties => ({ flex: 1, padding: '7px 6px', borderRadius: '6px 6px 0 0', border: '1px solid transparent', background: on ? 'rgba(54,207,201,0.15)' : 'transparent', color: on ? '#36cfc9' : '#8fa3cc', fontSize: 12, cursor: 'pointer', fontWeight: on ? 700 : 400 });

  return (
    <div className="aeed-data-panel" style={{ padding: 8 }}>
      {/* 页签 */}
      <div style={{ display: 'flex', gap: 4, borderBottom: '1px solid rgba(64,158,255,0.2)', marginBottom: 8 }}>
        <button style={tabBtn(tab === 'boards')} onClick={() => setTab('boards')}>{isZh ? '单块看板' : 'Boards'}</button>
        <button style={tabBtn(tab === 'templates')} onClick={() => setTab('templates')}>{isZh ? '模板大屏' : 'Big screens'}</button>
      </div>

      {/* 单块看板：左右布局卡片 + 真实小图 */}
      {tab === 'boards' && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, overflow: 'auto', maxHeight: '66vh' }}>
          {SINGLE_BOARDS.map((b, i) => (
            <button key={i} draggable onDragStart={(e) => { e.dataTransfer.setData('application/json', JSON.stringify({ source: 'board', type: b.type, datasetId: b.datasetId, title: b.title })); }} onClick={() => beginBoard(b)} style={card} title={isZh ? '拖到画布或点击即创建 HUD 看板' : 'Drag to canvas or click to create'}>
              <div style={{ fontSize: 11, fontWeight: 600, color: '#8fd3ff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{b.title}</div>
              <MiniBoard title={b.title} type={b.type} datasetId={b.datasetId} />
            </button>
          ))}
        </div>
      )}

      {/* 模板大屏：总库，可滚动 */}
      {tab === 'templates' && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, overflow: 'auto', maxHeight: '66vh' }}>
          {DASHBOARD_TEMPLATES.map((t) => (
            <button key={t.id} draggable onDragStart={(e) => { e.dataTransfer.setData('application/json', JSON.stringify({ source: 'template', screenTemplateId: t.id, title: t.name })); }} onClick={() => beginTemplate(t.id)} title={t.description} style={{ ...card, padding: 4 }}>
              <img src={templatePosterUrl(t)} alt={t.name} style={{ width: '100%', height: 46, objectFit: 'cover', borderRadius: 4 }} onError={(e) => ((e.target as HTMLImageElement).style.display = 'none')} />
              <div style={{ fontSize: 10, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{t.name}</div>
            </button>
          ))}
        </div>
      )}

      {/* ★ 选中屏：内联内容编辑器（真正的看板/大屏内容编辑入口） */}
      {selectedScreen && (
        <div style={{ marginTop: 16, padding: 12, background: 'rgba(64,158,255,0.06)', border: '1px solid rgba(64,158,255,0.3)', borderRadius: 8 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#9fc2ff', marginBottom: 2 }}>🎛️ {isZh ? '当前看板内容' : 'Selected dashboard'}</div>
          <div style={{ fontSize: 11, color: '#8fa3cc', marginBottom: 10 }}>{selectedScreen.title || selectedScreen.id}</div>

          <Field label={isZh ? '图表类型' : 'Chart'}>
            <select value={(selectedScreen.screenType as string) || 'line'} onChange={(e) => updateAnnotationUndo(selectedScreen.id, { screenType: e.target.value } as any, 'screenType')} style={sel}>
              {listHudPanels().map((p) => <option key={p.type} value={p.type}>{isZh ? p.labelZh : p.labelEn}</option>)}
            </select>
          </Field>
          <Field label={isZh ? '数据绑定' : 'Dataset'}>
            {/* ★ 同时写 datasetId：3D 世界坐标看板（screenRenderer / TwinBigScreen）读的是 datasetId，
                   只写 binding 会导致「这里换了数据集、画布上看板还是旧数据」 */}
            <select value={(selectedScreen.datasetId as string) || ''} onChange={(e) => { const ds = getDataset(e.target.value); if (ds) updateAnnotationUndo(selectedScreen.id, { datasetId: ds.id, binding: datasetToBinding(ds) } as any, 'datasetId'); }} style={sel}>
              <option value="">{isZh ? '（mock/无）' : '(mock/none)'}</option>
              {listDatasets().map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </Field>
          <Field label={isZh ? '大屏模板' : 'Screen'}>
            <select value={(selectedScreen.screenTemplateId as string) || ''} onChange={(e) => updateAnnotationUndo(selectedScreen.id, { screenTemplateId: e.target.value || undefined } as any, 'screenTemplateId')} style={sel}>
              <option value="">{isZh ? '（单图看板）' : '(single chart)'}</option>
              {DASHBOARD_TEMPLATES.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Field>

          <div style={{ fontSize: 11, color: '#6b86b3', marginTop: 4 }}>
            {isZh ? '拖拽标题栏/卡片调整位置；世界坐标在「高级」Tab 切换。' : 'Drag the card to move; toggle world coords in the "高级" tab.'}
          </div>
        </div>
      )}
    </div>
  );
};

const sel: React.CSSProperties = { width: '100%', background: 'var(--aeed-input-bg, #0a1a30)', color: 'var(--aeed-text, #d6ecff)', border: '1px solid var(--aeed-border, rgba(64,158,255,0.35))', borderRadius: 5, padding: '6px 8px', fontSize: 12, outline: 'none', boxSizing: 'border-box' };
const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 9 }}>
    <span style={{ width: 64, flexShrink: 0, fontSize: 12, color: 'var(--aeed-muted, #8fa3cc)' }}>{label}</span>
    <div style={{ flex: 1 }}>{children}</div>
  </div>
);

export default DataPanel;
