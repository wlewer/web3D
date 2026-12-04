// 模型档案库（HONGYANG 独立模块）
//
// 三级视图，全部收在抽帧抽屉的第三个页签里：
//   L1 列表     一行 = 一个模型：海报 / 名称 / 创建时间 / 6 个决策级摘要 / 详情·套用按钮
//   L2 海报网格 点行进入：该模型历次采集的帧网格（每次采集一组缩略图）
//   L3 详情     完整参数快照，字段名与导出 ZIP 的 metadata.json 同名，可直接核对
//
// ★ 去冗余：主列表只放「怎么取景」的 6 个决策字段，全量参数只在详情展开一次。
// ★ 详细参数中文优先（用户定调）：中文 = 参数含义为主键；灰色英文键保留一行，
//   与导出 ZIP 的 metadata.json 同名，QA 可直接对照。
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Image, Modal, Tooltip, message, Select } from 'antd';
import {
  ArrowLeftOutlined, PictureOutlined, SettingOutlined, DeleteOutlined,
  CheckOutlined, DatabaseOutlined, StarFilled, StarOutlined, GlobalOutlined, ExportOutlined,
  CheckCircleFilled, WarningFilled, CloseCircleFilled, ReloadOutlined, FullscreenOutlined,
  InfoCircleOutlined, ThunderboltOutlined,
} from '@ant-design/icons';
import {
  loadProfiles, getAssets, removeProfile, fmtTime, physicalTierHeight,
  sortProfiles, setProfileWork, setProfileTrain, type OcProfile, type OcProfileWork, type OcProfileTrain,
} from './core/profiles';
import { deleteRemoteProfile, pushRemoteProfile } from './core/remoteProfiles';
import { pickTrainEnrich } from './core/trainEnrich';
import { effectiveTiers, effectiveBandGap } from './core/trajectory';
import { buildApiUrl } from '@/utils/apiConfig';

type View = 'list' | 'gallery' | 'detail';
type Row = [string, unknown];

interface Props {
  t: (k: string, vars?: Record<string, string | number>) => string;
  /** 当前画布模型 key：列表中高亮，一眼看出「正在拍的是哪一个」 */
  activeModelKey?: string;
  /** 页面录制完成后递增，触发档案重载 */
  refreshToken?: number;
  /** 一键套用：把完整参数快照交回页面还原 */
  onApply: (p: OcProfile) => void;
  /** ★ 优质标签开关：素材标准 / 训练效果好的模型打星（列表置顶 + 详情徽标） */
  onToggleStar: (id: string, starred: boolean) => void;
  /** 海报网格空位卡：跳到抽帧列表查看完整帧 */
  onShowFrames?: () => void;
}

