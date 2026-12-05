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
  CheckOutlined, StarFilled, StarOutlined, GlobalOutlined, ExportOutlined,
  CheckCircleFilled, WarningFilled, CloseCircleFilled, ReloadOutlined, FullscreenOutlined,
  InfoCircleOutlined, ThunderboltOutlined, DownloadOutlined,
} from '@ant-design/icons';
import {
  loadProfiles, getAssets, removeProfile, fmtTime, physicalTierHeight,
  sortProfiles, setProfileWork, setProfileTrain, saveProfilesList,
  type OcProfile, type OcProfileWork, type OcProfileTrain,
} from './core/profiles';
import { deleteRemoteProfile, pushRemoteProfile } from './core/remoteProfiles';
import { axiosInstance } from '@/admin/core/providers';
import { pickTrainEnrich } from './core/trainEnrich';
import { matchProfileModels, pickCurrentModel } from './core/profileModels';
import { effectiveTiers, effectiveBandGap } from './core/trajectory';
import { buildApiUrl } from '@/utils/apiConfig';

type View = 'list' | 'gallery' | 'detail';
/** 用统一查看器打开本地训练成品 */
function openPlyViewer(uid: string) {
  if (!uid) return;
  const content = buildApiUrl(`/static-models/opensplat/${uid}.ply`);
  const settings = buildApiUrl('/app/supersplat-viewer26/settings.json');
  const viewer = buildApiUrl('/app/supersplat-viewer26/index.html');
  window.open(`${viewer}?content=${encodeURIComponent(content)}&settings=${encodeURIComponent(settings)}&brand=Viewer26`, '_blank');
}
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
  }, [models, tr?.modelUid, tr?.gauss, tr?.iters]);
  const openModel = (uid: string) => { openPlyViewer(uid); };
  const openLocal = () => { if (tr?.modelUid) openModel(tr.modelUid); };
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
              label: `${m.display_name || m.name} · ${m.meta?.train_iters ?? m.meta?.final_step ?? m.meta?.iters ?? '—'}步 · ${Number(m.gaussian_count || 0).toLocaleString()}高斯`,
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
  /** 详情页一级页签：动作包·成品 / 帧网格 / 参数详情（首层页签，减少点击层级） */
  const [detailTab, setDetailTab] = useState<'actions' | 'frames' | 'params'>('actions');
  const [importItems, setImportItems] = useState<any[]>([]);
  const [importsLoading, setImportsLoading] = useState(false);
  const [importsTick, setImportsTick] = useState(0);
  const [versionFilter, setVersionFilter] = useState('');
  const [downloadState, setDownloadState] = useState<{ kind: '' | 'models' | 'profile'; pct: number }>({ kind: '', pct: 0 });
  // ★ 2026-12-01 自动训练关联：导入包 → 训练成品回填档案，无需手动选择模型
  const [modelList, setModelList] = useState<any[]>([]);
  const autoLinkSig = useRef('');

  useEffect(() => {
    let cancelled = false;
    fetch(buildApiUrl('/api/v1/experimental/opensplat/models?limit=100'), { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled && d?.models) setModelList(d.models.filter((m: any) => (m.name || '').endsWith('.ply'))); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [refreshToken]);

  useEffect(() => {
    if (!modelList.length || !profiles.length) return;
    const sig = profiles.map((p) => `${p.id}:${p.snapshot?.train?.importUid || ''}:${p.snapshot?.train?.modelUid || ''}`).join('|')
      + '#' + modelList.map((m) => m.uid).join(',');
    if (sig === autoLinkSig.current) return;
    autoLinkSig.current = sig;
    const changed: OcProfile[] = [];
    const next = profiles.map((p) => {
      const tr = p.snapshot?.train;
      const cards = matchProfileModels(p, modelList);
      if (!cards.length) return p;
      // 当前关联指向：已有 uid 命中则保持；否则取最新完成的动作（列表末尾）
      const cur = pickCurrentModel(cards, tr?.modelUid);
      if (!cur) return p;
      if (tr && tr.modelUid === cur.uid && tr.iters === cur.steps && tr.gauss === cur.gauss) return p;
      const up: OcProfile = {
        ...p,
        snapshot: {
          ...p.snapshot,
          train: {
            ...(tr || {}),
            platform: 'local',
            modelUid: cur.uid,
            importUid: tr?.importUid || cur.importUid,
            iters: cur.steps ?? tr?.iters,
            gauss: cur.gauss ?? tr?.gauss,
            note: tr?.modelUid ? tr.note : '训练完成自动关联（档案动作包匹配）',
          },
        },
      };
      changed.push(up);
      return up;
    });
    if (changed.length) {
      saveProfilesList(next);
      setProfiles(next);
      changed.forEach((u) => { void pushRemoteProfile(u); });
    }
  }, [modelList, profiles]);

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
  /** 把档案当前关联切到指定动作成品 */
  const linkFromCard = (uid: string) => {
    if (!selected) return;
    const m = modelList.find((x) => x.uid === uid);
    const item = importItems.find((x: any) => x?.model?.uid === uid);
    const list = setProfileTrain(selected.id, {
      platform: 'local',
      modelUid: uid,
      importUid: (item?.import_uid || m?.meta?.import_uid || m?.meta?.import_package) as string | undefined,
      iters: item?.model?.final_step,
      gauss: item?.model?.gauss,
      note: '从档案动作成品切换',
    });
    setProfiles(list);
    const up = list.find((x) => x.id === selected.id);
    if (up) void pushRemoteProfile(up);
  };
  /** 动作包列表（含已训练成品），进入详情页/刷新时拉取 */
  useEffect(() => {
    if (view !== 'detail' || !selected) return;
    let cancelled = false;
    setImportsLoading(true);
    let fullDone = false;
    // 先取最新版本 16 条让卡片立即可用；全量（用于版本时间轴）随后补齐，避免 90 条 N+1 阻塞首屏
    axiosInstance.get('/generation/opensplat/imports', {
      params: { profile_id: selected.remoteId || '', model_key: selected.modelKey || '', limit: 16 },
    })
      .then((r) => {
        if (cancelled || fullDone) return;
        setImportItems(Array.isArray(r.data?.imports) ? r.data.imports : []);
        setImportsLoading(false);
      })
      .catch(() => { /* 全量请求兜底 */ });
    axiosInstance.get('/generation/opensplat/imports', {
      params: { profile_id: selected.remoteId || '', model_key: selected.modelKey || '', limit: 500 },
    })
      .then((r) => {
        if (cancelled) return;
        fullDone = true;
        setImportItems(Array.isArray(r.data?.imports) ? r.data.imports : []);
      })
      .catch(() => { if (!cancelled && !fullDone) setImportItems([]); })
      .finally(() => { if (!cancelled) setImportsLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, selected?.id, selected?.remoteId, selected?.modelKey, refreshToken, importsTick]);

  // ── 动作包海报（原画质首帧）与下载（2026-12-02）──
  const apiPath = (u: string) => (u || '').replace(/^\/api\/v1/, '');
  const [posterUrls, setPosterUrls] = useState<Record<string, string>>({});
  const posterUrlsRef = useRef<Record<string, string>>({});
  useEffect(() => {
    let cancelled = false;
    const active = versionFilter || (importItems.length ? String(importItems[0].version || '未标注') : '');
    if (!active) return () => { cancelled = true; };
    const wanted = active === '全部'
      ? importItems
      : importItems.filter((it: any) => String(it.version || '未标注') === active);
    (async () => {
      for (const it of wanted) {
        const uid = it?.import_uid;
        if (!uid || !it?.poster_url || posterUrlsRef.current[uid]) continue;
        try {
          const r = await axiosInstance.get(apiPath(it.poster_url), { responseType: 'blob' });
          if (cancelled) return;
          const url = URL.createObjectURL(r.data);
          posterUrlsRef.current[uid] = url;
          setPosterUrls({ ...posterUrlsRef.current });
        } catch { /* 单张失败不阻塞 */ }
      }
    })();
    return () => { cancelled = true; };
  }, [importItems, versionFilter]);
  useEffect(() => () => {
    Object.values(posterUrlsRef.current).forEach((u) => URL.revokeObjectURL(u));
    posterUrlsRef.current = {};
  }, []);

  // 按“动画片段”分组：40 个包 = 若干动作 × 时刻切片，不是 40 个不同动作
  const CLIP_ORDER = ['Dance', 'Death', 'Idle', 'Jump', 'No', 'Punch', 'Running', 'Sitting', 'Standing'];
  const clipOfImport = (im: any): string => {
    if (im?.clip) return String(im.clip);
    const text = `${im?.display_name || ''} ${im?.note || ''}`;
    for (const c of CLIP_ORDER) {
      if (new RegExp(`(^|[\s·])${c}([\s·]|$)`, 'i').test(text)) return c;
    }
    return '未记录动作（旧包）';
  };
  const versionStats = useMemo(() => {
    const map = new Map<string, { count: number; actions: Set<string>; cams: Set<number>; newest: string }>();
    for (const im of importItems) {
      const v = String(im.version || '未标注');
      const cur = map.get(v) || { count: 0, actions: new Set<string>(), cams: new Set<number>(), newest: '' };
      cur.count += 1;
      cur.actions.add(clipOfImport(im));
      if (im.cams) cur.cams.add(Number(im.cams));
      const at = String(im.created_at || '');
      if (at > cur.newest) cur.newest = at;
      map.set(v, cur);
    }
    const list = [...map.entries()].map(([version, st]) => ({ version, ...st }));
    list.sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
    return [
      ...list,
      { version: '全部', count: importItems.length, actions: new Set(importItems.map((im: any) => clipOfImport(im))), cams: new Set(importItems.map((im: any) => Number(im.cams || 0)).filter(Boolean)), newest: '' },
    ];
  }, [importItems]);
  const latestVersion = versionStats.find((v) => v.version !== '全部')?.version || '全部';
  const effectiveVersion = versionFilter || latestVersion;
  const visibleItems = useMemo(() => {
    if (!effectiveVersion) return [];
    if (effectiveVersion === '全部') return importItems;
    return importItems.filter((im: any) => String(im.version || '未标注') === effectiveVersion);
  }, [importItems, effectiveVersion]);
  const clipGroups = useMemo(() => {
    const map = new Map<string, any[]>();
    for (const im of visibleItems) {
      const c = clipOfImport(im);
      if (!map.has(c)) map.set(c, []);
      map.get(c)!.push(im);
    }
    const extra = [...map.keys()].filter((c) => !CLIP_ORDER.includes(c) && c !== '未记录动作（旧包）').sort();
    return [...CLIP_ORDER, ...extra, '未记录动作（旧包）'].filter((c) => map.has(c)).map((c) => ({ clip: c, items: map.get(c)! }));
  }, [visibleItems]);
  const clipCount = clipGroups.filter((g) => g.clip !== '未记录动作（旧包）').length;
  /** 已训练时刻是否按固定步长采样（如 12fps 每 2 个 24fps 时刻取 1 帧） */
  const trainedParity = useMemo(() => {
    const ms = visibleItems.filter((im: any) => im.model).map((im: any) => Number(im.moment)).filter(Number.isFinite);
    return ms.length >= 3 && ms.every((m) => m % 2 === ms[0] % 2) ? ms[0] % 2 : null;
  }, [visibleItems]);

  const downloadBlob = async (url: string, filename: string, kind: '' | 'models' | 'profile' = '') => {
    if (kind) setDownloadState({ kind, pct: 0 });
    try {
      const r = await axiosInstance.get(url, {
        responseType: 'blob',
        timeout: 0,
        onDownloadProgress: (evt: any) => {
          if (!kind) return;
          const total = Number(evt?.total || 0);
          const loaded = Number(evt?.loaded || 0);
          const pct = total > 0 ? Math.min(99, Math.round((loaded / total) * 100)) : 0;
          setDownloadState({ kind, pct });
        },
      });
      const u = URL.createObjectURL(r.data);
      const a = document.createElement('a');
      a.href = u;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(u), 15000);
    } catch (e: any) {
      const detail = String(e?.code === 'ECONNABORTED' ? '请求超时' : (e?.message || e)).slice(0, 80);
      message.error(`下载失败：${detail}`);
    } finally {
      if (kind) setDownloadState({ kind: '', pct: 0 });
    }
  };
  const downloadOne = (im: any) => void downloadBlob(apiPath(im.download_url), `${im.import_uid}.zip`);
  const downloadProfileZip = () => {
    if (!selected) return;
    const qs = `profile_id=${encodeURIComponent(selected.remoteId || '')}&model_key=${encodeURIComponent(selected.modelKey || '')}`;
    void downloadBlob(`/generation/opensplat/imports/export?${qs}`, `动作包_${selected.name || 'export'}.zip`, 'profile');
  };
  const downloadOfficialModelsZip = () => {
    if (!selected) return;
    const ver = effectiveVersion || '全部';
    if (!ver || ver === '全部') {
      message.warning('请先选择一个录制版本，再导出官方 4D 交付包');
      return;
    }
    const qs = `profile_id=${encodeURIComponent(selected.remoteId || '')}&model_key=${encodeURIComponent(selected.modelKey || '')}&version=${encodeURIComponent(ver)}&official=1`;
    void downloadBlob(`/generation/opensplat/models/export?${qs}`, `4DGS_${selected.name || 'model'}_${ver}_12fps.zip`, 'models');
  };
  const openPoster = (im: any) => {
    const cached = posterUrlsRef.current[im.import_uid];
    if (cached) { window.open(cached, '_blank'); return; }
    axiosInstance.get(apiPath(im.poster_url), { responseType: 'blob' }).then((r) => {
      const u = URL.createObjectURL(r.data);
      posterUrlsRef.current[im.import_uid] = u;
      setPosterUrls({ ...posterUrlsRef.current });
      window.open(u, '_blank');
    }).catch(() => message.warning(t('assets.originalFail')));
  };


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
      iters: m.meta?.train_iters ?? m.meta?.final_step ?? m.meta?.iters,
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
    if (tr.gauss === next.gauss && tr.iters === next.iters) return;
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

  /** 一键排队：本档案下所有已归档动作包串行训练（960/自动：24v 1000、48v 1500） */
  const queueTrainAll = (p: OcProfile) => {
    Modal.confirm({
      title: '一键排队训练',
      content: `将把「${p.name}」档案下所有已归档动作包加入训练队列（960p / 自动步数：24v 1000、48v 1500；串行执行，避免抢内存）。`,
      okText: '开始排队',
      cancelText: '取消',
      onOk: async () => {
        try {
          const body = new URLSearchParams();
          if (p.remoteId) body.set('profile_id', p.remoteId);
          body.set('model_key', p.modelKey || p.name || '');
          body.set('iters', '0');
          body.set('res', '960');
          body.set('densify_until', '800');
          body.set('seed', 'auto');
          body.set('only_missing', 'true');
          const res = await axiosInstance.post(
            '/generation/opensplat/cpu-native/queue/by-profile',
            body,
            { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
          );
          const d = res.data || {};
          const skipped = d.skipped_trained ? `，跳过已训练 ${d.skipped_trained} 个` : '';
          message.success(`已排队 ${d.count ?? 0} 个动作包${skipped}：${(d.import_uids || []).join('、') || '—'}（可在「模型日志」查看进度）`);
          setImportsTick((v) => v + 1);
        } catch (e: any) {
          message.error(e?.response?.data?.detail || '排队失败：该档案可能还没有已归档的动作包');
        }
      },
    });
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
                  onClick={() => { setSelectedId(p.id); setDetailTab('actions'); setView('detail'); }}>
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
        <button type="button" className="oc-assets-back" title={t('assets.back')} aria-label={t('assets.back')} onClick={() => setView('list')}>
          <ArrowLeftOutlined />
        </button>
        <span className="oc-assets-nav-title" title={selected.name}>{selected.starred ? <StarFilled className="oc-assets-star" /> : null}{selected.name}</span>
        <div className="oc-detail-tabs oc-detail-tabs-inline">
          <button type="button" className={'oc-detail-tab' + (detailTab === 'actions' ? ' on' : '')} onClick={() => setDetailTab('actions')}>
            动作包{importItems.length ? <span className="n">{importItems.length}</span> : null}
          </button>
          <button type="button" className={'oc-detail-tab' + (detailTab === 'frames' ? ' on' : '')} onClick={() => setDetailTab('frames')}>帧网格</button>
          <button type="button" className={'oc-detail-tab' + (detailTab === 'params' ? ' on' : '')} onClick={() => setDetailTab('params')}>参数</button>
        </div>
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
          <button type="button" className="oc-assets-apply" title={t('assets.apply')} aria-label={t('assets.apply')} onClick={() => onApply(selected)}>
            <CheckOutlined />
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
      {detailTab === 'actions' ? (
        <div>
          <div className="oc-actions-bar">
            <Tooltip title="补齐该档案未训练的动作包；24v=1000、48v=1500，串行执行">
              <button type="button" className="oc-work-preview-btn is-primary" onClick={() => queueTrainAll(selected)}>
                <ThunderboltOutlined /> 一键训练
              </button>
            </Tooltip>
            <span className="oc-spacer" />
            <Tooltip title="4D 包：ModelName/ModelName_Action_12fps/time_*.ply，无 meta/海报；需先选中单个录制版本">
              <button type="button" className="oc-work-preview-btn is-primary" disabled={downloadState.kind !== ''} onClick={() => downloadOfficialModelsZip()}>
                <DownloadOutlined /> {downloadState.kind === 'models' ? `4D包 ${downloadState.pct ? `${downloadState.pct}%` : '打包中…'}` : '4D包'}
              </button>
            </Tooltip>
            <Tooltip title="录制包：录制帧 + 位姿（训练输入），不是训练成品">
              <button type="button" className="oc-work-preview-btn" disabled={downloadState.kind !== ''} onClick={() => downloadProfileZip()}>
                <DownloadOutlined /> {downloadState.kind === 'profile' ? `录制包 ${downloadState.pct ? `${downloadState.pct}%` : '打包中…'}` : '录制包'}
              </button>
            </Tooltip>
            <span className="oc-actions-count">动作切片 {visibleItems.length}（{clipCount} 个动作 × 时刻）· 成品 {visibleItems.filter((x) => x.model).length}</span>
            <Tooltip title="4D包=按交付目录导出的逐帧PLY；录制包=帧+位姿（训练输入）">
              <InfoCircleOutlined className="oc-actions-info" />
            </Tooltip>
          </div>
          {versionStats.length > 2 ? (
            <div className="oc-version-timeline" role="tablist" aria-label="录制版本时间轴">
              {versionStats.map((v, idx) => {
                const role =
                  v.version === '全部' ? '全部版本' :
                  v.version === 'V1' ? '旧版' :
                  v.version === 'V2' ? '新版标准' :
                  v.version === 'V0' ? '测试参考' :
                  /^S\d+/i.test(v.version) ? '标准版本' : '未标注';
                const cams = [...v.cams].sort((a, b) => a - b).join('/');
                const meta = v.version === '全部' ? `${v.count}片` : `${cams ? `${cams}v` : '—'} · ${v.count}片`;
                const isLatest = idx === 0 && v.version !== '全部';
                const badge = isLatest ? '最新' : v.version === 'V1' ? '旧版' : v.version === 'V0' ? '测试' : '';
                const date = v.newest ? String(v.newest).slice(5, 10).replace('-', '/') : '';
                return (
                  <button
                    key={v.version}
                    type="button"
                    role="tab"
                    aria-selected={effectiveVersion === v.version}
                    className={'oc-version-node' + (effectiveVersion === v.version ? ' is-on' : '') + (isLatest ? ' is-latest' : '')}
                    onClick={() => setVersionFilter(v.version)}
                    title={`${v.version} · ${role} · ${cams || '—'} · ${v.count} 个切片${date ? ` · ${date}` : ''}`}
                  >
                    <span className="oc-version-dot" />
                    <span className="oc-version-title">{v.version}{badge ? <em className={v.version === 'V1' ? 'legacy' : ''}>{badge}</em> : null}</span>
                    <span className="oc-version-meta">{meta}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
          {importsLoading && !importItems.length ? (
            <div className="oc-work-hint">正在读取动作切片…</div>
          ) : importItems.length === 0 ? (
            <div className="oc-work-hint">该档案还没有可训练的动作包。从录制棚导出帧（导入包）后会自动出现在这里；训练完成的动作模型会显示「预览」。</div>
          ) : (
            <div className="oc-action-grid">
              {clipGroups.flatMap((g) => [
                <div key={`g-${g.clip}`} className="oc-action-group-title" style={{ gridColumn: '1 / -1' }}>
                  {g.clip} · {g.items.length} 个时刻切片 · 成品 {g.items.filter((x) => x.model).length}
                </div>,
                ...g.items.map((im: any, i: number) => {
                const mid = im.model?.uid;
                const isCurrent = !!mid && mid === selected.snapshot?.train?.modelUid;
                const poster = posterUrls[im.import_uid];
                return (
                  <div key={im.import_uid} className={'oc-action-card' + (im.model ? ' is-trained' : '') + (isCurrent ? ' is-current' : '')}>
                    <button type="button" className="oc-action-poster" title="查看原图（高清）" onClick={() => openPoster(im)}>
                      {poster ? <img src={poster} alt="" loading="lazy" /> : <span className="oc-action-poster-empty">无海报</span>}
                      <span className="oc-action-no">{Number.isFinite(Number(im.moment)) ? `m${Number(im.moment)}` : i + 1}</span>
                    </button>
                    <div className="oc-action-body">
                      <div className="oc-action-name" title={im.display_name || im.import_uid}>
                        {im.display_name || im.note || im.import_uid}
                      </div>
                      <div className="oc-action-meta">
                        {im.cams ? `${im.cams}v · ` : ''}{im.frame_count ? `${im.frame_count}帧 · ` : ''}
                        {String(im.created_at || '').replace('T', ' ').slice(0, 16)}
                        {im.model?.final_step ? ` · ${im.model.final_step}步` : ''}
                        {im.model?.gauss ? ` · ${Number(im.model.gauss).toLocaleString()}高斯` : ''}
                        {im.model?.psnr ? ` · PSNR ${Number(im.model.psnr).toFixed(2)}` : ''}
                      </div>
                      <div className="oc-action-tags">
                        <span className="oc-tag">{im.version || '旧版'}</span>
                        {Number.isFinite(Number(im.moment)) ? <span className="oc-tag">m{Number(im.moment)}</span> : null}
                        {im.model ? <span className="oc-tag ok">已训练</span> : (
                          trainedParity !== null && Number(im.moment) % 2 !== trainedParity
                            ? <span className="oc-tag none" title="本轮 12fps 交付每 2 个 24fps 时刻取 1 帧，此切片未纳入训练">采样外</span>
                            : <span className="oc-tag none">未训练</span>
                        )}
                        {isCurrent ? <span className="oc-tag cur">当前</span> : null}
                      </div>
                      <div className="oc-action-ops">
                        {mid ? (
                          <button type="button" className="is-preview" onClick={() => openPlyViewer(mid)}>预览</button>
                        ) : null}
                        <button type="button" onClick={() => downloadOne(im)}>下载</button>
                        {mid && !isCurrent ? (
                          <button type="button" onClick={() => linkFromCard(mid)}>设为当前</button>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
                }),
              ])}
            </div>
          )}
        </div>
      ) : detailTab === 'frames' ? (
        <div>
          {selected.runs.length === 0 ? (
            <div className="oc-work-hint">该档案还没有采集记录。</div>
          ) : selected.runs.map((r) => {
            const g = galleryOf(r.galleryKey).length
              ? galleryOf(r.galleryKey)
              : (r === selected.runs[0] && selected.galleryData?.length ? selected.galleryData : []);
            const poster = posterOf(selected);
            return (
              <div className="oc-assets-run" key={`${r.at}-${r.galleryKey || ''}`}>
                <div className="oc-assets-run-head">
                  <span>{fmtTime(r.at)}</span>
                  <span>{t('assets.frames', { n: r.frames })}</span>
                  <span>{t('assets.pass', { v: Math.round(r.passRate * 100) })}</span>
                </div>
                <div className="oc-assets-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))' }}>
                  {g.length
                    ? g.map((src, i) => (
                      <Image key={i} src={src} wrapperClassName="oc-assets-cell" preview={{ mask: null, rootClassName: 'oc-img-zoom' }}
                        style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    ))
                    : (poster ? <Image src={poster} width="100%" preview={{ mask: null, rootClassName: 'oc-img-zoom' }} /> : <span>{t('assets.noPoster')}</span>)}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <>
          <WorkPanel p={selected} t={t} onChange={(w) => bindWork(selected, w)} />
          <TrainPanel p={selected} onLink={linkTrainModel} onUnlink={unlinkTrainModel} onEnrich={enrichTrainModel} />
          <Section title={t('assets.groupRun')} rows={runRows} />
          <Section title={t('assets.groupLight')} rows={lightRows} />
          <Section title={t('assets.group3d')} rows={trajRows} />
          <Section title={t('assets.group4d')} rows={rigRows} />
          <Section title={t('assets.groupQA')} rows={qaRows} />
        </>
      )}
    </div>
  );
}
