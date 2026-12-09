// 环绕录制抽帧 · 主页面（HONGYANG 独立模块，零官方改动）
// 布局：世界网格视口(中) + 左栏图标条 + 右面板(对应左侧按钮) + 顶画幅胶囊 + 底录制条 + 抽帧列表抽屉。
// ★ 交互定调：录制弹框只保存参数；底栏最左第一个「开始录制」是唯一开拍入口。
// ★ 视觉定调：第三人称视角 —— 观察相机不动、模型居中静止，蓝色采集相机绕模型球面执行抽帧；
//   黄色=计划机位/轨迹环，蓝色=已执行抽帧，当前执行机位亮蓝。
// ★ 取景定调：抽帧时按「行业采集规范」自动取景（首帧实测覆盖率 → 反推距离），并逐帧质检。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ConfigProvider, message, notification } from 'antd';
import type { AspectRatio, CaptureOptions, CapturedFrame, ModelKind, TrajectoryConfig } from './core/types';
import { planTrajectory, estimateFrameCount, aspectNum, rigBaseDistance, orbitDistance, scalePoseDistance, ringSegments, effectiveTiers, effectiveBandGap, normalizeTraj, wayOfTraj, applyWay, type TrajWayKey } from './core/trajectory';
import {
  runCapture, runRigCapture, releaseFrames, aspectDims, estimateFrameBytes, humanBytes, MAX_FRAMES, type CaptureSignal,
} from './core/extractor';
import { buildDatasetZip, buildRigCameraZip, buildRigDatasetZip, buildRigPerCameraZips, datasetFilename } from './core/zip';
import { triggerDownload } from './core/download';
import { buildQualityReport, reportSummary, QUALITY, QUALITY_4D } from './core/quality';
import { buildVideoFromFrames, detectVideoSupport } from './core/video';
import type { CaptureViewportHandle } from './CaptureViewport';
import { CaptureViewport } from './CaptureViewport';
import { BottomBar, LeftRail, TopCapsule, type TabKey } from './Chrome';
import { HardwareAuditButton } from './HardwareAuditButton';
import { FeatureClosureBadge } from '../../dev-knowledge/FeatureClosure';
import { RightPanel } from './Panels';
import { FramesDrawer } from './FramesDrawer';
import { RecordModal, type RecMode, type RecSettings } from './RecordModal';
import { ModelHubModal } from './ModelHubModal';
import { applyFullDomePreset, FULL_DOME_PRESET, buildRigCameras, defaultRig, rigMomentPlan, rigPoseList, rigSummary, RIG_FRAME_BUDGET_4D, clampMomentsToFrames, domeTierCount, domeTierGap, rigEnabledCameras, wayFromLayout } from './core/rig';
import { suggestFraming, type FramingSuggestion, type ShapeOverride } from './core/framingPreset';
import { coverageGrid, type CoverageGrid } from './core/coverage';
import type { MotionClip, MotionSettings } from './core/motion';
import { defaultMotion, momentTimes, motionIsDynamic, preferredMotion, motionPeriodSec } from './core/motion';
import {
  cacheModelBytes, canonicalModelKey, fileContentKey, getCachedModel, loadSession, pinModelKey, saveSession, type OcSessionModel,
} from './core/session';
import { sanitizeOptions, sanitizeRecLike, sanitizeTrajectory } from './core/persistValidation';
import { loadVizSettings, saveVizSettings, normalizeVizSettings, DEFAULT_VIZ_SETTINGS, type OcVizSettings } from './core/vizSettings';
import { userScopedKey } from './core/userScope';
import { ocPopupContainer } from './core/portal';
import {
  upsertProfile, makeThumb, MAX_GALLERY, setProfileStarred, loadProfiles,
  type OcProfile, type OcProfileSnapshot, type OcProfileSummary,
} from './core/profiles';
import { pushRemoteProfile, starRemoteProfile, syncRemoteProfiles } from './core/remoteProfiles';
import { fetchRemoteState, pushRemoteState, type RemoteState } from './core/remoteState';
import { useOrbitT } from './i18n';
import { ocFail, ocSoft } from './core/diagnostics';
import { buildApiUrl } from '@/utils/apiConfig';
import { loadLocks, saveLocks } from './core/locks';
import { normalizeCaptureHeight } from './core/resolution';
import './OrbitCapturePage.css';

/** 视口可渲染的模型文件扩展名（与手动上传 accept 一致；.ply 有歧义，尊重用户类型选择再自动纠正） */
const OC_MODEL_FILE_RE = /\.(glb|gltf|obj|ply|spz|splat)$/i;

/** ★ 默认轨迹 = 「行业标准」预设：±45° 四层、层间 30°、每圈 24 张（重叠 ≈81%），约 80 帧。
 *  依据公开采集规范（每圈 18~36 张、重叠 ≥70%、层间 30~45°），详见 DESIGN.md §16。 */
const DEFAULT_TRAJ: TrajectoryConfig = {
  mode: 'spherical',
  bandGapDeg: 30,
  samplesPerRing: 24,
  elevationMinDeg: -45,
  elevationMaxDeg: 45,
  fibonacciCount: 200,
  radiusScale: 1, // ★ 语义：全貌安全距离 × 系数（1.0 = 刚好全貌入镜）
  azimuthSpanDeg: 360, // 360 = 整圈 / 180 = 半圈
  tierCount: 0, // 0 = 按层间距自动推导层数；用户可在轨迹面板改成显式 2~12 层
};

const DEFAULT_OPTIONS: CaptureOptions = {
  background: '#000000',
  hideGridOnCapture: true,
  lighting: { ambient: 1, key: 1 },
  aspect: '16:9',
  // ★ 训练素材硬门槛：默认且最低 1080p（竖屏为 1080×1920），只允许往 4K 升。
  //   统一钳制在 core/resolution.ts，UI、旧会话、档案套用与直接调用都不能绕过。
  captureHeight: 1080,
  fovDeg: 50,
};

/** 未打开过录制设置弹框时的默认参数：直接点「开始录制」也能跑完整链路 */
const DEFAULT_REC: RecSettings = {
  mode: '3dgs',
  output: 'frames',
  height: DEFAULT_OPTIONS.captureHeight,
  aspect: DEFAULT_OPTIONS.aspect,
  format: 'png',
  fps: 30,
  video: false,
  transparent: false,
  rig: defaultRig(),
  motion: defaultMotion(),
  exportMode: 'merged',
  camVideo: false,
};

/** 输出面板与录制弹框共用 options 真源，开拍前消除旧 rec 快照造成的“显示已改、实际未改”。 */
function withOutputOptions(rec: RecSettings, options: CaptureOptions): RecSettings {
  return {
    ...rec,
    aspect: options.aspect,
    height: normalizeCaptureHeight(options.aspect, options.captureHeight),
    format: options.format ?? rec.format,
    fps: options.fps ?? rec.fps,
    transparent: (options.transparent ?? rec.transparent) && (options.format ?? rec.format) === 'png',
  };
}

const FOV_DEG = 50;

/** ★ P2 自动填充只碰这 5 个字段；画幅单独走 changeAspect，mode 只在「采用推荐」时切换 */
const FRAMING_TRAJ_FIELDS = ['radiusScale', 'samplesPerRing', 'tierCount', 'elevationMinDeg', 'elevationMaxDeg'] as const;

