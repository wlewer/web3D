/**
 * 模型中心弹窗（Model Hub · HONGYANG 独立模块）
 *
 * 参考 dx.gl studio 的「模型中心」交互（docs/01-需求文档/Background/），四页签统一入口：
 *   UPLOAD     —— 大拖拽区 + 浏览文件（真实支持的格式，不虚假标注）
 *   LIBRARY    —— 官方模型库海报网格 + Add（加载）
 *   IMPORT     —— 多行 URL 批量导入（一行一个）
 *   WORKSPACES —— 本地档案库（已采集过的模型）+ 一键套用
 *
 * ★ 纪律：
 *   - 只复用页面已有的加载回调（onUploadFile/onPickModel/onImportUrls/onApplyProfile），本组件零加载逻辑。
 *   - 格式标注严格按视口真实能力（GLB/GLTF/OBJ/PLY/SPZ/SPLAT），不照搬 dx.gl 的 FBX/STL/USDZ（我们无服务端转换）。
 *   - 录制中 locked：所有加载入口禁用（与页面守卫呼应），只保留浏览。
 *   - 黄蓝语义：蓝=当前/主操作，黄=采集语义；本弹窗是模型选择，主色蓝。
 */
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { Modal, Input, InputNumber, Button, Spin, Empty, Tooltip, Select, Checkbox, message, Segmented } from 'antd';
import {
  CloudUploadOutlined, LinkOutlined, AppstoreOutlined, FolderOpenOutlined,
  PlusOutlined, SearchOutlined, UploadOutlined, CheckCircleFilled, InboxOutlined, ThunderboltOutlined, TeamOutlined,
} from '@ant-design/icons';
import { axiosInstance } from '@/admin/core/providers';
import { buildApiUrl } from '@/utils/apiConfig';
import { generationDownloadUrl, submitGenerationImage, waitGeneration } from '@/utils/generationClient';
import { StageMultiViewport, type StageMultiHandle, type StageRuntimeInfo } from './StageMultiViewport';
import { type StageActorSlot } from './core/stagePlan';
import { defaultRig } from './core/rig';
import { boxSurfacePoints, buildTrainingRig, recommendTrainingPlan, viewsPerPoint, TRAIN_PRESETS, type TrainPresetKey } from './core/trainingCapture';
import { buildStagePoses, loadStageScene, stageCoverageFor } from './StageCaptureAdapter';
import { stageGroupBounds } from './core/stageGroup';
import { applyStageMotion, loadStageMotion, saveStageActorMotion } from './core/stageMotionStore';
import { scaleFixRatio } from './core/actorPreflight';
import { patchSceneActorMotion } from './core/stageSceneWrite';
import { coverageAdvice } from './core/stageCoverage';
import { buildQualityReport, reportSummary, QUALITY_4D } from './core/quality';
import { assessTrainingGrade } from './core/trainingGrade';
import { buildRigZipBlob } from './core/zip';
import { rigTierOverlap } from './core/rig';
import { triggerDownload } from './core/download';
import { loadProfiles, getAssets, setProfileTrain, type OcProfile } from './core/profiles';
import { pushRemoteProfile } from './core/remoteProfiles';
import { ocPopupContainer } from './core/portal';
import { ocSoft } from './core/diagnostics';

/** 视口真实可渲染格式（与 OrbitCapturePage 的 OC_MODEL_FILE_RE 一致） */
const ACCEPT = '.glb,.gltf,.obj,.ply,.spz,.splat';
const FILE_RE = /\.(glb|gltf|obj|ply|spz|splat)$/i;
const FORMAT_LABEL = 'GLB · GLTF · OBJ · PLY · SPZ · SPLAT';
const LOADABLE = new Set(['glb', 'gltf', 'obj', 'ply', 'splat', 'spz']);

interface LibItem {
  id: string;
  name: string;
  modelUrl: string;
  format: string;
  fileSize: number;
  thumbnailUrl?: string;
  /** 训练模型卡片的参数摘要（步数/高斯/大小） */
  metaLine?: string;
}

/** P1b 预览用示例演员（独立于用户场景；只支持网格） */
const PRESET_CLIPS = ['Dance', 'Walking', 'Wave', 'Idle', 'Jump'];

const MULTI_DEMO_ACTORS: StageActorSlot[] = [
  {
    instanceId: 'demo-xbot', name: 'RobotExpressive',
    url: 'https://threejs.org/examples/models/gltf/RobotExpressive/RobotExpressive.glb',
    format: 'glb', streaming: false, position: [-1.3, 0, 0], rotation: [0, 0, 0],
    scale: 1, heightM: 1.8, groundY: 0, source: 'url_import',
  },
  {
    instanceId: 'demo-hunyuan', name: '展品',
    url: buildApiUrl('/static-models/hunyuan-01.glb'),
    format: 'glb', streaming: false, position: [1.3, 0, 0], rotation: [0, 0, 0],
    scale: 1, heightM: 0.66, groundY: 0, source: 'model_library',
  },
];

export interface ModelHubProps {
  open: boolean;
  onClose: () => void;
  t: (k: string, vars?: Record<string, string | number>) => string;
  /** 当前已加载模型名（LIBRARY/WORKSPACES 里高亮） */
  activeName?: string;
  /** 录制中锁定所有加载入口 */
  locked?: boolean;
  /** 本地文件上传 → 页面 loadByFile；返回是否成功（成功→自动关弹窗）*/
  onUploadFile: (f: File) => Promise<boolean>;
  /** 官方库模型点选 → 页面 loadFromLibrary；返回是否成功 */
  onPickModel: (m: { modelUrl: string; name: string }) => Promise<boolean>;
  /** 批量 URL → 页面 importUrls；返回是否成功 */
  onImportUrls: (urls: string[]) => Promise<boolean>;
  /** 档案库一键套用 → 页面 applyProfile；返回是否成功 */
  onApplyProfile: (p: OcProfile) => Promise<boolean>;
}

type HubTab = 'upload' | 'library' | 'import' | 'ai' | 'multi' | 'workspaces';

