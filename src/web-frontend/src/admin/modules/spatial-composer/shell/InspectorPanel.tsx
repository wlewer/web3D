/**
 * 右栏：按选中对象类型切换的「极简属性」
 * —— 设计依据：OK编辑器核心设计 §3.4；信息布局按「对象 → 内容 → 交互 → 尺寸 → 数据」五段
 *
 * ★ 为什么要分段（用户诉求「右侧面板主要对应怎样的信息布局」）：
 *   一块屏在空间里的信息可以分五层，混在一起就会出现"改文案时撞上数据源表单"。
 *    ① 对象：我在改谁（类型/标题/挂载）—— 坐标/朝向统一在左栏底部「空间坐标」，此处不重复显示
 *    ② 内容：这块屏上**显示什么**（图片/视频/文字）
 *    ③ 交互：点它**会发生什么**（开网页 / 镜头飞到航点）
 *    ④ 尺寸：它在空间里**多大**、走贴片还是浮层
 *    ⑤ 数据：数字从哪来（业务看板 → 一律外部接管）
 *
 * ★ 三条硬边界：极简（不长业务表单）、数据隔离（只给"前往配置"）、底模只读。
 */
import { useEffect, useState } from 'react';
import { message } from 'antd';
import { useComposer } from '../../scene-composer/store';
import { fetchDatasourceOptions, uploadNoteImage, uploadNoteVideo, type DatasourceOption } from '../../scene-composer/api';
import type { PanelClickAction, ScenePanel } from '../../scene-composer/types';
import { Ic } from './icons';
import { tf } from '@/i18n/dict';

interface Props {
  selectedPanelId: string | null;
  /** 选中航点（时间轴/画布点数字牌）→ 右栏直接改机位数值，修正"拖不准"的问题 */
  waypointId?: string | null;
  onUpdateWaypointPose?: () => void;
  onDeleteWaypoint?: () => void;
  /** 「试一下」：立即执行该面板配置的点击动作（与画布交互预览同一执行器） */
  onTestInteraction: (panelId: string) => void;
  /** 底模锁定态（true = 世界基准不可动）与切换（解锁后纠偏，完成建议锁回） */
  roomLocked?: boolean;
  onToggleRoomLock?: (locked: boolean) => void;
  /** 从模型库选择 / 更换空间底模 */
  onPickRoom?: () => void;
  /** 底模快速纠偏：倒立校正 / 恢复朝向 / 回到模型自带机位 */
  onFlipRoom?: () => void;
  onResetRoomOrientation?: () => void;
  onResetToModelCamera?: () => void;
  /** ★ 2026-11-27 默认机位（展厅入口视角）：记录当前 / 回到 / 清除 */
  onRecordDefaultCamera?: () => void;
  onGotoDefaultCamera?: () => void;
  onClearDefaultCamera?: () => void;
  /** ★ 右栏页签化（2026-11-09）：'base' 只显示底模信息；'overview' 只显示场景概览 */
  section?: 'all' | 'base' | 'overview';
}

const PANEL_LABEL: Record<string, string> = {
  kpi: '指标面板', line: '折线面板', table: '表格面板', status: '状态面板',
  image: '海报（图片面板）', video: '视频面板', sign: '展签面板', web: '网页面板（可交互）',
};

const ACTION_LABEL: Record<PanelClickAction, string> = {
  none: '无（仅选中）',
  openUrl: '打开网页（新窗口）',
  focusWaypoint: '镜头飞到航点',
};