function fmt(v: unknown): string {
  if (v === undefined || v === null || v === '') return '—';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : v.toFixed(2);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function pick(obj: unknown, key: string): unknown {
  return obj && typeof obj === 'object' ? (obj as Record<string, unknown>)[key] : undefined;
}
function nested(obj: unknown, ...keys: string[]): unknown {
  let cur = obj;
  for (const k of keys) cur = pick(cur, k);
  return cur;
}

/** 详细参数中文标签：键与 metadata.json 同名（灰色小字保留在界面上供对照） */
const LABELS: Record<string, string> = {
  recMode: '采集模式', createdAt: '创建时间', updatedAt: '更新时间', captures: '采集次数',
  frames: '帧数', passRate: '合格率', tiers: '层数', tierGapDeg: '层间距(°)',
  physicalTierHeightM: '物理层高(m)', rigRadiusM: '阵列半径(m)',
  background: '背景色', hideGridOnCapture: '出帧时隐藏网格', 'lighting.ambient': '环境光',
  'lighting.key': '主光强度', 'lighting.rim': '轮廓光', aspect: '画幅', captureHeight: '出帧高度(px)',
  format: '图片格式', fovDeg: '视场角(°)', transparent: '透明背景',
  'rec.aspect': '录制画幅', 'rec.height': '录制高度(px)', 'rec.fps': '录制帧率', 'rec.video': '同时录制视频',
  mode: '轨迹模式', tierCount: '层数设定(0=自动)', effectiveTiers: '实际层数', bandGapDeg: '层间距设定(°)',
  effectiveBandGap: '实际层间距(°)', samplesPerRing: '每圈采样数', elevationMinDeg: '最低俯仰(°)',
  elevationMaxDeg: '俯仰上限(°)', azimuthSpanDeg: '方位覆盖(°)', fibonacciCount: '斐波那契点数', radiusScale: '距离系数',
  layout: '阵列布局', cameraCount: '机位数', cameras: '机位总数', elevationDeg: '基准俯仰(°)',
  camerasLength: '机位总数', radiusOverride: '半径覆盖(m)',
  durationSec: '时长(s)', timelineFps: '时间轴帧率', sync: '多机位同步', 'motion.source': '动态来源',
  'motion.clipIndex': '动画片段序号', exportMode: '导出方式', camVideo: '逐机位视频',
  cover: '覆盖率目标', edgeTouch: '触边阈值', blurLaplacianVar: '清晰度阈值',
  'heightFill (human)': '人形高度填充', temporal: '时间维度（4D）',
};

/** 取值中文化：布尔/枚举一律翻成中文，其余走 fmt */
const ZH_VALS: Record<string, string> = {
  spherical: '多层环绕', ring: '平面环绕', fibonacci: '全包裹（点阵·旧）', dome: '全包裹半球', horizontal: '平面环绕',
  '3dgs': '3DGS 静态', '4dgs': '4DGS 时序', skeletal: '骨骼动画', procedural: '程序化',
  static: '静态', zip: 'ZIP 数据集', perCam: '按机位分包',
};
function zhVal(v: unknown): string {
  if (typeof v === 'boolean') return v ? '是' : '否';
  if (typeof v === 'string') return ZH_VALS[v] ?? v;
  return fmt(v);
}

function KV({ k, v }: { k: string; v: unknown }) {
  return (
    <div className="oc-assets-kv">
      <span>{LABELS[k] ?? k}<i>{k}</i></span>
      <b>{zhVal(v)}</b>
    </div>
  );
}

function Section({ title, rows }: { title: string; rows: Row[] }) {
  return (
    <div className="oc-assets-section">
      <div className="oc-assets-section-title">{title}</div>
      <div className="oc-assets-kv-grid">
        {rows.map(([k, v]) => <KV key={k} k={k} v={v} />)}
      </div>
    </div>
  );
}

/** 训练作品链接：支持完整 URL 或知天下作品 ID */
function parseWork(raw: string): OcProfileWork | null {
  const v = raw.trim();
  if (!v) return null;
  if (/^[A-Za-z0-9_-]{4,}$/.test(v)) {
    return {
      platform: 'zhitianxia',
      url: `https://3d.explorerglobal.cn/model/${v}`,
      workId: v,
      boundAt: Date.now(),
    };
  }
  try {
    const u = new URL(v);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const isZ = u.hostname === '3d.explorerglobal.cn' || u.hostname.endsWith('.explorerglobal.cn');
    const id = u.pathname.match(/\/model\/([^/?#]+)/)?.[1];
    return { platform: isZ ? 'zhitianxia' : 'other', url: u.toString(), workId: id, boundAt: Date.now() };
  } catch {
    return null;
  }
}

type WorkDiag = { level: 'ok' | 'warn' | 'bad'; text: string };

/** 素材侧诊断：作品模型看出来的问题，要能回溯到这组素材指标 */
function diagnoseProfile(p: OcProfile, t: Props['t']): WorkDiag[] {
  const s = p.summary;
  const out: WorkDiag[] = [];
  const pct = Math.round((s.passRate || 0) * 100);
  out.push(s.passRate >= 0.99
    ? { level: 'ok', text: t('assets.diagPassOk', { v: pct }) }
    : { level: 'bad', text: t('assets.diagPassBad', { v: pct }) });
  if (s.mode === '3dgs') {
    out.push(s.frames >= 88
      ? { level: 'ok', text: t('assets.diagFrames3dOk', { n: s.frames }) }
      : { level: 'bad', text: t('assets.diagFrames3dBad', { n: s.frames }) });
  } else {
    if (s.cameras < 24) out.push({ level: 'warn', text: t('assets.diagCams4d', { n: s.cameras }) });
    if (s.tiers < 4) out.push({ level: 'warn', text: t('assets.diagTiers4d', { n: s.tiers }) });
    if (s.frames < 360) out.push({ level: 'warn', text: t('assets.diagFrames4d', { n: s.frames }) });
    if (out.length === 1) out.push({ level: 'ok', text: t('assets.diag4dOk') });
  }
  return out;
}

function WorkPanel({ p, t, onChange }: { p: OcProfile; t: Props['t']; onChange: (w: OcProfileWork | null) => void }) {
  const work = p.snapshot?.work;
  const [draft, setDraft] = useState(work?.url ?? '');
  const [note, setNote] = useState(work?.note ?? '');
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const shellRef = useRef<HTMLDivElement>(null);
  // 远程档案异步合并后 work 才到；必须同步输入框，否则已绑定却显示空白
  useEffect(() => {
    setDraft(work?.url ?? '');
    setNote(work?.note ?? '');
  }, [work?.url, work?.note]);
  const diag = diagnoseProfile(p, t);
  // 未绑定时也展示知天下标识（主平台）；绑定外部作品才切到 W
  const isZ = work?.platform !== 'other';
  const bind = () => {
    const parsed = parseWork(draft);
    if (!parsed) { setError(t('assets.workBadId')); return; }
    setError('');
    onChange({ ...parsed, note: note.trim() || undefined });
  };
  const saveNote = () => {
    if (!work) return;
    onChange({ ...work, note: note.trim() || undefined });
  };
  return (
    <div className="oc-work-card">
      <div className="oc-work-head">
        <span className={'oc-work-logo' + (isZ ? '' : ' is-other')}>{isZ ? '知' : 'W'}</span>
        <div className="oc-work-title-wrap">
          <b>{t('assets.workTitle')}</b>
          <span>{work ? `${isZ ? t('assets.workLogo') : t('assets.workOther')} · ${t('assets.workBound')}` : t('assets.workNoBinding')}</span>
        </div>
        {work && (
          <button type="button" className="oc-work-preview-btn" onClick={() => setPreview(true)}>
            <GlobalOutlined /> {t('assets.workPreview')}
          </button>
        )}
      </div>
      <div className="oc-work-bind">
        <input value={draft} onChange={(e) => setDraft(e.target.value)}
          placeholder={t('assets.workPlaceholder')} spellCheck={false} />
        <button type="button" onClick={bind}>{work ? t('assets.workUpdate') : t('assets.workBind')}</button>
        {work && (
          <button type="button" className="is-ghost"
            onClick={() => { onChange(null); setDraft(''); setNote(''); }}>{t('assets.workUnbindShort')}</button>
        )}
      </div>
      {!work && <div className="oc-work-hint">{t('assets.workHint')}</div>}
      {error && <div className="oc-work-error">{error}</div>}
      {work && (
        <>
          <div className="oc-work-note">
            <div className="oc-work-note-head">
              <label>{t('assets.workNote')}</label>
              <button type="button" onClick={saveNote}>{t('assets.workSaveNote')}</button>
            </div>
            <textarea value={note} onChange={(e) => setNote(e.target.value)}
              placeholder={t('assets.workNotePlaceholder')} rows={2} />
          </div>
          <div className="oc-work-diag">
            <div className="oc-work-diag-title">{t('assets.workDiag')}</div>
            <div className="oc-work-diag-list">
              {diag.map((d, i) => (
                <div key={i} className={'oc-work-diag-row is-' + d.level}>
                  {d.level === 'ok' ? <CheckCircleFilled /> : d.level === 'warn' ? <WarningFilled /> : <CloseCircleFilled />}
                  <span>{d.text}</span>
                </div>
              ))}
            </div>
            <div className="oc-work-checklist">{t('assets.workChecklist')}</div>
          </div>
          <Modal open={preview} onCancel={() => setPreview(false)} footer={null}
            width="100vw" className="oc-work-preview-modal" destroyOnHidden title={null}
            rootClassName="oc-work-preview-root" zIndex={3000}
            style={{ maxWidth: 'none', top: 0, paddingBottom: 0 }}>
            <div className="oc-work-preview-shell" ref={shellRef}>
              <div className="oc-work-preview-bar">
                <span className={'oc-work-logo' + (isZ ? '' : ' is-other')}>{isZ ? '知' : 'W'}</span>
                <div className="oc-work-preview-name">
                  <b>{work.title || (isZ ? t('assets.workLogo') : t('assets.workOther'))}</b>
                  <span>{work.workId || 'trained work'}</span>
                </div>
                <div className="oc-work-preview-actions">
                  <button type="button" title={t('assets.workReload')} onClick={() => setReloadKey((v) => v + 1)}>
                    <ReloadOutlined />
                  </button>
                  <button type="button" title={t('assets.workFullscreen')}
                    onClick={() => {
                      const req = shellRef.current?.requestFullscreen?.();
                      if (req) void req.catch(() => {});
                    }}>
                    <FullscreenOutlined /> {t('assets.workFullscreen')}
                  </button>
                  <a href={work.url} target="_blank" rel="noreferrer">
                    <ExportOutlined /> {t('assets.workOpen')}
                  </a>
                </div>
              </div>
              <iframe key={reloadKey} className="oc-work-preview-frame" src={work.url} title={work.title || 'trained work'}
                allow="fullscreen; xr-spatial-tracking" allowFullScreen />
              <div className="oc-work-preview-tip">{t('assets.workPreviewTip')}</div>
            </div>
          </Modal>
        </>
      )}
    </div>
  );
}

/** 训练关联：本地模型 / 平台作品 / 步数种子高斯清晰度，一条素材的完整训练去向 */
function TrainPanel({ p, onLink, onUnlink, onEnrich }: { p: OcProfile; onLink?: (m: any) => void; onUnlink?: () => void; onEnrich?: (patch: Partial<OcProfileTrain>) => void }) {
  const [models, setModels] = useState<any[]>([]);
  useEffect(() => {
    let cancelled = false;
    fetch(buildApiUrl('/api/v1/experimental/opensplat/models?limit=100'), { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled && d?.models) setModels(d.models.filter((m: any) => (m.name || '').endsWith('.ply'))); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const tr = p.snapshot?.train;
  // 训练完成后档案无人回填质量字段：从模型列表补 gauss/iters（只补空值，不覆盖已有实测）。
  useEffect(() => {
    if (!tr?.modelUid || !onEnrich || !models.length) return;
    const patch = pickTrainEnrich(tr, models);
    if (Object.keys(patch).length) onEnrich(patch);
  }, [models, tr?.modelUid, tr?.gauss, tr?.iters, tr?.relOutliers]);
  const openLocal = () => {
    if (!tr?.modelUid) return;
    const content = buildApiUrl(`/static-models/opensplat/${tr.modelUid}.ply`);
    const settings = buildApiUrl('/app/supersplat-viewer26/settings.json');
    const viewer = buildApiUrl('/app/supersplat-viewer26/index.html');
    window.open(`${viewer}?content=${encodeURIComponent(content)}&settings=${encodeURIComponent(settings)}&brand=Viewer26`, '_blank');
  };
  const platform = tr?.platform === 'local' ? '本地训练' : tr?.platform === 'zhitianxia' ? '知天下训练' : '外部平台';
  const gradeColor = tr?.grade === 'ok' ? '#16a34a' : tr?.grade === 'fail' ? '#dc2626' : '#f59e0b';
  const cell = (k: string, v: ReactNode) => (
    <div key={k} style={{ fontSize: 12 }}>
      <span style={{ color: '#94a3b8', marginRight: 4 }}>{k}</span>
      <b>{v}</b>
    </div>
  );
  return (
    <div className="oc-work-card">
      <div className="oc-work-head">
        <span className={'oc-work-logo' + (tr?.platform === 'local' ? '' : ' is-other')}>
          {tr?.platform === 'local' ? '本' : tr?.platform === 'zhitianxia' ? '知' : 'W'}
        </span>
        <div className="oc-work-title-wrap">
          <b>训练关联</b>
          <span>{tr ? `${platform}${tr.modelUid ? ' · ' + tr.modelUid : ''}` : '未关联本地训练模型'}</span>
        </div>
        {tr?.platform === 'local' && tr.modelUid && (
          <button type="button" className="oc-work-preview-btn" onClick={openLocal}>
            <GlobalOutlined /> 预览模型
          </button>
        )}
      </div>
      {onLink && (
        <div style={{ marginTop: 8 }}>
          <Select
            size="small"
            showSearch
            allowClear
            value={tr?.modelUid}
            placeholder="从模型列表选择并关联本地模型…"
            style={{ width: '100%' }}
            optionFilterProp="label"
            options={models.map((m) => ({
              value: m.uid,
              label: `${m.name} · ${m.meta?.final_step ?? m.meta?.train_iters ?? m.meta?.iters ?? '—'}步 · ${Number(m.gaussian_count || 0).toLocaleString()}高斯`,
            }))}
            onChange={(uid) => { if (!uid) { onUnlink?.(); return; } const m = models.find((x) => x.uid === uid); if (m) onLink?.(m); }}
          />
        </div>
      )}
      {tr ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: 6, marginTop: 8 }}>
          {tr.importUid ? cell('录制导入包', tr.importUid) : null}
          {tr.frameTask ? cell('视频帧任务', tr.frameTask) : null}
          {tr.iters != null ? cell('训练步数', tr.iters) : null}
          {tr.seeds != null ? cell('种子点数', Number(tr.seeds).toLocaleString()) : null}
          {tr.gauss != null ? cell('高斯点数', Number(tr.gauss).toLocaleString()) : null}
          {tr.relOutliers != null ? cell('相对浮点', `${(Number(tr.relOutliers) * 100).toFixed(2)}%`) : null}
          {tr.sharpness != null ? cell('清晰度', Number(tr.sharpness).toFixed(1)) : null}
          {tr.grade ? cell('判定', <span style={{ color: gradeColor }}>{tr.grade}</span>) : null}
        </div>
      ) : (
        <div className="oc-work-hint">录制 → 导入训练 → 模型完成后，把本地球模型 uid 与参数写在这里，即可跨设备追溯。</div>
      )}
      {tr?.note && <div className="oc-work-hint" style={{ marginTop: 6 }}>{tr.note}</div>}
    </div>
  );
}

export function AssetLibrary({ t, activeModelKey, refreshToken, onApply, onToggleStar, onShowFrames }: Props) {
  // ★ hook 顺序铁律：全部 hook 先于任何条件 return，避免「Rendered more hooks」
  const [profiles, setProfiles] = useState<OcProfile[]>([]);
  const [assets, setAssets] = useState<Record<string, string | string[]>>({});
  const [view, setView] = useState<View>('list');
  const [selectedId, setSelectedId] = useState('');

  useEffect(() => {
    const list = loadProfiles();
    setProfiles(list);
    const keys = list.flatMap((p) => [
      ...(p.posterKey ? [p.posterKey] : []),
      ...p.runs.map((r) => r.galleryKey).filter((k): k is string => !!k),
    ]);
    void getAssets(keys).then(setAssets);
  }, [refreshToken]);

  const selected = useMemo(
    () => profiles.find((p) => p.id === selectedId) ?? null,
    [profiles, selectedId],
  );

  const posterOf = (p: OcProfile): string => {
    const a = p.posterKey ? assets[p.posterKey] : undefined;
    // 本地 IDB → 服务端同步来的 dataURL → 官方缩略图
    return typeof a === 'string' ? a : (p.posterData || p.thumbnailUrl || '');
  };
  const galleryOf = (key?: string): string[] => {
    const a = key ? assets[key] : undefined;
    return Array.isArray(a) ? a : [];
  };
  /** 手动关联本地训练模型：写 snapshot.train 并同步服务端 */
  const linkTrainModel = (m: any) => {
    if (!selected) return;
    const list = setProfileTrain(selected.id, {
      platform: 'local',
      modelUid: m.uid,
      importUid: m.meta?.import_package,
      frameTask: m.meta?.frame_source,
      iters: m.meta?.final_step ?? m.meta?.train_iters ?? m.meta?.iters,
      gauss: m.gaussian_count,
      note: '手动从模型列表关联',
    });
    setProfiles(list);
    const up = list.find((x) => x.id === selected.id);
    if (up) void pushRemoteProfile(up);
    message.success(`已关联 ${m.name}`);
  };

  /** 用模型列表补全训练质量字段（只补空值，训练完成后自动触发） */
  const enrichTrainModel = (patch: Partial<OcProfileTrain>) => {
    if (!selected) return;
    const tr = selected.snapshot?.train;
    if (!tr) return;
    const next: OcProfileTrain = { ...tr, ...patch };
    const changed = Object.entries(patch)
      .some(([k, v]) => (tr as unknown as Record<string, unknown>)[k] !== v);
    if (!changed) return;
    const list = setProfileTrain(selected.id, next);
    setProfiles(list);
    const up = list.find((x) => x.id === selected.id);
    if (up) void pushRemoteProfile(up);
  };

  /** 取消训练关联：清 snapshot.train 并同步服务端 */
  const unlinkTrainModel = () => {
    if (!selected) return;
    const list = setProfileTrain(selected.id, null);
    setProfiles(list);
    const up = list.find((x) => x.id === selected.id);
    if (up) void pushRemoteProfile(up);
    message.success('已取消训练关联');
  };

  /** 绑定作品：先落本地档案，再异步推服务端；失败不回滚本地 */
  const bindWork = (p: OcProfile, work: OcProfileWork | null) => {
    const list = setProfileWork(p.id, work);
    setProfiles(list);
    const updated = list.find((x) => x.id === p.id);
    if (updated) void pushRemoteProfile(updated).then(() => setProfiles(loadProfiles()));
    message.success(work ? t('assets.workBindOk') : t('assets.workUnbindOk'));
  };

  // ── L1 主列表：一行一模型，参数一览 ──
  if (view === 'list' || !selected) {
    return (
      <div className="oc-assets">
        <div className="oc-assets-head">
          <span className="oc-assets-title"><DatabaseOutlined /> {t('assets.title')}</span>
          <span className="oc-assets-count">{profiles.length}</span>
        </div>
        <div className="oc-assets-sub">{t('assets.sub')}</div>
        {profiles.length === 0 ? (
          <div className="oc-assets-empty">{t('assets.empty')}</div>
        ) : (
          <div className="oc-assets-list">
            {/* ★ 标星置顶排序：优质档案（训练效果好）永远排在最前，一键复用 */}
            {sortProfiles(profiles).map((p) => {
              const poster = posterOf(p);
              return (
                <div key={p.id}
                  className={'oc-assets-row' + (p.id === activeModelKey ? ' is-active' : '') + (p.starred ? ' is-starred' : '')}
                  title={t('assets.posterHint')}
                  onClick={() => { setSelectedId(p.id); setView('gallery'); }}>
                  <div className="oc-assets-poster">
                    {poster ? <img src={poster} alt="" /> : <PictureOutlined />}
                  </div>
                  <div className="oc-assets-main">
                    <div className="oc-assets-name">
                      {p.starred && <StarFilled className="oc-assets-star" />}
                      {p.name || t('assets.untitled')}
                      <span className={'oc-assets-mode' + (p.summary.mode === '4dgs' ? ' is-4d' : '')}>
                        {p.summary.mode === '4dgs' ? t('assets.mode4d') : t('assets.mode3d')}
                      </span>
                      {p.snapshot?.work && (
                        <span className="oc-assets-work-badge" title={p.snapshot.work.url}>
                          <GlobalOutlined /> {p.snapshot.work.platform === 'zhitianxia' ? t('assets.workLogo') : t('assets.workOther')}
                        </span>
                      )}
                      {p.snapshot?.train && (
                        <span className="oc-assets-work-badge" title={`${p.snapshot.train.modelUid || ''} · ${p.snapshot.train.iters ?? '—'} 步 · ${p.snapshot.train.gauss?.toLocaleString() ?? '—'} 高斯`}>
                          <ThunderboltOutlined /> {p.snapshot.train.platform === 'local' ? `本地 ${p.snapshot.train.iters ?? ''}步` : '平台'}
                        </span>
                      )}
                    </div>
                    <div className="oc-assets-meta">
                      {t('assets.created', { v: fmtTime(p.createdAt) })}
                      {' · '}{t('assets.captures', { n: p.runs.length })}
                      {' · '}{t('assets.frames', { n: p.summary.frames })}
                    </div>
                    <div className="oc-assets-summary">
                      <span>{zhVal(p.summary.trajMode)}</span>
                      <span>{p.summary.tiers} {t('traj.tierUnit')}</span>
                      <span>{p.summary.gapDeg.toFixed(0)}°</span>
                      <span>{p.summary.cameras}</span>
                      <span>{p.summary.lighting}</span>
                      <span className={p.summary.passRate >= 0.98 ? 'is-ok' : 'is-warn'}>
                        {t('assets.pass', { v: Math.round(p.summary.passRate * 100) })}
                      </span>
                    </div>
                  </div>
                  <div className="oc-assets-ops">
                    <button type="button"
                      className={p.starred ? 'is-star-btn on' : 'is-star-btn'}
                      title={p.starred ? t('assets.unstar') : t('assets.star')}
                      onClick={(e) => { e.stopPropagation(); onToggleStar(p.id, !p.starred); }}>
                      {p.starred ? <StarFilled /> : <StarOutlined />}
                    </button>
                    <button type="button" title={t('assets.detail')}
                      onClick={(e) => { e.stopPropagation(); setSelectedId(p.id); setView('detail'); }}>
                      <SettingOutlined />
                    </button>
                    <button type="button" className="is-apply" title={t('assets.apply')}
                      onClick={(e) => { e.stopPropagation(); onApply(p); }}>
                      <CheckOutlined />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  // ── L2 海报 / 帧网格 ──
  if (view === 'gallery') {
    const poster = posterOf(selected);
    return (
      <div className="oc-assets">
        <div className="oc-assets-nav">
          <button type="button" className="oc-assets-back" onClick={() => setView('list')}>
            <ArrowLeftOutlined /> {t('assets.back')}
          </button>
          <span className="oc-assets-nav-title">{selected.name}</span>
          <button type="button" className="oc-assets-goto" onClick={() => setView('detail')}>
            <SettingOutlined /> {t('assets.detail')}
          </button>
        </div>
        <div className="oc-assets-hero">
          {/* ★ §61：预览浮层 rootClassName → CSS 强制铺满视口（原图 640px 按原始像素显示在大屏上只有一小块） */}
          {poster ? <Image src={poster} width="100%" preview={{ mask: null, rootClassName: 'oc-img-zoom' }} /> : <PictureOutlined />}
        </div>
        {selected.runs.length === 0 ? (
          <div className="oc-assets-empty">{t('assets.noRuns')}</div>
        ) : selected.runs.map((r) => {
          // 跨设备档案没有本地 galleryKey，最新一次采集的网格用服务端 dataURL
          const g = galleryOf(r.galleryKey).length
            ? galleryOf(r.galleryKey)
            : (r === selected.runs[0] && selected.galleryData?.length ? selected.galleryData : []);
          return (
            <div className="oc-assets-run" key={`${r.at}-${r.galleryKey || ''}`}>
              <div className="oc-assets-run-head">
                <span>{fmtTime(r.at)}</span>
                <span>{t('assets.frames', { n: r.frames })}</span>
                <span>{t('assets.pass', { v: Math.round(r.passRate * 100) })}</span>
              </div>
              <div className="oc-assets-grid">
                {g.length
                  ? g.map((src, i) => (
                    // ★ 点击放大：antd Image 自带预览浮层（缩放/旋转）；§61 预览铺满视口
                    <Image key={i} src={src} wrapperClassName="oc-assets-cell" preview={{ mask: null, rootClassName: 'oc-img-zoom' }}
                      style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  ))
                  : (poster ? <Image src={poster} width="100%" preview={{ mask: null, rootClassName: 'oc-img-zoom' }} /> : <span>{t('assets.noPoster')}</span>)}
                {(() => {
                  const shown = g.length || (poster ? 1 : 0);
                  const fill = shown > 0 ? (4 - (shown % 4)) % 4 : 0;
                  if (!fill) return null;
                  return (
                    <div className="oc-assets-run-fill" style={{ gridColumn: `span ${fill}` }}>
                      <b>{t('assets.runFillTitle', { frames: r.frames, pass: Math.round(r.passRate * 100) })}</b>
                      <span>{t('assets.runFillSub', { n: shown })}</span>
                      <div className="oc-assets-run-fill-actions">
                        {onShowFrames && (
                          <button type="button" onClick={onShowFrames}>{t('assets.openFrames')}</button>
                        )}
                        <button type="button" onClick={() => setView('detail')}>{t('assets.openDetail')}</button>
                      </div>
                    </div>
                  );
                })()}
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  // ── L3 完整参数详情（字段名与 metadata.json 对齐）──
  const s = selected.snapshot;
  const traj = s.traj;
  const opt = s.options;
  const rec = (s.rec ?? {}) as unknown;
  const rig = pick(rec, 'rig');
  const motion = pick(rec, 'motion');
  const cams = nested(rig, 'cameras');
  const tierH = physicalTierHeight(s, selected.summary.gapDeg);

  const runRows: Row[] = [
    ['recMode', s.recMode],
    ['createdAt', fmtTime(selected.createdAt)],
    ['updatedAt', fmtTime(selected.updatedAt)],
    ['captures', selected.runs.length],
    ['frames', selected.summary.frames],
    ['passRate', `${Math.round(selected.summary.passRate * 100)}%`],
    ['tiers', selected.summary.tiers],
    ['tierGapDeg', +selected.summary.gapDeg.toFixed(1)],
    ['physicalTierHeightM', tierH === null ? '—' : +tierH.toFixed(2)],
    ['rigRadiusM', s.rigRadiusM ?? '—'],
  ];
  const lightRows: Row[] = [
    ['background', opt?.background],
    ['hideGridOnCapture', opt?.hideGridOnCapture],
    ['lighting.ambient', nested(opt, 'lighting', 'ambient')],
    ['lighting.key', nested(opt, 'lighting', 'key')],
    ['lighting.rim', nested(opt, 'lighting', 'rim')],
    ['aspect', opt?.aspect],
    ['captureHeight', opt?.captureHeight],
    ['format', opt?.format],
    ['fovDeg', opt?.fovDeg],
    ['transparent', opt?.transparent],
    ['rec.aspect', pick(rec, 'aspect')],
    ['rec.height', pick(rec, 'height')],
    ['rec.fps', pick(rec, 'fps')],
    ['rec.video', pick(rec, 'video')],
  ];
  const trajRows: Row[] = [
    ['mode', traj?.mode],
    ['tierCount', traj?.tierCount],
    ['effectiveTiers', traj ? effectiveTiers(traj) : undefined],
    ['bandGapDeg', traj?.bandGapDeg],
    ['effectiveBandGap', traj ? +effectiveBandGap(traj).toFixed(1) : undefined],
    ['samplesPerRing', traj?.samplesPerRing],
    ['elevationMinDeg', traj?.elevationMinDeg],
    ['elevationMaxDeg', traj?.elevationMaxDeg],
    ['azimuthSpanDeg', traj?.azimuthSpanDeg],
    ['fibonacciCount', traj?.fibonacciCount],
    ['radiusScale', traj?.radiusScale],
  ];
  const rigRows: Row[] = [
    ['layout', nested(rig, 'layout')],
    ['cameraCount', nested(rig, 'cameraCount')],
    ['tierCount', nested(rig, 'tierCount')],
    ['elevationDeg', nested(rig, 'elevationDeg')],
    ['elevationMaxDeg', nested(rig, 'elevationMaxDeg')],
    ['bandGapDeg', nested(rig, 'bandGapDeg')],
    ['camerasLength', Array.isArray(cams) ? cams.length : undefined],
    ['radiusOverride', nested(rig, 'radiusOverride')],
    ['durationSec', nested(rig, 'durationSec')],
    ['timelineFps', nested(rig, 'timelineFps')],
    ['sync', nested(rig, 'sync')],
    ['motion.source', nested(motion, 'source')],
    ['motion.clipIndex', nested(motion, 'clipIndex')],
    ['exportMode', pick(rec, 'exportMode')],
    ['camVideo', pick(rec, 'camVideo')],
  ];
  const qaRows: Row[] = [
    ['cover', '15% ~ 75%'],
    ['edgeTouch', '≤ 1.5%'],
    ['blurLaplacianVar', '拉普拉斯方差 ≥ 30'],
    ['heightFill (human)', '80% ~ 85%'],
    ['temporal', '静止画面 = 不合格（4D）'],
  ];

  return (
    <div className="oc-assets">
      <div className="oc-assets-nav">
        <button type="button" className="oc-assets-back" onClick={() => setView('list')}>
          <ArrowLeftOutlined /> {t('assets.back')}
        </button>
        <span className="oc-assets-nav-title">{selected.starred ? <StarFilled className="oc-assets-star" /> : null}{selected.name}</span>
        <Tooltip title={t('assets.detailHint')} placement="bottom">
          <InfoCircleOutlined className="oc-assets-info" />
        </Tooltip>
        <span className="oc-assets-nav-ops">
          <button type="button"
            className={selected.starred ? 'oc-assets-star-btn on' : 'oc-assets-star-btn'}
            title={selected.starred ? t('assets.unstar') : t('assets.star')}
            onClick={() => onToggleStar(selected.id, !selected.starred)}>
            {selected.starred ? <StarFilled /> : <StarOutlined />}
          </button>
          <button type="button" className="oc-assets-apply" onClick={() => onApply(selected)}>
            <CheckOutlined /> {t('assets.apply')}
          </button>
          <button type="button" className="oc-assets-del" title={t('assets.delete')}
            onClick={async () => {
              // 先等远端删除（含墓碑）成功，再删本地；失败则保留，避免服务端下次又把它同步回来
              const ok = await deleteRemoteProfile(selected);
              if (!ok) { message.warning(t('assets.deleteRemoteFail')); return; }
              removeProfile(selected.id);
              setProfiles(loadProfiles());
              setSelectedId('');
              setView('list');
            }}>
            <DeleteOutlined />
          </button>
        </span>
      </div>
      <WorkPanel p={selected} t={t} onChange={(w) => bindWork(selected, w)} />
      <TrainPanel p={selected} onLink={linkTrainModel} onUnlink={unlinkTrainModel} onEnrich={enrichTrainModel} />
      <Section title={t('assets.groupRun')} rows={runRows} />
      <Section title={t('assets.groupLight')} rows={lightRows} />
      <Section title={t('assets.group3d')} rows={trajRows} />
      <Section title={t('assets.group4d')} rows={rigRows} />
      <Section title={t('assets.groupQA')} rows={qaRows} />
    </div>
  );
}