export function ModelHubModal(props: ModelHubProps) {
  const { open, onClose, t, activeName, locked, onUploadFile, onPickModel, onImportUrls, onApplyProfile } = props;
  const [tab, setTab] = useState<HubTab>('upload');
  const [dragOver, setDragOver] = useState(false);
  const [urls, setUrls] = useState('');
  /** §43 加载中态：点击后立即显示遮罩（防"提交后卡住"感），成功后自动关弹窗 */
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState('');
  const [aiFile, setAiFile] = useState<File | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiHint, setAiHint] = useState('');
  /** 关闭弹窗即作废本轮 AI 生成：避免后台轮询结束后仍把模型载入视口 */
  const aiRunRef = useRef(0);
  const multiRef = useRef<StageMultiHandle>(null);
  const [multiImg, setMultiImg] = useState('');
  const [multiErr, setMultiErr] = useState('');
  const [multiCams, setMultiCams] = useState<{ camId: string; dataURL: string }[]>([]);
  const [multiBusy, setMultiBusy] = useState(false);
  const [multiSeqBusy, setMultiSeqBusy] = useState(false);
  const [multiActors, setMultiActors] = useState<StageActorSlot[]>(MULTI_DEMO_ACTORS);
  const [scaleMul, setScaleMul] = useState<Record<string, number>>({});
  const [multiBounds, setMultiBounds] = useState<{ center: [number, number, number]; radius: number } | null>(null);
  const [multiEnv, setMultiEnv] = useState<{ floor?: string; lightingPreset?: string } | undefined>(undefined);
  const [multiAnimFraming, setMultiAnimFraming] = useState(false);
  const [writingScene, setWritingScene] = useState(false);
  const [importTrainBusy, setImportTrainBusy] = useState(false);
  const [trainIters, setTrainIters] = useState(800);
  const [trainPreset, setTrainPreset] = useState<TrainPresetKey>('cpu48');
  const [gpuCaps, setGpuCaps] = useState<{ available: boolean; vramMb: number; commercial96: boolean } | null>(null);
  const [autoTrain, setAutoTrain] = useState(true);
  const [trainTarget, setTrainTarget] = useState<string>('all');
  const [loadedIds, setLoadedIds] = useState<string[] | null>(null);
  const [sceneId, setSceneId] = useState('');
  const [loadedSceneId, setLoadedSceneId] = useState('');
  const [sceneBusy, setSceneBusy] = useState(false);
  const [sceneNote, setSceneNote] = useState('');
  const [multiQcBusy, setMultiQcBusy] = useState(false);
  const [multiRuntimes, setMultiRuntimes] = useState<StageRuntimeInfo[]>([]);
  const motionScope = (() => {
    try {
      const u = JSON.parse(localStorage.getItem('user_info') || 'null') as { id?: string } | null;
      return u?.id || 'anon';
    } catch { return 'anon'; }
  })();
  const [multiWarnings, setMultiWarnings] = useState<{ instanceId: string; name: string; message: string; actualHeightM?: number; declaredHeightM?: number }[]>([]);
  const [rigRunBusy, setRigRunBusy] = useState(false);
  const [rigRun, setRigRun] = useState<{ frames: number; seconds: number; changed: number; pass: number; cover: string; grade: string; blockers: string[]; zipBytes: number } | null>(null);
  const [multiQc, setMultiQc] = useState<{ url: string; w: number; h: number; cover: number; blur: number; edge: number; ok: boolean; reasons: string[] } | null>(null);
  const [multiSeq, setMultiSeq] = useState<{ frames: number; moments: number; changedCams: number; mixers: number; elapsedMs: number; heapMB: number | null; samples: { camId: string; moment: number; dataURL: string }[] } | null>(null);
  /** ★ §45：互斥锁用 ref 而非 state——state 更新异步，同一批次连点会读到 stale false 导致重复提交 */
  const busyRef = useRef(false);

  // ★ §43：每次打开回到上传页（避免停留在上次页签）；录制中也强制 upload 页只浏览
  useEffect(() => { if (open) setTab('upload'); }, [open]);
  // 高清 96/2K 需要 ≥12GB GPU；能力由后端统一检测，避免一键导入在 CPU 上跑 96 机位
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    fetch(buildApiUrl('/api/v1/generation/opensplat/gpu'))
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d) return;
        setGpuCaps({
          available: !!d.gpu_available,
          vramMb: Number(d.gpu_vram_mb) || 0,
          commercial96: !!d.commercial_96_supported,
        });
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [open]);
  // 弹窗关闭时复位 busy（destroyOnClose 下组件会重建，此处兜底）
  useEffect(() => {
    if (!open) {
      busyRef.current = false;
      setBusy(false);
      aiRunRef.current += 1;
      setAiBusy(false);
      setAiHint('');
    }
  }, [open]);

  /** 统一的加载包装：显示 loading → await 结果 → 成功则关弹窗，失败保持打开 */
  const runLoad = useCallback(async (label: string, task: () => Promise<boolean>) => {
    if (locked) { message.warning(t('hub.locked')); return; }
    if (busyRef.current) return; // ★ §45：ref 同步锁，即时生效，杜绝 stale 闭包重复提交
    busyRef.current = true;
    setBusyLabel(label);
    setBusy(true);
    try {
      const ok = await task();
      if (ok) onClose(); // 成功 → 自动退出弹窗回到视口
    } catch (e) {
      ocSoft('picker', 'hub.runLoad', e);
      message.error(t('hub.loadFailGeneral'));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [locked, onClose, t]);

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (locked) { message.warning(t('hub.locked')); return; }
    const files = [...(e.dataTransfer?.files ?? [])];
    if (!files.length) return;
    const ok = files.filter((f) => FILE_RE.test(f.name));
    if (!ok.length) { message.warning(t('hub.badFormat')); return; }
    if (ok.length < files.length) message.warning(t('hub.someSkipped', { n: files.length - ok.length }));
    // 多文件串行加载（视口一次一个），全部完成后关弹窗
    void runLoad(t('hub.loadingModel'), async () => {
      let allOk = true;
      for (const f of ok) { const r = await onUploadFile(f); if (!r) allOk = false; }
      return allOk;
    });
  };

  const onBrowse = (e: ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])];
    e.target.value = '';
    if (locked) { message.warning(t('hub.locked')); return; }
    if (!files.length) return;
    // ★ §45：accept 只是对话框过滤器非强制校验（用户可切「所有文件」）→ 与 onDrop 同款 FILE_RE 校验
    const ok = files.filter((f) => FILE_RE.test(f.name));
    if (!ok.length) { message.warning(t('hub.badFormat')); return; }
    if (ok.length < files.length) message.warning(t('hub.someSkipped', { n: files.length - ok.length }));
    void runLoad(t('hub.loadingModel'), async () => {
      let allOk = true;
      for (const f of ok) { const r = await onUploadFile(f); if (!r) allOk = false; }
      return allOk;
    });
  };

  const doImport = () => {
    if (locked) { message.warning(t('hub.locked')); return; }
    const list = urls.split(/[\r\n]+/).map((s) => s.trim()).filter(Boolean)
      .filter((u) => /^https?:\/\//i.test(u));
    if (!list.length) { message.warning(t('hub.importEmpty')); return; }
    const snapshot = list;
    void runLoad(t('hub.importing', { n: list.length }), () => onImportUrls(snapshot));
    setUrls('');
  };

  /** AI 图片 → 3D：复用 generation 接口，完成后按 URL 载入视口（不经过编辑器） */
  const doAiGenerate = async () => {
    if (locked || aiBusy) { if (locked) message.warning(t('hub.locked')); return; }
    if (!aiFile) { message.warning(t('hub.aiPick')); return; }
    const run = ++aiRunRef.current;
    setAiBusy(true);
    setAiHint(t('hub.aiUploading'));
    try {
      const taskId = await submitGenerationImage(aiFile);
      if (run !== aiRunRef.current) return;
      setAiHint(`${t('hub.aiGenerating')} ${taskId}`);
      await waitGeneration(taskId, {
        intervalMs: 1500,
        timeoutMs: 5 * 60 * 1000,
        shouldAbort: () => run !== aiRunRef.current,
      });
      if (run !== aiRunRef.current) return;
      const name = `AI ${String(taskId).slice(-6)}`;
      const modelUrl = generationDownloadUrl(taskId);
      setAiHint(t('hub.aiDone'));
      await runLoad(t('hub.loadingModel'), () => onPickModel({ modelUrl, name }));
      setAiFile(null);
    } catch (e) {
      if (run === aiRunRef.current) setAiHint(`${t('hub.aiFail')}: ${(e as Error).message}`);
    } finally {
      if (run === aiRunRef.current) setAiBusy(false);
    }
  };

  const coverageActors = loadedIds ? multiActors.filter((a) => loadedIds.includes(a.instanceId)) : multiActors;
  const someActorFailed = !!loadedIds && loadedIds.length < multiActors.length;
  const actorsReady = !!loadedIds && multiActors.length > 0 && loadedIds.length === multiActors.length;
  const demoPoses = () => buildStagePoses(coverageActors, multiBounds);
  const demoCov = (() => {
    const poses = demoPoses();
    return poses.length ? stageCoverageFor(coverageActors, poses) : null;
  })();
  const occByCam = (demoCov?.perCamera ?? []).filter((c) => c.occluded.length).map((c) => ({ camId: c.camId, actors: c.occluded }));
  const minCams = demoCov && coverageActors.length
    ? Math.min(...coverageActors.map((a) => demoCov.actorCoverCounts[a.instanceId] ?? 0))
    : 0;
  const covAdvice = demoCov ? coverageAdvice(demoCov) : [];
  const trainTargets = trainTarget === 'all'
    ? coverageActors
    : coverageActors.filter((a) => a.instanceId === trainTarget);
  const trainBounds = stageGroupBounds(trainTargets) ?? multiBounds;
  const autoPlan = recommendTrainingPlan({ radiusM: trainBounds?.radius ?? 1, device: gpuCaps?.commercial96 ? 'gpu' : 'cpu' });
  const trainPlan = autoTrain
    ? autoPlan
    : { ...autoPlan, preset: trainPreset, iters: trainIters, cams: TRAIN_PRESETS[trainPreset].cams, tiers: TRAIN_PRESETS[trainPreset].tiers };
  const trainVisibility = trainBounds
    ? viewsPerPoint(
      buildStagePoses(trainTargets, trainBounds, buildTrainingRig(trainPlan.preset), 1.0)
        .map((p) => ({ position: p.position, target: p.target })),
      boxSurfacePoints(trainBounds.center, trainBounds.radius),
    )
    : null;
  const uncoveredAdvice = covAdvice.find((a) => a.code === 'uncovered');
  const minCamsWarn = covAdvice.some((a) => a.code === 'min-cams');

  const writeMotionToScene = async () => {
    if (!loadedSceneId || !multiRuntimes.length || writingScene) return;
    setWritingScene(true);
    setMultiErr('');
    try {
      const token = localStorage.getItem('access_token') || '';
      if (!token) throw new Error(t('hub.multiSceneNoToken'));
      const url = buildApiUrl(`/api/v1/scenes/${encodeURIComponent(loadedSceneId)}`);
      const got = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (!got.ok) throw new Error(`HTTP ${got.status}`);
      const payload = await got.json().catch(() => null) as Record<string, any> | null;
      const doc = (payload?.data ?? payload) as Record<string, any> | null;
      if (!doc || !Array.isArray(doc.instances)) throw new Error(t('hub.multiSceneBadDoc'));
      const instances = patchSceneActorMotion(doc.instances, multiRuntimes.map((rt) => {
        const a = multiActors.find((x) => x.instanceId === rt.instanceId);
        const mul = scaleMul[rt.instanceId] ?? 1;
        return {
          instanceId: rt.instanceId, clip: rt.clipName, startSec: rt.startSec, speed: rt.speed,
          ...(mul !== 1 && a ? { scale: a.scale } : {}),
        };
      }));
      const put = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ version: payload?.version ?? doc.version, instances }),
      });
      if (!put.ok) {
        const detail = (await put.text()).slice(0, 160);
        throw new Error(`HTTP ${put.status}${detail ? ` ${detail}` : ''}`);
      }
      // 缩放已写进场景 → 清掉本机倍数，避免下次载入二次叠加
      for (const rt of multiRuntimes) {
        if ((scaleMul[rt.instanceId] ?? 1) !== 1) {
          saveStageActorMotion(window.localStorage, loadedSceneId, rt.instanceId, { scale: 1 }, motionScope);
        }
      }
      setScaleMul({});
      setSceneNote(t('hub.multiSceneWritten'));
    } catch (e) {
      setMultiErr((e as Error)?.message || String(e));
    } finally {
      setWritingScene(false);
    }
  };

  const importToTraining = async (nativeCpu = false) => {
    if (importTrainBusy || !actorsReady) return;
    setImportTrainBusy(true);
    setMultiErr('');
    try {
      const isHd96 = trainPlan.preset === 'hd96';
      if (isHd96 && !gpuCaps?.commercial96) {
        throw new Error('高清 96 机位需要 ≥12GB 显存的 GPU；当前设备不满足，请选择「CPU 标准 48」');
      }
      const trainDevice = isHd96 ? 'gpu' : 'cpu';
      const trainThreads = isHd96 ? 8 : 4;
      const trainMaxImageSize = isHd96 ? 2560 : trainPlan.maxImageSize;
      // 已知位姿直训不依赖 COLMAP 特征点，取景必须保证主体完整入镜；
      // 该参数是距离系数（×安全距离），传 0.35 会把相机拉到 35%，只剩躯干特写。
      // 多演员同框会把包围盒拉大（各演员分散），因此默认只取「训练对象」的包围盒。
      const rig = buildTrainingRig(trainPlan.preset);
      const targets = trainTargets;
      const actorIds = targets.map((a) => a.instanceId);
      const poses = buildStagePoses(targets, trainBounds, rig, 1.0);
      if (!poses.length) throw new Error('没有可用机位');
      const capW = isHd96 ? 2560 : 1920;
      const capH = isHd96 ? 1440 : 1080;
      const frames = await multiRef.current?.captureCameras(poses, capW, capH, actorIds);
      if (!frames?.length) throw new Error('没有导出帧');
      const rigData = multiRef.current?.exportRigData(poses.map((p) => ({ camId: p.camId, position: p.position, target: p.target })), { maxPoints: trainPlan.maxPoints, width: capW, height: capH, actorIds });
      const profiles = loadProfiles();
      const matchedProfile = targets
        .map((a) => profiles.find((p) => (p.name || '').toLowerCase().includes((a.name || '').toLowerCase())))
        .find(Boolean);
      const captureFamily = matchedProfile?.modelKey
        || (targets.length === 1 ? targets[0].name : '')
        || loadedSceneId
        || '';
      const fd = new FormData();
      fd.append('profile_id', matchedProfile?.remoteId || '');
      fd.append('model_key', captureFamily);
      fd.append('family_key', captureFamily);
      frames.forEach((f) => {
        const bin = atob(f.dataURL.split(',')[1]);
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i);
        fd.append('files', new File([arr], `${f.camId}.png`, { type: 'image/png' }));
      });
      if (rigData?.images?.length) fd.append('poses', JSON.stringify(rigData));
      fd.append('meta', JSON.stringify({
        sceneId: loadedSceneId,
        trainCams: trainPlan.cams,
        trainTiers: trainPlan.tiers,
        trainPreset: trainPlan.preset,
        trainIters: trainPlan.iters,
        trainMaxPoints: trainPlan.maxPoints,
        trainMaxImageSize: trainMaxImageSize,
        trainDevice: trainDevice,
        trainThreads: trainThreads,
        minPointViews: trainVisibility?.min ?? null,
        trainTarget,
        actors: targets.map((a) => ({ id: a.instanceId, name: a.name })),
        cams: poses.length,
        resolution: isHd96 ? '2560x1440' : '1920x1080',
        framingMargin: 1.0,
        animatedFraming: multiAnimFraming,
        clientGrade: rigRun?.grade || '',
        clientBlockers: rigRun?.blockers || [],
      }));
      const token = localStorage.getItem('access_token') || '';
      const resp = await fetch(buildApiUrl('/api/v1/generation/opensplat/import-frames'), {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: fd,
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status} ${(await resp.text()).slice(0, 160)}`);
      const payload = await resp.json();
      const uid = payload?.data?.uid;
      const captureSessionId = payload?.data?.captureSessionId || '';
      if (!uid) throw new Error('导入接口未返回 uid');
      if (!captureSessionId) throw new Error('导入未创建录制护照，已阻止训练');
      // 一键触发训练：已知位姿直训（不经过生成页提交，保持官方页面行为不变）
      let taskUid = '';
      if (nativeCpu) {
        const cpuFd = new FormData();
        cpuFd.append('import_uid', uid);
        // 默认上限 1500：48v 交付档 27.5+；24v 计划 1000 不受影响；2000 步需 12GB WSL（10GB 已硬拦）
        cpuFd.append('iters', String(Math.min(trainPlan.iters, 1500)));
        // 录制素材均为 1920/2560 宽，960 渲染（0.5×）是已验证的 CPU 最佳配方；
        // 仅当素材本身低于 1600 宽时才退到 480。
        cpuFd.append('res', trainMaxImageSize >= 1600 ? '960' : '480');
        const cpuResp = await fetch(buildApiUrl('/api/v1/generation/opensplat/cpu-native'), {
          method: 'POST',
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          body: cpuFd,
        });
        if (!cpuResp.ok) throw new Error(`CPU 训练提交失败 HTTP ${cpuResp.status} ${(await cpuResp.text()).slice(0, 160)}`);
        const cpuJson = await cpuResp.json();
        taskUid = cpuJson?.uid || cpuJson?.task_id || '';
        if (!taskUid) throw new Error('CPU 训练接口未返回任务 ID');
      } else {
      const trainFd = new FormData();
      trainFd.append('import_uid', uid);
      trainFd.append('device', trainDevice);
      trainFd.append('num_threads', String(trainThreads));
      trainFd.append('max_image_size', String(trainMaxImageSize));
      trainFd.append('iters', String(trainPlan.iters));
      trainFd.append('ai_enabled', '0');
      trainFd.append('ai_early_stop', '0');
      trainFd.append('ai_image_filter', '0');
      trainFd.append('ai_param_advisor', '0');
      trainFd.append('sh_degree_interval', '1000');
      trainFd.append('downscale_factor', '1.0');
      // P3：固定留出一视角，训练后用 best-PSNR 模型渲染该视角做客观评测。
      trainFd.append('holdout_auto', '1');
      // 高清日程：后半程全分辨率。CPU 48 也必须显式，否则引擎默认
      // num-downscales=2 / schedule=3000 会让 2000 步仍停在 2× 降采样。
      if (isHd96 || trainPlan.preset === 'cpu48') {
        trainFd.append('num_downscales', '1');
        trainFd.append('resolution_schedule', String(Math.max(100, Math.floor(trainPlan.iters / 2))));
      }
      const trainResp = await fetch(buildApiUrl('/api/v1/generation/opensplat'), {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: trainFd,
      });
      if (!trainResp.ok) throw new Error(`训练提交失败 HTTP ${trainResp.status} ${(await trainResp.text()).slice(0, 160)}`);
      const trainJson = await trainResp.json();
      taskUid = trainJson?.uid || trainJson?.task_id;
      if (!taskUid) throw new Error('训练接口未返回任务 ID');
      }
      // 自动把「录制档案 ↔ 本地模型」关联起来（模型完成后可再补高斯/清晰度）
      try {
        // 每个训练对象各自匹配档案；同名档案可能错配，详情页可手动改。
        const linked = new Set<string>();
        for (const a of targets) {
          const n = (a.name || '').toLowerCase();
          if (!n) continue;
          const prof = profiles.find((p) => (p.name || '').toLowerCase().includes(n));
          if (!prof || linked.has(prof.id)) continue;
          linked.add(prof.id);
          const list = setProfileTrain(prof.id, {
            platform: 'local',
            modelUid: taskUid,
            importUid: uid,
            captureSessionId,
            iters: trainPlan.iters,
            seeds: trainPlan.maxPoints,
            note: '多演员导入自动关联；模型完成后可在模型列表查看高斯/清晰度',
          });
          const updated = list.find((x) => x.id === prof.id);
          if (updated) void pushRemoteProfile(updated);
        }
      } catch { /* 关联失败不阻塞训练 */ }
      const progressUrl = `/admin/opensplat/generation?frames=${uid}&type=raw&task=${taskUid}${captureSessionId ? `&cap=${encodeURIComponent(captureSessionId)}` : ''}`;
      const opened = window.open(progressUrl, '_blank');
      if (!opened) {
        // 弹窗被拦截时切到当前页，确保用户看得到主训练进度，而不是只留下模型日志
        window.location.assign(progressUrl);
        return;
      }
      setSceneNote(t('hub.multiTrainingStarted', { uid: taskUid, n: payload?.data?.count ?? frames.length }));
    } catch (e) {
      setMultiErr((e as Error)?.message || String(e));
    } finally {
      setImportTrainBusy(false);
    }
  };

  const TABS: { key: HubTab; label: string; icon: React.ReactNode }[] = [
    { key: 'upload', label: t('hub.tabUpload'), icon: <CloudUploadOutlined /> },
    { key: 'library', label: t('hub.tabLibrary'), icon: <AppstoreOutlined /> },
    { key: 'import', label: t('hub.tabImport'), icon: <LinkOutlined /> },
    { key: 'ai', label: t('hub.tabAi'), icon: <ThunderboltOutlined /> },
    { key: 'multi', label: t('hub.tabMulti'), icon: <TeamOutlined /> },
    { key: 'workspaces', label: t('hub.tabWorkspaces'), icon: <FolderOpenOutlined /> },
  ];

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width={tab === 'multi' ? 980 : 560}
      centered
      getContainer={ocPopupContainer}
      className="oc-hub-modal"
      wrapClassName="oc-hub-wrap"
      // ★ §42：去掉标题行（用户实测：浪费一整行），页签本身已自解释；关闭 X 由 antd 保留
      title={undefined}
      destroyOnHidden
    >
      <div className="oc-hub-tabs">
        {TABS.map((x) => (
          <button
            key={x.key}
            type="button"
            className={'oc-hub-tab' + (tab === x.key ? ' is-active' : '')}
            onClick={() => setTab(x.key)}
          >
            {x.icon} {x.label}
          </button>
        ))}
        {locked && <span className="oc-hub-lock" title={t('hub.locked')}>🔒</span>}
      </div>

      <div className="oc-hub-body">
        {tab === 'upload' && (
          <div className="oc-hub-upload">
            <div
              className={'oc-hub-drop' + (dragOver ? ' is-over' : '') + (locked ? ' is-locked' : '')}
              onDragOver={(e) => { e.preventDefault(); if (!locked) setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={onDrop}
            >
              <InboxOutlined className="oc-hub-drop-icon" />
              <div className="oc-hub-drop-title">{t('hub.dropTitle')}</div>
              <div className="oc-hub-drop-sub">{FORMAT_LABEL}</div>
              {!locked && (
                <label className="oc-hub-browse">
                  <UploadOutlined /> {t('hub.browse')}
                  <input type="file" accept={ACCEPT} multiple style={{ display: 'none' }} onChange={onBrowse} />
                </label>
              )}
            </div>
            <div className="oc-hub-tip">{t('hub.uploadTip')}</div>
          </div>
        )}

        {tab === 'library' && (
          <HubLibrary t={t} activeName={activeName} locked={locked || busy}
            onPick={(m) => void runLoad(t('hub.loadingModel'), () => onPickModel(m))} />
        )}

        {tab === 'import' && (
          <div className="oc-hub-import">
            <div className="oc-hub-import-head">{t('hub.importTitle')}</div>
            <Input.TextArea
              rows={8}
              value={urls}
              onChange={(e) => setUrls(e.target.value)}
              placeholder={'https://example.com/model1.glb\nhttps://example.com/model2.glb'}
              disabled={locked}
            />
            <div className="oc-hub-import-foot">
              <span className="oc-hub-tip">{t('hub.importHint')}</span>
              <Button type="primary" icon={<LinkOutlined />} onClick={doImport} disabled={locked}>
                {t('hub.importBtn')}
              </Button>
            </div>
          </div>
        )}

        {tab === 'ai' && (
          <div className="oc-hub-ai">
            <div className="oc-hub-import-head">{t('hub.aiTitle')}</div>
            <label className="oc-hub-browse" style={{ margin: '10px 0', display: 'inline-flex' }}>
              <UploadOutlined /> {aiFile?.name || t('hub.aiPick')}
              <input type="file" accept="image/*" style={{ display: 'none' }} disabled={locked}
                onChange={(e) => { const f = e.target.files?.[0]; if (f) { setAiFile(f); setAiHint(''); } e.currentTarget.value = ''; }} />
            </label>
            <div className="oc-hub-import-foot">
              <span className="oc-hub-tip">{t('hub.aiHint')}</span>
              <Button type="primary" icon={<ThunderboltOutlined />} loading={aiBusy}
                disabled={locked || !aiFile} onClick={() => void doAiGenerate()}>
                {t('hub.aiGenerate')}
              </Button>
            </div>
            {aiHint && <div className="oc-hub-tip" style={{ marginTop: 8 }}>{aiHint}</div>}
          </div>
        )}

        {tab === 'multi' && (
          <div className="oc-hub-multi">
            <div className="oc-hub-import-head">{t('hub.multiTitle')}{multiActors.length > 0 ? t('hub.multiCount', { n: multiActors.length }) : ''}</div>
            <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
              <Input size="small" value={sceneId} placeholder={t('hub.multiScenePlaceholder')}
                onChange={(e) => { setSceneId(e.target.value); setSceneNote(''); }} />
              <Button size="small" loading={sceneBusy} disabled={!sceneId.trim()} onClick={() => {
                setSceneNote(''); setSceneBusy(true);
                void (async () => {
                  try {
                    const scene = await loadStageScene(sceneId);
                    if (!scene.actors.length) throw new Error(t('hub.multiSceneEmpty'));
                    setMultiBounds(null);
                    setLoadedIds(null);
                    setMultiRuntimes([]);
                    setMultiWarnings([]);
                    setMultiEnv(scene.env);
                    setLoadedSceneId(sceneId.trim());
                    const ov = loadStageMotion(window.localStorage, sceneId.trim(), motionScope);
                    setMultiActors(applyStageMotion(scene.actors, ov));
                    setScaleMul(Object.fromEntries(Object.entries(ov).map(([id, o]) => [id, typeof o.scale === 'number' && o.scale > 0 ? o.scale : 1])));
                    setMultiImg(''); setMultiCams([]); setMultiSeq(null);
                    setSceneNote(t('hub.multiSceneLoaded', { n: scene.actors.length, skipped: scene.skipped.length }));
                  } catch (e) {
                    setSceneNote(`${t('hub.multiSceneFail')}: ${(e as Error).message}`);
                  } finally {
                    setSceneBusy(false);
                  }
                })();
              }}>{t('hub.multiSceneLoad')}</Button>
            </div>
            {sceneNote && <div className="oc-hub-tip" style={{ marginBottom: 6 }}>{sceneNote}</div>}
            <StageMultiViewport ref={multiRef} actors={multiActors} width={480} height={270}
              onError={(m) => setMultiErr(m)} onBounds={setMultiBounds} env={multiEnv} animatedFraming={multiAnimFraming}
              onLoadedActors={setLoadedIds} onRuntimeInfo={setMultiRuntimes} onActorWarnings={setMultiWarnings} />
            {multiWarnings.length > 0 && (
              <div style={{ marginTop: 6, fontSize: 10.5, color: '#ffb454' }}>
                {multiWarnings.map((w) => (
                  <div key={w.instanceId} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span>⚠ {w.name}: {w.message}</span>
                    {!!w.actualHeightM && !!w.declaredHeightM && (
                      <Button size="small" onClick={() => {
                        const r = scaleFixRatio(w.actualHeightM!, w.declaredHeightM!);
                        if (!r) return;
                        const nextMul = (scaleMul[w.instanceId] ?? 1) * r;
                        saveStageActorMotion(window.localStorage, loadedSceneId, w.instanceId, { scale: nextMul }, motionScope);
                        setScaleMul((prev) => ({ ...prev, [w.instanceId]: nextMul }));
                        setMultiActors((prev) => prev.map((a) => (a.instanceId === w.instanceId ? { ...a, scale: (a.scale || 1) * r } : a)));
                      }}>{t('hub.multiFixScale')}</Button>
                    )}
                  </div>
                ))}
              </div>
            )}
            {multiRuntimes.length > 0 && (
              <div className="oc-multi-presets">
                <span className="label">{t('hub.multiPreset')}</span>
                {PRESET_CLIPS.filter((c) => multiRuntimes.some((rt) => rt.clips.some((x) => x.name === c))).map((c) => (
                  <Button key={c} size="small" onClick={() => {
                    multiRuntimes.forEach((rt) => {
                      if (!rt.clips.some((x) => x.name === c)) return;
                      multiRef.current?.setActorClip(rt.instanceId, c);
                      saveStageActorMotion(window.localStorage, loadedSceneId, rt.instanceId, { clip: c }, motionScope);
                    });
                    setMultiRuntimes((prev) => prev.map((rt) => (rt.clips.some((x) => x.name === c) ? { ...rt, clipName: c } : rt)));
                  }}>{c}</Button>
                ))}
              </div>
            )}
            <div className="oc-multi-options">
              <Checkbox checked={multiAnimFraming} onChange={(e) => setMultiAnimFraming(e.target.checked)}>
                <span style={{ fontSize: 11, color: '#bfbfbf' }} title={t('hub.multiAnimFramingTip')}>{t('hub.multiAnimFraming')}</span>
              </Checkbox>
              <span style={{ fontSize: 11, color: '#8c8c8c', marginLeft: 12 }}>{t('hub.multiTrainTarget')}</span>
              <Select size="small" value={trainTarget} style={{ width: 110 }} onChange={(v) => setTrainTarget(v)}
                title={t('hub.multiTrainTargetTip')}
                options={[{ value: 'all', label: t('hub.multiTrainTargetAll') }, ...coverageActors.map((a) => ({ value: a.instanceId, label: a.name }))]} />
              <Checkbox checked={autoTrain} onChange={(e) => setAutoTrain(e.target.checked)}>
                <span style={{ fontSize: 11, color: '#bfbfbf' }}>{t('hub.trainAuto')}</span>
              </Checkbox>
              <span style={{ fontSize: 11, color: '#8c8c8c', marginLeft: 10 }} title={trainPlan.reason}>
                {trainPlan.sizeClass === 'small' ? '小件' : trainPlan.sizeClass === 'medium' ? '中件' : '大件'}
                {' · '}{trainPlan.cams} 机位（{trainPlan.tiers}×{trainPlan.perRing}）
                {' · '}{trainPlan.iters} 步
                {' · '}环内 {Math.round(trainPlan.metrics.ringOverlap * 100)}% / 环间 {Math.round(trainPlan.metrics.tierOverlap * 100)}%
                {' · '}填充 {Math.round(trainPlan.metrics.fill * 100)}%
                {' · '}最低可见 {trainVisibility?.min ?? '—'} 视角
              </span>
              {!autoTrain && (
                <>
                  <span style={{ fontSize: 11, color: '#8c8c8c', marginLeft: 10 }}>{t('hub.multiTrainCams')}</span>
                  <Select size="small" value={trainPreset} style={{ width: 150 }} onChange={(v) => setTrainPreset(v)}
                    options={(Object.keys(TRAIN_PRESETS) as TrainPresetKey[]).map((k) => ({ value: k, label: TRAIN_PRESETS[k].label }))} />
                  <span style={{ fontSize: 11, color: '#8c8c8c', marginLeft: 10 }}>{t('hub.multiTrainIters')}</span>
                  <InputNumber size="small" min={50} max={30000} step={100} value={trainIters} style={{ width: 84 }}
                    title={t('hub.multiTrainItersTip')}
                    onChange={(v) => setTrainIters(Math.max(50, Math.min(30000, Number(v) || 800)))} />
                </>
              )}
            </div>
            {multiRuntimes.length > 0 && (
              <div className="oc-multi-actor-grid">
                <div className="oc-multi-actor-head">
                  <span>{t('hub.multiColActor')}</span>
                  <span>{t('hub.multiColClip')}</span>
                  <span>{t('hub.multiColStart')}</span>
                  <span>{t('hub.multiColSpeed')}</span>
                </div>
                {multiRuntimes.map((rt) => (
                  <div key={rt.instanceId} className="oc-multi-actor-row">
                    <span className="oc-multi-name" title={rt.name}>{rt.name}</span>
                    <Select size="small" showSearch optionFilterProp="label" value={rt.clipName} style={{ width: '100%' }}
                      options={rt.clips.map((c) => ({ value: c.name, label: `${c.name} (${c.durationSec.toFixed(1)}s)` }))}
                      onChange={(v) => {
                        multiRef.current?.setActorClip(rt.instanceId, v);
                        saveStageActorMotion(window.localStorage, loadedSceneId, rt.instanceId, { clip: v }, motionScope);
                        setMultiRuntimes((prev) => prev.map((x) => (x.instanceId === rt.instanceId ? { ...x, clipName: v } : x)));
                      }} />
                    <InputNumber size="small" min={0} step={0.1} value={rt.startSec} style={{ width: '100%' }}
                      title={t('hub.multiStart')}
                      onChange={(v) => {
                        const startSec = Math.max(0, Number(v) || 0);
                        multiRef.current?.setActorTiming(rt.instanceId, { startSec });
                        saveStageActorMotion(window.localStorage, loadedSceneId, rt.instanceId, { startSec }, motionScope);
                        setMultiRuntimes((prev) => prev.map((x) => (x.instanceId === rt.instanceId ? { ...x, startSec } : x)));
                      }} />
                    <InputNumber size="small" min={0.1} max={4} step={0.1} value={rt.speed} style={{ width: '100%' }}
                      title={t('hub.multiSpeed')}
                      onChange={(v) => {
                        const speed = Math.max(0.1, Number(v) || 1);
                        multiRef.current?.setActorTiming(rt.instanceId, { speed });
                        saveStageActorMotion(window.localStorage, loadedSceneId, rt.instanceId, { speed }, motionScope);
                        setMultiRuntimes((prev) => prev.map((x) => (x.instanceId === rt.instanceId ? { ...x, speed } : x)));
                      }} />
                  </div>
                ))}
              </div>
            )}
            <div className="oc-multi-status">
              {demoCov ? (
                <>
                  <span className="seg" style={{ color: demoCov.complete ? '#69c78a' : '#ff7875' }}>
                    {t('hub.multiCoverage', { ok: coverageActors.length - demoCov.uncoveredActors.length, n: multiActors.length, cams: demoPoses().length })}
                  </span>
                  {demoCov.occludedPairs > 0 && <span className="seg" style={{ color: '#ffb454' }}>{t('hub.multiOccluded', { n: demoCov.occludedPairs })}</span>}
                  {minCams > 0 && <span className="seg" style={{ color: minCamsWarn ? '#ff7875' : undefined }}>{t('hub.multiMinCams', { n: minCams })}</span>}
                  {uncoveredAdvice && <span className="seg" style={{ color: '#ff7875' }}>{t('hub.multiUncovered', { n: uncoveredAdvice.value })}</span>}
                </>
              ) : <span className="seg">{t('hub.multiHint')}</span>}
            </div>
            <div className="oc-hub-import-foot oc-multi-actions">
              <div className="oc-multi-actions-secondary">
                <Button onClick={() => {
                  setMultiErr('');
                  void multiRef.current?.renderStill(undefined, 960, 540).then(setMultiImg).catch((e) => setMultiErr((e as Error).message));
                }}>{t('hub.multiRender')}</Button>
                <Button loading={multiBusy} disabled={!actorsReady || someActorFailed || (!!demoCov && !demoCov.complete)} onClick={() => {
                  setMultiErr(''); setMultiBusy(true);
                  const poses = demoPoses();
                  if (!poses.length) { setMultiBusy(false); return; }
                  void multiRef.current?.captureCameras(poses, 480, 270)
                    .then(setMultiCams).catch((e) => setMultiErr((e as Error).message))
                    .finally(() => setMultiBusy(false));
                }}>{t('hub.multiCams')}</Button>
                <Button loading={multiQcBusy} disabled={!actorsReady || someActorFailed} onClick={() => {
                  setMultiErr(''); setMultiQcBusy(true);
                  const poses = demoPoses();
                  if (!poses.length) { setMultiQcBusy(false); return; }
                  void multiRef.current?.captureStillRT(poses[0], 1920, 1080).then((r) => {
                    if (multiQc?.url) URL.revokeObjectURL(multiQc.url);
                    setMultiQc({
                      url: URL.createObjectURL(r.blob), w: r.width, h: r.height,
                      cover: r.quality.cover, blur: r.quality.blurVar, edge: r.quality.edgeTouch,
                      ok: r.verdict.ok, reasons: r.verdict.reasons,
                    });
                  }).catch((e) => setMultiErr((e as Error).message))
                    .finally(() => setMultiQcBusy(false));
                }}>{t('hub.multiQc')}</Button>
                <Button loading={multiSeqBusy} disabled={!actorsReady || someActorFailed || (!!demoCov && !demoCov.complete)} onClick={() => {
                  setMultiErr(''); setMultiSeqBusy(true);
                  const poses = demoPoses();
                  if (!poses.length) { setMultiSeqBusy(false); return; }
                  void multiRef.current?.captureSequence(poses, { moments: 20, fps: 10, width: 480, height: 270 })
                    .then(setMultiSeq).catch((e) => setMultiErr((e as Error).message))
                    .finally(() => setMultiSeqBusy(false));
                }}>{t('hub.multiSeq')}</Button>
              </div>
              <div className="oc-multi-actions-primary">
                <Button loading={writingScene} disabled={!actorsReady || !multiRuntimes.length} title={t('hub.multiSceneWriteTip')} onClick={() => { void writeMotionToScene(); }}>{t('hub.multiSceneWrite')}</Button>
                <Button loading={importTrainBusy} disabled={!actorsReady || someActorFailed || (!!demoCov && !demoCov.complete)} title={t('hub.multiImportTip')} onClick={() => { void importToTraining(); }}>{t('hub.multiImport')}</Button>
                <Button loading={importTrainBusy} disabled={!actorsReady || someActorFailed || (!!demoCov && !demoCov.complete)} title="免 Docker：WSL 原生 CPU 960p（24v 1000 / 48v 1500），上限 1500 步" onClick={() => { void importToTraining(true); }}>CPU 原生（免 Docker）</Button>
                <Button type="primary" loading={rigRunBusy} disabled={!actorsReady || someActorFailed || (!!demoCov && !demoCov.complete)} onClick={() => {
                  setMultiErr(''); setRigRunBusy(true);
                  const poses = demoPoses();
                  if (!poses.length) { setRigRunBusy(false); return; }
                  void (async () => {
                    try {
                      const res = await multiRef.current!.captureRigSequence(poses, { moments: 20, fps: 10, width: 1920, height: 1080 });
                      const report = buildQualityReport(res.frames, undefined, QUALITY_4D);
                      const qa = reportSummary(report);
                      const rig = defaultRig();
                      const minOverlap = rigTierOverlap(rig.cameras, 50, 16 / 9).reduce((m, x) => Math.min(m, x.overlap), 1);
                      const grade = assessTrainingGrade({
                        cameraCount: 24, tierCount: 4, width: 1920, height: 1080, fps: 10,
                        durationSec: 2, effectiveMotionSec: Math.min(2, res.clipDurationSec),
                        minOverlap, motionSource: 'skeletal', sync: 'virtual',
                        qualityPassRate: qa.pass, isPerCameraView: false,
                      });
                      const zip = await buildRigZipBlob(res.frames, {
                        modelUrl: 'stage:p1b-demo', fovDeg: 50, fps: 10, aspect: '16:9',
                        format: 'png', background: '#05070a', rig,
                        motion: { source: 'skeletal', clipIndex: 0, spinTurnsPerSec: 0.25, bobAmpRatio: 0, bobHz: 0.5 },
                        moments: 20, times: Array.from({ length: 20 }, (_, i) => i / 10),
                        occlusion: occByCam,
                        actors: coverageActors.map((a) => {
                          const rt = multiRuntimes.find((x) => x.instanceId === a.instanceId);
                          return {
                            id: a.instanceId,
                            name: a.name,
                            motion: rt ? { clip: rt.clipName, startSec: rt.startSec, speed: rt.speed } : undefined,
                          };
                        }),
                      });
                      triggerDownload(zip, 'p1b-2actor-24cam-480f-1080p.zip');
                      setRigRun({
                        frames: res.frames.length, seconds: +(res.elapsedMs / 1000).toFixed(1), changed: res.changedCams,
                        pass: Math.round(qa.pass * 100), cover: qa.cover, grade: grade.grade, blockers: grade.blockers, zipBytes: zip.size,
                      });
                    } catch (e) {
                      setMultiErr((e as Error).message);
                    } finally {
                      setRigRunBusy(false);
                    }
                  })();
                }}>{t('hub.multiRig')}</Button>
              </div>
            </div>
            {multiQc && (
              <div style={{ marginTop: 8 }}>
                <div className="oc-hub-tip">
                  {t('hub.multiQcDone', { w: multiQc.w, h: multiQc.h, cover: Math.round(multiQc.cover * 100), blur: multiQc.blur.toFixed(1), edge: multiQc.edge })}
                  <span style={{ marginLeft: 6, color: multiQc.ok ? '#69c78a' : '#ff7875' }}>
                    {multiQc.ok ? t('hub.multiQcPass') : `${t('hub.multiQcFail')}: ${multiQc.reasons.join(', ')}`}
                  </span>
                </div>
                <img src={multiQc.url} alt="1080p-qc" style={{ width: '100%', marginTop: 6, borderRadius: 6 }} />
              </div>
            )}
            {rigRun && (
              <div className="oc-hub-tip" style={{ marginTop: 8, color: rigRun.grade === 'T1' || rigRun.grade === 'T2' ? '#69c78a' : '#ffb454' }}>
                {t('hub.multiRigDone', { frames: rigRun.frames, sec: rigRun.seconds, changed: rigRun.changed, pass: rigRun.pass, cover: rigRun.cover, grade: rigRun.grade, mb: Math.round(rigRun.zipBytes / 1048576) })}
                {rigRun.blockers.length > 0 && <span style={{ color: '#ff7875' }}> · {rigRun.blockers.join('; ')}</span>}
              </div>
            )}
            {multiSeq && (
              <div style={{ marginTop: 8 }}>
                <div className="oc-hub-tip">{t('hub.multiSeqDone', { frames: multiSeq.frames, changed: multiSeq.changedCams, cams: 24, mixers: multiSeq.mixers, sec: (multiSeq.elapsedMs / 1000).toFixed(1), heap: multiSeq.heapMB ?? '—' })}</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 4, marginTop: 6 }}>
                  {multiSeq.samples.slice(0, 12).map((c) => <img key={`${c.camId}-${c.moment}`} src={c.dataURL} alt={`${c.camId}-${c.moment}`} style={{ width: '100%', borderRadius: 4 }} />)}
                </div>
              </div>
            )}
            {multiCams.length > 0 && (
              <div style={{ marginTop: 8 }}>
                <div className="oc-hub-tip">{t('hub.multiCamsDone', { n: multiCams.length })}</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 4, marginTop: 6 }}>
                  {multiCams.slice(0, 12).map((c) => <img key={c.camId} src={c.dataURL} alt={c.camId} style={{ width: '100%', borderRadius: 4 }} />)}
                </div>
              </div>
            )}
            {multiErr && <div className="oc-hub-tip" style={{ color: '#ff7875', marginTop: 6 }}>{t('hub.multiFail')}: {multiErr}</div>}
            {multiImg && <img src={multiImg} alt="stage-preview" style={{ width: '100%', marginTop: 8, borderRadius: 6 }} />}
          </div>
        )}

        {tab === 'workspaces' && (
          <HubWorkspaces t={t} activeName={activeName} locked={locked || busy}
            onApply={(p) => void runLoad(t('hub.loadingModel'), () => onApplyProfile(p))} />
        )}
      </div>

      {/* ★ §43 加载遮罩：点击模型后立即出现，明确告知"正在加载"，消除卡住感 */}
      {busy && (
        <div className="oc-hub-busy">
          <Spin size="large" />
          <div className="oc-hub-busy-text">{busyLabel}</div>
        </div>
      )}
    </Modal>
  );
}

/** LIBRARY：官方模型库网格（复用官方只读 API） */
function HubLibrary({ t, activeName, locked, onPick }: {
  t: (k: string, vars?: Record<string, string | number>) => string;
  activeName?: string; locked?: boolean; onPick: (m: { modelUrl: string; name: string }) => void;
}) {
  const [keyword, setKeyword] = useState('');
  const [items, setItems] = useState<LibItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  /** 官方模型库（Model3D） / 本地训练模型（OpenSplat 列表） */
  const [source, setSource] = useState<'library' | 'trained'>('library');
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** ★ §45：搜索令牌——await 中的旧请求返回后不得覆盖新关键词的结果 */
  const searchTokenRef = useRef(0);

  useEffect(() => {
    const token = ++searchTokenRef.current;
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(async () => {
      setLoading(true); setErr('');
      try {
        if (source === 'trained') {
          // 训练产物直连：录制棚可直接把 OpenSplat 模型加载进视口预览
          const resp = await fetch(buildApiUrl('/api/v1/experimental/opensplat/models?limit=100'), { cache: 'no-store' });
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const data = await resp.json();
          if (token !== searchTokenRef.current) return;
          const kw = keyword.trim().toLowerCase();
          const list: LibItem[] = (data?.models ?? [])
            .filter((m: any) => (m.name || '').toLowerCase().endsWith('.ply'))
            .map((m: any) => {
              const src = m.result_url || `/static-models/opensplat/${m.name}`;
              return {
                id: m.uid,
                name: m.name,
                modelUrl: /^https?:\/\//i.test(src) ? src : buildApiUrl(src),
                format: 'ply',
                fileSize: Math.round((m.size_mb || 0) * 1048576),
                metaLine: `${m.meta?.final_step ?? m.meta?.train_iters ?? m.meta?.iters ?? '—'} 步 · ${Number(m.gaussian_count || 0).toLocaleString()} 高斯 · ${m.size_mb ?? '?'} MB`,
              };
            })
            .filter((m: LibItem) => !kw || m.name.toLowerCase().includes(kw));
          setItems(list);
        } else {
          const res = await axiosInstance.get<{ data: LibItem[] }>('/models/', {
            params: { page: 1, page_size: 50, ...(keyword.trim() ? { name: keyword.trim() } : {}) },
          });
          if (token !== searchTokenRef.current) return; // 已过期（用户又改了关键词），丢弃旧结果
          setItems((res.data?.data ?? []).filter((m) => LOADABLE.has((m.format || '').toLowerCase())));
        }
      } catch (e) {
        if (token !== searchTokenRef.current) return;
        ocSoft('picker', 'hub.fetchList', e);
        setErr(e instanceof Error ? e.message : String(e));
        setItems([]);
      } finally { if (token === searchTokenRef.current) setLoading(false); }
    }, 300);
    return () => clearTimeout(timerRef.current);
  }, [keyword, source]);

  return (
    <div className="oc-hub-library">
      <Segmented
        block
        size="small"
        value={source}
        onChange={(v) => setSource(v as 'library' | 'trained')}
        options={[
          { label: t('hub.srcLibrary'), value: 'library' },
          { label: t('hub.srcTrained'), value: 'trained' },
        ]}
        style={{ marginBottom: 8 }}
      />
      <Input prefix={<SearchOutlined />} placeholder={t('hub.search')} value={keyword}
        onChange={(e) => setKeyword(e.target.value)} allowClear size="small" />
      {loading && items.length === 0 && <div className="oc-hub-status"><Spin size="small" /></div>}
      {!loading && err && <div className="oc-hub-status oc-hub-err">{err}</div>}
      {!loading && !err && items.length === 0 && <Empty description={t('hub.libEmpty')} image={Empty.PRESENTED_IMAGE_SIMPLE} />}
      <div className="oc-hub-grid">
        {items.map((m) => (
          /* ★ §43：无边框卡片——海报即按钮，名称叠在海报底部渐变遮罩上，最大程度省空间 */
          <Tooltip key={m.id} title={locked ? t('hub.locked') : t('hub.addToStage')}>
            <button type="button"
              className={'oc-hub-poster oc-hub-poster-btn' + (activeName === m.name ? ' is-active' : '')}
              disabled={locked}
              onClick={() => onPick({ modelUrl: m.modelUrl, name: m.name })}>
              {m.thumbnailUrl ? <img src={m.thumbnailUrl} alt="" loading="lazy" /> : <AppstoreOutlined />}
              <span className="oc-hub-poster-plus"><PlusOutlined /></span>
              <span className="oc-hub-poster-name" title={m.name}>
                {m.name}
                {m.metaLine && (
                  <em style={{ display: 'block', fontStyle: 'normal', fontSize: 10, color: '#94a3b8', marginTop: 2 }}>
                    {m.metaLine}
                  </em>
                )}
              </span>
            </button>
          </Tooltip>
        ))}
      </div>
    </div>
  );
}

/** WORKSPACES：本地档案库（已采集过的模型，一键套用模型+参数） */
function HubWorkspaces({ t, activeName, locked, onApply }: {
  t: (k: string, vars?: Record<string, string | number>) => string;
  activeName?: string; locked?: boolean; onApply: (p: OcProfile) => void;
}) {
  const [profiles, setProfiles] = useState<OcProfile[]>([]);
  const [posters, setPosters] = useState<Record<string, string>>({});
  const [keyword, setKeyword] = useState('');

  useEffect(() => {
    const list = loadProfiles().sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    setProfiles(list);
    const keys = list.map((p) => p.posterKey).filter((k): k is string => !!k);
    if (keys.length) {
      void getAssets(keys).then((assets) => {
        const map: Record<string, string> = {};
        list.forEach((p) => { if (p.posterKey && assets[p.posterKey]) map[p.id] = String(assets[p.posterKey]); });
        setPosters(map);
      }).catch((e) => ocSoft('profiles', 'hub.getPosters', e));
    }
    // Modal destroyOnClose → 每次打开都是新挂载，mount 时加载一次即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filtered = profiles.filter((p) => !keyword.trim() || p.name.toLowerCase().includes(keyword.trim().toLowerCase()));
  return (
    <div className="oc-hub-library">
      <Input prefix={<SearchOutlined />} placeholder={t('hub.searchWorkspace')} value={keyword}
        onChange={(e) => setKeyword(e.target.value)} allowClear size="small" />
      {filtered.length === 0 && <Empty description={t('hub.workspaceEmpty')} image={Empty.PRESENTED_IMAGE_SIMPLE} />}
      <div className="oc-hub-grid">
        {filtered.map((p) => (
          <Tooltip key={p.id} title={locked ? t('hub.locked') : t('hub.applyProfile')}>
            <button type="button"
              className={'oc-hub-poster oc-hub-poster-btn' + (activeName === p.name ? ' is-active' : '')}
              disabled={locked} onClick={() => onApply(p)}>
              {posters[p.id]
                ? <img src={posters[p.id]} alt="" loading="lazy" />
                : p.thumbnailUrl ? <img src={p.thumbnailUrl} alt="" loading="lazy" /> : <FolderOpenOutlined />}
              <span className="oc-hub-poster-plus"><CheckCircleFilled /></span>
              <span className="oc-hub-poster-name" title={p.name}>{p.name}</span>
            </button>
          </Tooltip>
        ))}
      </div>
    </div>
  );
}