export function InspectorPanel({ selectedPanelId, waypointId = null, onUpdateWaypointPose, onDeleteWaypoint, onTestInteraction, roomLocked = true, onToggleRoomLock, onPickRoom, onFlipRoom, onResetRoomOrientation, onResetToModelCamera, onRecordDefaultCamera, onGotoDefaultCamera, onClearDefaultCamera, section = 'all' }: Props) {
  const { doc, selected, updateAlias, removeInstance, updatePanel, removePanel, commit } = useComposer();
  const panel = selectedPanelId ? doc.panels.find((p) => p.id === selectedPanelId) ?? null : null;
  const base = doc.room?.model;

  /* ---------------- 选中巡航航点（优先于实例/底模） ---------------- */
  const wpIdx = waypointId ? (doc.cruise?.waypoints ?? []).findIndex((w) => w.id === waypointId) : -1;
  const wp = wpIdx >= 0 ? doc.cruise?.waypoints?.[wpIdx] : undefined;
  if (wp) {
    const patchWp = (patch: Partial<typeof wp>) =>
      commit((d) => ({
        ...d,
        cruise: { ...(d.cruise ?? { enabled: false, intervalMs: 3000 }), waypoints: (d.cruise?.waypoints ?? []).map((w, i) => (i === wpIdx ? { ...w, ...patch } : w)) },
      }));
    const vec = (v: number[], i: number) => (Array.isArray(v) ? v[i] : 0);
    const setVec = (which: 'position' | 'target', axis: number, val: number) => {
      const cur: [number, number, number] = [vec(wp[which], 0), vec(wp[which], 1), vec(wp[which], 2)];
      cur[axis] = Number(val.toFixed(3));
      patchWp({ [which]: cur } as Partial<typeof wp>);
    };
    return (
      <>
        <div className="sp-prop">
          <div className="sp-prop__t">{tf('巡航航点')}</div>
          <div className="sp-kv"><span>{tf('序号')}</span><b>第 {wpIdx + 1} 个</b></div>
          <div className="sp-field">
            <label>{tf('名称')}</label>
            <input
              className="sp-input" defaultValue={wp.label || ''} key={`wp-label-${wp.id}`}
              onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== wp.label) patchWp({ label: v }); }}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
            />
          </div>
          {(['position', 'target'] as const).map((which) => (
            <div className="sp-field" key={which}>
              <label>{which === 'position' ? '机位位置（世界）' : '注视点（世界）'}</label>
              {/* ★ 与左栏「空间坐标」同一套 sp-cell 轴标（X 红 / Y 绿 / Z 蓝）——不另造第二种数值行 */}
              <div className="sp-coord__row">
                <span className="sp-coord__cells">
                  {[0, 1, 2].map((i) => (
                    <span className={`sp-cell sp-cell--${'xyz'[i]}`} key={`${wp.id}-${which}-${i}`}>
                      <input
                        type="text"
                        inputMode="decimal"
                        defaultValue={vec(wp[which], i).toFixed(2)}
                        onBlur={(e) => { const n = Number(e.target.value); if (Number.isFinite(n)) setVec(which, i, n); }}
                        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                        aria-label={`${which}-${'XYZ'[i]}`}
                      />
                      <span className="sp-cell__ax">{'XYZ'[i]}</span>
                    </span>
                  ))}
                </span>
              </div>
            </div>
          ))}
          <div className="sp-field" key="wp-dwell">
            <label>{tf('停留（秒，留空=继承全局）')}</label>
            <input
              className="sp-input" type="number" min={0} max={600} step={0.5}
              key={`wp-dwell-${wp.id}`}
              defaultValue={typeof wp.dwellMs === 'number' ? +(wp.dwellMs / 1000).toFixed(1) : ''}
              onBlur={(e) => {
                const raw = e.target.value.trim();
                const v = Number(raw);
                patchWp({ dwellMs: raw && Number.isFinite(v) ? Math.round(Math.max(0, Math.min(600, v)) * 1000) : undefined });
              }}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
            />
          </div>
          <div className="sp-field" key="wp-fov">
            <label>{tf('视野 FOV（度，留空=继承）')}</label>
            <input
              className="sp-input" type="number" min={10} max={120} step={1}
              key={`wp-fov-${wp.id}`}
              defaultValue={typeof wp.fov === 'number' ? wp.fov : ''}
              onBlur={(e) => {
                const raw = e.target.value.trim();
                const v = Number(raw);
                patchWp({ fov: raw && Number.isFinite(v) ? Math.max(10, Math.min(120, v)) : undefined });
              }}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
            />
          </div>
          <p className="sp-coord__hint" title={tf('数值可精确修正；画布上「巡航编辑」里点/拖数字牌也可粗调（Shift+拖 = 调高度）。')}>
            {tf('画布「巡航编辑」可点/拖数字牌（Shift=高度）。')}
          </p>
        </div>
        <div className="sp-prop sp-prop--foot">
          {/* 主操作占满一行；删除降级为右下角小字（与卡片/面板删除同一套规范） */}
          <button className="sp-btn" style={{ width: '100%' }} onClick={onUpdateWaypointPose}>{tf('用当前机位更新')}</button>
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 6 }}>
            <button
              type="button"
              className="sp-btn sp-btn--ghost"
              style={{ width: 'auto', flex: 'none', height: 26, padding: '0 10px', fontSize: 12, color: 'var(--sp-danger, #ef4444)', borderColor: 'transparent' }}
              onClick={onDeleteWaypoint}
              title={tf('删除该航点（Ctrl+Z 可撤销）')}
            >
              {tf('删除该航点')}
            </button>
          </div>
        </div>
      </>
    );
  }

  /* ---------------- 选中商品实例 ---------------- */
  if (selected) {
    const mounted = doc.panels.filter((p) => p.instanceId === selected.instanceId).length
      + (doc.data?.cards ?? []).filter((c) => c.instanceId === selected.instanceId).length;
    return (
      <>
        <div className="sp-prop">
          <div className="sp-prop__t">{tf('对象')}</div>
          <div className="sp-kv"><span>{tf('类型')}</span><b>商品实例（MESH / GAUSSIAN）</b></div>
          <div className="sp-field">
            <label>{tf('别名')}</label>
            <input
              className="sp-input"
              defaultValue={selected.alias}
              key={selected.instanceId}
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v && v !== selected.alias) updateAlias(selected.instanceId, v);
              }}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
            />
          </div>
          <div className="sp-field">
            <label>{tf('模型地址')}</label>
            <input className="sp-input" value={selected.model.url} readOnly title={selected.model.url} />
          </div>
          <div className="sp-kv"><span>{tf('格式')}</span><b>{selected.model.format || '—'}</b></div>
          <div className="sp-kv"><span>{tf('挂在它上面的模板')}</span><b>{mounted} 个</b></div>
        </div>

        <div className="sp-prop">
          <div className="sp-prop__t">{tf('数据与内容')}</div>
          <div className="sp-iso">
            <p>{tf('商品的名称、参数、价格等业务信息属于外部系统，编辑器内不提供编辑。')}</p>
            <button className="sp-btn" onClick={() => message.info(tf('前往「模型管理」维护商品信息（下一步接入跳转）'))}>
              <Ic name="pin" size={14} /> 前往模型管理
            </button>
          </div>
        </div>

        <div className="sp-prop sp-prop--foot">
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="sp-btn sp-btn--ghost"
              style={{ width: 'auto', flex: 'none', height: 26, padding: '0 10px', fontSize: 12, color: 'var(--sp-danger, #ef4444)', borderColor: 'transparent' }}
              onClick={() => { removeInstance(selected.instanceId); message.success(tf('已从场景移除（可 Ctrl+Z 撤销）')); }}
              title={tf('从场景移除（Ctrl+Z 可撤销）')}
            >
              {tf('从场景移除')}
            </button>
          </div>
        </div>
      </>
    );
  }

  /* ---------------- 选中模板引用 ---------------- */
  if (panel) {
    return (
      <PanelInspector
        // ★ 2026-11-10 审查修复：按面板 id 重挂 —— 内部 resource/text/intUrl/intHint 都是
        //   useState(panel.x) 初始化的一次性快照；不重挂会「切到另一块屏，输入框还显示上一块的
        //   内容，失焦时把上一块的内容写进这一块」（静默串数据）。
        key={panel.id}
        panel={panel}
        onPatch={(patch) => updatePanel(panel.id, patch)}
        onRemove={() => { removePanel(panel.id); message.success(tf('已移除（可 Ctrl+Z 撤销）')); }}
        onTest={() => onTestInteraction(panel.id)}
      />
    );
  }

  /* ---------------- 未选中 / 选中底模 ---------------- */
  const showBase = section !== 'overview';
  const showOverview = section === 'all';
  return (
    <>
      {showBase && (
      <div className="sp-prop">
        <div className="sp-prop__t">{tf('底模信息')}</div>
        {/* ★ 2026-11-13 右栏收敛（用户：参数提示乱/页签要有必要性）：
            只读信息不再伪装成输入框（一眼可辨"这是状态"而不是"要填的东西"） */}
        <div className="sp-kv" style={{ alignItems: 'center' }}>
          <span>{tf('底模状态')}</span>
          <b>{base ? (roomLocked ? tf('已锁定 · 世界原点') : tf('已解锁 · 可纠偏')) : tf('未选择底模')}</b>
          {/* 锁开关做成行内小 chip：它是"偶尔改一次"的次级动作，不该占一整行 */}
          {base && onToggleRoomLock && (
            <button
              type="button"
              className={`sp-btn sp-btn--ghost${roomLocked ? '' : ' is-unlocked'}`}
              style={{ width: 'auto', flex: 'none', height: 22, padding: '0 8px', fontSize: 11, marginLeft: 8 }}
              onClick={() => onToggleRoomLock(!roomLocked)}
              title={roomLocked ? tf('解锁后可移动/旋转/缩放纠偏（完成建议锁回）') : tf('锁回世界基准（推荐）')}
            >
              {roomLocked ? tf('解锁纠偏') : tf('锁回基准')}
            </button>
          )}
        </div>
        <div className="sp-kv"><span>{tf('文件')}</span><b title={base?.url || ''} style={{ maxWidth: 190, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {base ? decodeURIComponent((base.url.split('?')[0].split('/').pop() as string) || '') : '—'}
        </b></div>
        {/* ★ 2026-11-28 布局收敛（底模页曾出现两个同级蓝色主按钮）：
            「换底模」属于底模本身，紧跟在文件行后面，已有底模时降为次级按钮；
            「记录默认机位」是这一页真正的主操作，单独成段（与「方向与机位」同档小标题）。 */}
        {onPickRoom && (
          <button
            className={`sp-btn${base ? ' sp-btn--ghost' : ''}`}
            style={{ marginTop: 8 }}
            onClick={onPickRoom}
          >
            {base ? tf('更换底模') : tf('从模型库选择底模')}
          </button>
        )}
        {onRecordDefaultCamera && (
          <div style={{ marginTop: 10 }}>
            {/* 状态并进分组标题：省一行 KV —— 1280×720 下原布局底模页超出 24px，
                最后一行概览被裁且无可见滚动条（实测）。 */}
            <div className="sp-prop__t" style={{ fontSize: 12, opacity: .8 }}>
              {tf('默认机位')}
              <span className="sp-hint" style={{ fontWeight: 400, marginLeft: 6 }}>
                {doc.room?.defaultCamera ? tf('已记录 · 观众进入时使用') : tf('自动取景')}
              </span>
            </div>
            <button className="sp-btn" style={{ marginTop: 6 }} disabled={!base} onClick={onRecordDefaultCamera}>
              {tf('记录当前视角为默认机位')}
            </button>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, marginTop: 6 }}>
              <button className="sp-btn sp-btn--ghost" style={{ height: 30, fontSize: 12 }} disabled={!doc.room?.defaultCamera} onClick={onGotoDefaultCamera}>
                {tf('回到默认机位')}
              </button>
              <button className="sp-btn sp-btn--ghost" style={{ height: 30, fontSize: 12 }} disabled={!doc.room?.defaultCamera} onClick={onClearDefaultCamera}>
                {tf('清除（自动取景）')}
              </button>
            </div>
          </div>
        )}
        {base && (
          <div style={{ marginTop: 12 }}>
            <div className="sp-prop__t" style={{ fontSize: 12, opacity: .8 }}>{tf('方向与机位')}</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0,1fr))', gap: 6 }}>
              <button className="sp-btn sp-btn--ghost" style={{ height: 30, fontSize: 12 }} onClick={onFlipRoom} title={tf('绕 X 轴翻转 180°（扫描 Y 轴朝下时用）')}>{tf('倒立校正')}</button>
              <button className="sp-btn sp-btn--ghost" style={{ height: 30, fontSize: 12 }} onClick={onResetRoomOrientation} title={tf('清除场景级朝向覆盖')}>{tf('恢复朝向')}</button>
              {onResetToModelCamera && (
                <button className="sp-btn sp-btn--ghost" style={{ height: 30, fontSize: 12 }} onClick={onResetToModelCamera} title={tf('重新应用模型库保存的镜头（位置/朝向/fov）')}>{tf('自带机位')}</button>
              )}
            </div>
          </div>
        )}
        {/* 概览并进「底模」页签：四个计数是"看一眼"的信息，不值得单独占一个页签 */}
        {section === 'base' && (
          <div style={{ marginTop: 14 }}>
            <div className="sp-prop__t" style={{ fontSize: 12, opacity: .8 }}>{tf('场景概览')}</div>
            <div className="sp-ovgrid">
              {([
                ['模型实例', doc.instances.length],
                ['数据面板', doc.panels.length],
                ['浮层卡片', (doc.data?.cards ?? []).length],
                ['巡航航点', doc.cruise?.waypoints?.length ?? 0],
              ] as Array<[string, number]>).map(([k, v]) => (
                <div className="sp-ovcard" key={k}>
                  <span className="sp-ovcard__k">{k}</span>
                  <b className="sp-ovcard__v">{v}</b>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      )}

      {showOverview && (
      <div className="sp-prop">
        {/* ★ 2026-11-09（用户：左右拉满的 KV 行很丑）：改为"标题在上、数字在下"的卡片网格 */}
        <div className="sp-prop__t">{tf('场景概览')}</div>
        <div className="sp-ovgrid">
          {([
            ['模型实例', doc.instances.length],
            ['数据面板', doc.panels.length],
            ['浮层卡片', (doc.data?.cards ?? []).length],
            ['巡航航点', doc.cruise?.waypoints?.length ?? 0],
          ] as Array<[string, number]>).map(([k, v]) => (
            <div className="sp-ovcard" key={k}>
              <span className="sp-ovcard__k">{k}</span>
              <b className="sp-ovcard__v">{v}</b>
            </div>
          ))}
        </div>
      </div>
      )}
    </>
  );
}

/** 面板：对象 → 内容 → 交互 → 尺寸 → 数据 → 危险 */
function PanelInspector({
  panel,
  onPatch,
  onRemove,
  onTest,
}: {
  panel: ScenePanel;
  onPatch: (patch: Partial<Omit<ScenePanel, 'id'>>) => void;
  onRemove: () => void;
  onTest: () => void;
}) {
  const { doc } = useComposer();
  const [resource, setResource] = useState(panel.binding?.resource ?? '');
  const [uploading, setUploading] = useState(false);
  const [text, setText] = useState(panel.text ?? '');
  const [titleDraft, setTitleDraft] = useState(panel.title ?? '');
  // ★ 就地编辑直接改文档：右栏草稿必须跟随，否则显示旧文案（2026-11-13 实测）
  useEffect(() => { setText(panel.text ?? ''); }, [panel.text, panel.id]);
  useEffect(() => { setTitleDraft(panel.title ?? ''); }, [panel.title, panel.id]);
  const [intUrl, setIntUrl] = useState(panel.interaction?.url ?? '');
  const [intHint, setIntHint] = useState(panel.interaction?.hint ?? '');
  /** 数据源下拉（展签实时读数用；拉不到就只剩"不绑定"，不阻塞编辑） */
  const [dsOpts, setDsOpts] = useState<DatasourceOption[]>([]);
  useEffect(() => {
    let alive = true;
    fetchDatasourceOptions()
      .then((rows) => { if (alive) setDsOpts(rows.filter((r) => r.isActive)); })
      .catch(() => { /* 后端没起 → 下拉只有"不绑定" */ });
    return () => { alive = false; };
  }, []);
  const isImage = panel.component === 'image';
  const isVideo = panel.component === 'video';
  const isSign = panel.component === 'sign';
  const isWeb = panel.component === 'web';
  const act: PanelClickAction = panel.interaction?.onClick ?? 'none';
  const waypoints = doc.cruise?.waypoints ?? [];

  const applyResource = () => {
    const v = resource.trim();
    if (!v) { message.warning(tf('先填一个资源地址')); return; }
    onPatch({ binding: { ...panel.binding, resource: v } });
    message.success(isWeb ? '已应用网页地址' : isVideo ? '已应用视频源' : '已应用图片');
  };

  const patchInteraction = (patch: Partial<{ onClick: PanelClickAction; url: string; waypointId: string; hint: string }>) => {
    const next = {
      onClick: patch.onClick ?? act,
      url: patch.url ?? intUrl,
      waypointId: patch.waypointId ?? panel.interaction?.waypointId ?? '',
      hint: patch.hint ?? intHint,
    };
    onPatch({
      interaction: next.onClick === 'none'
        ? { onClick: 'none' }
        : {
          onClick: next.onClick,
          ...(next.onClick === 'openUrl' && next.url.trim() ? { url: next.url.trim() } : {}),
          ...(next.onClick === 'focusWaypoint' && next.waypointId ? { waypointId: next.waypointId } : {}),
          ...(next.hint.trim() ? { hint: next.hint.trim().slice(0, 40) } : {}),
        },
    });
  };

  return (
    <>
      {/* ① 对象（变换块由壳层 SpatialCoords 置顶，这里只留身份/挂载） */}
      <div className="sp-prop" data-tab="object">
        <div className="sp-prop__t">{tf('对象')}</div>
        {/* ★ 2026-11-26 布局规范：只读信息用 KV 行（不再伪装成输入框），可编辑的才占一整行 */}
        <div className="sp-kv"><span>{tf('类型')}</span><b>{`${PANEL_LABEL[panel.component] || panel.component} · PANEL`}</b></div>
        <div className="sp-field">
          <label>{tf('标题')}</label>
          <input
            className="sp-input"
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={() => { const v = titleDraft.trim(); if (v && v !== panel.title) onPatch({ title: v }); }}
            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
          />
        </div>
        <div className="sp-kv"><span>{tf('挂载')}</span><b>{panel.instanceId ? '跟随设备' : '场景级'}</b></div>
      </div>

      {/* ② 内容（按类型） */}
      {(isImage || isVideo || isWeb) && (
        <div className="sp-prop" data-tab="content">
          <div className="sp-prop__t">{isWeb ? '网页地址（整块 iframe）' : isVideo ? '视频源' : '海报图片'}</div>
          <div className="sp-field">
            <label>{isVideo ? '视频地址（mp4 / HLS 直链）' : '图片地址（JPG / PNG / WebP，≤2MB）'}</label>
            <input
              className="sp-input"
              value={resource}
              placeholder={isWeb ? '/app/dashboard-templates/…/index.html 或 https://…'
                : isVideo ? 'https://…/live.m3u8' : 'https://…/poster.jpg'}
              onChange={(e) => setResource(e.target.value)}
              onBlur={applyResource}
              onKeyDown={(e) => { if (e.key === 'Enter') applyResource(); }}
            />
          </div>
          {/* ★ 2026-11-22 交互一致：资源地址与「标题/正文」同为失焦即提交，去掉多余的「应用」按钮 */}
          {!isWeb && (
            <label
              className="sp-btn sp-btn--ghost"
              style={{ display: 'grid', placeItems: 'center', cursor: uploading ? 'progress' : 'pointer', opacity: uploading ? .6 : 1, marginTop: 6 }}
            >
              {uploading ? '上传中…' : `上传本地${isVideo ? '视频' : '图片'}`}
              <input
                type="file"
                accept={isVideo ? 'video/mp4,video/webm' : 'image/png,image/jpeg,image/webp'}
                style={{ display: 'none' }}
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (!f) return;
                  // ★ 2026-11-26：先判类型/大小再发请求 —— GIF 在贴片纹理里只会定格首帧，后端也会 400；
                  //   此前是「全局拦截器弹后端 detail」+「本地 catch 再弹一条」两条错误提示。
                  const okImage = /^image\/(png|jpeg|webp)$/i.test(f.type);
                  const okVideo = /^video\/(mp4|webm)$/i.test(f.type);
                  if (isVideo ? !okVideo : !okImage) {
                    message.warning(
                      isVideo
                        ? '仅支持 MP4 / WebM 视频（MOV 等请先转码）'
                        : /^image\/gif$/i.test(f.type)
                          ? '海报不支持 GIF 动图（贴片纹理只会显示首帧）：请用 PNG / JPEG / WebP，或改用「视频面板」'
                          : `仅支持 PNG / JPEG / WebP 图片（收到 ${f.type || '未知类型'}）`,
                    );
                    return;
                  }
                  if (isVideo ? f.size > 200 * 1024 * 1024 : f.size > 2 * 1024 * 1024) {
                    message.warning(isVideo ? '视频不能超过 200MB' : '图片不能超过 2MB：请压缩后再上传');
                    return;
                  }
                  setUploading(true);
                  try {
                    const url = isVideo ? await uploadNoteVideo(f) : await uploadNoteImage(f);
                    setResource(url);
                    onPatch({ binding: { ...panel.binding, resource: url } });
                    message.success(`已上传并应用（${(f.size / 1024 / 1024).toFixed(1)} MB）`);
                  } catch (err) {
                    // 4xx/5xx 的 detail 已由全局拦截器提示，这里只补「网络/无响应」类错误，避免双弹窗
                    if (!(err as { response?: unknown })?.response) {
                      message.error(`上传失败：${err instanceof Error ? err.message : String(err)}`);
                    }
                  } finally {
                    setUploading(false);
                  }
                }}
              />
            </label>
            )}
          {isWeb && (
            <>
              <button
                className="sp-btn sp-btn--ghost"
                style={{ marginTop: 8 }}
                onClick={() => onPatch({ component: 'image' })}
              >
                改回海报
              </button>
              <p className="sp-coord__hint" style={{ marginTop: 6 }}>
                网页被目标站点的 X-Frame-Options 拒绝时会空白；优先用同源 /app 页面。
              </p>
            </>
          )}
          {(isImage || isVideo) && !isWeb && (
            <button
              className="sp-btn sp-btn--ghost"
              style={{ marginTop: 8 }}
              onClick={() => onPatch({ component: 'web' })}
            >
              以网页方式嵌入（面板内部按钮可点）
            </button>
          )}
          {isVideo && (
            <p className="sp-coord__hint" style={{ marginTop: 6 }}>
              {/^https?:\/\/.*\.m3u8(\?|$)/i.test(resource.trim())
                ? '检测到 HLS 直播流（.m3u8）：Chrome 需 hls.js 解码（本机依赖树已含 1.6.x，下一步接入内核播放器）；Safari 可原生播放。'
                : '支持 mp4 / webm 直链或本地文件；监控/直播流请用 HLS（.m3u8）或后端转封装后的 fMP4 地址。'}
            </p>
          )}
          {isVideo && (
            <div className="sp-field" style={{ marginTop: 10 }}>
              <label>{tf('声音')}</label>
              <select
                className="sp-input"
                value={panel.audioMode ?? 'near'}
                onChange={(e) => onPatch({ audioMode: e.target.value as 'near' | 'muted' | 'always' })}
              >
                <option value="near">{tf('近场自动（走近小声，走远静音）')}</option>
                <option value="muted">{tf('始终静音')}</option>
                <option value="always">{tf('始终出声')}</option>
              </select>
            </div>
          )}
        </div>
      )}

      {isSign && (
        <div className="sp-prop" data-tab="content">
          <div className="sp-prop__t">{tf('展签内容')}</div>
          <div className="sp-field">
            <label>{tf('正文（标题用上面的「标题」）')}</label>
            <textarea
              className="sp-textarea"
              value={text}
              placeholder={tf('设备参数 / 故障现象 / 处置建议…')}
              onChange={(e) => setText(e.target.value)}
              onBlur={() => { if (text !== (panel.text ?? '')) onPatch({ text }); }}
            />

          </div>
          {/* ★ 自动讲解（2026-11-09）：模板「默认开启解读播放」落位后为开，可按面板单独关。
              展厅里点这块展签即朗读「标题 + 正文」（点击即手势，符合浏览器自动播放策略）。 */}
          <div className="sp-field sp-field--inline">
            <label style={{ marginBottom: 0 }}>
              自动讲解
              <span className="sp-hint" style={{ marginLeft: 6 }}>{tf('点展签朗读标题+正文')}</span>
            </label>
            <button
              type="button"
              className="sp-toggle"
              role="switch"
              aria-checked={panel.autoRead === true}
              aria-pressed={panel.autoRead === true}
              aria-label={tf('自动讲解')}
              onClick={() => onPatch({ autoRead: panel.autoRead === true ? undefined : true })}
            />
          </div>
        </div>
      )}

      {/* ③ 交互 */}
      <div className="sp-prop" data-tab="interaction">
        <div className="sp-prop__t">{tf('交互（点它会怎样）')}</div>
        <div className="sp-field">
          <label>{tf('点击动作')}</label>
          <select
            className="sp-input"
            value={act}
            onChange={(e) => patchInteraction({ onClick: e.target.value as PanelClickAction })}
          >
            <option value="none">{ACTION_LABEL.none}</option>
            <option value="openUrl">{ACTION_LABEL.openUrl}</option>
            <option value="focusWaypoint">{ACTION_LABEL.focusWaypoint}</option>
          </select>
        </div>

        {act === 'openUrl' && (
          <div className="sp-field">
            <label>{tf('打开地址（http/https）')}</label>
            <input
              className="sp-input"
              value={intUrl}
              placeholder={tf('https://监控平台/报表/工单页…')}
              onChange={(e) => setIntUrl(e.target.value)}
              /* ★ 提交读 e.target.value：不要用 state（同一帧内 onChange→blur 时 state 还没落地，
                 会把空值写进文档 —— 表现就是"填了地址但试一下没反应"） */
              onBlur={(e) => patchInteraction({ url: e.target.value })}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
            />
          </div>
        )}

        {act === 'focusWaypoint' && (
          <div className="sp-field">
            <label>{tf('目标航点')}</label>
            <select
              className="sp-input"
              value={panel.interaction?.waypointId ?? ''}
              onChange={(e) => patchInteraction({ waypointId: e.target.value })}
            >
              <option value="">（选择巡航航点）</option>
              {waypoints.map((w, i) => (
                <option key={w.id} value={w.id}>{i + 1}. {w.label || '航点'}</option>
              ))}
            </select>
          </div>
        )}

        <div className="sp-field">
          <label>{tf('悬停提示（可选）')}</label>
          <input
            className="sp-input"
            value={intHint}
            maxLength={40}
            placeholder={tf('如：点击查看实时画面')}
            onChange={(e) => setIntHint(e.target.value)}
            onBlur={(e) => patchInteraction({ hint: e.target.value })}
          />
        </div>

        <div className="sp-row" style={{ gap: 8 }}>
          <button className="sp-btn" style={{ flex: 1 }} disabled={act === 'none'} onClick={onTest}>{tf('试一下')}</button>
          <span className="sp-coord__hint" style={{ margin: 0, flex: 1.4 }}>
            或在工具栏开「交互预览」后，直接点画布里的这块屏。
          </span>
        </div>
      </div>

      {/* ③.5 数据绑定：展签的"实时读数"（有字段就画数值行，没字段画正文） */}
      {isSign && (
        <div className="sp-prop" data-tab="content">
          <div className="sp-prop__t">{tf('数据绑定（实时读数）')}</div>
          <div className="sp-field">
            <label>{tf('数据源')}</label>
            <select
              className="sp-input"
              value={panel.binding?.datasourceId ?? ''}
              onChange={(e) => onPatch({ binding: { ...panel.binding, datasourceId: e.target.value } })}
            >
              <option value="">{tf('不绑定（只显示正文）')}</option>
              {dsOpts.map((o) => <option key={o.id} value={o.id}>{o.name || o.id}</option>)}
            </select>
          </div>

          {/* ★ 2026-11-13：未绑定数据源时，"字段/刷新"没有意义（填了也不会取数）——
              直接收起，只留一行说明；避免一屏空输入框 + 一个不可用的大按钮 */}
          {!panel.binding?.datasourceId && (
            <p className="sp-coord__hint" title={tf('绑定数据源后可添加实时字段；发布后按间隔轮询取数，编辑器内显示占位值。')}>
              {tf('绑定数据源后可添加实时字段（发布后轮询取数）。')}
            </p>
          )}
          <div className="sp-field" style={{ display: panel.binding?.datasourceId ? undefined : 'none' }}>
            <label>{tf('字段（显示名 · 单位 · 数据路径）')}</label>
            {(panel.binding?.fields ?? []).map((f, i) => (
              <div
                key={`${panel.id}-f${i}`}
                style={{ border: '1px solid var(--sp-line)', borderRadius: 8, padding: 8, marginBottom: 8 }}
              >
                <div className="sp-row" style={{ gap: 6 }}>
                  <input
                    className="sp-input" style={{ flex: 1 }}
                    defaultValue={f.label} placeholder={tf('显示名')}
                    onBlur={(e) => {
                      const fields = (panel.binding?.fields ?? []).map((x, j) => (j === i ? { ...x, label: e.target.value.trim() || x.label } : x));
                      onPatch({ binding: { ...panel.binding, fields } });
                    }}
                  />
                  <input
                    className="sp-input" style={{ width: 54, flex: 'none' }}
                    defaultValue={f.unit ?? ''} placeholder={tf('单位')}
                    onBlur={(e) => {
                      const fields = (panel.binding?.fields ?? []).map((x, j) => (j === i ? { ...x, unit: e.target.value.trim() || undefined } : x));
                      onPatch({ binding: { ...panel.binding, fields } });
                    }}
                  />
                  <button
                    className="sp-mini sp-mini--danger" title={tf('删除该字段')} aria-label={tf('删除该字段')}
                    onClick={() => {
                      const fields = (panel.binding?.fields ?? []).filter((_, j) => j !== i);
                      onPatch({ binding: { ...panel.binding, fields } });
                    }}
                  >×</button>
                </div>
                <input
                  className="sp-input" style={{ marginTop: 6 }}
                  defaultValue={f.path} placeholder="$.value"
                  title={tf('数据路径（如 $.value / $.items[0].temp）')}
                  onBlur={(e) => {
                    const fields = (panel.binding?.fields ?? []).map((x, j) => (j === i ? { ...x, path: e.target.value.trim() } : x));
                    onPatch({ binding: { ...panel.binding, fields } });
                  }}
                />
              </div>
            ))}
            <button
              className="sp-btn sp-btn--ghost"
              onClick={() => {
                const fields = [...(panel.binding?.fields ?? []), { label: tf('读数'), path: '$.value', unit: '' }];
                onPatch({ binding: { ...panel.binding, fields } });
              }}
            >+ 加一个字段</button>
          </div>
          <div className="sp-field" style={{ display: panel.binding?.datasourceId ? undefined : 'none' }}>
            <label>{tf('刷新间隔（秒）')}</label>
            <input
              className="sp-input" type="number" min={1} max={3600}
              defaultValue={Math.round((panel.binding?.refreshMs ?? 5000) / 1000)}
              key={`r-${panel.id}`}
              onBlur={(e) => {
                const s2 = Math.max(1, Math.min(3600, Number(e.target.value) || 5));
                onPatch({ binding: { ...panel.binding, refreshMs: s2 * 1000 } });
              }}
            />
          </div>
          {panel.binding?.datasourceId && (
            <p className="sp-coord__hint" title={tf('配了数据源+字段后，展签在展厅/发布页会按间隔轮询取数并显示「实时读数」；编辑器内用占位值预览。')}>
              {tf('发布后按间隔轮询取数；编辑器内显示占位值。')}
            </p>
          )}
        </div>
      )}

      {/* ④ 尺寸与呈现 */}
      <div className="sp-prop" data-tab="presentation">
        <div className="sp-prop__t">{tf('尺寸与呈现')}</div>
        <div className="sp-field">
          <label>{tf('尺寸（米）')}</label>
          <div className="sp-coord__row">
            <span className="sp-coord__cells">
              <span className="sp-cell">
                <input
                  defaultValue={panel.size.w.toFixed(2)}
                  key={`w-${panel.id}`}
                  onBlur={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && v > 0.02) onPatch({ size: { w: +v.toFixed(3), h: panel.size.h } });
                  }}
                  onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                  aria-label={tf('宽')}
                />
                <span className="sp-cell__ax">{tf('宽')}</span>
              </span>
              <span className="sp-cell">
                <input
                  defaultValue={panel.size.h.toFixed(2)}
                  key={`h-${panel.id}`}
                  onBlur={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && v > 0.02) onPatch({ size: { w: panel.size.w, h: +v.toFixed(3) } });
                  }}
                  onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                  aria-label={tf('高')}
                />
                <span className="sp-cell__ax">{tf('高')}</span>
              </span>
            </span>
          </div>
        </div>
        <div className="sp-field">
          <label>{tf('呈现方式')}</label>
          <select
            className="sp-input"
            value={panel.renderMode ?? 'auto'}
            onChange={(e) => onPatch({ renderMode: e.target.value as 'surface' | 'overlay' | 'auto' })}
          >
            <option value="auto">{tf('自动（按类型）')}</option>
            <option value="surface">3D 贴片（会被墙体遮挡、可进截图）</option>
            <option value="overlay">{tf('屏幕浮层（恒定清晰、可交互）')}</option>
          </select>
        </div>
      </div>

      {/* ⑤ 数据（仅业务看板家族；内容类不需要）
          ★ 2026-11-10 审查：这一块讲的是「数字从哪来」= 内容层，不是"多大/怎么贴"，
            归到「内容」页签；「呈现」页签只留尺寸与呈现方式（页签名与内容对得上）。 */}
      {!isImage && !isVideo && !isSign && !isWeb && (
        <div className="sp-prop" data-tab="content">
          <div className="sp-prop__t">{tf('数据')}</div>
          <div className="sp-iso">
            <p>{tf('此面板由外部系统接管：数据源、字段映射、刷新频率都在「数据源 / 看板」里维护。')}</p>
            <button className="sp-btn" onClick={() => window.open('/admin/datasources', '_blank', 'noopener')}>
              <Ic name="pin" size={14} /> 前往外部配置
            </button>
          </div>
          <div className="sp-kv" style={{ marginTop: 8 }}>
            <span>{tf('数据源')}</span><b>{panel.binding?.datasourceId || '未绑定'}</b>
          </div>
          <div className="sp-kv"><span>{tf('刷新')}</span><b>{panel.binding?.refreshMs ? `${panel.binding.refreshMs / 1000} s` : '—'}</b></div>
        </div>
      )}

      <div className="sp-prop sp-prop--foot">
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="sp-btn sp-btn--ghost"
            style={{ width: 'auto', flex: 'none', height: 26, padding: '0 10px', fontSize: 12, color: 'var(--sp-danger, #ef4444)', borderColor: 'transparent' }}
            onClick={onRemove}
            title={tf('只从场景移除引用，不删除模板/数据源（Ctrl+Z 可撤销）')}
          >
            {tf('移除这个引用')}
          </button>
        </div>
      </div>
    </>
  );
}