export function OrbitCapturePage() {
  const t = useOrbitT();
  const viewportRef = useRef<CaptureViewportHandle>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<CaptureSignal>({ cancelled: false, paused: false, limitHit: false });
  /** 同步采集锁：setRecording 是异步的，延迟重录与手动开拍同一 tick 撞车时必须由 ref 兜底 */
  const captureBusyRef = useRef(false);
  const progressStartedAtRef = useRef(0);
  /** 抽帧开始瞬间的轨迹配置快照：打包时写进 metadata，避免抽帧后改参数导致素材与配置不符 */
  const captureTrajRef = useRef<TrajectoryConfig | null>(null);
  /** ★ 开拍瞬间冻结的完整配置：档案库与 metadata.json 用同一份，避免录制后改参数导致对不上 */
  const captureConfigRef = useRef<OcProfileSnapshot | null>(null);
  /** 档案库重载令牌：每次录制完成 +1，抽屉里的档案列表立刻刷新 */
  const [profileToken, setProfileToken] = useState(0);
  /** 远端档案只合并一次（同一页面生命周期） */
  const remoteProfilesSyncedRef = useRef(false);
  useEffect(() => {
    if (remoteProfilesSyncedRef.current) return;
    remoteProfilesSyncedRef.current = true;
    void syncRemoteProfiles().then((list) => {
      if (list) setProfileToken((v) => v + 1); // 远端档案合并进本地后刷新抽屉
    });
  }, []);
  /** 最近 8 帧的完成时间戳：ETA 用滑动平均，避免冷启动首帧把剩余时间放大到几十分钟 */
  const frameTimesRef = useRef<number[]>([]);
  /** ★ 弹框保存下来的参数：只有底栏「开始录制」会读它，弹框本身绝不触发抽帧 */
  const recSettingsRef = useRef<RecSettings>(DEFAULT_REC);

  const [tab, setTab] = useState<TabKey>('model');
  /** ★ §40 模型中心弹窗开关（四页签：上传/模型库/批量导入/工作区档案）*/
  const [hubOpen, setHubOpen] = useState(false);
  /** §40 首启引导：本次会话内用户是否已主动关过引导（关过就不再自动弹，避免骚扰）*/
  const hubGuideDismissedRef = useRef(false);
  const [modelKind, setModelKind] = useState<ModelKind>('gaussian');
  const [modelUrl, setModelUrl] = useState('');
  const [modelLoading, setModelLoading] = useState(false);
  /** 舞台演员交接（?from=stage&model=…）：消费后跳过会话恢复，避免两个模型互相覆盖 */
  const stageHandoffRef = useRef<{ url: string; name: string; done: boolean } | null>(null);
  const [currentModelLabel, setCurrentModelLabel] = useState('');
  const [modelLoaded, setModelLoaded] = useState(false);

  const [traj, setTraj] = useState<TrajectoryConfig>(DEFAULT_TRAJ);
  /** ★ P2 智能推荐（按三轴形状算初值）：卡片展示 + 加载时自动填未锁定字段 */
  const [framing, setFraming] = useState<FramingSuggestion | null>(null);
  /** 模型已加载但包围盒退化（size 缺失）→ 面板明确提示，不静默无推荐 */
  const [framingUnavailable, setFramingUnavailable] = useState(false);
  /** ★ D21 手动形态覆盖：null=自动分类；TALL/FLAT/CUBIC=用户指定（T-pose 人形出口） */
  const [shapeOverride, setShapeOverride] = useState<ShapeOverride | null>(null);
  const [framingAutoApplied, setFramingAutoApplied] = useState(false);
  /** 触发自动填重跑（「恢复智能自动填充」用） */
  const [framingRefresh, setFramingRefresh] = useState(0);
  /** 持久化的手动锁（跨刷新保留）：3D 轨迹 / 4D 阵列 / 输出各一组 */
  const initialLocks = useMemo(() => loadLocks(), []);
  /** 手动改过的字段（按 TrajectoryConfig 键名 / 'aspect'）：自动填充永不覆盖 */
  const lockedFieldsRef = useRef<Set<string>>(new Set(initialLocks.traj));
  /** lockedFieldsRef 的响应式镜像（卡片展示「手动锁定」标记用） */
  const [lockedFraming, setLockedFraming] = useState<string[]>(initialLocks.traj);
  const lockFramingFields = useCallback((keys: string[]) => {
    let changed = false;
    for (const k of keys) {
      if (!lockedFieldsRef.current.has(k)) { lockedFieldsRef.current.add(k); changed = true; }
    }
    if (changed) { setLockedFraming([...lockedFieldsRef.current]); persistLocks(); }
  }, []);
  /** 已对哪个模型做过自动填充（同一模型重渲染不重复写） */
  const autoFillModelRef = useRef('');
  /** 已对哪个模型自动填过 4D（切到 4D 时补一次） */
  const autoFill4dModelRef = useRef('');
  /** 4D 采用/自动填状态 + 手动锁（与 3D 同口径） */
  const [rigAutoApplied, setRigAutoApplied] = useState(false);
  const lockedRigFieldsRef = useRef<Set<string>>(new Set(initialLocks.rig));
  const [lockedRig, setLockedRig] = useState<string[]>(initialLocks.rig);
  const lockRigFields = useCallback((keys: string[]) => {
    let changed = false;
    for (const k of keys) {
      if (!lockedRigFieldsRef.current.has(k)) { lockedRigFieldsRef.current.add(k); changed = true; }
    }
    if (changed) { setLockedRig([...lockedRigFieldsRef.current]); persistLocks(); }
  }, []);
  /** 输出类参数（分辨率/格式/背景/灯光）手动锁：训练默认只在未锁时自动填 */
  const lockedOptionFieldsRef = useRef<Set<string>>(new Set(initialLocks.options));
  const [lockedOptions, setLockedOptions] = useState<string[]>(initialLocks.options);
  const lockOptionFields = useCallback((keys: string[]) => {
    let changed = false;
    for (const k of keys) {
      if (!lockedOptionFieldsRef.current.has(k)) { lockedOptionFieldsRef.current.add(k); changed = true; }
    }
    if (changed) { setLockedOptions([...lockedOptionFieldsRef.current]); persistLocks(); }
  }, []);

  /** 三组锁统一落 localStorage（刷新后仍生效）；函数声明提升，便于上面的 lock* 回调调用 */
  function persistLocks() {
    saveLocks({
      v: 1,
      traj: [...lockedFieldsRef.current],
      rig: [...lockedRigFieldsRef.current],
      options: [...lockedOptionFieldsRef.current],
    });
  }

  /** 恢复智能自动填充：清空三组锁并重跑一次自动填（当前模型/当前模式） */
  const resetAutoFill = useCallback(() => {
    lockedFieldsRef.current.clear();
    lockedRigFieldsRef.current.clear();
    lockedOptionFieldsRef.current.clear();
    setLockedFraming([]);
    setLockedRig([]);
    setLockedOptions([]);
    setShapeOverride(null); // 恢复智能也清除手动形态覆盖，回到自动分类
    saveLocks({ v: 1, traj: [], rig: [], options: [] });
    autoFillModelRef.current = '';
    autoFill4dModelRef.current = '';
    setFramingRefresh((v) => v + 1);
    message.success(t('framing.resetAutoDone'));
  }, [t]);

  /**
   * ★ 4D 推荐落地（采用/加载自动填共用）：只写未锁字段；布局保持用户锁定意图，
   *   只有当前布局是 dome（或本身要切 dome）时才写层数/顶层，避免 ring 下无效参数。
   */
  const applyRigSuggestion = useCallback((s: FramingSuggestion, onlyUnlocked: boolean): boolean => {
    const r = s.rig;
    const cur = recSettingsRef.current;
    const can = (k: string) => !onlyUnlocked || !lockedRigFieldsRef.current.has(k);
    const patch: Record<string, unknown> = {};
    const willBeDome = can('layout') ? true : cur.rig.layout === 'dome';
    if (can('layout')) patch.layout = 'dome';
    // 自动填充不把已有高机位配置降级；显式「采用推荐」才允许重置到推荐值
    if (can('cameraCount')) patch.cameraCount = onlyUnlocked
      ? Math.max(cur.rig.cameraCount, r.cameraCount) : r.cameraCount;
    if (willBeDome) {
      if (can('elevationDeg')) patch.elevationDeg = r.elevationDeg;
      if (can('elevationMaxDeg')) patch.elevationMaxDeg = r.elevationMaxDeg;
      if (can('tierCount')) patch.tierCount = r.tierCount;
    }
    if (!(cur.rig.radiusOverride && cur.rig.radiusOverride > 0) && can('radiusOverride')) {
      patch.radiusOverride = r.radiusOverride;
    }
    if (can('timelineFps')) patch.timelineFps = r.timelineFps;
    if (r.moments && can('durationSec')) {
      // fps/机位可能被手动锁定：时长必须按「实际生效 fps + 实际机位数」推导并受 480 帧钳制，
      // 否则会写出 16 台×40 时刻=640 帧的配置，录制时被静默截断。
      const effectiveFps = (patch.timelineFps as number | undefined) ?? cur.rig.timelineFps;
      const effectiveCams = (patch.cameraCount as number | undefined) ?? cur.rig.cameraCount;
      const moments = clampMomentsToFrames(r.moments, effectiveCams, RIG_FRAME_BUDGET_4D);
      patch.durationSec = Math.max(1, Math.round((moments / effectiveFps) * 100) / 100);
    }
    if (!Object.keys(patch).length) return false;
    const next = { ...cur.rig, ...patch } as typeof cur.rig;
    const geomChanged = ['layout', 'cameraCount', 'elevationDeg', 'elevationMaxDeg', 'tierCount']
      .some((k) => k in patch);
    if (geomChanged) {
      next.cameras = buildRigCameras(
        next.layout, next.cameraCount, next.elevationDeg, next.bandGapDeg, next.tierCount, next.elevationMaxDeg,
      );
    }
    recSettingsRef.current = { ...cur, rig: next };
    setRigVer((v) => v + 1);
    return true;
  }, []);
  /** ★ 本次加载的稳定身份（URL / 文件缓存 key），避免同名不同模型被当成同一个 */
  const pendingModelKeyRef = useRef('');
  /** 自动填充前的轨迹快照：供「保持当前」回滚 */
  const preAutoTrajRef = useRef<TrajectoryConfig | null>(null);
  /** 本次自动填充实际写过的字段（回滚/加锁用） */
  const autoFilledKeysRef = useRef<Set<string>>(new Set());
  /** 会话恢复的对象视为用户既有配置：跳过首次自动填，避免覆盖上次调好的参数 */
  const justRestoredRef = useRef(false);
  const [options, setOptionsState] = useState<CaptureOptions>(DEFAULT_OPTIONS);
  const [gridOn, setGridOn] = useState(true);

  const [previewing, setPreviewing] = useState(false);
  const [recording, setRecording] = useState(false);
  const [paused, setPaused] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0, startedAt: 0, el: 0, az: 0, moment: 0, moments: 0, preflight: false });
  const [frames, setFrames] = useState<CapturedFrame[]>([]);
  /** 帧的权威引用：替换批次时先 revoke 上一批缩略图 objectURL，避免 4K 批次内存泄漏 */
  const framesRef = useRef<CapturedFrame[]>([]);
  const replaceFrames = useCallback((next: CapturedFrame[]) => {
    releaseFrames(framesRef.current);
    framesRef.current = next;
    setFrames(next);
  }, []);
  useEffect(() => () => releaseFrames(framesRef.current), []);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [packaging, setPackaging] = useState(false);
  const [videoing, setVideoing] = useState(false);
  const videoSupport = useMemo(() => detectVideoSupport(), []);
  const [recModalOpen, setRecModalOpen] = useState(false);
  /** 上次保存的录制模式：4D 时轨迹可视化改为「固定机位点」，且不显示环绕执行层 */
  const [recMode, setRecMode] = useState<RecMode>('3dgs');
  /**
   * ★ §48 自动修复：录制自校算出最优取景后，把修正写回参数（radiusScale / rig radiusOverride），
   *   下次同类采集直接用好参数，不再每次重犯。默认开；关闭时仍提供「一键修复」按钮手动应用。
   *   localStorage 记忆用户开关，尊重偏好。
   */
  const [autoFixParams, setAutoFixParams] = useState<boolean>(() => {
    try { return localStorage.getItem(userScopedKey('oc.autoFixParams')) !== '0'; } catch { return true; }
  });
  /** ★ §50 训练采集灯光（默认开）：金属去镜面+柔光，颜色视角稳定，适合 3DGS/4DGS 训练 */
  const [trainingLighting, setTrainingLighting] = useState<boolean>(() => {
    try { return localStorage.getItem(userScopedKey('oc.trainingLighting')) !== '0'; } catch { return true; }
  });
  /** 最近一次录制的自动取景修正（factor + 前后覆盖率），供录制完成后自动/一键修复使用 */
  const lastRetargetRef = useRef<{ factor: number; cover0: number; cover1: number; mode: RecMode } | null>(null);
  /** 保存一次 4D 配置 +1：rig 存在 ref 里，靠它触发轨迹/机位可视化重建 */
  const [rigVer, setRigVer] = useState(0);
  /** 当前模型解析出的 glTF 动画片段（0 段 = 没有骨骼动画，4D 只能走程序化） */
  const [motions, setMotions] = useState<MotionClip[]>([]);
  const [transformMode, setTransformMode] = useState<'none' | 'rotate' | 'translate' | 'scale'>('none');
  const [boundsVer, setBoundsVer] = useState(0);
  const [panelCollapsed, setPanelCollapsed] = useState(false);
  /** 第三人称执行层投影：录制中观察相机可拖拽，按 80ms 节流跟随相机刷新 */
  const [execProj, setExecProj] = useState<ReturnType<CaptureViewportHandle['projectTrajectory']> | null>(null);
  /**
   * ★ 模型自转（顶栏按钮，默认关）。
   * 用途：手表表针、局部动态这类「主体几乎不动」的资产，开自转后模型绕 Y 轴转起来，
   * 4D 的时间维度就真实存在了。实现上直接复用「程序化」动态来源（spin 0.125 圈/s），
   * 所以导出的 metadata 会诚实地写 motion_source: procedural —— 不冒充真实拍摄的运动。
   */
  const [autoSpin, setAutoSpin] = useState(false);
  /** 开自转前的动态来源（关掉时恢复）：通常是骨骼 clip 或 static */
  const savedMotionRef = useRef<MotionSettings | null>(null);

  /** 轨迹原始估算帧数（可能超过硬上限） */
  const estFramesRaw = useMemo(() => estimateFrameCount(traj), [traj]);
  /** 展示/进度用估算值：与 runCapture 的 MAX_FRAMES 截断保持一致，避免预计 1000 帧实际只拍 600 */
  const estFrames = Math.min(estFramesRaw, MAX_FRAMES);
  /**
   * 底栏显示的总数必须跟「当前要执行的那件事」一致：
   *   3DGS = 环绕轨迹帧数；4D = 机位 × 时刻。否则 24 台 × 20 时刻的配置会显示 0/80，看着就不对。
   */
  const plannedFrames = useMemo(
    () => (recMode === '4dgs' ? rigMomentPlan(recSettingsRef.current.rig, RIG_FRAME_BUDGET_4D).frames : estFrames),
    [recMode, estFrames, rigVer],
  );

  useEffect(() => { setProgress((p) => ({ ...p, total: plannedFrames })); }, [plannedFrames]);

  /** ★ P3 角度覆盖刻度盘（只读反馈）：计划机位 → 方位×俯仰网格；前 N 个标记已执行 */
  const coverage: CoverageGrid | null = useMemo(() => {
    if (!modelLoaded) return null;
    const b = viewportRef.current?.getBounds();
    if (!b) return null;
    if (recMode === '4dgs') {
      const rig = recSettingsRef.current.rig;
      const dist = rig.radiusOverride && rig.radiusOverride > 0
        ? rig.radiusOverride
        : orbitDistance(b, traj, options.fovDeg ?? FOV_DEG, aspectNum(options.aspect));
      const cams = rigPoseList(rig, b, dist).map((c) => c.pose);
      return coverageGrid(cams, progress.moments > 0 ? Math.min(cams.length, progress.done) : 0);
    }
    return coverageGrid(planTrajectory(b, traj), progress.done);
  }, [modelLoaded, boundsVer, recMode, rigVer, traj, options.aspect, options.fovDeg, recording, progress.done]);
  useEffect(() => { if (viewportRef.current) viewportRef.current.setGridVisible(gridOn); }, [gridOn]);
  /** ★ 红外感应：开启后点画布里的机位 → 高亮该机位拍摄视锥（核对取景覆盖是否全面）。录制中锁定 */
  const [irOn, setIrOn] = useState(false);
  const toggleIr = useCallback(() => { if (!recording) setIrOn((v) => !v); }, [recording]);
  useEffect(() => { viewportRef.current?.setIrMode(irOn); }, [irOn]);
  // ★ 画布可视化设置（显示面板）：机位标记大小/轨迹点大小/呼吸闪烁/三色语义。录制中锁定（重建可视化会与抽帧争抢）
  const [viz, setViz] = useState<OcVizSettings>(() => loadVizSettings());
  const changeViz = useCallback((patch: Partial<OcVizSettings>) => {
    if (recording) return;
    setViz((v) => ({ ...DEFAULT_VIZ_SETTINGS, ...v, ...patch }));
  }, [recording]);
  // 灯光强度同步（画质面板滑杆/预设 → 视口灯光组，含三点布光轮廓光）
  // ★ §51：训练灯光模式接管灯光——此时跳过，否则 mount 时的 setLighting(1,1) 会覆盖视口初始化
  //   设的训练柔光(1.4/1.2)，且档案套用/会话恢复改 options.lighting 也会污染训练态。
  //   用户关训练模式时 syncTrainingLight(false) 会统一从 userLightRef 还原，这里不再插手。
  useEffect(() => {
    const l = options.lighting ?? { ambient: 1, key: 1 };
    // ★ §54：灯光强度真源统一为 options.lighting——两个模式都必须 setLighting，
    //   否则训练模式的 ambient/key 滑杆（§52 解禁）改了面板却不改视口 = 假控件。
    //   ★ 训练柔光语义由「材质去镜面化(§50) + ambient/key 由用户调」共同实现，不再写死 1.4/1.2。
    viewportRef.current?.setLighting(l.ambient, l.key, l.rim);
    // ★ §52：光位角度训练/展示都生效（固定后不漂移）
    viewportRef.current?.setLightPose(l.elevation ?? 55, l.direction ?? 35);
    if (trainingLighting) {
      // ★ §52：训练模式必须关掉展示灯光（ACES/envMap/地面），否则高光漂移毁训练
      viewportRef.current?.setShowcaseLighting(null);
      return;
    }
    // 展示模式：官方风格展示灯光
    viewportRef.current?.setShowcaseLighting({
      gloss: l.gloss ?? 0.3,
      env: l.env ?? 40,
      color: l.color ?? 'filmic',
      groundRefl: l.groundRefl ?? 'reflect',
    });
  }, [options.lighting, trainingLighting]);

  // ★ 可视化设置：变化即注入视口 + localStorage 持久化（下次打开保持）。
  //   ★ 必须声明在可视化重建 effect **之前**：同一轮 commit 内 effect 按声明顺序执行，
  //     showRigViz/showTrajectoryViz 读的是视口内部 vizSetRef——注入若排在重建后，
  //     重建会拿到上一轮的旧设置（探针 V3 实测抓到：改色后标记仍旧色）。
  useEffect(() => {
    viewportRef.current?.setVizSettings(viz);
    saveVizSettings(viz);
  }, [viz, modelLoaded]);

  // 模型加载后 / 轨迹变化时刷新「俯仰带」可视化
  // ★ 轨迹点与真实拍摄机位一致：按 FOV + 当前画幅套用全貌安全距离（竖幅自动更远）
  // ★ 4D 模式：可视化的是「固定机位阵列」，与环绕轨迹是两回事，绝不能混画
  useEffect(() => {
    const vp = viewportRef.current;
    const b = vp?.getBounds();
    if (!vp || !b || !modelLoaded) { vp?.clearTrajectoryViz(); return; }
    const dist = orbitDistance(b, traj, options.fovDeg ?? FOV_DEG, aspectNum(options.aspect));
    if (recMode === '4dgs') {
      // ★ 4D 画的是「固定阵列」：N 台相机全部摆出来并固定，不是环绕轨迹 + 一台飞行相机
      // 阵列半径：舞台模式手动米数优先
      const dist = recSettingsRef.current.rig.radiusOverride && recSettingsRef.current.rig.radiusOverride > 0
        ? recSettingsRef.current.rig.radiusOverride
        : orbitDistance(b, traj, options.fovDeg ?? FOV_DEG, aspectNum(options.aspect));
      const cams = rigPoseList(recSettingsRef.current.rig, b, dist);
      vp.showRigViz(cams);
      return;
    }
    const poses = planTrajectory(b, traj).map((p) => scalePoseDistance(p, dist));
    vp.showTrajectoryViz(poses, ringSegments(b, traj, dist));
  }, [traj, modelLoaded, boundsVer, options.aspect, options.fovDeg, recMode, rigVer, viz]);

  /**
   * ★ P2 自动参数填充（v2 决策 D11：加载即自动填未锁定字段）
   * - 推荐值来自模型真实三轴 size；拿不到 size 时 suggestFraming 返回 null，保持现状；
   * - 用户手改过的字段在 lockedFieldsRef 里，永不覆盖；
   * - 会话恢复的对象跳过首次填充（那是用户上次的配置，不是新模型）；
   * - 变形（boundsVer）只重算卡片，不重复写入，避免拖拽缩放把用户值打回去。
   */
  useEffect(() => {
    if (!modelLoaded) { setFraming(null); setFramingAutoApplied(false); setFramingUnavailable(false); return; }
    const b = viewportRef.current?.getBounds();
    const period = motionPeriodSec(recSettingsRef.current.motion, motions);
    const s = suggestFraming(b, options.fovDeg ?? FOV_DEG, options.aspect, period, shapeOverride ?? undefined);
    setFraming(s);
    setFramingUnavailable(!s);
    if (!s) return;
    if (justRestoredRef.current) {
      justRestoredRef.current = false;
      // ★ 会话恢复 = 用户既有配置：两个自动填都标记该模型已处理，避免后续手动改参又触发
      const id = pendingModelKeyRef.current || currentModelLabel || sessionModelRef.current?.key || 'model';
      autoFillModelRef.current = id;
      autoFill4dModelRef.current = id;
      return;
    }
    const identity = pendingModelKeyRef.current || currentModelLabel || sessionModelRef.current?.key || 'model';

    // ── 新模型：3D 轨迹 + 输出训练默认（只写未锁定字段） ──
    if (autoFillModelRef.current !== identity) {
      autoFillModelRef.current = identity;
      const patch: Partial<TrajectoryConfig> = {};
      const applied = new Set<string>();
      for (const k of FRAMING_TRAJ_FIELDS) {
        const v = s.traj[k];
        if (v === undefined || lockedFieldsRef.current.has(k)) continue;
        (patch as Record<string, number>)[k] = v as number;
        applied.add(k);
      }
      if (!lockedFieldsRef.current.has('mode')) { patch.mode = 'spherical'; applied.add('mode'); }
      preAutoTrajRef.current = traj;
      autoFilledKeysRef.current = applied;
      if (applied.size > 0) setTraj({ ...traj, ...patch });
      setFramingAutoApplied(applied.size > 0);

      // 输出类训练默认：1080p / PNG / 不透明 / 纯黑背景 / 训练灯光；用户改过的字段已锁定
      const outDefaults: Partial<CaptureOptions> = {
        captureHeight: normalizeCaptureHeight(options.aspect, 1080), format: 'png', background: '#000000', transparent: false,
      };
      const outPatch: Partial<CaptureOptions> = {};
      for (const [k, v] of Object.entries(outDefaults)) {
        if (lockedOptionFieldsRef.current.has(k)) continue;
        if ((options as unknown as Record<string, unknown>)[k] !== v) {
          (outPatch as Record<string, unknown>)[k] = v;
        }
      }
      if (Object.keys(outPatch).length > 0) setOptionsState((prev) => ({ ...prev, ...outPatch }));
      if (!trainingLighting && !lockedOptionFieldsRef.current.has('trainingLighting')) {
        setTrainingLighting(true);
        try { localStorage.setItem(userScopedKey('oc.trainingLighting'), '1'); } catch { /* noop */ }
      }
    }

    // ── 4D：加载即填（切到 4D 时补一次），与 3D 同口径，锁定的机位参数不覆盖 ──
    if (recMode === '4dgs' && autoFill4dModelRef.current !== identity) {
      autoFill4dModelRef.current = identity;
      const any = applyRigSuggestion(s, true);
      setRigAutoApplied(any);
    }
  }, [modelLoaded, currentModelLabel, options, traj, motions, recMode, rigVer, shapeOverride, trainingLighting, applyRigSuggestion, framingRefresh]);

  const onModelLoaded = useCallback(() => {
    setModelLoading(false);
    setModelLoaded(true);
    setCurrentModelLabel((u) => u || t('model.none'));
    // ★ §41 真 bug：会话恢复时这里弹「模型已加载」，恢复 IIFE 末尾又弹「已恢复上次模型」，
    //   两条 toast 叠加 = 用户截图的「老提示这个问题」。恢复场景抑制这条通用提示，只保留专属那条。
    if (!restoringRef.current) message.success(t('msg.modelLoaded'));
  }, [t]);

  /** 同一条加载错误在 4 秒内只弹一次（StrictMode/HMR/重复点击会叠加成一排 toast） */
  const lastErrorRef = useRef({ msg: '', at: 0 });
  const onError = useCallback((msg: string) => {
    setModelLoading(false);
    // ★ 统一异常平台：模型加载失败必须留痕（restore 是预期降级记 soft，用户主动加载是真故障记 fail）
    if (restoringRef.current) { ocSoft('model-load', 'session restore loadModel', new Error(msg)); return; }
    ocFail('model-load', 'loadModel', new Error(msg));
    const now = Date.now();
    // 会话恢复是后台行为：失败就静默回到空状态，不弹「模型加载失败」吓用户
    if (lastErrorRef.current.msg === msg && now - lastErrorRef.current.at < 4000) return;
    lastErrorRef.current = { msg, at: now };
    if (/Failed to load buffer/i.test(msg)) {
      message.error(t('msg.gltfExternalMissing'));
      return;
    }
    message.error(`${t('msg.modelLoadFail')}: ${msg}`);
  }, [t]);

  // 按扩展名自动纠正模型类型：.spz/.splat 一定是高斯，.glb/.gltf/.obj 一定是网格（.ply 有歧义，尊重用户选择）
  const detectKind = useCallback((u: string, k: ModelKind): ModelKind => {
    const lower = u.toLowerCase();
    if (lower.endsWith('.spz') || lower.endsWith('.splat')) return 'gaussian';
    if (lower.endsWith('.glb') || lower.endsWith('.gltf') || lower.endsWith('.obj')) return 'mesh';
    return k;
  }, []);

  const loadByUrl = useCallback(async () => {
    if (recording) { message.warning(t('msg.locked')); return; }
    if (!modelUrl.trim()) { message.warning(t('msg.noModel')); return; }
    const u = modelUrl.trim();
    // ★ 身份用规范化 URL（去 query/hash），fetch 仍用完整 URL：签名 URL 刷新不丢档案/缓存
    const key = canonicalModelKey(u);
    pendingModelKeyRef.current = key;
    const effKind = detectKind(u, modelKind);
    setModelKind(effKind);
    setModelLoading(true);
    setCurrentModelLabel(u.split('/').pop() || u);
    setModelLoaded(false);
    setShapeOverride(null); // 新模型回到自动形态分类（D21）
    const ok = await viewportRef.current?.loadModel(u, effKind, u) ?? false;
    if (ok) {
      pinModelKey(key);
      sessionModelRef.current = { key, name: u.split('/').pop() || u, kind: effKind, url: u, hint: u };
      void (async () => {
        try {
          const r = await fetch(u);
          await cacheModelBytes(key, u.split('/').pop() || u, await r.arrayBuffer());
        } catch (e) { ocSoft('session', 'cacheModelBytes(url)', e); /* 恢复时在线兜底 */ }
        persistSession();
      })();
    }
  }, [modelUrl, modelKind, detectKind, t, recording]);

  /** 本地导入落盘：同内容只传一次；服务端已有同名同大小同格式则复用，并回传视口海报 */
  const persistedModelIdsRef = useRef<Map<string, string>>(new Map());
  const persistLocalModel = useCallback(async (file: File, fileKey: string, clips: number) => {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (!['glb', 'gltf', 'obj', 'ply', 'spz', 'splat'].includes(ext)) return;
    if (persistedModelIdsRef.current.has(fileKey)) return;
    const token = localStorage.getItem('access_token') || '';
    if (!token) return;
    persistedModelIdsRef.current.set(fileKey, 'pending');
    const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, '');
    const base = file.name.replace(/\.[^.]+$/, '');
    try {
      const headers = { Authorization: `Bearer ${token}` };
      const q = new URLSearchParams({ page: '1', page_size: '50', name: base });
      const listed = await fetch(buildApiUrl(`/api/v1/models/?${q}`), { headers })
        .then((r) => (r.ok ? r.json() : null)).catch(() => null);
      let id = '';
      let created = false;
      const normBase = norm(base);
      const hit = normBase.length >= 3
        ? (listed?.data || []).find((m: any) =>
          norm(String(m.name || '')) === normBase
          && Number(m.file_size) === file.size
          && String(m.format || '').toLowerCase() === ext)
        : null;
      if (hit) {
        id = hit.id;
      } else {
        const fd = new FormData();
        fd.append('file', file);
        fd.append('display_name', base);
        fd.append('category', clips > 0 ? 'animation' : 'other');
        fd.append('metadata_json', JSON.stringify({
          source: 'orbit-capture-local-import', animated: clips > 0, animation_clips: clips,
        }));
        const resp = await fetch(buildApiUrl('/api/v1/models/upload'), {
          method: 'POST', headers, body: fd,
        });
        if (!resp.ok) throw new Error(`upload HTTP ${resp.status}`);
        const model = await resp.json();
        id = model.id;
        created = true;
      }
      if (!id) throw new Error('upload returned no id');
      const shot = viewportRef.current?.captureThumbnail(640) || '';
      if (shot) {
        await fetch(buildApiUrl(`/api/v1/models/${id}/thumbnail`), {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ data_url: shot }),
        }).catch(() => {});
      }
      persistedModelIdsRef.current.set(fileKey, id);
      if (created) message.success(t('msg.savedToLibrary', { name: file.name }));
      if (ext === 'gltf' || ext === 'obj') message.info(t('msg.externalAssetsHint'));
    } catch (e) {
      persistedModelIdsRef.current.delete(fileKey);
      ocSoft('session', 'persistModel', e);
      message.warning(t('msg.saveToLibraryFail'));
    }
  }, [t]);

  const loadByFile = useCallback(async (file: File): Promise<boolean> => {
    if (recording) { message.warning(t('msg.locked')); return false; }
    const url = URL.createObjectURL(file);
    // ★ 同名同大小 ≠ 同一模型：用内容 SHA-256 作为身份，避免缓存/档案参数串模型
    const buf = await file.arrayBuffer();
    const fileKey = await fileContentKey(buf, file.name, file.size);
    pendingModelKeyRef.current = fileKey;
    pinModelKey(fileKey);
    const effKind = detectKind(file.name, modelKind);
    setModelKind(effKind);
    setModelLoading(true);
    setCurrentModelLabel(file.name);
    setModelLoaded(false);
    setShapeOverride(null); // 新模型回到自动形态分类（D21）
    const ok = await viewportRef.current?.loadModel(url, effKind, file.name) ?? false;
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    // ★ 本地文件也进字节缓存：blob URL 刷新即失效，只有落 IndexedDB 才能断网恢复
    if (ok) {
      sessionModelRef.current = { key: fileKey, name: file.name, kind: effKind, hint: file.name };
      void (async () => {
        try { await cacheModelBytes(fileKey, file.name, buf); } catch (e) { ocSoft('session', 'cacheModelBytes(file)', e); /* noop */ }
        persistSession();
      })();
      // 让动画先落到首帧再截海报，避免上传空白/加载中的画面
      setTimeout(() => {
        void persistLocalModel(file, fileKey, viewportRef.current?.getMotionDebug().clips ?? 0);
      }, 350);
    }
    return ok; // §43：告知弹窗加载结果（成功→自动关弹窗）
  }, [modelKind, detectKind, t, recording, persistLocalModel]);

  // ★ 画布拖拽导入：模型文件直接拖到中央舞台即加载（空画布最省事——不用点菜单选页签再上传）。
  //   与「上传本地文件」完全同一链路：类型识别 / 会话缓存 / 异常上报全复用，录制中沿用锁定提示。
  const [dropOver, setDropOver] = useState(false);
  const importDroppedFile = useCallback((f: File) => {
    if (!OC_MODEL_FILE_RE.test(f.name)) {
      message.warning(t('msg.dropUnsupported', { name: f.name }));
      return;
    }
    void loadByFile(f);
  }, [loadByFile, t]);

  const loadFromLibrary = useCallback(async (m: { modelUrl: string; name: string }): Promise<boolean> => {
    if (recording) { message.warning(t('msg.locked')); return false; }
    if (!m.modelUrl) { message.warning(t('msg.noModel')); return false; }
    const key = canonicalModelKey(m.modelUrl);
    pendingModelKeyRef.current = key;
    pinModelKey(key);
    const effKind = detectKind(m.modelUrl, modelKind);
    setModelKind(effKind);
    setModelUrl(m.modelUrl);
    setModelLoading(true);
    setCurrentModelLabel(m.name);
    setModelLoaded(false);
    setShapeOverride(null); // 新模型回到自动形态分类（D21）
    const ok = await viewportRef.current?.loadModel(m.modelUrl, effKind, m.modelUrl || m.name) ?? false;
    // ★ 会话持久化：加载成功后把模型字节落 IndexedDB（后台执行，不阻塞），
    //   刷新/断网后从本地缓存直接恢复，不再重新选模型
    if (ok) {
      sessionModelRef.current = { key, name: m.name, kind: effKind, url: m.modelUrl, hint: m.modelUrl };
      void (async () => {
        try {
          const r = await fetch(m.modelUrl);
          const buf = await r.arrayBuffer();
          await cacheModelBytes(key, m.name, buf);
        } catch (e) { ocSoft('session', 'cacheModelBytes(picker)', e); /* 拉不到字节就只存引用，恢复时在线兜底 */ }
        persistSession();
      })();
    }
    return ok; // §43：告知弹窗加载结果
  }, [modelKind, detectKind, t, recording]);

  // ★ 数字舞台 P1a：演员一键送录（/admin/media/orbit-capture?from=stage&model=…&name=…）
  //   只接受 http(s)，消费后清掉 query，防止刷新时再次覆盖用户手动加载的模型。
  //   StrictMode 会卸载重建视口：加载后校验 hasModel()，不在了就重试到新视口。
  useEffect(() => {
    if (!stageHandoffRef.current) {
      const params = new URLSearchParams(window.location.search);
      if (params.get('from') !== 'stage') return;
      const raw = params.get('model');
      let url = '';
      try {
        const parsed = new URL(raw || '', window.location.origin);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') url = parsed.toString();
      } catch { /* 非法 URL 直接忽略 */ }
      window.history.replaceState(null, '', window.location.pathname);
      if (!url) return;
      stageHandoffRef.current = { url, name: params.get('name') || url.split('/').pop() || '舞台演员', done: false };
    }
    const pending = stageHandoffRef.current;
    if (!pending || pending.done) return;
    let cancelled = false;
    void (async () => {
      for (let i = 0; i < 4; i += 1) {
        if (cancelled || pending.done) return;
        if (viewportRef.current) {
          const ok = await loadFromLibrary({ modelUrl: pending.url, name: pending.name });
          if (cancelled) return;
          if (ok && viewportRef.current?.hasModel()) { pending.done = true; return; }
        }
        await new Promise<void>((r) => { setTimeout(r, i === 0 ? 600 : 900); });
      }
    })();
    return () => { cancelled = true; };
  }, [loadFromLibrary]);

  /**
   * ★ §40 批量 URL 导入（模型中心 IMPORT 页签）：多行 URL 串行加载。
   *   串行而非并行——视口一次只能挂一个模型，并行会互相覆盖且 spark 累加器池冲突；
   *   逐个走 loadFromLibrary（复用类型识别/会话缓存/异常上报全链路），最后一个成为当前模型。
   */
  const importUrls = useCallback(async (urls: string[]): Promise<boolean> => {
    if (recording) { message.warning(t('msg.locked')); return false; }
    if (!urls.length) return false;
    // ★ §45：不再弹「正在导入 N 个」——弹窗 busy 遮罩已显示同样文案，避免重复提示
    let ok = 0;
    for (const u of urls) {
      const name = u.split('/').pop() || u;
      const loaded = await loadFromLibrary({ modelUrl: u, name });
      if (loaded) ok++;
    }
    if (ok > 0) message.success(t('hub.importDone', { ok, n: urls.length }));
    else message.warning(t('hub.importFail'));
    return ok > 0;
  }, [loadFromLibrary, t, recording]);

  // ── 会话持久化（参数 localStorage + 模型字节 IndexedDB，见 core/session.ts）──
  const sessionModelRef = useRef<OcSessionModel | null>(null);
  /**
   * ★ 最新参数快照：异步链路（模型字节缓存完成后）调 persistSession 时，
   *   不能再用 useCallback 创建时的旧闭包（会把自动填好的 19 张覆盖回 24）。
   */
  const liveStateRef = useRef({ options, traj, recMode, gridOn });
  useLayoutEffect(() => {
    liveStateRef.current = { options, traj, recMode, gridOn };
  }, [options, traj, recMode, gridOn]);

  // ── 跨设备用户状态同步（会话参数 + 字段锁）──
  const remoteStateReadyRef = useRef(false);
  const remoteStateApplyingRef = useRef(false);
  const remoteStateTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** 会影响出帧/界面效果的用户偏好，随会话一起跨设备 */
  const uiPrefsRef = useRef({ autoFixParams, trainingLighting, viz });
  useLayoutEffect(() => {
    uiPrefsRef.current = { autoFixParams, trainingLighting, viz };
  }, [autoFixParams, trainingLighting, viz]);
  const scheduleRemotePush = useCallback(() => {
    if (!remoteStateReadyRef.current || remoteStateApplyingRef.current) return;
    clearTimeout(remoteStateTimerRef.current);
    remoteStateTimerRef.current = setTimeout(() => {
      const s = liveStateRef.current;
      const p = uiPrefsRef.current;
      void pushRemoteState(
        {
          options: s.options, traj: s.traj, rec: recSettingsRef.current, recMode: s.recMode, gridOn: s.gridOn,
          viz: p.viz,
          prefs: { autoFix: p.autoFixParams, trainingLighting: p.trainingLighting },
        },
        {
          traj: [...lockedFieldsRef.current],
          rig: [...lockedRigFieldsRef.current],
          options: [...lockedOptionFieldsRef.current],
        },
      );
    }, 1200);
  }, []);

  const persistSession = useCallback(() => {
    const s = liveStateRef.current;
    saveSession({
      model: sessionModelRef.current ?? undefined,
      options: s.options,
      traj: s.traj,
      rec: recSettingsRef.current,
      recMode: s.recMode,
      gridOn: s.gridOn,
    });
    scheduleRemotePush();
  }, [scheduleRemotePush]);
  // 参数变化自动保存（防抖 400ms；rec 配置由保存弹框时显式调用）
  useEffect(() => {
    const h = setTimeout(persistSession, 400);
    return () => clearTimeout(h);
  }, [persistSession, options, traj, recMode, gridOn, rigVer]);

  const applyRemoteState = useCallback((rs: RemoteState) => {
    const sess = rs.session as Record<string, unknown>;
    const o = sanitizeOptions(sess.options);
    if (o) setOptionsState(o);
    const t = sanitizeTrajectory(sess.traj);
    if (t) setTraj(normalizeTraj(t));
    const r = sanitizeRecLike(sess.rec);
    if (r) recSettingsRef.current = r as unknown as RecSettings;
    if (sess.recMode === '3dgs' || sess.recMode === '4dgs') setRecMode(sess.recMode);
    if (typeof sess.gridOn === 'boolean') setGridOn(sess.gridOn);

    const keys = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    const lk = rs.locks as Record<string, unknown>;
    lockedFieldsRef.current = new Set(keys(lk.traj));
    lockedRigFieldsRef.current = new Set(keys(lk.rig));
    lockedOptionFieldsRef.current = new Set(keys(lk.options));
    setLockedFraming([...lockedFieldsRef.current]);
    setLockedRig([...lockedRigFieldsRef.current]);
    setLockedOptions([...lockedOptionFieldsRef.current]);

    if (sess.viz && typeof sess.viz === 'object') setViz(normalizeVizSettings(sess.viz));
    const prefs = (sess.prefs || {}) as Record<string, unknown>;
    if (typeof prefs.autoFix === 'boolean') {
      setAutoFixParams(prefs.autoFix);
      try { localStorage.setItem(userScopedKey('oc.autoFixParams'), prefs.autoFix ? '1' : '0'); } catch { /* noop */ }
    }
    if (typeof prefs.trainingLighting === 'boolean') {
      setTrainingLighting(prefs.trainingLighting);
      try { localStorage.setItem(userScopedKey('oc.trainingLighting'), prefs.trainingLighting ? '1' : '0'); } catch { /* noop */ }
    }
    setRigVer((v) => v + 1);
  }, []);

  /** 挂载后拉取一次远端状态：远端更新则应用，否则把本地种到服务端。 */
  const remoteStateSyncedRef = useRef(false);
  useEffect(() => {
    if (remoteStateSyncedRef.current) return;
    remoteStateSyncedRef.current = true;
    const localSavedAt = loadSession()?.savedAt ?? 0;
    void (async () => {
      const rs = await fetchRemoteState();
      if (!rs) { remoteStateReadyRef.current = true; return; } // 离线：只用本地
      if (rs.clientSavedAt > localSavedAt + 1000) {
        remoteStateApplyingRef.current = true;
        applyRemoteState(rs);
        remoteStateReadyRef.current = true;
        setTimeout(() => { remoteStateApplyingRef.current = false; }, 0);
      } else {
        remoteStateReadyRef.current = true;
        scheduleRemotePush(); // 本地更新或首次：同步到服务端
      }
    })();
  }, [applyRemoteState, scheduleRemotePush]);

  // 锁变化不一定会触发会话参数变化，单独推一次
  useEffect(() => {
    scheduleRemotePush();
  }, [lockedFraming, lockedRig, lockedOptions, scheduleRemotePush]);

  // ★ 挂载时恢复会话：参数直接回填，模型优先走 IndexedDB 字节缓存（断网也能恢复）
  const restoreStartedRef = useRef(false);   // React.StrictMode 会双跑 effect，防止加载两次
  const restoringRef = useRef(false);        // 恢复期间的错误不弹 toast（用户没主动操作）

  /**
   * ★ §40 首启引导：无模型时自动弹出模型中心（用户诉求：第一次进来直接看到导入中心）。
   *   延迟检查给会话恢复链路留时间——若缓存恢复成功（有模型）就不打扰；
   *   用户主动关过一次后本次会话不再自动弹。
   */
  const scheduleHubAutoOpen = useCallback(() => {
    window.setTimeout(() => {
      if (hubGuideDismissedRef.current) return;
      if (!viewportRef.current?.hasModel?.()) setHubOpen(true);
    }, 700);
  }, []);

  useEffect(() => {
    if (restoreStartedRef.current) return;
    restoreStartedRef.current = true;
    if (stageHandoffRef.current) return; // 舞台演员交接优先于旧会话模型
    const s = loadSession();
    if (!s) { scheduleHubAutoOpen(); return; }
    try {
      if (s.options) setOptionsState(s.options as CaptureOptions);
      if (s.traj) setTraj(normalizeTraj(s.traj as TrajectoryConfig));
      if (s.rec) recSettingsRef.current = s.rec as RecSettings;
      if (s.recMode) setRecMode(s.recMode);
      if (s.gridOn === false) setGridOn(false);
    } catch (e) { ocSoft('session', 'restore apply snapshot', e); /* 快照损坏按默认走 */ }
    const m = s.model;
    // ★ §40：会话里有模型引用 → 用户已用过模型，即便本次恢复失败也不强推引导框
    //   （否则在线恢复较慢时会误判「无模型」而弹出，打断用户——A5 实测抓到过此问题）
    if (!m) { scheduleHubAutoOpen(); return; }
    sessionModelRef.current = m;
    pendingModelKeyRef.current = m.key;
    pinModelKey(m.key);
    restoringRef.current = true;
    void (async () => {
      setModelLoading(true);
      setModelLoaded(false);
      setShapeOverride(null); // 新模型回到自动形态分类（D21）
      setCurrentModelLabel(m.name);
      setModelKind(m.kind);
      let blobUrl: string | null = null;
      try {
        const cached = await getCachedModel(m.key);
        let url = m.url ?? '';
        if (cached) {
          // 从本地字节构造 blob：断网/后端不在线也能恢复
          url = URL.createObjectURL(new Blob([cached.buf], { type: 'application/octet-stream' }));
          blobUrl = url;
        }
        if (!url) { setModelLoading(false); return; }
        // ★ 第三参必须传带扩展名的原始 hint：blob URL 没有后缀，
        //   传展示名（Butterfly）会让 .spz 字节掉进 PLYLoader → 「PLY 解析为空」报错
        // ★ P2：会话恢复的是用户上次调好的参数，首次自动填必须跳过（否则会被推荐值覆盖）
        justRestoredRef.current = true;
        const ok = await viewportRef.current?.loadModel(url, m.kind, m.hint ?? m.url ?? m.name) ?? false;
        if (!ok) { justRestoredRef.current = false; return; }
        message.info(t('msg.sessionRestored'));
      } catch (e) { justRestoredRef.current = false; ocSoft('session', 'restore loadModel', e); /* 恢复失败按空状态走，不打断使用 */ }
      finally {
        // ★ §39 真 bug：会话恢复构造的 blob URL 原从未 revoke（泄漏一个完整模型 5~60MB）。
        //   与 loadByFile 同款延迟释放（给 three loader 异步读取留时间），成功/失败/早退都覆盖。
        if (blobUrl) setTimeout(() => URL.revokeObjectURL(blobUrl!), 5000);
        restoringRef.current = false;
        // ★ §40：此处不再触发引导——会话有模型引用时，恢复失败也不强推导入框（见上方 m 分支注释）
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scheduleHubAutoOpen]);

  /**
   * ★ 换模型重置自动半径：自修复会把上一模型的 radiusOverride 写成正数；
   *   换到另一个模型后若继续沿用，会把相机推到旧模型的尺度（X Bot 变成黑底小点）。
   *   用户手动锁定的半径不重置；自动半径（未锁）归零，让新模型重新按包围盒推导。
   */
  useEffect(() => {
    if (restoringRef.current) return;
    if (lockedRigFieldsRef.current.has('radiusOverride')) return;
    const cur = recSettingsRef.current;
    if (!(cur.rig.radiusOverride && cur.rig.radiusOverride > 0)) return;
    recSettingsRef.current = { ...cur, rig: { ...cur.rig, radiusOverride: 0 } };
    setRigVer((v) => v + 1);
    setTimeout(persistSession, 0);
  }, [currentModelLabel, persistSession]);

  /** 打包元数据：把内参/背景/相机距离 + 抽帧当时的完整轨迹配置写入，保证素材可精确复现 */
  const datasetOpts = useCallback((o: CaptureOptions) => {
    const b = viewportRef.current?.getBounds();
    const snapshot = captureTrajRef.current ?? traj;
    return {
      modelUrl: currentModelLabel || 'model',
      fovDeg: o.fovDeg ?? FOV_DEG,
      fps: o.fps ?? 30,
      aspect: o.aspect,
      format: o.format ?? ('png' as const),
      background: o.background,
      transparent: o.transparent,
      trajectoryMode: snapshot.mode,
      trajectory: { ...snapshot },
      radiusM: b ? orbitDistance(b, snapshot, o.fovDeg ?? FOV_DEG, aspectNum(o.aspect)) : undefined,
    };
  }, [currentModelLabel, traj]);

  /**
   * ★ 录制完成 → 写模型档案（一行一模型）。
   * 与导出 ZIP 的 metadata.json 同源：一律读开拍瞬间冻结的 captureConfigRef，
   * 绝不读录制后被用户改动过的状态，否则「档案参数」与「实际素材」会对不上。
   * 海报 = 首帧压缩 JPEG；网格 = 均匀抽 8 张（4D 时能覆盖不同机位而非同一台的连续时刻）。
   */
  const writeProfile = useCallback(async (
    list: CapturedFrame[], mode: '3dgs' | '4dgs',
    autofix?: { factor: number; cover0: number; cover1: number; mode: RecMode } | null,
  ) => {
    const snap = captureConfigRef.current;
    const model = sessionModelRef.current;
    if (!snap || !model || list.length === 0) return;
    // 必须读开拍冻结的 snap.rec.rig，避免异步写档案期间用户改配置导致摘要与素材不符。
    const rig = (snap.rec?.rig ?? recSettingsRef.current.rig) as RecSettings['rig'];
    // ★ §48：把本轮自修复经验附到档案 snapshot（与原始拍摄参数分开存，语义不混淆）
    let fixedSnap = snap;
    if (autofix && Math.abs(autofix.factor - 1) >= 0.02) {
      const f = Math.max(0.4, Math.min(2.5, autofix.factor));
      const b = viewportRef.current?.getBounds();
      fixedSnap = {
        ...snap,
        autoFixed: {
          ...(autofix.mode === '3dgs' ? { radiusScale: Number(f.toFixed(3)) } : {}),
          ...(autofix.mode === '4dgs' && b
            ? { rigRadiusM: Number((snap.rigRadiusM ?? rigBaseDistance(b, rig, snap.options?.fovDeg ?? FOV_DEG, aspectNum(snap.options?.aspect ?? options.aspect))).toFixed(2)) }
            : {}),
          coverBefore: autofix.cover0,
          coverAfter: autofix.cover1,
          at: Date.now(),
        },
      };
    }
    try {
      const report = buildQualityReport(list, undefined, mode === '4dgs' ? QUALITY_4D : QUALITY);
      const trajCfg = snap.traj ?? traj;
      const is4d = mode === '4dgs';
      const lighting = snap.options?.lighting;
      const summary: OcProfileSummary = {
        mode,
        trajMode: is4d ? rig.layout : trajCfg.mode,
        tiers: is4d ? domeTierCount(rig.cameraCount, rig.tierCount) : effectiveTiers(trajCfg),
        gapDeg: is4d
          ? domeTierGap(rig.cameraCount, rig.elevationDeg, rig.bandGapDeg, rig.tierCount, rig.elevationMaxDeg)
          : effectiveBandGap(trajCfg),
        cameras: is4d ? rigEnabledCameras(rig).length : trajCfg.samplesPerRing,
        lighting: lighting
          ? `${(lighting.ambient ?? 1).toFixed(1)}/${(lighting.key ?? 1).toFixed(1)}${lighting.rim ? `/${lighting.rim.toFixed(1)}` : ''}`
          : '1.0/1.0',
        passRate: report.passRate,
        frames: list.length,
      };
      // ★ 海报/网格直接从**原图 PNG blob** 重采（640px 海报放大仍清晰；会话里的 160px 缩略图只够列表显示）
      let poster = '';
      const posterSrc = URL.createObjectURL(list[0].blob);
      try { poster = await makeThumb(posterSrc, 640); } catch (e) { ocSoft('profiles', 'makeThumb poster', e); /* 压图失败只丢海报 */ } finally { URL.revokeObjectURL(posterSrc); }
      const step = Math.max(1, Math.floor(list.length / MAX_GALLERY));
      const picks = Array.from(
        { length: Math.min(MAX_GALLERY, list.length) },
        (_, i) => list[i * step],
      ).filter(Boolean);
      const gallery = (await Promise.all(
        picks.map(async (f) => {
          const u = URL.createObjectURL(f.blob);
          try { return await makeThumb(u, 224); } catch (e) { ocSoft('profiles', 'makeThumb gallery', e); return ''; } finally { URL.revokeObjectURL(u); }
        }),
      )).filter(Boolean);
      const saved = upsertProfile({
        modelKey: model.key,
        name: model.name,
        kind: model.kind,
        hint: model.hint,
        url: model.url,
        snapshot: fixedSnap,
        summary,
        frames: list.length,
        passRate: report.passRate,
        poster: poster || undefined,
        gallery,
      });
      // 跨设备：本地先落盘，再后台推服务端（失败只降级为本地档案）
      void pushRemoteProfile(saved, poster || undefined, gallery);
      setProfileToken((v) => v + 1);
    } catch (e) { ocSoft('profiles', 'writeProfile', e); /* 建档失败绝不阻塞录制 / 导出主链路 */ }
  }, [traj, options.aspect]);

  /**
   * ★ §48 质检自校 → 参数自修复（自动 / 一键共用）
   *   录制时自动取景算出的 factor（距离推拉倍率）在这里写回参数真源，
   *   下次同类采集直接用好参数，避免"每次都重试、每次都 0%"。
   *   安全边界：只在用户没手动调距离（3D radiusScale===1 / 4D 无 radiusOverride）时回写，
   *   尊重手动意图；值 clamp 到 [0.4, 2.5] 防止极端模型把相机推到离谱位置。
   */
  const applyAutofixParams = useCallback((r: { factor: number; cover0: number; cover1: number; mode: RecMode }): boolean => {
    const f = r.factor;
    if (!isFinite(f) || Math.abs(f - 1) < 0.02) return false; // 无实质修正
    const clamped = Math.max(0.4, Math.min(2.5, f));
    if (r.mode === '3dgs') {
      // 自动取景只在 radiusScale===1 时触发，所以新值 = factor 本身
      const prev = traj.radiusScale ?? 1;
      if (Math.abs(prev - 1) > 0.001) return false; // 用户手动调过，不覆盖
      // 录制已在 finally 里结束，直接 setTraj（不用带 recording 守卫的 setTrajSafe，避免异步 state 竞态被拦）
      setTraj({ ...traj, radiusScale: Number(clamped.toFixed(3)) });
      message.success(t('msg.autoFixed', { v: Number(clamped.toFixed(2)) }));
    } else {
      // 4D：把阵列半径推拉倍率落进 radiusOverride（米），需按当前 bounds 算基准
      const b = viewportRef.current?.getBounds();
      if (!b) return false;
      const rig = recSettingsRef.current.rig;
      if (rig.radiusOverride && rig.radiusOverride > 0) return false; // 用户手动设过，不覆盖
      const base = rigBaseDistance(b, rig, options.fovDeg ?? FOV_DEG, aspectNum(options.aspect));
      const nextR = Number((base * clamped).toFixed(2));
      const nextRig = { ...rig, radiusOverride: nextR, cameras: rig.cameras };
      recSettingsRef.current = { ...recSettingsRef.current, rig: nextRig };
      setRigVer((v) => v + 1);
      message.success(t('msg.autoFixedRig', { v: nextR }));
    }
    setTimeout(persistSession, 0);
    return true;
  }, [traj, t, options.fovDeg, options.aspect, persistSession]);

  /** ★ §48 一键修复通知：质检不合格时给"应用自校参数"按钮，用户点一下即可修复，不用手调 */
  const offerAutofix = useCallback((r: { factor: number; cover0: number; cover1: number; mode: RecMode }) => {
    const key = 'oc-autofix-' + Date.now();
    notification.info({
      key,
      message: t('msg.autofixTitle'),
      description: t('msg.autofixDesc', { from: Math.round(r.cover0 * 100), to: Math.round(r.cover1 * 100), v: r.factor.toFixed(2) }),
      duration: 12,
      btn: (
        <button
          type="button"
          className="oc-autofix-btn"
          onClick={() => { if (applyAutofixParams(r)) notification.destroy(key); }}
        >
          {t('msg.autofixApply')}
        </button>
      ),
    });
  }, [t, applyAutofixParams]);

  /** ★ 档案库「一键套用」：参数快照还原 + 模型不一致时连模型一起加载 + 自动取景。
   *  套用的意义是「完整复现那一次标准采集」——只回填参数、模型还是别的，等于没套用。 */
  const applyProfile = useCallback(async (p: OcProfile): Promise<boolean> => {
    // ★ 录制守卫（§37 真 bug）：本函数是所有档案「套用」入口的唯一落点，却是全模块唯一
    //   没有 recording 守卫的写入口。录制中套用会改参数却因 loadFromLibrary 的守卫换不了模型，
    //   出现「参数全变、模型没换、还提示成功」的半套用状态 → 直接拦截。
    if (recording) { message.warning(t('msg.locked')); return false; }
    const s = p.snapshot;
    // ★ 档案也是持久化 JSON：先做字段级校验，损坏/旧 schema 不允许半套用
    const safeTraj = s.traj !== undefined ? sanitizeTrajectory(s.traj) : undefined;
    const safeOpts = s.options !== undefined ? sanitizeOptions(s.options) : undefined;
    const safeRec = s.rec !== undefined ? sanitizeRecLike(s.rec) : undefined;
    if ((s.traj !== undefined && !safeTraj) || (s.options !== undefined && !safeOpts) || (s.rec !== undefined && !safeRec)) {
      ocSoft('profiles', 'applyProfile(corrupt snapshot)', new Error('invalid snapshot'));
      message.warning(t('msg.profileCorrupt'));
      return false;
    }
    if (safeTraj) {
      const restored = normalizeTraj(safeTraj);
      // ★ §48：档案带出自修复经验——用上次学到的最优距离系数（若有），下次同类模型不再重调
      if (s.autoFixed?.radiusScale && Math.abs(s.autoFixed.radiusScale - 1) > 0.001) {
        restored.radiusScale = s.autoFixed.radiusScale;
      }
      setTraj(restored);
    }
    if (safeOpts) setOptionsState(safeOpts);
    if (safeRec) {
      const rec = safeRec as unknown as RecSettings;
      // ★ §48：4D 档案带出修复后的阵列半径
      if (s.autoFixed?.rigRadiusM && s.autoFixed.rigRadiusM > 0) {
        rec.rig = { ...rec.rig, radiusOverride: s.autoFixed.rigRadiusM };
      }
      recSettingsRef.current = rec;
    }
    if (s.recMode) setRecMode(s.recMode);
    if (typeof s.gridOn === 'boolean') setGridOn(s.gridOn);
    // ★ 套用档案 = 用户显式选择：锁定这些参数，随后连模型加载时自动填不得覆盖
    if (safeTraj) lockFramingFields(Object.keys(safeTraj));
    if (safeOpts) lockOptionFields(Object.keys(safeOpts));
    if (safeRec?.mode === '4dgs') {
      lockRigFields(['layout', 'cameraCount', 'elevationDeg', 'elevationMaxDeg', 'tierCount', 'radiusOverride', 'durationSec', 'timelineFps']);
    }
    setRigVer((v) => v + 1); // 重画 3D 轨迹环 / 4D 阵列
    saveSession({
      model: sessionModelRef.current ?? undefined,
      options: safeOpts,
      traj: safeTraj,
      rec: safeRec,
      recMode: s.recMode,
      gridOn: s.gridOn,
    });
    // ★ 模型不一致 → 连模型一起换（复用 loadFromLibrary 全链路：缓存/会话/上报零改动）。
    //   没有可用 url（纯本地文件档案）就保留当前模型，只套参数（参数套用本身成功）。
    const sameModel = sessionModelRef.current?.key === p.modelKey;
    let modelOk = true;
    if (!sameModel && p.url) {
      modelOk = await loadFromLibrary({ modelUrl: p.url, name: p.name });
    }
    viewportRef.current?.fitCamera(); // 换完模型自动取景：轨迹球完整入画
    // ★ §45：参数已套用但模型加载失败 → 不能弹「已套用成功」（与红色失败提示矛盾）
    if (modelOk) message.success(t('assets.applied', { v: p.name || t('assets.untitled') }));
    else message.warning(t('assets.appliedParamsOnly', { v: p.name || t('assets.untitled') }));
    return modelOk; // §43：模型加载失败时保持弹窗打开，让用户可见
  }, [t, loadFromLibrary, recording, lockFramingFields, lockOptionFields, lockRigFields]);

  /**
   * ★ 4D 多机位逐时刻抽帧（真正的时间维度采集）
   *
   * 与 3DGS 的根本差别：
   *   - 相机是**固定阵列**（rig 配置），不沿环绕轨迹跑；
   *   - 时间维度来自动态来源（骨骼动画 / 程序化），每个时刻先 seekMotion(t) 再拍满所有机位；
   *   - 产物是一整个 4D 数据集 ZIP（images/cam_xx/ + poses/ + times.txt），不是单条环绕视频。
   */
  /**
   * ★ §52 录制前灯光守卫：展示灯光（ACES/envMap/高光）会随视角漂移，用它出帧会毁掉 3DGS 训练。
   *   开拍前若处于展示模式，强制切回训练灯光并提示——守住 §50「训练质量优先」底线。
   */
  const ensureTrainingLightForCapture = useCallback(() => {
    if (!trainingLighting) {
      setTrainingLighting(true);
      try { localStorage.setItem(userScopedKey('oc.trainingLighting'), '1'); } catch { /* noop */ }
      viewportRef.current?.setShowcaseLighting(null);
      message.warning(t('msg.showcaseBlocked'));
    }
  }, [trainingLighting, t]);

  const startRigCaptureUnlocked = useCallback(async (rec: RecSettings) => {
    if (recording) return;
    rec = withOutputOptions(rec, options);
    recSettingsRef.current = rec;
    ensureTrainingLightForCapture();
    const vp = viewportRef.current;
    if (!vp?.hasModel()) { message.warning(t('msg.noModel')); return; }
    const b = vp.getBounds();
    if (!b) { message.error(t('msg.noModel')); return; }

    const effOpts: CaptureOptions = {
      ...options, aspect: rec.aspect, captureHeight: rec.height,
      format: rec.format, fps: rec.rig.timelineFps, transparent: rec.transparent && rec.format === 'png',
    };
    const plan = rigMomentPlan(rec.rig, RIG_FRAME_BUDGET_4D);
    // ★ 4D 帧预算截断必须在开拍时明确告知
    if (plan.truncated) message.warning(t('rig.truncated', { n: RIG_FRAME_BUDGET_4D }));
    // ★ 阵列半径：舞台模式填了米数则直接用（机位固定在该半径球面），否则按包围球推导
    const dist = rigBaseDistance(b, rec.rig, effOpts.fovDeg ?? FOV_DEG, aspectNum(rec.aspect));
    const times = momentTimes(plan.moments, rec.rig.timelineFps, rec.rig.startSec ?? 0);
    const cameras = rigPoseList(rec.rig, b, dist);
    if (cameras.length === 0) { message.warning(t('msg.noModel')); return; }

    cancelRef.current = { cancelled: false, paused: false, limitHit: false };
    captureTrajRef.current = { ...traj };
    // ★ 冻结本次 4D 采集的全部配置（供模型档案与 metadata.json 复现同一套参数）
    captureConfigRef.current = {
      traj: { ...traj },
      options: { ...effOpts, lighting: options.lighting ? { ...options.lighting } : undefined },
      rec: JSON.parse(JSON.stringify(rec)) as Record<string, unknown>,
      recMode: '4dgs',
      gridOn,
      boundsRadius: b.radius,
      rigRadiusM: dist,
    };
    progressStartedAtRef.current = Date.now();
    frameTimesRef.current = [];
    lastRetargetRef.current = null; // §48：每轮录制前清掉上次的自校修正
    setRecording(true);
    setPaused(false);
    replaceFrames([]);
    setProgress({ done: 0, total: plan.frames, startedAt: progressStartedAtRef.current, el: 0, az: 0, moment: 0, moments: plan.moments, preflight: false });
    setTransformMode('none');
    vp.setTransformMode('none');
    setPanelCollapsed(true);
    vp.setInteractive(true);
    vp.setSuspended(true);
    vp.stopPreview();
    setPreviewing(false);
    // ★ 应用动态来源后才允许出帧：否则每个时刻画面都一样，等于生产假 4D 素材
    vp.setMotion(rec.motion);
    // ★ 机位闪烁灯：录制中每台固定相机呼吸闪烁，直观看到整组阵列都「在录」
    vp.setRigBlink(true);

    let captured: CapturedFrame[] = [];
    try {
      captured = await runRigCapture({
        viewport: vp,
        cameras,
        times,
        maxFrames: RIG_FRAME_BUDGET_4D,
        options: effOpts,
        signal: cancelRef.current,
        // ★ 用户显式填了舞台半径时关掉自动取景；3D 的 radiusScale 与 4D 阵列无关。
        autoFrame: !(rec.rig.radiusOverride && rec.rig.radiusOverride > 0),
        onPreflight: (pose) => {
          setProgress((prev) => ({ ...prev, preflight: true, el: pose.elevationDeg, az: pose.azimuthDeg }));
        },
        // 自动取景：多机位低分辨率预检后整圈同比例推拉，正式帧直接使用验证过的距离
        onRetarget: (info) => {
          lastRetargetRef.current = { factor: info.factor, cover0: info.cover0, cover1: info.cover1, mode: '4dgs' };
          if (captureConfigRef.current) {
            const current = captureConfigRef.current;
            const actualRadius = (current.rigRadiusM ?? dist) * info.factor;
            const snapshotRig = (current.rec?.rig ?? rec.rig) as RecSettings['rig'];
            captureConfigRef.current = {
              ...current,
              rigRadiusM: actualRadius,
              // 档案与 metadata 必须记录实际出帧半径；autoFixed 才负责保存“下次要复用的经验值”。
              rec: { ...current.rec, rig: { ...snapshotRig, radiusOverride: actualRadius } },
            };
          }
          message.info(t('msg.autoFrame', { v: Math.round(info.cover1 * 100) }));
        },
        onProgress: (done, total, info) => {
          const arr = frameTimesRef.current;
          arr.push(Date.now());
          if (arr.length > 9) arr.shift();
          // ★ 阵列里「亮蓝的那台」就是此刻正在出帧的机位：24 台同屏也能一眼看出进度
          vp.setRigActive(info.camIndex);
          setProgress({
            done, total, startedAt: progressStartedAtRef.current,
            el: info.pose.elevationDeg, az: info.pose.azimuthDeg,
            // ★ 4D 录制中把「当前时刻」显式显示出来：主画布上模型姿态随时刻变化是
            //   时间推进（真 4D 的必要条件），不是"模型乱跳"（用户实测反馈）
            moment: info.moment + 1, moments: plan.moments, preflight: false,
          });
        },
      });
    } catch (e) {
      ocFail('capture', 'runRigCapture(4D)', e);
      message.error(`${t('msg.rigCaptureFail')}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      vp.setSuspended(false);
      vp.setInteractive(true);
      vp.setRigBlink(false); // 灯停闪，恢复静态状态色
      vp.resetMotion(); // 画面回到动态起点，不留随机帧
      setRecording(false);
      setPaused(false);
    }
    replaceFrames(captured);
    if (cancelRef.current.limitHit) message.warning(t('msg.frameLimit', { n: RIG_FRAME_BUDGET_4D }));
    if (cancelRef.current.cancelled) {
      message.warning(t('msg.cancelled', { n: captured.length }));
      return;
    }
    if (captured.length === 0) { message.warning(t('msg.noModel')); return; }
    // ★ §48：自动修复（4D 回写阵列半径 radiusOverride），先修复再建档
    //   类型断言绕开 TS 控制流窄化（闭包内 onRetarget 的赋值 TS 追踪不到）
    const r4 = lastRetargetRef.current as { factor: number; cover0: number; cover1: number; mode: RecMode } | null;
    if (r4 && r4.mode === '4dgs' && autoFixParams) applyAutofixParams(r4);
    // ★ 采集成功即建档：同一模型只更新一条，参数与刚出的这批帧严格同源
    void writeProfile(captured, '4dgs', autoFixParams ? r4 : null);
    // ★ 抽帧完成立刻给出取景质检结论（覆盖 / 触边 / 模糊 / 合格率），不用等下载 ZIP
    const report = buildQualityReport(captured, undefined, QUALITY_4D);
    const qa = reportSummary(report);
    message.success(`${t('msg.captureDone')}: ${captured.length} · ${t('qa.summary', {
      cover: qa.cover, edge: qa.edge, blur: qa.blur, pass: Math.round(qa.pass * 100),
    })}${qa.top && qa.pass < 1 ? ` · ${t('qa.main')}: ${t(`qa.r.${qa.top.adviceKey ?? qa.top.key}`)} ×${qa.top.count}` : ''}`);
    if (!autoFixParams && r4 && r4.mode === '4dgs' && qa.pass < 1) offerAutofix(r4);
    // ★ 4D 致命项：同一机位各时刻几乎没变化 = 没有时间维度，这份包不能拿去训练
    if (report.temporal?.staticScene) message.warning(t('msg.temporalStatic'));

    // 采完一轮：整圈机位标成「已拍」（画布上一眼看到这组阵列都执行过了）
    vp.setRigAllDone();

    /** 合并包 / 每机位包共用的元数据（保证两条导出路径的目录契约完全一致） */
    const zipOpts = {
      modelUrl: currentModelLabel || 'model',
      fovDeg: effOpts.fovDeg ?? FOV_DEG,
      fps: rec.rig.timelineFps,
      aspect: rec.aspect,
      format: rec.format,
      background: effOpts.background,
      transparent: effOpts.transparent,
      radiusM: captureConfigRef.current?.rigRadiusM ?? dist,
      rig: (captureConfigRef.current?.rec?.rig ?? rec.rig) as RecSettings['rig'],
      motion: rec.motion,
      clips: motions,
      moments: plan.moments,
      times,
    };

    // ★ 导出：合并数据集包 / 每台相机一个独立包（逐视角训练、逐视角校验都更方便）
    setPackaging(true);
    try {
      if (rec.exportMode === 'perCamera') {
        const packs = await buildRigPerCameraZips(captured, zipOpts, (i, n, id) => {
          // 24 台逐个打包会有几十秒，必须让用户看到「第几台、还剩几台」
          message.loading({ content: t('msg.perCamPacking', { i, n, id }), key: 'percam', duration: 0 });
        });
        message.destroy('percam');
        message.success(t('msg.perCamDone', { n: packs.length }));
      } else {
        await buildRigDatasetZip(captured, zipOpts);
        message.success(t('msg.rigDone'));
      }

      // 可选：每台机位再合成一个视频（逐台 MediaRecorder，耗时 ≈ 机位数 × 单机位时长）
      if (rec.exportMode === 'perCamera' && rec.camVideo) {
        if (!videoSupport.supported) message.warning(t('msg.videoUnsupported'));
        else {
          setVideoing(true);
          const ids = [...new Set(captured.map((f) => f.camId ?? 'cam_00'))];
          for (const id of ids) {
            const own = captured
              .filter((f) => (f.camId ?? 'cam_00') === id)
              .sort((a, b2) => (a.moment ?? 0) - (b2.moment ?? 0));
            const r = await buildVideoFromFrames(own, {
              fps: rec.rig.timelineFps,
              modelUrl: `${currentModelLabel || 'model'}-${id}`,
              noDownload: true,
            });
            triggerDownload(r.blob, datasetFilename(`${currentModelLabel || 'model'}-${id}`, r.ext, '4d'));
            await new Promise((resolve) => setTimeout(resolve, 260));
          }
          setVideoing(false);
        }
      }
    } catch (e) {
      ocFail('package', '4D auto export', e);
      message.error(`${t('msg.packageFail')}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setPackaging(false);
      setVideoing(false);
    }
  }, [recording, options, traj, currentModelLabel, motions, t, replaceFrames, videoSupport.supported, writeProfile, recMode, gridOn, ensureTrainingLightForCapture, autoFixParams, applyAutofixParams, offerAutofix]);

  const startRigCapture = useCallback(async (rec: RecSettings) => {
    if (captureBusyRef.current) return;
    captureBusyRef.current = true;
    try {
      await startRigCaptureUnlocked(rec);
    } finally {
      captureBusyRef.current = false;
    }
  }, [startRigCaptureUnlocked]);

  const startCaptureUnlocked = useCallback(async (override?: Partial<CaptureOptions>, rec?: RecSettings, trajOverride?: TrajectoryConfig) => {
    if (recording) return; // 防重复启动
    ensureTrainingLightForCapture();
    const vp = viewportRef.current;
    if (!vp?.hasModel()) { message.warning(t('msg.noModel')); return; }
    const b = vp.getBounds();
    if (!b) { message.error(t('msg.noModel')); return; }
    if (rec) rec = withOutputOptions(rec, options);
    const effOpts: CaptureOptions = { ...options, ...override };
    if (rec) {
      effOpts.aspect = rec.aspect;
      effOpts.captureHeight = rec.height;
      effOpts.format = rec.format;
      effOpts.fps = rec.fps;
      effOpts.transparent = rec.transparent;
    }
    effOpts.captureHeight = normalizeCaptureHeight(effOpts.aspect, effOpts.captureHeight);
    // ★ §56：trajOverride 让"一键修正取景后重录"用新参数出帧，绕开 React state 异步闭包
    const effTraj = trajOverride ?? traj;
    // 开拍前就告知截断（与 4D 的 plan.truncated 同口径），而不是拍完才提示
    if (estimateFrameCount(effTraj) > MAX_FRAMES) message.warning(t('msg.frameLimit', { n: MAX_FRAMES }));
    const autoZip = rec?.output === 'dataset';
    const autoVideo = !!rec?.video;
    cancelRef.current = { cancelled: false, paused: false, limitHit: false };
    captureTrajRef.current = { ...effTraj }; // ★ 冻结本次采集的轨迹参数，供 ZIP 元数据精确复现
    // ★ 冻结本次 3D 采集的全部配置（供模型档案与 metadata.json 复现同一套参数）
    captureConfigRef.current = {
      traj: { ...effTraj },
      options: { ...effOpts, lighting: options.lighting ? { ...options.lighting } : undefined },
      rec: JSON.parse(JSON.stringify(rec ?? recSettingsRef.current)) as Record<string, unknown>,
      recMode: rec?.mode ?? recMode,
      gridOn,
      boundsRadius: b.radius,
      rigRadiusM: orbitDistance(b, effTraj, effOpts.fovDeg ?? FOV_DEG, aspectNum(effOpts.aspect)),
    };
    progressStartedAtRef.current = Date.now();
    frameTimesRef.current = [];
    lastRetargetRef.current = null; // §48：每轮录制前清掉上次的自校修正
    setRecording(true);
    setPaused(false);
    replaceFrames([]);
    setProgress({ done: 0, total: estFrames, startedAt: progressStartedAtRef.current, el: 0, az: 0, moment: 0, moments: 0, preflight: false });
    // 录制前收起变换手柄（手柄本身拍摄时也会隐藏，这里一并复位交互状态）
    setTransformMode('none');
    vp.setTransformMode('none');
    // ★ 开拍只自动收起右面板；世界坐标系面板（网格/轨迹环/取景框/顶胶囊）保持录制前效果。
    setPanelCollapsed(true);
    // ★ 观察镜头始终可自由拖拽/缩放：animate 挂起排队但仍 controls.update()；
    //   captureFrame 每帧末尾同步把观察视角画回主 canvas → 画面不闪、模型不自转。
    vp.setInteractive(true);
    vp.setSuspended(true);
    vp.setTrajectoryProgress(0);
    vp.stopPreview();
    setPreviewing(false);
    // ★ 3DGS 必须是「静止场景」：带骨骼动画的 glTF 载入后是实时播放的，
    //   这里显式冻结到静止姿态，否则每一帧的模型姿态都不同 → 静态环绕素材直接废掉。
    vp.setMotion({ ...recSettingsRef.current.motion, source: 'static' });

    let captured: CapturedFrame[] = [];
    try {
      captured = await runCapture({
        viewport: vp,
        bounds: b,
        config: effTraj,
        options: effOpts,
        signal: cancelRef.current,
        // ★ 用户显式调过「相机距离系数」（≠1）时关掉自动取景：手动意图优先
        autoFrame: effTraj.radiusScale === 1,
        // 自动取景：首帧实测覆盖率偏离 15~75% → 按面积反比修正距离 + 重拍首帧
        onRetarget: (info) => {
          lastRetargetRef.current = { factor: info.factor, cover0: info.cover0, cover1: info.cover1, mode: '3dgs' };
          const actualTraj = { ...effTraj, radiusScale: (effTraj.radiusScale ?? 1) * info.factor };
          captureTrajRef.current = { ...actualTraj };
          if (captureConfigRef.current) {
            const baseRadius = orbitDistance(b, effTraj, effOpts.fovDeg ?? FOV_DEG, aspectNum(effOpts.aspect));
            captureConfigRef.current = {
              ...captureConfigRef.current,
              traj: actualTraj,
              rigRadiusM: baseRadius * info.factor,
            };
          }
          message.info(t('msg.autoFrame', { v: Math.round(info.cover1 * 100) }));
        },
        onPreflight: (pose, index) => {
          // 预检也移动蓝色采集相机；观察相机仍固定，避免把“自动取景”误判为卡死
          vp.setTrajectoryCursor(index);
          setProgress((prev) => ({
            ...prev, preflight: true, el: pose.elevationDeg, az: pose.azimuthDeg,
          }));
        },
        onProgress: (done, total, pose) => {
          const times = frameTimesRef.current;
          times.push(Date.now());
          if (times.length > 9) times.shift();
          setProgress({
            done, total, startedAt: progressStartedAtRef.current,
            el: pose?.elevationDeg ?? 0, az: pose?.azimuthDeg ?? 0,
            moment: 0, moments: 0, preflight: false,
          });
          vp.setTrajectoryProgress(done); // 蓝色已执行机位 + 采集相机跟随
        },
      });
    } catch (e) {
      ocFail('capture', 'runCapture(3D)', e);
      message.error(`${t('msg.captureFail')}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      // 无论成功/失败/取消，都必须恢复交互与渲染，否则页面会「卡死」
      vp.setSuspended(false);
      vp.setInteractive(true);
      // 恢复「抽帧前」的动态效果：用户开了自转就回到自转，没开就回到载入即演示的 clip。
      // （不能写死 preferredMotion：否则自转按钮亮着、画面却在播 clip，状态与所见不一致）
      if (autoSpin) vp.setMotion(recSettingsRef.current.motion);
      else if (motions.length > 0) vp.setMotion(preferredMotion(motions));
      setRecording(false);
      setPaused(false);
    }
    replaceFrames(captured);
    if (cancelRef.current.limitHit) message.warning(t('msg.frameLimit', { n: MAX_FRAMES }));
    if (cancelRef.current.cancelled) {
      message.warning(t('msg.cancelled', { n: captured.length }));
      return; // 取消时不自动产出，避免拿半套数据误当完整数据集
    }
    if (captured.length === 0) { message.warning(t('msg.noModel')); return; }
    // ★ §48：自动修复——自校修正写回参数真源（默认开），下次同类采集直接用好参数
    //   先修复再建档，档案的 snapshot 才能带上修复后的取景参数（截图"参数合格率0%"的自我完善闭环）
    const r3 = lastRetargetRef.current as { factor: number; cover0: number; cover1: number; mode: RecMode } | null;
    if (r3 && r3.mode === '3dgs' && autoFixParams) applyAutofixParams(r3);
    // ★ 采集成功即建档：同一模型只更新一条，参数与刚出的这批帧严格同源
    void writeProfile(captured, '3dgs', autoFixParams ? r3 : null);
    const qa = reportSummary(buildQualityReport(captured));
    message.success(`${t('msg.captureDone')}: ${captured.length} · ${t('qa.summary', {
      cover: qa.cover, edge: qa.edge, blur: qa.blur, pass: Math.round(qa.pass * 100),
    })}${qa.top && qa.pass < 1 ? ` · ${t('qa.main')}: ${t(`qa.r.${qa.top.adviceKey ?? qa.top.key}`)} ×${qa.top.count}` : ''}`);
    // ★ 一键修复：关闭自动修复时，若质检不合格且有自校修正，给一次手动应用的机会
    if (!autoFixParams && r3 && r3.mode === '3dgs' && qa.pass < 1) offerAutofix(r3);

    // 数据集模式：抽帧完成后自动打包 ZIP（帧图 + 完整 metadata + COLMAP sparse + 质检报告）
    if (autoZip) {
      setPackaging(true);
      try {
        await buildDatasetZip(captured, datasetOpts(effOpts));
        message.success(t('output.done'));
      } catch (e) {
        ocFail('package', 'buildDatasetZip(3D auto)', e);
        message.error(`${t('msg.packageFail')}: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        setPackaging(false);
      }
    }
    // 视频模式：离线按 fps 合成紧凑视频（不占抽帧时间，时长 = 帧数/fps）
    if (autoVideo) {
      if (!videoSupport.supported) message.warning(t('msg.videoUnsupported'));
      else {
        setVideoing(true);
        try {
          const r = await buildVideoFromFrames(captured, {
            fps: effOpts.fps ?? 30,
            modelUrl: currentModelLabel || 'model',
          });
          message.success(`${t('output.videoDone')}: ${r.ext.toUpperCase()} · ${r.durationSec}s`);
        } catch (e) {
          ocFail('package', 'buildVideoFromFrames(3D auto)', e);
          message.error(`${t('msg.videoFail')}: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
          setVideoing(false);
        }
      }
    }
  }, [traj, options, estFrames, t, currentModelLabel, recording, datasetOpts, replaceFrames, videoSupport.supported, motions, autoSpin, writeProfile, recMode, gridOn, ensureTrainingLightForCapture, autoFixParams, applyAutofixParams, offerAutofix]);

  const startCapture = useCallback(async (override?: Partial<CaptureOptions>, rec?: RecSettings, trajOverride?: TrajectoryConfig) => {
    if (captureBusyRef.current) return;
    captureBusyRef.current = true;
    try {
      await startCaptureUnlocked(override, rec, trajOverride);
    } finally {
      captureBusyRef.current = false;
    }
  }, [startCaptureUnlocked]);

  /**
   * ★ §56：从已拍帧质检反推最优距离 → 应用参数并立即重录。
   *   解决"录完才发现主体太小、只能手调重来"：体积覆盖率 ∝ 1/d²，factor=√(cover/目标)。
   *   3D 改 traj.radiusScale（用 trajOverride 绕开 state 闭包）；4D 改 rig.radiusOverride（ref 同步生效）。
   *   尊重用户当前值作为基准（在当前值上乘 factor），不沿用 §48 "只在 radiusScale===1 才回写"的限制。
   */
  const fixFramingAndRecapture = useCallback((fix: { factor: number; coverBefore: number; coverAfter: number; kind: 'too-small' | 'too-large' }) => {
    if (recording) return;
    const f = Math.max(0.4, Math.min(2.5, fix.factor));
    const rec = recSettingsRef.current;
    setDrawerOpen(false);
    if (recMode === '3dgs') {
      const nextTraj: TrajectoryConfig = { ...traj, radiusScale: Number(((traj.radiusScale ?? 1) * f).toFixed(3)) };
      setTraj(nextTraj); // 更新面板真源（UI 可见）
      message.info(t('msg.framingFixedRerecord', { from: Math.round(fix.coverBefore * 100), to: Math.round(fix.coverAfter * 100), v: nextTraj.radiusScale.toFixed(2) }));
      // ★ §57：与正常开拍(toggleRecord)同构——带上 recSettings 的 override/rec，
      //   否则用户配的"数据集 ZIP / 顺带合成视频"在重录时被静默关闭。
      //   再用 trajOverride 让本次录制立即用新距离，不等 React 异步 state。
      const s = recSettingsRef.current;
      const override: Partial<CaptureOptions> = {
        aspect: s.aspect, captureHeight: s.height, format: s.format, fps: s.fps, transparent: s.transparent,
      };
      setTimeout(() => { void startCapture(override, s, nextTraj); }, 60);
    } else {
      const rig = rec.rig;
      const b = viewportRef.current?.getBounds();
      let baseR = rig.radiusOverride && rig.radiusOverride > 0 ? rig.radiusOverride : 0;
      if (baseR <= 0 && b) baseR = rigBaseDistance(b, rig, options.fovDeg ?? FOV_DEG, aspectNum(options.aspect));
      const nextR = Number((baseR * f).toFixed(2));
      const nextRec: RecSettings = { ...rec, rig: { ...rig, radiusOverride: nextR, cameras: rig.cameras } };
      recSettingsRef.current = nextRec; // ref 同步 → startRigCapture 立即读到
      setRigVer((v) => v + 1);
      setTimeout(persistSession, 0);
      message.info(t('msg.framingFixedRerecord', { from: Math.round(fix.coverBefore * 100), to: Math.round(fix.coverAfter * 100), v: nextR.toFixed(1) }));
      setTimeout(() => { void startRigCapture(nextRec); }, 60);
    }
  }, [recording, recMode, traj, options.fovDeg, options.aspect, t, startCapture, startRigCapture, persistSession]);

  const stopCapture = useCallback(() => {
    cancelRef.current.cancelled = true;
    cancelRef.current.paused = false;
  }, []);

  /** 暂停 / 续抽：抽帧循环在帧间等待，不中断相机轨迹与帧序号 */
  const togglePause = useCallback(() => {
    const next = !cancelRef.current.paused;
    cancelRef.current.paused = next;
    setPaused(next);
    if (!next) frameTimesRef.current = [Date.now()];
  }, []);

  /** ★ 顶胶囊改画幅：options 与录制快照双写。开拍 override 取 recSettingsRef——只写 options
   *   会导致「顶胶囊改了画幅、实际按旧画幅出帧」的双真源漂移（§33 修复）。弹框保存（onRecSave）
   *   与底栏/面板采集方式同源同理：多入口、单真源、入口处双写。 */
  const changeAspect = useCallback((a: AspectRatio, lock = true) => {
    if (recording) return;
    if (lock) lockFramingFields(['aspect']); // 用户手动切画幅 → 锁定，推荐不再改
    setOptionsState((s) => ({ ...s, aspect: a, captureHeight: normalizeCaptureHeight(a, s.captureHeight) }));
    recSettingsRef.current = {
      ...recSettingsRef.current,
      aspect: a,
      height: normalizeCaptureHeight(a, recSettingsRef.current.height),
    };
    setTimeout(persistSession, 0);
  }, [recording, persistSession, lockFramingFields]);

  /** ★ P2「采用推荐」：清空锁定 → 全量写轨迹（含切球面）+ 画幅，一次到位 */
  const adoptFraming = useCallback(() => {
    if (recording || !framing) return;
    lockedFieldsRef.current.clear();
    setLockedFraming([]);
    persistLocks();
    setTraj((prev) => ({ ...prev, mode: 'spherical', ...framing.traj }));
    if (framing.aspect !== options.aspect) changeAspect(framing.aspect, false);
    // 采用即终态：清掉「回滚快照」，此后点「保持当前」不再把参数拉回采用前
    autoFilledKeysRef.current = new Set();
    preAutoTrajRef.current = null;
    setFramingAutoApplied(true);
    setTimeout(persistSession, 0);
    message.success(t('framing.adopted'));
  }, [recording, framing, options.aspect, changeAspect, t, persistSession]);

  /** ★ P2「保持当前」：回滚本次自动填的值并锁定这些字段（用户明确拒绝推荐）。
   *  已被用户手动改过（锁定）的字段不参与回滚，避免把用户编辑打回去。 */
  const keepFraming = useCallback(() => {
    if (recording) return;
    const prev = preAutoTrajRef.current;
    const revert = [...autoFilledKeysRef.current].filter((k) => !lockedFieldsRef.current.has(k));
    if (prev && revert.length > 0) {
      setTraj((cur) => {
        const next = { ...cur } as unknown as Record<string, unknown>;
        const old = prev as unknown as Record<string, unknown>;
        for (const k of revert) next[k] = old[k];
        return next as unknown as TrajectoryConfig;
      });
      lockFramingFields(revert);
    }
    autoFilledKeysRef.current = new Set();
    preAutoTrajRef.current = null;
    setFramingAutoApplied(false);
    message.info(t('framing.kept'));
  }, [recording, t, lockFramingFields]);

  /** ★ P3「采用 4D 推荐」：几何 + 时间轴一起落（机位重建走现有 buildRigCameras 口径） */
  const adoptRigFraming = useCallback(() => {
    if (recording || recMode !== '4dgs' || !framing) return;
    lockedRigFieldsRef.current.clear();
    setLockedRig([]);
    persistLocks();
    const any = applyRigSuggestion(framing, false);
    setRigAutoApplied(any);
    if (any) setTimeout(persistSession, 0);
    message.success(t('framing.rigAdopted', { cams: framing.rig.cameraCount, moments: framing.rig.moments ?? 0 }));
  }, [recording, recMode, framing, applyRigSuggestion, t, persistSession]);

  /** ★ D21 手动形态覆盖：按用户指定形态立即重算并填未锁定字段（画幅仍只建议） */
  const changeShapeOverride = useCallback((v: ShapeOverride | null) => {
    if (recording) return;
    setShapeOverride(v);
    if (!modelLoaded) return;
    const b = viewportRef.current?.getBounds();
    const period = motionPeriodSec(recSettingsRef.current.motion, motions);
    const s = suggestFraming(b, options.fovDeg ?? FOV_DEG, options.aspect, period, v ?? undefined);
    if (!s) return;
    setFraming(s);
    if (recMode === '4dgs') {
      // 4D 形态变化直接影响机位/层数/时刻：立即按新形态填未锁定字段
      setRigAutoApplied(applyRigSuggestion(s, true));
      return;
    }
    const patch: Partial<TrajectoryConfig> = {};
    const applied = new Set<string>();
    for (const k of FRAMING_TRAJ_FIELDS) {
      const val = s.traj[k];
      if (val === undefined || lockedFieldsRef.current.has(k)) continue;
      (patch as Record<string, number>)[k] = val as number;
      applied.add(k);
    }
    // 分层/俯仰参数只有在 spherical 下生效；mode 同样走锁定过滤
    if (!lockedFieldsRef.current.has('mode')) { patch.mode = 'spherical'; applied.add('mode'); }
    preAutoTrajRef.current = traj;
    autoFilledKeysRef.current = applied;
    if (applied.size > 0) setTraj({ ...traj, ...patch });
    setFramingAutoApplied(applied.size > 0);
  }, [recording, modelLoaded, motions, options.fovDeg, options.aspect, traj, recMode, applyRigSuggestion]);

  /** ★ 唯一开拍入口：底栏最左第一个按钮。按弹框保存的参数（或默认参数）执行 */
  const toggleRecord = useCallback(() => {
    if (recording) { stopCapture(); return; }
    const s = recSettingsRef.current;
    // ── 4D 护栏：时间维度必须真实存在，否则会产出「N 台相机拍同一张静止图」的假 4D ──
    if (s.mode === '4dgs') {
      if (s.motion.source === 'static') { message.warning(t('msg.motionStatic')); return; }
      if (s.motion.source === 'skeletal' && motions.length === 0) { message.warning(t('msg.motionNoClip')); return; }
      if (s.motion.source === 'procedural' && !motionIsDynamic(s.motion)) { message.warning(t('msg.motionZero')); return; }
      // ★ 4D 下限与机位档位同口径：少于 4 台基本无法分离运动与视差
      if (rigEnabledCameras(s.rig).length < 4) { message.warning(t('msg.rigMinCams', { n: 4 })); return; }
      void startRigCapture(s);
      return;
    }
    const override: Partial<CaptureOptions> = {
      aspect: s.aspect, captureHeight: s.height, format: s.format, fps: s.fps, transparent: s.transparent,
    };
    void startCapture(override, s);
  }, [recording, stopCapture, startCapture, startRigCapture, t, motions.length]);

  /** 齿轮：只打开参数弹框，绝不开始录制 */
  const openSettings = useCallback(() => {
    if (recording) { message.warning(t('msg.locked')); return; }
    setRecModalOpen(true);
  }, [recording, t]);

  /**
   * ★ 自转开关：开 = 把动态来源切到「程序化 · 0.125 圈/s」（模型立刻转起来，4D 可直接拍）；
   *   关 = 恢复开自转前的来源（骨骼 clip / static）。
   * 录制弹框的动态来源页会同步显示为「程序」，两边看到的是同一份配置，不会打架。
   */
  const toggleAutoSpin = useCallback(() => {
    if (recording) { message.warning(t('msg.locked')); return; }
    const cur = recSettingsRef.current;
    if (!autoSpin) {
      savedMotionRef.current = cur.motion;
      const spinMotion: MotionSettings = {
        source: 'procedural',
        clipIndex: cur.motion.clipIndex,
        spinTurnsPerSec: 0.125, // 4s 半圈：训练侧能分离运动与视差的最稳妥档
        bobAmpRatio: 0,
        bobHz: 0.5,
      };
      recSettingsRef.current = { ...cur, motion: spinMotion };
      viewportRef.current?.setMotion(spinMotion);
      setAutoSpin(true);
      setTimeout(persistSession, 0); // 自转开关也写进会话（rec 在 ref 里）
      message.info(t('msg.spinOn'));
    } else {
      const restore = savedMotionRef.current ?? defaultMotion();
      recSettingsRef.current = { ...cur, motion: restore };
      viewportRef.current?.setMotion(restore);
      setAutoSpin(false);
      setTimeout(persistSession, 0);
      message.info(t('msg.spinOff'));
    }
  }, [autoSpin, recording, t, persistSession]);

  /** ★ 弹框保存：写入参数快照 + 同步全局选项，关闭弹框后等待用户点「开始录制」 */
  const onRecSave = useCallback((s: RecSettings) => {
    s = { ...s, height: normalizeCaptureHeight(s.aspect, s.height) };
    const prev = recSettingsRef.current;
    // 弹框保存 = 用户显式决策：变化过的输出/4D 字段加入锁定，后续新模型自动填不覆盖
    const outMap: [keyof RecSettings, string][] = [
      ['height', 'captureHeight'], ['format', 'format'], ['transparent', 'transparent'], ['aspect', 'aspect'],
    ];
    lockOptionFields(outMap.filter(([k]) => prev[k] !== s[k]).map(([, k]) => k));
    if (s.mode === '4dgs') {
      const rigKeys = ['layout', 'cameraCount', 'elevationDeg', 'elevationMaxDeg', 'tierCount', 'radiusOverride', 'durationSec', 'timelineFps'] as const;
      const changed: string[] = rigKeys.filter((k) => prev.rig[k] !== s.rig[k]);
      if (JSON.stringify(prev.rig.cameras) !== JSON.stringify(s.rig.cameras)) {
        changed.push('layout', 'cameraCount', 'elevationDeg', 'elevationMaxDeg', 'tierCount');
      }
      if (changed.length) lockRigFields([...new Set(changed)]);
    }
    recSettingsRef.current = s;
    if (s.mode === '4dgs') {
      // ★ 用户显式保存即终态：跳过「切到 4D 后补一次自动填」。
      //   否则未发生变化、因而没被锁的字段（如默认 2s）会被推荐值 1.8s 覆盖：
      //   弹框/保存提示是 4×20=80 帧，实际开拍变 4×18=72 帧。
      autoFill4dModelRef.current = pendingModelKeyRef.current || currentModelLabel || sessionModelRef.current?.key || 'model';
    }
    setOptionsState((prev) => ({
      ...prev,
      aspect: s.aspect, captureHeight: s.height, format: s.format, fps: s.fps, transparent: s.transparent,
    }));
    setRecModalOpen(false);
    setRecMode(s.mode);
    setRigVer((v) => v + 1);
    // rec 配置存在 ref 里（不走 React 状态），必须显式落盘才能被恢复
    setTimeout(persistSession, 0);
    if (s.mode === '4dgs') {
      viewportRef.current?.setMotion(s.motion);
      message.success(`${t('msg.rigSaved')} · ${rigSummary(s.rig, t)}`);
    } else {
      // ★ 3D 保存绝不冻结画布动画：静止只发生在真正开拍瞬间（startCapture 显式切 static，
      //   抽完在 finally 里恢复）。之前「保存即冻结」是过度防御——用户只是改个分辨率/画幅，
      //   动态模型就僵在半空，预览全废（用户实测反馈）。这里主动恢复骨骼 clip 播放。
      if (autoSpin) viewportRef.current?.setMotion(recSettingsRef.current.motion);
      else if (motions.length > 0) viewportRef.current?.setMotion(preferredMotion(motions));
      // ★ 3D 无可用 clip：明确回到 static，避免继承 4D 的程序化自转/骨骼状态
      else viewportRef.current?.setMotion({ ...s.motion, source: 'static' });
      message.success(t('msg.settingsSaved'));
    }
  }, [t, persistSession, autoSpin, motions, lockOptionFields, lockRigFields, currentModelLabel]);

  const togglePreview = useCallback(() => {
    if (recording) return; // 预览会移动采集相机，绝不能和抽帧并行
    const vp = viewportRef.current;
    const b = vp?.getBounds();
    if (!vp || !b) { message.warning(t('msg.noModel')); return; }
    if (previewing) {
      vp.stopPreview();
      // 4D 预览结束：全体机位停止闪烁（真实录制里的逐台高亮不受影响）
      if (recMode === '4dgs') vp.setRigPreview(false);
      setPreviewing(false);
    } else {
      if (recMode === '4dgs') {
        // ★ 4D 预览 = 固定阵列全体同时呼吸闪烁，**没有任何相机移动、也没有"当前机位"轮转高亮**。
        //   此前仍调用 playPreview(poses) 逐台点亮，观感就是"一台相机从下到上绕每一层"（用户实测），
        //   那是 3D 单机绕行语义，必须彻底去掉：轮转高亮只在真实录制中有意义。
        const rigDist = rigBaseDistance(b, recSettingsRef.current.rig, options.fovDeg ?? FOV_DEG, aspectNum(options.aspect));
        vp.showRigViz(rigPoseList(recSettingsRef.current.rig, b, rigDist));
        vp.setRigPreview(true);
      } else {
        // 3D 预览：第三人称——观察相机不动，只让蓝色采集相机沿轨迹绕模型飞
        const dist = orbitDistance(b, traj, options.fovDeg ?? FOV_DEG, aspectNum(options.aspect));
        vp.playPreview(planTrajectory(b, traj).map((p) => scalePoseDistance(p, dist)), 12);
      }
      setPreviewing(true);
    }
  }, [previewing, traj, options.fovDeg, options.aspect, t, recording, recMode]);

  const downloadZip = useCallback(async () => {
    if (framesRef.current.length === 0) { message.warning(t('drawer.empty')); return; }
    setPackaging(true);
    try {
      const snap = captureConfigRef.current;
      // ★ 抽屉里的帧可能是 4D 多机位帧：必须走 4D 数据集构造器（transforms_train/time/多相机 COLMAP）。
      //   旧实现一律走 3D buildDatasetZip → 4D 帧被当成静态环绕素材打包。
      const is4D = snap?.recMode === '4dgs' || framesRef.current.some((f) => !!f.camId);
      if (is4D) {
        const rs = (snap?.recMode === '4dgs' && snap.rec ? snap.rec as unknown as RecSettings : recSettingsRef.current);
        const o = (snap?.recMode === '4dgs' && snap.options ? snap.options : options);
        // 时刻数以实际帧为准（取消/上限截断后不虚报）
        const moments = Math.max(1, ...framesRef.current.map((f) => (f.moment ?? 0) + 1));
        await buildRigDatasetZip(framesRef.current, {
          modelUrl: currentModelLabel || 'model',
          fovDeg: o.fovDeg ?? FOV_DEG,
          fps: rs.rig.timelineFps,
          aspect: rs.aspect,
          format: rs.format,
          background: o.background,
          transparent: o.transparent,
          rig: rs.rig,
          motion: rs.motion,
          clips: motions,
          moments,
          times: momentTimes(moments, rs.rig.timelineFps, rs.rig.startSec ?? 0),
        });
        message.success(t('msg.rigDone'));
      } else {
        // ★ 元数据必须描述这批帧的实际生成参数：用开拍时冻结的 options，
        //   不能用之后在面板里改过的值（否则背景/格式/画幅与画面不一致）。
        const frozenOpts = snap?.recMode === '3dgs' && snap.options ? snap.options : options;
        await buildDatasetZip(framesRef.current, datasetOpts(frozenOpts));
        message.success(t('output.done'));
      }
    } catch (e) {
      ocFail('package', 'downloadZip', e);
      message.error(`${t('msg.packageFail')}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setPackaging(false);
    }
  }, [options, datasetOpts, t, currentModelLabel, motions]);

  /** 输出面板：对已抽帧随时补做视频（与录制弹框的「同时生成视频」等价） */
  const downloadVideo = useCallback(async () => {
    if (videoing) return;
    if (!videoSupport.supported) { message.warning(t('msg.videoUnsupported')); return; }
    if (framesRef.current.length === 0) { message.warning(t('drawer.empty')); return; }
    // 4D 帧是「时刻×机位」的交叉序列，直接混剪会在机位之间来回跳；按机位导出才有意义
    if (captureConfigRef.current?.recMode === '4dgs' || framesRef.current.some((f) => !!f.camId)) {
      message.warning(t('msg.video4dPerCam'));
      return;
    }
    setVideoing(true);
    try {
      const r = await buildVideoFromFrames(framesRef.current, {
        fps: options.fps ?? 30,
        modelUrl: currentModelLabel || 'model',
      });
      message.success(`${t('output.videoDone')}: ${r.ext.toUpperCase()} · ${r.durationSec}s`);
    } catch (e) {
      ocFail('package', 'downloadVideo', e);
      message.error(`${t('msg.videoFail')}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setVideoing(false);
    }
  }, [options.fps, currentModelLabel, t, videoing, videoSupport.supported]);

  /**
   * ★ 抽屉里「按机位导出」：每台相机一个独立素材包。
   * 用户的原话是「每个相机都是一个独立的素材 zip 或者视频」，所以除了采集完成时的批量导出，
   * 这里允许随时挑某一台单独拿 —— 例如只重导机位 3，或先拿一台试训。
   */
  const exportCamZip = useCallback(async (camId: string) => {
    const vp = viewportRef.current;
    // ★ 同 downloadZip：优先开拍时的冻结配置（机位阵列/动态来源/背景/格式），
    //   否则用户改过面板后单机位包的元数据会与已拍帧不符。
    const snap = captureConfigRef.current;
    const s = (snap?.recMode === '4dgs' && snap.rec ? snap.rec as unknown as RecSettings : recSettingsRef.current);
    const o = snap?.recMode === '4dgs' && snap.options ? snap.options : options;
    if (framesRef.current.length === 0) { message.warning(t('drawer.empty')); return; }
    setPackaging(true);
    try {
      const r = await buildRigCameraZip(framesRef.current, {
        modelUrl: currentModelLabel || 'model',
        fovDeg: o.fovDeg ?? FOV_DEG,
        fps: s.rig.timelineFps,
        aspect: s.aspect,
        format: s.format,
        background: o.background,
        transparent: o.transparent,
        radiusM: vp?.getBounds()
          ? orbitDistance(vp.getBounds()!, traj, options.fovDeg ?? FOV_DEG, aspectNum(s.aspect))
          : undefined,
        rig: s.rig,
        motion: s.motion,
        clips: motions,
        moments: 0, // 由 buildRigCameraZip 按该机位实际帧数覆盖
        times: [],
      }, camId);
      message.success(t('msg.camZipDone', { id: camId }) + ` · ${humanBytes(r.size)}`);
    } catch (e) {
      ocFail('package', 'exportCamZip', e);
      message.error(`${t('msg.packageFail')}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setPackaging(false);
    }
  }, [currentModelLabel, options, traj, motions, t]);

  const exportCamVideo = useCallback(async (camId: string) => {
    if (!videoSupport.supported) { message.warning(t('msg.videoUnsupported')); return; }
    const owns = framesRef.current
      .filter((f) => (f.camId ?? 'cam_00') === camId)
      .sort((a, b) => (a.moment ?? 0) - (b.moment ?? 0));
    if (owns.length === 0) { message.warning(t('drawer.empty')); return; }
    setVideoing(true);
    try {
      const snap = captureConfigRef.current;
      const frozen = snap?.recMode === '4dgs' && snap.rec ? snap.rec as unknown as RecSettings : null;
      const r = await buildVideoFromFrames(owns, {
        fps: (frozen ?? recSettingsRef.current).rig.timelineFps,
        modelUrl: `${currentModelLabel || 'model'}-${camId}`,
        noDownload: true,
      });
      triggerDownload(r.blob, datasetFilename(`${currentModelLabel || 'model'}-${camId}`, r.ext, '4d'));
      message.success(t('msg.camVideoDone', { id: camId }));
    } catch (e) {
      ocFail('package', 'exportCamVideo', e);
      message.error(`${t('msg.videoFail')}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setVideoing(false);
    }
  }, [videoSupport.supported, currentModelLabel, t]);

  /** 剩余时间：按最近 8 帧的滑动平均外推（冷启动首帧/暂停不会污染估算） */  const etaSec = useMemo(() => {
    if (!recording || progress.done < 2 || !progress.startedAt) return 0;
    const t = frameTimesRef.current;
    if (t.length < 3) return 0;
    const avgSec = (t[t.length - 1] - t[0]) / (t.length - 1) / 1000;
    if (!isFinite(avgSec) || avgSec <= 0) return 0;
    return Math.max(0, Math.round(avgSec * (progress.total - progress.done)));
  }, [recording, progress]);

  /** 当前配置下的内存估算（录制弹框与输出面板共用） */
  const memoryEstimate = useMemo(() => {
    const d = aspectDims(options.aspect, options.captureHeight);
    return humanBytes(estimateFrameBytes(d.w, d.h, Math.min(estFrames, MAX_FRAMES)));
  }, [options.aspect, options.captureHeight, estFrames]);

  /** 「第三人称执行层」：把轨迹机位投影到观察相机的屏幕坐标（80ms 节流 + 指纹去重） */
  useEffect(() => {
    if (!recording || recMode !== '3dgs') { setExecProj(null); return; }
    let raf = 0;
    let last = 0;
    let prevKey = '';
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (now - last < 80) return;
      last = now;
      const p = viewportRef.current?.projectTrajectory() ?? null;
      const key = p
        ? `${p.center?.x.toFixed(4)}|${p.center?.y.toFixed(4)}|${p.points[0]?.x.toFixed(4)}|${p.points[0]?.y.toFixed(4)}|${p.points.length}`
        : '';
      if (key !== prevKey) { prevKey = key; setExecProj(p); }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [recording, recMode]);
  const execCur = execProj && progress.done > 0 && execProj.points.length > 0
    ? execProj.points[Math.min(progress.done - 1, execProj.points.length - 1)]
    : null;

  const rootRef = useRef<HTMLDivElement>(null);
  const onFullscreen = useCallback(() => {
    // ★ 全屏必须包含顶部胶囊/左栏/底栏：只把中央舞台送全屏会把按钮裁在全屏元素之外。
    const el = rootRef.current;
    if (!el) return;
    if (document.fullscreenElement) document.exitFullscreen();
    else el.requestFullscreen?.();
  }, []);

  // ★ 录制中参数写入口统一守卫（代码层兜底 + UI 层 .is-recording 锁定样式双保险）。
  //   豁免（不改采集参数、只读或纯视口行为）：onFullscreen（全屏）、抽屉查看（只读浏览）。
  const setOptions = useCallback((o: Partial<CaptureOptions>) => {
    if (recording) return;
    // 用户手动改的输出参数（分辨率/格式/背景/灯光/透明）锁定，自动填不再覆盖
    lockOptionFields(Object.keys(o));
    setOptionsState((s) => ({ ...s, ...o }));
    // 输出面板与录制弹框共用同一组输出真源；只改 options 会让重开弹框显示旧值，
    // 保存后再开拍又把实际分辨率/格式改回旧值。
    const outputTouched = o.aspect !== undefined || o.captureHeight !== undefined
      || o.format !== undefined || o.fps !== undefined || o.transparent !== undefined;
    if (outputTouched) {
      const cur = recSettingsRef.current;
      const aspect = o.aspect ?? cur.aspect;
      const format = o.format ?? cur.format;
      recSettingsRef.current = {
        ...cur,
        aspect,
        height: o.captureHeight !== undefined || o.aspect !== undefined
          ? normalizeCaptureHeight(aspect, o.captureHeight ?? cur.height)
          : cur.height,
        format,
        fps: o.fps ?? cur.fps,
        transparent: (o.transparent ?? cur.transparent) && format === 'png',
      };
    }
  }, [recording, lockOptionFields]);
  const setTrajSafe = useCallback((c: TrajectoryConfig) => {
    if (recording) return;
    // ★ P2：任何手动改动的字段立即锁定，后续自动推荐不再覆盖（与 radiusScale===1 判据分离，D6）
    const changed: string[] = [];
    for (const k of Object.keys(c) as (keyof TrajectoryConfig)[]) {
      if (c[k] !== traj[k]) changed.push(String(k));
    }
    if (changed.length) lockFramingFields(changed);
    setTraj(c);
  }, [recording, traj, lockFramingFields]);
  const setModelKindSafe = useCallback((k: ModelKind) => {
    if (recording) return;
    setModelKind(k);
  }, [recording]);
  /** 手动 URL 输入框的写入（录制中锁定——加载模型会与抽帧争抢渲染） */
  const setModelUrlSafe = useCallback((u: string) => { if (!recording) setModelUrl(u); }, [recording]);
  const changeTab = useCallback((k: TabKey) => { if (!recording) setTab(k); }, [recording]);
  const changeGrid = useCallback((v: boolean) => { if (!recording) setGridOn(v); }, [recording]);
  const onFit = useCallback(() => { if (!recording) viewportRef.current?.fitCamera(); }, [recording]);
  const onResetTransform = useCallback(() => {
    if (!recording) viewportRef.current?.resetModelTransform();
  }, [recording]);

  /** 切换旋转/移动/缩放工具（再点一次收起）；录制开始前自动收起 */
  const applyTransformMode = useCallback((m: 'none' | 'rotate' | 'translate' | 'scale') => {
    if (recording) return;
    const next = transformMode === m ? 'none' : m;
    setTransformMode(next);
    viewportRef.current?.setTransformMode(next);
  }, [transformMode, recording]);

  const onBoundsChanged = useCallback(() => setBoundsVer((v) => v + 1), []);
  const onModelKindDetected = useCallback((k: ModelKind) => setModelKind(k), []);
  /** 视口解析出 glTF 动画片段 → 记下，决定 4D 能否走骨骼动画（0 段则只能程序化） */
  const onMotionsDetected = useCallback((clips: MotionClip[]) => {
    setMotions(clips);
    // ★ 载入带骨骼动画的 glTF 后立刻实时播放第一段 clip：
    //   用户能一眼确认「这个资产真的会动」，而不是等到 4D 抽帧才发现选错文件。
    //   3DGS 出帧前会被强制切回 static（见 startCapture），不会污染静态素材。
    if (clips.length > 0) viewportRef.current?.setMotion(preferredMotion(clips));
  }, []);

  // ★ 3D↔4D 模式切换兜底：只要回到 3D 且模型有 clip，就恢复骨骼播放；
  //   没有 clip 则回 static。避免从 4D 切回 3D 后停在末姿态、或残留程序化自转（“只转圈”）。
  useEffect(() => {
    if (!modelLoaded || recMode !== '3dgs' || autoSpin) return;
    const vp = viewportRef.current;
    if (!vp) return;
    if (motions.length > 0) vp.setMotion(preferredMotion(motions));
    else vp.setMotion({ ...recSettingsRef.current.motion, source: 'static' });
  }, [recMode, modelLoaded, motions, autoSpin]);
  const frameAspect = useMemo(() => aspectNum(options.aspect), [options.aspect]);

  /** 4D 阵列摘要（轨迹面板提示条用）：机位布局 + 台数 + 帧数；保存 4D 配置 / 切模式后刷新 */
  const rigBrief = useMemo(() => {
    const rig = recSettingsRef.current.rig;
    const plan = rigMomentPlan(rig, RIG_FRAME_BUDGET_4D);
    return { layout: rig.layout, cams: plan.cams, frames: plan.frames };
  }, [recMode, rigVer]);
  /** 是否存在任何手动锁（3D/4D/输出）——> 面板显示「恢复智能自动填充」入口 */
  const framingHasLocks = lockedFraming.length + lockedRig.length + lockedOptions.length > 0;

  /**
   * ★「平面 / 球面」与 4D 阵列的双向映射：4D 模式下轨迹面板切采集方式，
   * 直接改 4D 阵列形状（平面 → 环形单圈；球面 → 半球多层）并立即重建画布可视化。
   * 不做映射的话，用户切了面板画布不动，又会问"切换后怎么没变化"。
   * 3DGS 模式此回调不传，方式切换走原本的轨迹语义。
   */
  const setRigLayoutStyle = useCallback((style: 'plane' | 'sphere') => {
    if (recording) return; // ★ 录制中统一守卫（§33 补齐：此前只靠 CSS 锁兜底）
    lockRigFields(['layout', 'cameraCount', 'elevationDeg', 'elevationMaxDeg', 'tierCount']);
    const cur = recSettingsRef.current;
    if (style === 'sphere') {
      // ★ 全包裹 = 明确的多层预设（24 台 / 4 层 / 顶层 60°），而不是只切 dome 后沿用 12 台自动 2 层。
      //   12 台每层仅 6 台，做不出「好几层」；4D 实体机位需要足够台数支撑层覆盖。
      const rig = applyFullDomePreset(cur.rig);
      recSettingsRef.current = { ...cur, rig };
      setRigVer((v) => v + 1);
      setTimeout(persistSession, 0);
      message.info(t('msg.rigFullPreset', {
        cams: rig.cameraCount, tiers: FULL_DOME_PRESET.tierCount,
        top: FULL_DOME_PRESET.elevationMaxDeg, sec: rig.durationSec,
      }));
      return;
    }
    if (cur.rig.layout === 'ring') return;
    const rig: typeof cur.rig = {
      ...cur.rig,
      layout: 'ring',
      cameras: buildRigCameras('ring', cur.rig.cameraCount, cur.rig.elevationDeg, cur.rig.bandGapDeg, cur.rig.tierCount, cur.rig.elevationMaxDeg),
    };
    recSettingsRef.current = { ...cur, rig };
    setRigVer((v) => v + 1);
    setTimeout(persistSession, 0); // 阵列形状也是会话参数，刷新后必须保留
    message.info(t('msg.rigShape', { shape: t('rig.layoutRing') }));
  }, [t, persistSession, recording, lockRigFields]);

  /**
   * ★ §52/§54：4D 几何参数右侧实时调控——改布局/机位数/俯仰/层数/顶层后立即重建阵列。
   *   与 setRigLayoutStyle 同源（recSettingsRef.rig + setRigVer），但支持部分字段 patch。
   *   ★ §54：只有「影响机位布局」的字段才重建 cameras——radiusOverride 只改距离，
   *   重建会把用户在弹框机位清单里手调的方位/俯仰/distanceScale 全部冲掉。radiusOverride 保留 cameras，
   *   仅 setRigVer 让圈线按新半径重画（showRigMarkers 读 radiusOverride 算位置）。
   */
  const updateRigGeometry = useCallback((patch: Partial<typeof recSettingsRef.current.rig>) => {
    if (recording) return; // 录制中统一守卫
    lockRigFields(Object.keys(patch));
    const cur = recSettingsRef.current;
    const rig = { ...cur.rig, ...patch };
    const LAYOUT_KEYS = ['layout', 'cameraCount', 'elevationDeg', 'bandGapDeg', 'tierCount', 'elevationMaxDeg'] as const;
    const layoutChanged = LAYOUT_KEYS.some((k) => k in patch);
    if (layoutChanged) {
      // 仅布局类字段变化才重建 cameras（buildRigCameras 按 tierCount/elevMax 推导）
      rig.cameras = buildRigCameras(rig.layout, rig.cameraCount, rig.elevationDeg, rig.bandGapDeg, rig.tierCount, rig.elevationMaxDeg);
    }
    // radiusOverride 等纯距离字段：保留 rig.cameras（含用户逐机位微调），只更新值
    recSettingsRef.current = { ...cur, rig };
    setRigVer((v) => v + 1);
    setTimeout(persistSession, 0);
  }, [recording, persistSession, lockRigFields]);

  /** 传给右侧轨迹面板的 4D 可编辑几何参数（真源 = recSettingsRef.rig） */
  const rigParams = useMemo(() => {
    const rig = recSettingsRef.current.rig;
    return {
      layout: rig.layout,
      cameraCount: rig.cameraCount,
      elevationDeg: rig.elevationDeg,
      tierCount: rig.tierCount ?? 0,
      elevationMaxDeg: rig.elevationMaxDeg ?? 45,
      radiusOverride: rig.radiusOverride ?? 0,
    };
  }, [recMode, rigVer]);

  /**
   * ★ 环绕方式三态（§35）：面板三按钮与底栏三图标读写同一真源。
   *   3DGS：traj 配置归入 plane/layered/full（wayOfTraj）；4DGS：阵列形状映射 plane/full。
   *   切换 = applyWay（切模式 + 套用推荐参数）；录制中统一守卫禁写。
   */
  const capMode = recMode === '4dgs'
    ? wayFromLayout(rigBrief.layout)
    : wayOfTraj(traj);
  const onWayChange = useCallback((w: TrajWayKey) => {
    if (recording) return;
    if (recMode === '4dgs') {
      setRigLayoutStyle(w === 'plane' ? 'plane' : 'sphere');
      return;
    }
    setTrajSafe(applyWay(traj, w));
  }, [recording, recMode, traj, setTrajSafe, setRigLayoutStyle]);

  /**
   * 诊断钩子：URL 带 ?ocdebug=1 或 localStorage.ocdebug=1 时，把视口句柄挂到 window，
   * 供自动化回归读取「画布上到底摆了几台机位、正在拍第几台」等真实状态。
   * 用 localStorage 是因为登录跳转可能丢掉 URL 参数；每次 effect 都检查（modelLoaded/rigVer 变化会重跑）。
   * 正常访问不触发，不污染生产环境。
   */
  useEffect(() => {
    const dbg = new URLSearchParams(window.location.search).has('ocdebug')
      || window.localStorage.getItem('ocdebug') === '1';
    if (!dbg) return;
    (window as unknown as { __ocViewport?: CaptureViewportHandle }).__ocViewport = viewportRef.current ?? undefined;
    // 自动参数诊断（仅 ocdebug）：供探针读取「哪些字段被锁 / 自动填过什么」
    (window as unknown as { __ocFraming?: () => unknown }).__ocFraming = () => ({
      locked: [...lockedFieldsRef.current],
      applied: [...autoFilledKeysRef.current],
      autoFillModel: autoFillModelRef.current,
    });
  }, [modelLoaded, rigVer, recMode]);

  return (
    <ConfigProvider getPopupContainer={ocPopupContainer}>
    <div className={'oc-root' + (recording ? ' is-recording' : '')} ref={rootRef}>
      <div style={{ position: 'absolute', top: 72, left: 72, zIndex: 20 }}><FeatureClosureBadge featureKey="orbit-capture" /></div>
      {/* 顶部画幅胶囊 */}
      <TopCapsule
        aspect={options.aspect}
        onAspect={changeAspect}
        gridOn={gridOn}
        onGrid={changeGrid}
        onFit={onFit}
        onFullscreen={onFullscreen}
        spinOn={autoSpin}
        onSpinToggle={toggleAutoSpin}
        irOn={irOn}
        onIrToggle={toggleIr}
        t={t}
      />

      {/* 左栏图标条 */}
      <LeftRail active={tab} onChange={changeTab} t={t} locked={recording} extra={<HardwareAuditButton compact />} />

      {/* 中央舞台（含世界网格视口 + 画幅比例）；★ 支持模型文件直接拖进来导入 */}
      <div
        className="oc-stage"
        ref={stageRef}
        onDragOver={(e) => {
          if (![...e.dataTransfer.types].includes('Files')) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          setDropOver(true);
        }}
        onDragLeave={(e) => {
          // 子元素间穿梭会连环触发 leave：relatedTarget 还在舞台内就不隐藏
          if (stageRef.current && e.relatedTarget instanceof Node && stageRef.current.contains(e.relatedTarget)) return;
          setDropOver(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDropOver(false);
          const f = e.dataTransfer.files?.[0];
          if (f) importDroppedFile(f);
        }}
      >
        <div className="oc-viewport-wrap">
          <CaptureViewport
            ref={viewportRef}
            options={options}
            onModelLoaded={onModelLoaded}
            onModelKindDetected={onModelKindDetected}
            onMotionsDetected={onMotionsDetected}
            onError={onError}
            onTransformLost={() => setTransformMode('none')}
            trainingLighting={trainingLighting}
            onBoundsChanged={onBoundsChanged}
            loadingText={t('model.loading')}
            frameAspect={frameAspect}
            t={t}
          />
          {/* ★ 第三人称执行层：录制中观察相机可拖拽，投影按 80ms 跟随刷新；
              4D 记录的是「时刻 × 机位」矩阵，环行进度点对它没有意义，故只在 3DGS 显示。 */}
          {recording && recMode === '3dgs' && execProj && (
            <div className="oc-exec-layer">
              {execProj.center && execCur && execCur.visible && (
                <svg className="oc-exec-links" viewBox="0 0 100 100" preserveAspectRatio="none">
                  <line
                    x1={execCur.x * 100} y1={execCur.y * 100}
                    x2={execProj.center.x * 100} y2={execProj.center.y * 100}
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>
              )}
              {execProj.points.map((p, i) => p.visible && (
                <span
                  key={i}
                  className={'oc-exec-dot' + (i < progress.done ? ' is-done' : '')}
                  style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%` }}
                />
              ))}
              {execProj.center && (
                <span className="oc-exec-center" style={{ left: `${execProj.center.x * 100}%`, top: `${execProj.center.y * 100}%` }} />
              )}
              {execCur && execCur.visible && (
                <span className="oc-exec-cam" style={{ left: `${execCur.x * 100}%`, top: `${execCur.y * 100}%` }}>
                  <i className="oc-exec-cam-pulse" />
                  <i className="oc-exec-cam-body" />
                </span>
              )}
            </div>
          )}
        </div>
        {/* ★ 拖拽悬停浮层：只在拖文件进舞台期间显示（pointer-events:none，松手/移出即消失） */}
        {dropOver && (
          <div className="oc-drop-overlay">
            <div className="oc-drop-card">
              <div className="oc-drop-title">{t('model.dropTitle')}</div>
              <div className="oc-drop-hint">{t('model.dropHint')}</div>
            </div>
          </div>
        )}
      </div>

      {/* 右面板（对应左侧按钮） */}
      <RightPanel
        tab={tab}
        locked={recording}
        collapsed={panelCollapsed}
        onToggleCollapse={() => setPanelCollapsed((v) => !v)}
        t={t}
        modelKind={modelKind}
        setModelKind={setModelKindSafe}
        modelUrl={modelUrl}
        setModelUrl={setModelUrlSafe}
        modelLoading={modelLoading}
        modelLoaded={modelLoaded}
        currentModelLabel={currentModelLabel}
        motions={motions}
        onLoadUrl={loadByUrl}
        onUpload={loadByFile}
        onPickModel={loadFromLibrary}
        onOpenModelHub={() => setHubOpen(true)}
        transformMode={transformMode}
        onTransformMode={applyTransformMode}
        onResetTransform={onResetTransform}
        traj={traj}
        setTraj={setTrajSafe}
        autoFixParams={autoFixParams}
        setAutoFixParams={(v) => { setAutoFixParams(v); try { localStorage.setItem(userScopedKey('oc.autoFixParams'), v ? '1' : '0'); } catch { /* noop */ } }}
        trainingLighting={trainingLighting}
        setTrainingLighting={(v) => { lockOptionFields(['trainingLighting']); setTrainingLighting(v); try { localStorage.setItem(userScopedKey('oc.trainingLighting'), v ? '1' : '0'); } catch { /* noop */ } }}
        recMode={recMode}
        framing={framing}
        framingAutoApplied={framingAutoApplied}
        framingLockedFields={lockedFraming}
        framingUnavailable={framingUnavailable}
        rigFramingLockedFields={lockedRig}
        rigFramingAutoApplied={rigAutoApplied}
        framingHasLocks={framingHasLocks}
        onResetFraming={resetAutoFill}
        onAdoptFraming={adoptFraming}
        onKeepFraming={keepFraming}
        onAdoptRigFraming={adoptRigFraming}
        shapeOverride={shapeOverride}
        onShapeOverride={changeShapeOverride}
        coverage={coverage}
        rigBrief={rigBrief}
        rigParams={rigParams}
        onRigGeomChange={updateRigGeometry}
        onFullPreset={() => setRigLayoutStyle('sphere')}
        onOpenSettings={openSettings}
        onStyleChange={setRigLayoutStyle}
        options={options}
        setOptions={setOptions}
        onDownloadZip={downloadZip}
        packaging={packaging}
        framesCount={frames.length}
        memoryEstimate={memoryEstimate}
        videoSupport={videoSupport}
        videoing={videoing}
        onDownloadVideo={downloadVideo}
        viz={viz}
        onChangeViz={changeViz}
      />

      {/* ★ §40 模型中心弹窗：上传/模型库/批量导入/工作区档案，四页签统一入口 */}
      <ModelHubModal
        open={hubOpen}
        onClose={() => { hubGuideDismissedRef.current = true; setHubOpen(false); }}
        t={t}
        activeName={currentModelLabel}
        locked={recording}
        onUploadFile={loadByFile}
        onPickModel={loadFromLibrary}
        onImportUrls={importUrls}
        onApplyProfile={applyProfile}
      />

      {/* 底栏录制条：最左第一个 = 开始录制（唯一开拍入口） */}
      <BottomBar
        capMode={capMode}
        onWayChange={onWayChange}
        showLayered={recMode !== '4dgs'}
        previewing={previewing}
        onPreviewToggle={togglePreview}
        recording={recording}
        onRecordToggle={toggleRecord}
        onOpenSettings={openSettings}
        paused={paused}
        onPauseToggle={togglePause}
        done={progress.done}
        total={progress.total}
        etaSec={etaSec}
        el={progress.el}
        az={progress.az}
        momentText={progress.moments > 0 ? t('bar.moment', { m: progress.moment, n: progress.moments }) : ''}
        statusText={recording && progress.preflight ? t('bar.preflight') : undefined}
        onOpenFrames={() => setDrawerOpen(true)}
        t={t}
      />

      {/* 抽帧列表抽屉 */}
      <FramesDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        frames={frames}
        packaging={packaging}
        videoing={videoing}
        locked={recording}
        videoSupport={videoSupport}
        onDownloadZip={downloadZip}
        onDownloadVideo={downloadVideo}
        onExportCamZip={exportCamZip}
        onExportCamVideo={exportCamVideo}
        activeModelKey={sessionModelRef.current?.key}
        profileToken={profileToken}
        onApplyProfile={applyProfile}
        onToggleStar={(id, v) => {
          const target = loadProfiles().find((p) => p.id === id);
          setProfileStarred(id, v);
          setProfileToken((x) => x + 1); // 触发档案库重载（置顶排序立即生效）
          if (target) void starRemoteProfile({ ...target, starred: v }, v);
        }}
        onFixFramingAndRecapture={fixFramingAndRecapture}
        t={t}
      />

      {/* 录制设置弹框：只保存参数，不触发抽帧 */}
      <RecordModal
        open={recModalOpen}
        estFrames={estFrames}
        options={options}
        initial={recSettingsRef.current}
        videoSupport={videoSupport}
        motions={motions}
        bounds={viewportRef.current?.getBounds() ?? null}
        onClose={() => setRecModalOpen(false)}
        onSave={onRecSave}
        t={t}
      />
    </div>
    </ConfigProvider>
  );
}

export default OrbitCapturePage;
