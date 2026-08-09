/**
 * OpenSplat 高斯生成 - 独立验证页面
 *
 * 与「3D生成」同级菜单，作为本地 OpenSplat 高斯泼溅生成的独立入口。
 * 输入：多张图片 或 视频；输出：3D 高斯泼溅(PLY/SOG)，用 UniversalGaussianCardV3 预览。
 * 支持 CPU / GPU 运行设备切换（GPU 为后续扩展，后端按 device 参数下发）。
 */
import React, { useState, useRef, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Upload, Button, Alert, Card, Tag, Typography, Space, Progress, Segmented, Tooltip, Drawer, Slider, InputNumber, Divider, Switch,  } from 'antd';
import { message } from '@/shared/message';
import {
  ExperimentOutlined, ThunderboltOutlined, CloudServerOutlined, LoadingOutlined,
  PictureOutlined, SettingOutlined, SaveOutlined,
} from '@ant-design/icons';
import { getApiBase, getEngineBase, buildApiUrl } from '../../../utils/apiConfig';
import { UniversalGaussianCardV3 } from '../../../components/3d';

const { Text } = Typography;

// ★ 示例图资源前缀：动态解析（与模型资源一致走 getEngineBase），避免硬编码 /app 路径。
// 后端 example_images 目录不存在时，前端仍能用兜底列表渲染占位，不报错。
function getExampleImageUrl(name: string): string {
  const base = getEngineBase().replace(/\/$/, '');
  return `${base}/app/example_images/${name}`;
}

// 兜底示例图（仅当后端 /api/v1/generation/examples 不可用 / 目录为空时使用）
const FALLBACK_EXAMPLE_IMAGES = [
  '004.png', '052.png', '073.png', '075.png', '1008.png', '101.png', '1022.png', '1029.png', '1037.png', '1079.png',
  '1111.png', '1123.png', '1128.png', '1135.png', '1146.png', '1148.png', '1154.png', '1180.png', '1196.png', '1204.png',
  '1234.png', '1310.png', '1316.png', '1354.png', '1429.png', '1493.png', '1582.png', '1583.png', '1596.png', '1601.png',
  '1603.png', '1626.png', '1627.png', '1654.png', '167.png', '1670.png', '1679.png', '1687.png', '1698.png', '1715.png',
  '1735.png', '1738.png', '1744.png', '1758.png', '1772.png', '1773.png', '1778.png', '179.png', '1898.png', '191.png',
  '195.png', '197.png', '198.png', '202.png', '203.png', '218.png', '219.png', '379.png', '380.png', '419.png',
  '583.png', '888.png', '895.png', 'example_000.png', 'example_002.png'
];

// 精修轮次上限（集中定义，避免与后端 /refine 上限不一致；后端放开时改此处即可）
const REFINE_MAX_ROUNDS = 5;

// ====== 注入大气样式 ======
let cssInjected = false;
const injectCSS = () => {
  if (cssInjected) return;
  cssInjected = true;
  const style = document.createElement('style');
  style.id = '__opensplat_page';
  style.textContent = `
.os-page { max-width: 1200px; margin: 0 auto; padding: 0 0 16px; }
.os-hero {
  position: relative; overflow: hidden;
  border-radius: 14px; padding: 18px 24px; margin-bottom: 14px;
  background: linear-gradient(120deg, #0f172a 0%, #1e293b 45%, #312e81 100%);
  border: 1px solid rgba(99,102,241,0.25);
  box-shadow: 0 8px 28px -10px rgba(79,70,229,0.40);
}
.os-hero::before {
  content: ''; position: absolute; right: -60px; top: -60px; width: 220px; height: 220px;
  background: radial-gradient(circle, rgba(99,102,241,0.35), transparent 70%); filter: blur(8px);
}
.os-hero-title { color: #f8fafc; margin: 0 !important; letter-spacing: .5px; }
.os-hero-sub { color: #cbd5e1; margin-top: 8px !important; max-width: 720px; }
.os-tags { margin-top: 14px; }
.os-tag-soft { background: rgba(255,255,255,0.08); border-color: rgba(255,255,255,0.18); color: #e2e8f0; }
.os-grid { display: grid; grid-template-columns: 1fr 1.18fr; gap: 16px; }
@media (max-width: 920px) { .os-grid { grid-template-columns: 1fr; } }
.os-card {
  border-radius: 14px !important; border: 1px solid #e5e7eb !important;
  box-shadow: 0 4px 18px -12px rgba(15,23,42,0.20) !important; overflow: hidden;
}
.os-card .ant-card-head { border-bottom: 1px solid #f1f5f9; font-weight: 600; padding: 0 16px; min-height: 40px; }
.os-card .ant-card-head-title { padding: 8px 0; font-size: 13.5px; }
.os-card .ant-card-body { padding: 14px 16px; }
.os-drop {
  border: 1.5px dashed #c7d2fe; border-radius: 14px; padding: 26px 18px; text-align: center;
  background: linear-gradient(180deg, #fafaff, #f5f3ff); transition: all .2s ease;
  cursor: pointer;
}
.os-drop:hover { border-color: #818cf8; background: linear-gradient(180deg, #f5f3ff, #eef2ff); }
.os-filetag { background: #eef2ff; border-color: #c7d2fe; color: #4338ca; font-weight: 500; }
.os-devseg .ant-segmented-item { font-weight: 600; }
.os-preview-wrap { height: 500px; border-radius: 10px; overflow: hidden; background: #ffffff; }
.os-steps { display: flex; gap: 6px; margin: 0 0 10px; }
.os-step {
  flex: 1; padding: 7px 8px; border-radius: 8px; background: #f8fafc; border: 1px solid #eef2f7;
  font-size: 11.5px; color: #64748b; text-align: center;
}
.os-step.active { background: #eef2ff; border-color: #c7d2fe; color: #4338ca; font-weight: 600; }
.os-step.done { background: #ecfdf5; border-color: #a7f3d0; color: #047857; }
.os-step.refine { background: linear-gradient(135deg, #eef2ff, #ede9fe); border-color: #818cf8; color: #4338ca; font-weight: 700; animation: os-pulse-border 2s ease-in-out infinite; }
@keyframes os-pulse-border { 0%,100% { box-shadow: 0 0 0 0 rgba(99,102,241,.35); } 50% { box-shadow: 0 0 0 5px rgba(99,102,241,0); } }
.os-file-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(88px, 1fr)); gap: 10px; }
.os-file-card {
  position: relative; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden;
  background: #fff; box-shadow: 0 1px 4px rgba(0,0,0,0.06);
}
.os-file-thumb { width: 100%; aspect-ratio: 1; background: #f1f5f9; display: flex; align-items: center; justify-content: center; }
.os-file-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.os-file-grid-sm { grid-template-columns: repeat(auto-fill, minmax(60px, 1fr)); gap: 6px; }
.os-file-grid-sm .os-file-name { font-size: 9px; padding: 2px 3px; }
.os-file-more-thumb { flex-direction: column; gap: 2px; background: #eef2ff; }
.os-file-more-num { font-size: 20px; font-weight: 700; color: #4338ca; }
.os-file-more-sub { font-size: 10px; color: #64748b; }
.os-file-more { border-style: dashed; }
.os-file-name {
  font-size: 11px; color: #475569; padding: 4px 6px; line-height: 1.2;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.os-file-del { position: absolute; top: 2px; right: 2px; padding: 0 6px; height: 20px; line-height: 20px; font-size: 12px; background: rgba(0,0,0,0.45); color: #fff; border-radius: 6px; }
.os-file-del:hover { background: #ef4444; color: #fff; }
.os-drop-mini {
  border: 1.5px dashed #c7d2fe; border-radius: 10px; padding: 10px 12px; text-align: center;
  background: linear-gradient(180deg, #fafaff, #f5f3ff); cursor: pointer; font-size: 13.5px;
  display: flex; align-items: center; justify-content: center; gap: 6px; transition: all .2s ease;
}
.os-drop-mini:hover { border-color: #818cf8; background: linear-gradient(180deg, #f5f3ff, #eef2ff); }
.os-single-preview {
  position: relative; margin-top: 14px; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden; background: #fff;
  box-shadow: 0 2px 10px -6px rgba(0,0,0,0.15);
}
.os-single-thumb { width: 100%; height: 260px; background: #f1f5f9; display: flex; align-items: center; justify-content: center; }
.os-single-thumb img { width: 100%; height: 100%; object-fit: contain; display: block; background: #fff; }
.os-single-name {
  font-size: 12px; color: #475569; padding: 8px 10px; text-align: center;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; border-top: 1px solid #f1f5f9;
}
.os-single-del {
  position: absolute; top: 6px; right: 6px; height: 22px; padding: 0 8px; font-size: 12px;
  background: rgba(0,0,0,0.5); color: #fff; border-radius: 6px; line-height: 22px;
}
.os-single-del:hover { background: #ef4444; color: #fff; }
.os-examples-grid {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
  gap: 12px; max-height: calc(100vh - 120px); overflow-y: auto; padding: 8px;
}
.os-example-item {
  aspect-ratio: 1; border: 2px solid #e0e0e0; border-radius: 8px; cursor: pointer;
  transition: all 0.2s; overflow: hidden; background: #fafafa;
}
.os-example-item:hover { border-color: #764ba2; transform: translateY(-2px); box-shadow: 0 6px 16px -8px rgba(118,75,162,0.5); }
.os-example-item.selected { border-color: #667eea; box-shadow: 0 2px 8px rgba(102,126,234,0.4); }
.os-example-image { width: 100%; height: 100%; objectFit: cover; display: block; }
.os-settings { padding: 4px 4px 20px; }
.os-settings .ant-divider { margin: 10px 0; }
.os-settings-desc {
  font-size: 12px; color: #64748b; line-height: 1.5;
  background: #f8fafc; border: 1px solid #eef2f7; border-radius: 8px; padding: 8px 10px; margin-bottom: 10px;
}
.os-set-group { margin-bottom: 2px; }
.os-set-label { font-weight: 600; color: #334155; margin-bottom: 4px; display: flex; align-items: center; font-size: 13px; }
.os-set-tip { font-size: 11px; color: #94a3b8; margin-top: 2px; line-height: 1.4; }
.os-set-tip.warn { color: #d97706; }
.os-set-tip.ok { color: #059669; }
.os-set-actions { display: flex; gap: 12px; justify-content: flex-end; margin-top: 4px; }
.os-settings .ant-slider { margin: 6px 6px 8px; }
.os-set-ai-items { display: flex; flex-direction: column; gap: 8px; margin: 8px 0 4px; }
.os-set-ai-item {
  display: flex; align-items: center; justify-content: space-between;
  padding: 8px 10px; background: #f8fafc; border: 1px solid #eef2f7; border-radius: 8px; font-size: 13px;
}
.os-ai-info {
  margin-bottom: 14px; padding: 10px 12px; border-radius: 10px;
  background: linear-gradient(120deg, #ecfdf5, #f0fdf4); border: 1px solid #a7f3d0;
}
.os-ai-title { font-weight: 600; font-size: 13px; color: #047857; margin-bottom: 6px; }
.os-ai-items .ant-tag { margin: 0 6px 6px 0; }
.os-refine-bar {
  margin-top: 8px; padding: 10px 14px; border-radius: 10px;
  background: linear-gradient(135deg, #fafbff, #f5f3ff); border: 1.5px solid #e0e7ff;
  animation: os-slide-up .35s ease-out;
}
@keyframes os-slide-up { from { opacity: 0; transform: translateY(14px); } to { opacity: 1; transform: translateY(0); } }
.os-refine-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; }
.os-refine-title { font-weight: 700; font-size: 14px; color: #3730a3; }
.os-refine-badge { font-size: 11.5px; color: #6366f1; background: #eef2ff; padding: 2px 10px; border-radius: 20px; font-weight: 600; }
.os-refine-params { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; padding: 8px 10px; background: #fff; border-radius: 8px; border: 1px solid #e5e7eb; margin-bottom: 8px; }
.os-refine-plabel { font-size: 11.5px; color: #64748b; font-weight: 500; margin-bottom: 2px; }
.os-refine-pval { font-weight: 700; font-size: 15px; color: #3730a3; }
.os-refine-divider { width: 1px; height: 32px; background: #e5e7eb; }
.os-refine-actions { display: flex; gap: 10px; flex-wrap: wrap; }
.os-timeline { margin-top: 10px; padding: 10px; border-radius: 10px; background: #fafbff; border: 1px solid #eef2f7; }
.os-tl-title { font-weight: 600; font-size: 13px; color: #334155; margin-bottom: 8px; }
.os-tl-track { display: flex; align-items: center; position: relative; padding: 4px 0; }
.os-tl-track::before { content: ''; position: absolute; left: 18px; right: 18px; top: 18px; height: 3px; background: #e2e8f0; z-index: 0; border-radius: 2px; }
.os-tl-node-wrap { display: flex; flex-direction: column; align-items: center; flex: 1; z-index: 1; }
.os-tl-node { width: 28px; height: 28px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 11px; font-weight: 800; border: 3px solid #fff; background: #fff; }
.os-tl-node.done { border-color: #22c55e; color: #22c55e; background: #f0fdf4; }
.os-tl-node.current { border-color: #6366f1; color: #6366f1; box-shadow: 0 0 0 4px rgba(99,102,241,.2); }
.os-tl-node.fail { border-color: #ef4444; color: #ef4444; background: #fef2f2; }
.os-tl-node.pending { border-color: #cbd5e1; color: #94a3b8; }
.os-tl-label { font-size: 11px; color: #64748b; text-align: center; margin-top: 3px; font-weight: 500; }
.os-tl-stats { font-size: 10px; color: #94a3b8; text-align: center; line-height: 1.4; }
.os-refine-note { font-size: 11.5px; color: #94a3b8; margin-top: 10px; text-align: center; }
`;
  document.head.appendChild(style);
};

const DEVICE_OPTIONS = [
  { label: (<span><CloudServerOutlined /> CPU</span>), value: 'cpu' },
  { label: (<span><ThunderboltOutlined /> GPU</span>), value: 'gpu' },
];

import type { ImportedRefineModel } from './OpenSplatTabs';

/** OpenSplatGeneration 组件 props */
interface OpenSplatGenerationProps {
  /** 从模型列表导入的精修模型（非 null 时自动进入精修模式） */
  importedModel?: ImportedRefineModel | null;
  /** 生成页消费完 importedModel 后通知 Tabs 清空 */
  onImportConsumed?: () => void;
  /** 训练完成时回调，通知 Tabs 切换到目标页签 */
  onTrainingComplete?: (resultUrl: string | null, isRefine: boolean) => void;
}

// ====== localStorage 持久化 key ======
const OS_STATE_KEY = 'opensplat_generation_state';

/** 需要跨路由持久化的状态快照（不含 files/File 对象，不可序列化） */
interface PersistedState {
  status: string;
  taskId: string | null;
  progress: number;
  stepInfo?: string;
  resultUrl: string | null;
  errorMsg: string | null;
  device: 'cpu' | 'gpu';
  refineEnabled: boolean;
  refineHistory: Array<{ round: number; iters: number; gaussians: number; status?: string; error?: string; progress?: number; startedAt?: string; metrics?: Record<string, number> | null }>;
  refineIters: number;
  refineSsim: number;
  refineFreq: number;
  numThreads: number;
  maxImageSize: number;
  trainIters: number;
  keepCheckpoints: number;
  aiEnabled: boolean;
  aiEarlyStop: boolean;
  aiImageFilter: boolean;
  aiParamAdvisor: boolean;
  gpuSupported: boolean | null;
  gpuInfo: string;
  // v1.3 原生精进参数
  resetAlphaEvery: number;
  splitScreenSize: number;
  stopScreenSizeAt: number;
  shDegreeInterval: number;
  downscaleFactor: number;
}

/** 从 localStorage 恢复状态（返回 null 表示无缓存） */
function loadPersistedState(): PersistedState | null {
  try {
    const raw = localStorage.getItem(OS_STATE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch { return null; }
}

/** 持久化状态到 localStorage */
function savePersistedState(state: PersistedState): void {
  try { localStorage.setItem(OS_STATE_KEY, JSON.stringify(state)); } catch {}
}

/** 清除持久化状态（用户主动重置时调用） */
function clearPersistedState(): void {
  try { localStorage.removeItem(OS_STATE_KEY); } catch {}
}

export const OpenSplatGeneration: React.FC<OpenSplatGenerationProps> = ({
  importedModel,
  onImportConsumed,
  onTrainingComplete,
}) => {
  injectCSS();
  const navigate = useNavigate();
  const goToLlmlConfig = () => navigate('/settings/api-keys');

  // ★ 从 localStorage 恢复状态（跨路由切换后保持）
  const cached = useRef<PersistedState | null>(loadPersistedState());

  const [files, setFiles] = useState<File[]>([]);
  const [device, setDevice] = useState<'cpu' | 'gpu'>(cached.current?.device ?? 'cpu');
  const [taskId, setTaskId] = useState<string | null>(cached.current?.taskId ?? null);
  const [status, setStatus] = useState<'idle' | 'uploading' | 'processing' | 'completed' | 'refining' | 'refined' | 'error'>(
    (cached.current?.status as any) ?? 'idle'
  );
  const [progress, setProgress] = useState(cached.current?.progress ?? 0);
  const [stepInfo, setStepInfo] = useState<string>(cached.current?.stepInfo ?? '');
  const [resultUrl, setResultUrl] = useState<string | null>(cached.current?.resultUrl ?? null);
  const [errorMsg, setErrorMsg] = useState<string | null>(cached.current?.errorMsg ?? null);
  const [galleryVisible, setGalleryVisible] = useState(false);

  // 迭代精修状态
  const [refineEnabled, setRefineEnabled] = useState(
    (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('refine') === '1')
      ? true
      : (cached.current?.refineEnabled ?? false)
  );
  // v1.3：从模型列表导入精修时，若后端判定原图不可用，存此状态用于面板告警与禁用开始精修
  const [importedRefineBlock, setImportedRefineBlock] = useState<{ model: string; reason: string } | null>(null);
  const [refineHistory, setRefineHistory] = useState<Array<{ round: number; iters: number; gaussians: number; status?: string; error?: string; progress?: number; startedAt?: string; metrics?: Record<string, number> | null }>>(
    cached.current?.refineHistory ?? []
  );
  const [refineIters, setRefineIters] = useState(cached.current?.refineIters ?? 3000);
  const [refineSsim, setRefineSsim] = useState(cached.current?.refineSsim ?? 0.3);
  // refineFreq 必须是整数（openSplat --refine-every 参数要求 int）
  // 兼容旧缓存：如果缓存值 <= 1.0 说明是旧的浮点比例值（如 0.2），强制修正为 100
  const [refineFreq, setRefineFreq] = useState(() => {
    const val = cached.current?.refineFreq;
    if (val !== undefined && typeof val === 'number' && val <= 1.0) return 100; // 旧缓存修复
    return val ?? 100;
  });
  // 精修检查点保留数量（默认3个，均匀分布；0=不保留中间检查点）
  const [keepCheckpoints, setKeepCheckpoints] = useState(cached.current?.keepCheckpoints ?? 3);

  const galleryLoaded = useRef<Set<string>>(new Set());
  const pollRef = useRef<number | null>(null);

  // 训练设置
  const [settingsVisible, setSettingsVisible] = useState(false);
  const [numThreads, setNumThreads] = useState(cached.current?.numThreads ?? 4);
  const [maxImageSize, setMaxImageSize] = useState(cached.current?.maxImageSize ?? 2000);
  const [trainIters, setTrainIters] = useState(cached.current?.trainIters ?? 3000);

  // 设备说明
  const [gpuSupported, setGpuSupported] = useState<boolean | null>(cached.current?.gpuSupported ?? null);
  const [gpuInfo, setGpuInfo] = useState(cached.current?.gpuInfo ?? '');

  // AI 智能层
  const [aiEnabled, setAiEnabled] = useState(cached.current?.aiEnabled ?? true);
  const [aiEarlyStop, setAiEarlyStop] = useState(cached.current?.aiEarlyStop ?? true);
  const [aiImageFilter, setAiImageFilter] = useState(cached.current?.aiImageFilter ?? true);
  const [aiParamAdvisor, setAiParamAdvisor] = useState(cached.current?.aiParamAdvisor ?? false);
  const [aiInfo, setAiInfo] = useState<any>(null);

  // v1.3 原生精进参数（精修）
  const [resetAlphaEvery, setResetAlphaEvery] = useState(cached.current?.resetAlphaEvery ?? 30);
  const [splitScreenSize, setSplitScreenSize] = useState(cached.current?.splitScreenSize ?? 0.05);
  const [stopScreenSizeAt, setStopScreenSizeAt] = useState(cached.current?.stopScreenSizeAt ?? 4000);
  // v1.3 原生精进参数（初训）
  const [shDegreeInterval, setShDegreeInterval] = useState(cached.current?.shDegreeInterval ?? 1000);
  const [downscaleFactor, setDownscaleFactor] = useState(cached.current?.downscaleFactor ?? 1);

  // ★ 持久缓存开关：开启时任务状态写入 localStorage（刷新/切菜单后恢复），关闭时不缓存
  const [persistEnabled, setPersistEnabled] = useState<boolean>(() => {
    try { return localStorage.getItem('OS_PERSIST_ON') !== 'false'; } catch { return true; }
  });

  // 示例图片库
  const [exampleImages, setExampleImages] = useState<string[]>(FALLBACK_EXAMPLE_IMAGES);
  const [exampleLoading, setExampleLoading] = useState(false);

  // ★ 自动持久化：关键 state 变化时写入 localStorage（受 persistEnabled 开关控制）
  useEffect(() => {
    if (!persistEnabled) return; // ★ 持久缓存关闭时不写入
    savePersistedState({
      status, taskId, progress, stepInfo, resultUrl, errorMsg, device,
      refineEnabled, refineHistory, refineIters, refineSsim, refineFreq,
      numThreads, maxImageSize, trainIters,
      aiEnabled, aiEarlyStop, aiImageFilter, aiParamAdvisor,
      gpuSupported, gpuInfo, keepCheckpoints,
      resetAlphaEvery, splitScreenSize, stopScreenSizeAt, shDegreeInterval, downscaleFactor,
    });
  }, [
    status, taskId, progress, stepInfo, resultUrl, errorMsg, device,
    refineEnabled, refineHistory, refineIters, refineSsim, refineFreq,
    numThreads, maxImageSize, trainIters, keepCheckpoints,
    aiEnabled, aiEarlyStop, aiImageFilter, aiParamAdvisor,
    gpuSupported, gpuInfo, persistEnabled,
    resetAlphaEvery, splitScreenSize, stopScreenSizeAt, shDegreeInterval, downscaleFactor,
  ]);

  // ★ 如果有缓存的进行中任务，恢复轮询（持久缓存开关关闭时不恢复）
  useEffect(() => {
    if (!cached.current) return;
    if (!persistEnabled) { cached.current = null; return; } // ★ 持久缓存关闭，丢弃缓存
    if ((cached.current.status === 'processing' || cached.current.status === 'uploading') && cached.current.taskId) {
      startPolling(cached.current.taskId);
    }
    cached.current = null; // 只恢复一次
  }, [persistEnabled]); // eslint-disable-line react-hooks/exhaustive-deps

  // 动态拉取示例图片列表（后端 /api/v1/generation/examples 读真实目录）
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setExampleLoading(true);
      try {
        const resp = await fetch(buildApiUrl('/api/v1/generation/examples'), { cache: 'no-store' });
        if (resp.ok) {
          const data = await resp.json();
          if (data?.images?.length) {
            const names = data.images.map((i: any) => i.name);
            if (!cancelled) setExampleImages(names);
            return;
          }
        }
      } catch {
        // 网络错误 → 保持兜底列表
      } finally {
        if (!cancelled) setExampleLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // ★ 跨页签导入精修：模型列表点击「导入精修」→ 自动进入精修模式
  // 设计要点：
  //   - importedModel 非 null 时自动 setRefineEnabled(true) + 设置 resultUrl 预览
  //   - 消费后立即回调 onImportConsumed 清空，避免重复触发
  //   - 不影响正常生成流程（importedModel 为 null 时什么都不做）
  //   - v1.3：若 importedModel.can_refine === false，显示明确警告并禁用"开始精修"
  //   - v1.3 P1-②：导入模型 source_step 未知，按 6000 兜底抬升 refineIters（保证 densify 窗口非空）
  useEffect(() => {
    if (!importedModel) return;
    let url: string = importedModel.result_url || '';
    if (url && url.startsWith('/')) url = `${getApiBase()}${url}`;
    if (url) {
      // ★ 关键：先设 status='completed'，再设 resultUrl 和 refineEnabled
      // 确保 refineEnabled && status === 'completed' 条件在同一渲染周期内同时为 true
      setStatus('completed');
      setResultUrl(url);
      setRefineEnabled(true);
      const canRefine = importedModel.can_refine !== false; // 缺省视为可精修（兼容老格式）
      if (canRefine) {
        setImportedRefineBlock(null);
        // 导入模型兜底：source_step 未知，按 6000 兜底（> 1.5×多数场景 3000~4000）
        if (refineIters < 6000) {
          setRefineIters(6000);
          message.info(`导入精修：已把本轮步数抬到 6000（导入模型源步数未知，兜底保证 densify 窗口非空）`);
        }
        message.success(`已导入模型「${importedModel.name}」进入精修模式`);
      } else {
        const reason = importedModel.refine_reason || '原图/COLMAP 不可用';
        setImportedRefineBlock({ model: importedModel.name, reason });
        message.warning(`已导入模型「${importedModel.name}」，但原图/COLMAP 不可用：${reason}`);
      }
    } else {
      message.warning('该模型无可用预览 URL，无法导入精修');
    }
    onImportConsumed?.();
  }, [importedModel]); // eslint-disable-line react-hooks/exhaustive-deps

  // 从示例图片库选择一张图，作为高斯训练输入加入 files（去重同名）
  const handleExampleClick = async (imageName: string) => {
    try {
      const imagePath = getExampleImageUrl(imageName);
      const response = await fetch(imagePath);
      if (!response.ok) throw new Error('图片加载失败');
      const blob = await response.blob();
      const file = new File([blob], imageName, { type: 'image/png' });
      setFiles((prev) => {
        if (prev.some((f) => f.name === imageName)) return prev;
        return [...prev, file];
      });
      galleryLoaded.current.add(imageName);
      message.success(`已添加示例图：${imageName}`);
      setGalleryVisible(false);
    } catch (err: any) {
      message.error('加载示例图片失败：' + (err?.message || '未知错误'));
    }
  };

  useEffect(() => {
    return () => { if (pollRef.current) window.clearInterval(pollRef.current); };
  }, []);

  // ── 从视频抽帧页一键导入：读取 ?frames=task_id，自动载入抽帧/抠图结果 ──
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const tid = params.get('frames');
    if (!tid) return;
    // 抽帧页传入的偏好：type=matted 用抠图图，type=raw 用原图
    let wantMatted = (params.get('type') || '') === 'matted';
    // 用户手动排除的帧集合（抽帧页 excludedIds），回退路径也尊重
    const excludedParam = params.get('excluded');
    const excludedSet = new Set<string>(
      excludedParam ? excludedParam.split(',').map((s) => s.trim()).filter(Boolean) : []
    );
    (async () => {
      try {
        const base = getApiBase();
        // 优先从 localStorage 读取（前端缓存，避免后端重启 task 丢失，且含 dropped/excluded 信息）
        let fr: any[] = [];
        try {
          const cached = localStorage.getItem('vti_to_opensplat');
          if (cached) {
            const p = JSON.parse(cached);
            if (p.taskId === tid && Array.isArray(p.frames)) {
              fr = p.frames;
              // 前端缓存优先带 importType，覆盖 URL 参数
              if (p.importType === 'matted') wantMatted = true;
              else if (p.importType === 'raw') wantMatted = false;
              if (Array.isArray(p.excludedIds)) p.excludedIds.forEach((id: string) => excludedSet.add(id));
            }
          }
        } catch { /* 忽略，回退到后端接口 */ }
        // 回退：从后端接口拉取（后端帧无 dropped 字段，需按 excludedIds 过滤）
        if (fr.length === 0) {
          const resp = await fetch(`${base}/api/v1/media/tasks/${tid}`);
          if (!resp.ok) {
            message.error('抽帧任务不存在或已过期（后端已重启），请从视频抽帧页重新送入');
            return;
          }
          const task = await resp.json();
          // 映射后端帧 → 与前端缓存结构一致（补充 matted_url / dropped）
          fr = (task.frames || []).map((f: any) => ({
            name: f.name,
            url: f.url,
            matted_url: f.matted_url || null,
            dropped: !!f.dropped || excludedSet.has(f.name),
            angle_deg: f.angle_deg,
          }));
        }
        // 按偏好选取原图或抠图图；尊重 excludedIds / dropped
        const urls: { url: string; name: string }[] = fr
          .filter((f: any) => !f.dropped && !excludedSet.has(f.name))
          .map((f: any) => {
            const u = wantMatted && f.matted_url ? f.matted_url : f.url;
            if (!u) return null;
            return { url: u.startsWith('http') ? u : `${base}${u}`, name: f.name };
          })
          .filter(Boolean) as { url: string; name: string }[];
        if (urls.length === 0) {
          message.error('该抽帧任务没有可用图片');
          return;
        }
        // 将 URL 转为 File 对象，复用现有上传链路
        const loaded: File[] = [];
        for (const it of urls) {
          try {
            const r = await fetch(it.url);
            const blob = await r.blob();
            const fn = it.name || `frame_${loaded.length}.png`;
            loaded.push(new File([blob], fn, { type: blob.type || 'image/png' }));
          } catch {
            /* 单张失败跳过 */
          }
        }
        if (loaded.length > 0) {
          setFiles(loaded);
          if (loaded.length < 8) {
            message.warning(`导入 ${loaded.length} 张，不足 8 张。高斯生成需 ≥8 张，建议回抽帧页调低模糊阈值或增大角度范围`);
          } else {
            message.success(`已从抽帧任务导入 ${loaded.length} 张（来自 video-imgs）`);
          }
        }
      } catch (e: any) {
        message.error('导入抽帧结果失败：' + (e?.message || '未知错误'));
      }
    })();
  }, []);

  const beforeUpload = (file: File) => {
    setFiles((prev) => [...prev, file]);
    return false;
  };

  const removeFile = (idx: number) => {
    setFiles((prev) => prev.filter((_, i) => i !== idx));
  };

  const startGeneration = async () => {
    if (files.length === 0) {
      message.warning('请先上传图片或视频');
      return;
    }
    // 单图无法做 3D 高斯泼溅：需要同物体不同角度的多张图才能重建
    // （COLMAP 需 ≥2 张有视差的图反算相机位姿，单图无匹配对必然失败）
    if (files.length === 1 && files[0].type.startsWith('image')) {
      message.warning(
        '单张图片无法生成 3D 高斯泼溅。请上传同物体不同角度的多张图片（建议 8~30 张）或一段环绕拍摄的视频。'
      );
      return;
    }
    // 高斯生成需 ≥8 张不同视角图（来自 video-imgs 抽帧导入时也遵循此要求）
    const imageCount = files.filter(f => f.type.startsWith('image')).length;
    if (imageCount > 0 && imageCount < 8) {
      message.warning(
        `当前仅 ${imageCount} 张图片。高斯生成需上传 ≥8 张照片（建议 8~30 张），图片越多视角越全，重建质量越高。`
      );
      return;
    }
    setStatus('uploading');
    setErrorMsg(null);
    setResultUrl(null);
    setProgress(8);

    const form = new FormData();
    files.forEach((f) => form.append('files', f));
    form.append('device', device);
    form.append('num_threads', String(numThreads));
    form.append('max_image_size', String(maxImageSize));
    form.append('iters', String(trainIters));
    // AI 智能层开关（引擎无关）
    form.append('ai_enabled', String(aiEnabled));
    form.append('ai_early_stop', String(aiEarlyStop));
    form.append('ai_image_filter', String(aiImageFilter));
    form.append('ai_param_advisor', String(aiParamAdvisor));
    // v1.3 原生精进参数（初训）
    form.append('sh_degree_interval', String(shDegreeInterval));
    form.append('downscale_factor', String(downscaleFactor));
    setAiInfo(null);

    const base = getApiBase();
    const url = `${base}/api/v1/generation/opensplat`;
    try {
      const resp = await fetch(url, { method: 'POST', body: form });
      if (!resp.ok) {
        const txt = await resp.text();
        throw new Error(txt || `HTTP ${resp.status}`);
      }
      const data = await resp.json();
      setTaskId(data.uid || data.task_id || null);
      // 记录后端 GPU 检测结果，供设置面板展示
      if (typeof data.gpu_available === 'boolean') setGpuSupported(data.gpu_available);
      if (data.gpu_info) setGpuInfo(data.gpu_info);
      if (data.device) setDevice(data.device);
      setStatus('processing');
      setProgress(5);
      startPolling(data.uid || data.task_id);
    } catch (err: any) {
      setStatus('error');
      setErrorMsg(err?.message || '提交失败');
    }
  };

  // 精修轮询：支持区分"正常训练完成"和"精修完成"
  // 任务类型判断：统一以前端后端返回的 task_type 为准（'refine' | 'train'），
  // 不再依赖调用方手动传入 isRefine 布尔，避免两类任务逻辑错位。
  const startPolling = (uid?: string) => {
    if (!uid) return;
    const base = getApiBase();
    pollRef.current = window.setInterval(async () => {
      try {
        const resp = await fetch(`${base}/api/v1/experimental/task/${uid}`);
        if (!resp.ok) return;
        const data = await resp.json();
        // ★ 权威判断：后端 task_type 字段决定是初训还是精修
        const isRefine = data?.task_type === 'refine';
        const p = data?.progress ?? data?.percent ?? 0;
        const numP = Number(p) || 0;
        // v1.3.1：进度条权威值 = max(后端 progress, step_info 的 X/Y 比率)
        //   后端 PROGRESS 解析现已修复（v1.3.1 子串匹配）；但为防任何陈旧，
        //   直接从 step_info 算 step/total 比率，永远与日志 PROGRESS=...step=X/Y 对得上。
        const stepInfoStr = data?.step_info || '';
        const stepMatch = stepInfoStr.match(/(\d+)\/(\d+)/);
        let stepPct = 0;
        if (stepMatch) {
          const cur = Number(stepMatch[1]);
          const tot = Number(stepMatch[2]);
          if (tot > 0) stepPct = Math.floor((cur * 100) / tot);
        }
        const authoritativePct = Math.max(numP, stepPct);
        setProgress((prev) => authoritativePct > 0 ? Math.max(prev, authoritativePct) : prev);
        if (stepInfoStr) setStepInfo(stepInfoStr);
        if (data?.ai) setAiInfo(data.ai);   // AI 智能层决策信息

        // ★ 精修模式：实时同步 progress + step_info + 预估时间到历史记录最后一条
        if (isRefine) {
          setRefineHistory((prev) => prev.length > 0 ? [
            ...prev.slice(0, -1),
            { ...prev[prev.length - 1], progress: Math.min(100, Math.max(0, authoritativePct)), stepInfo: stepInfoStr }
          ] : prev);
          // 调试日志：确认轮询数据正确（生产环境可移除）
          console.log('[RefinePoll] progress=', p, 'stepInfo=', stepInfo, 'full=', JSON.stringify(data).slice(0, 200));
        }

        if (data?.status === 'completed' || data?.state === 'completed') {
          if (pollRef.current) window.clearInterval(pollRef.current);
          let url: string = data.result_url || data.model_url || data.ply_url || '';
          if (url && url.startsWith('/')) url = `${getApiBase()}${url}`;
          setResultUrl(url || null);

          if (isRefine) {
            // ★ 精修成功：更新历史最后一条记录为完成状态（v1.3：展示真实指标，不再用假高斯数）
            setStatus('refined'); setProgress(100);
            const refineMetrics: Record<string, number> | null =
              (data?.metrics && typeof data.metrics === 'object') ? data.metrics : null;
            setRefineHistory((prev) => prev.length > 0
              ? [...prev.slice(0, -1), { ...prev[prev.length - 1], status: 'done', gaussians: 0, metrics: refineMetrics }]
              : prev
            );
            // v1.3 P1-② 迭代节奏：本轮完成后，自动把下一轮步数抬到 ≥ 1.5×本轮有效总步数
            //   densify 窗口 = (refine_iters - source_step)/2，source_step=上轮 effective 步数
            //   → 下一轮若继续用旧步数，窗口可能再次为负；自动抬升确保"每轮都真实加细节"
            const effN = refineMetrics?.EFFECTIVE_N || 0;
            if (effN > 0) {
              const nextRecommend = Math.min(Math.ceil(effN * 1.5), 20000); // 上限对齐滑块 max
              if (refineIters < nextRecommend) {
                setRefineIters(nextRecommend);
                message.info(`下一轮精修步数已自动抬到 ${nextRecommend.toLocaleString()}（本轮有效总步数 ${effN.toLocaleString()}，建议 ≥ 1.5×）`);
              }
            }
            // v1.3 P1-① SSIM 门禁展示：若指标里有 SSIM before/after，优先展示
            const ssimB = refineMetrics?.SSIM_BEFORE;
            const ssimA = refineMetrics?.SSIM_AFTER;
            const improved = refineMetrics?.IMPROVED;
            if (ssimB != null && ssimA != null) {
              message.success(
                improved === true
                  ? `精修完成！SSIM ${ssimB.toFixed(3)} → ${ssimA.toFixed(3)} ▲（已提升）`
                  : `精修完成！SSIM ${ssimB.toFixed(3)} → ${ssimA.toFixed(3)}（未提升，仅微调）`
              );
            } else if (refineMetrics && (refineMetrics.OUTPUT_GAUSS || 0) > (refineMetrics.SOURCE_GAUSS || 0)) {
              message.success(`精修完成！高斯 ${(refineMetrics.SOURCE_GAUSS || 0).toLocaleString()} → ${(refineMetrics.OUTPUT_GAUSS || 0).toLocaleString()}`);
            } else {
              message.success('精修完成！模型已更新（本轮未新增高斯，仅微调）');
            }
          } else {
            setStatus('completed'); setProgress(100);
          }
          // ★ 通知父级 Tabs 切换到模型列表页签（预览结果）
          onTrainingComplete?.(url || null, isRefine);
        } else if (data?.status === 'failed' || data?.state === 'failed') {
          if (pollRef.current) window.clearInterval(pollRef.current);
          const errMsg = data?.error || '生成失败';
          setErrorMsg(errMsg);

          if (isRefine) {
            // ★ 精修失败：移除历史中最后一条虚假的"进行中"记录（或标记为失败）
            setStatus('error');
            setRefineHistory((prev) => prev.length > 0
              ? [...prev.slice(0, -1), { ...prev[prev.length - 1], status: 'fail', error: errMsg }]
              : prev
            );
            message.error(`精修失败：${errMsg}`);
          } else {
            setStatus('error');
          }
        }
      } catch { /* 轮询容错 */ }
    }, 2000);
  };

  const resetAll = () => {
    if (pollRef.current) window.clearInterval(pollRef.current);
    setFiles([]); setTaskId(null); setStatus('idle'); setProgress(0);
    setResultUrl(null); setErrorMsg(null);
    setRefineEnabled(false);
    setRefineHistory([]);
    setImportedRefineBlock(null); // ★ 修复：重置时清除"导入精修被拦截"状态，避免误禁后续正常训练的精修
    clearPersistedState(); // ★ 清除持久化缓存
  };

  // ★ 持久缓存开关切换
  const togglePersist = (next: boolean) => {
    setPersistEnabled(next);
    try {
      if (next) {
        localStorage.setItem('OS_PERSIST_ON', 'true');
      } else {
        localStorage.setItem('OS_PERSIST_ON', 'false');
        clearPersistedState(); // ★ 关闭时立即清掉已有缓存，保持干净
      }
    } catch { /* ignore */ }
  };

  // ★ 迭代精修：基于当前已完成的 PLY 模型续训练（--resume）
  // 后端 /api/v1/generation/refine 接收 ply_url + 精修参数，返回新 task_uid
  const startRefine = async () => {
    if (!resultUrl) { message.warning('没有可精修的模型产物'); return; }
    if (refineHistory.length >= REFINE_MAX_ROUNDS) { message.warning(`已达上限 ${REFINE_MAX_ROUNDS} 轮`); return; }
    // v1.3：导入精修时若原图不可用，直接拦截（防御性，避免依赖 UI 禁用）
    if (importedRefineBlock) {
      message.error(`该模型原图/COLMAP 不可用，无法精修：${importedRefineBlock.reason}`);
      return;
    }

    const round = refineHistory.length + 1;
    setStatus('refining');
    setErrorMsg(null);

    try {
      const base = getApiBase();
      // 提取 resultUrl 的相对路径部分传给后端（后端用 --resume 加载 PLY）
      // resultUrl 可能是完整 URL (http://host:port/static-models/...) 或相对路径 (/static-models/...)
      let plyPath = resultUrl;
      if (plyPath.startsWith(base)) plyPath = plyPath.slice(base.length);
      if (plyPath.startsWith('/')) plyPath = plyPath.slice(1);
      const resp = await fetch(`${base}/api/v1/generation/opensplat/refine`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ply_path: plyPath,
          iters: refineIters,
          ssim_weight: refineSsim,
          split_freq: Math.round(Number(refineFreq) || 100), // 强制 int，避免浮点序列化 '100.0'
          device,
          num_threads: numThreads,
          keep_checkpoints: Math.max(0, Number(keepCheckpoints) || 3),
          // v1.3 原生精进参数（精修）：清 floater + 破大块糊斑 → 更清晰
          reset_alpha_every: Math.max(1, Number(resetAlphaEvery) || 30),
          split_screen_size: Number(splitScreenSize) || 0.05,
          stop_screen_size_at: Math.max(500, Number(stopScreenSizeAt) || 4000),
          // v1.3 商业级补齐：精修也传 max_image_size（COLMAP 重建分辨率一致）+ AI 开关（与训练设置一致）
          max_image_size: Math.max(512, Number(maxImageSize) || 2000),
          ai_enabled: aiEnabled,
          ai_early_stop: aiEarlyStop,
          ai_image_filter: aiImageFilter,
          // P1-① SSIM 质量门禁（开=精修后对比源/精修同视角 SSIM，CPU 大模型可后续关）
          ssim_gate: true,
        }),
      });
      if (!resp.ok) {
        const txt = await resp.text();
        throw new Error(txt || `HTTP ${resp.status}`);
      }
      const data = await resp.json();
      const refineUid = data.uid || data.task_id;
      if (refineUid) {
        setProgress(5); // ★ 重置进度，避免沿用上一次完成的 100% 造成闪烁
        startPolling(refineUid); // ★ 轮询内部按后端 task_type 自动识别精修任务
      }

      // 添加一条"进行中"记录到历史（status='running' 表示正在训练）
      setRefineHistory((prev) => [...prev, { round, iters: refineIters, gaussians: 0, status: 'running', progress: 0, startedAt: new Date().toISOString() }]);
    } catch (err: any) {
      setStatus('error'); // 真实失败，显示错误而非假装 completed
      setErrorMsg(err?.message || '精修提交失败');
    }
  };

  const stepClass = (s: number) => {
    if (s === 1 && (status === 'idle')) return 'os-step';
    if (s === 1 && (status !== 'idle')) return 'os-step done';
    // 步骤②：训练中=active(蓝)，训练完成/精修中/精修完成=done(绿)
    if (s === 2 && status === 'processing') return 'os-step active';
    if (s === 2 && (status === 'completed' || status === 'refining' || status === 'refined')) return 'os-step done';
    // 步骤③：有结果预览时=done
    if (s === 3 && (status === 'completed' || status === 'refining' || status === 'refined') && resultUrl) return 'os-step done';
    // 第④步：训练完成并已（或正在）精修时高亮（紫色脉冲）
    // refineEnabled=true 表示已进入精修模式（含导入精修），立即高亮
    if (s === 4 && refineEnabled && (status === 'completed' || status === 'refining' || status === 'refined')) return 'os-step active refine';
    if (s === 4 && status === 'refined') return 'os-step done refine';
    return 'os-step';
  };

  return (
    <div className="os-page">
      <div className="os-steps">
        <div className={stepClass(1)}>① 上传输入</div>
        <div className={stepClass(2)}>② 高斯训练 {device.toUpperCase()}</div>
        <div className={stepClass(3)}>③ 预览结果</div>
        <div className={stepClass(4)}>④ 迭代精修</div>
      </div>

      <div className="os-grid">
        {/* 左侧面板：根据模式动态切换 —— 正常模式=上传输入，精修模式=精修控制 */}
        {refineEnabled && (status === 'completed' || status === 'refining' || status === 'refined' || status === 'error') ? (
          /* ========== 精修模式：左侧显示精修控制面板 ========== */
          <Card
            className="os-card"
            title={
              <span>
                <ThunderboltOutlined style={{ color: '#6366f1', marginRight: 8 }} />
                迭代精修控制
              </span>
            }
            extra={
              <Button
                size="small"
                icon={<SettingOutlined />}
                onClick={() => setSettingsVisible(true)}
              >
                精修参数
              </Button>
            }
          >
            {/* 精修状态概览 */}
            <div className="os-refine-bar" style={{ marginTop: 0 }}>
              <div className="os-refine-head">
                <span className="os-refine-title">⚡ 迭代精修</span>
                <span className="os-refine-badge">第 {refineHistory.length + 1} 轮 / 上限 {REFINE_MAX_ROUNDS}</span>
              </div>

              {/* 精修参数快速预览（只读） */}
              <div className="os-refine-params">
                <div>
                  <div className="os-refine-plabel">本轮迭代</div>
                  <div className="os-refine-pval">{refineIters.toLocaleString()} 步</div>
                </div>
                <div className="os-refine-divider" />
                <div>
                  <div className="os-refine-plabel">精修强度</div>
                  <div style={{ fontWeight: 600, fontSize: 13, color: '#6d28d9' }}>⚡ 标准</div>
                </div>
                <div className="os-refine-divider" />
                <div>
                  <div className="os-refine-plabel">设备</div>
                  <div style={{ fontWeight: 600, fontSize: 13 }}><CloudServerOutlined /> {device.toUpperCase()}</div>
                </div>
              </div>

              {/* v1.3：导入精修时若原图/COLMAP 不可用，强提示并禁用开始精修 */}
              {importedRefineBlock && (
                <Alert
                  type="error"
                  showIcon
                  style={{ marginBottom: 10 }}
                  message={`导入的模型「${importedRefineBlock.model}」原图/COLMAP 不可用`}
                  description={`原因：${importedRefineBlock.reason}。开始精修已禁用。请回到「生成」页签重新训练该场景，确保 v1.3 后的模型（原图/COLMAP 已保留）才能精修。`}
                />
              )}

              {/* v1.3：densify 分裂窗口告警 —— 本轮步数 ≤ 源步数时窗口为空，仅微调不新增细节 */}
              {(() => {
                const lastRound = refineHistory[refineHistory.length - 1];
                const nextSourceStep = (lastRound && lastRound.metrics && lastRound.metrics.EFFECTIVE_N) || trainIters;
                if (refineIters <= nextSourceStep) {
                  return (
                    <Alert
                      type="warning"
                      showIcon
                      style={{ marginBottom: 10 }}
                      message={`本轮步数 ${refineIters} ≤ 源步数 ${nextSourceStep.toLocaleString()}：densify 分裂窗口为空`}
                      description={`本轮仅微调已有高斯、不新增细节。建议本轮步数 ≥ ${Math.ceil(nextSourceStep * 1.5).toLocaleString()} 以获得真实增益。`}
                    />
                  );
                }
                return null;
              })()}

              {/* 精修操作按钮 */}
              <div className="os-refine-actions">
                {status === 'error' && (
                  <Alert
                    type="error"
                    message="精修失败"
                    description={errorMsg || '请检查日志后重试'}
                    showIcon
                    style={{ marginBottom: 10 }}
                    closable
                    onClose={() => setErrorMsg('')}
                  />
                )}
                <Button
                  type={status === 'error' ? 'default' : 'primary'}
                  size="large"
                  icon={<ThunderboltOutlined />}
                  loading={status === 'refining'}
                  disabled={refineHistory.length >= REFINE_MAX_ROUNDS || !!importedRefineBlock}
                  onClick={startRefine}
                  style={{
                    flex: 1, height: 44, fontSize: 15,
                    ...(status === 'error' ? { borderColor: '#ff4d4f', color: '#ff4d4f', background: '#fff0f6' } : {}),
                  }}
                >
                  {importedRefineBlock ? '🚫 原图不可用' : status === 'refining' ? '精修训练中…' : status === 'error' ? '🔄 重试精修' : '⚡ 开始精修'}
                </Button>
              </div>
            </div>

            {/* 精修历史时间线（放在左侧面板内） */}
            <div className="os-timeline" style={{ marginTop: 16 }}>
              <div className="os-tl-title">📜 精修历史（链式累积）</div>
              <div className="os-tl-track">
                <div className="os-tl-node-wrap">
                  <div className="os-tl-node done">✓</div>
                  <div className="os-tl-label">初训</div>
                  <div className="os-tl-stats">{trainIters.toLocaleString()}步</div>
                </div>
                {refineHistory.length === 0 && (
                  <div className="os-tl-node-wrap">
                    <div className="os-tl-node current">1</div>
                    <div className="os-tl-label">精修I</div>
                    <div className="os-tl-stats">待执行</div>
                  </div>
                )}
                {refineHistory.map((h) => {
                  const isRunning = h.status === 'running';
                  const isFail = h.status === 'fail';
                  // ★ 用时累积 + 预估剩余时间
                  let elapsedStr = '';
                  let etaStr = '';
                  if (isRunning && h.startedAt) {
                    const elapsed = (Date.now() - new Date(h.startedAt).getTime()) / 1000;
                    if (elapsed < 60) elapsedStr = `${Math.floor(elapsed)}s`;
                    else if (elapsed < 3600) elapsedStr = `${Math.floor(elapsed / 60)}:${String(Math.floor(elapsed % 60)).padStart(2, '0')}`;
                    else elapsedStr = `${Math.floor(elapsed / 3600)}:${String(Math.floor((elapsed % 3600) / 60)).padStart(2, '0')}:${String(Math.floor(elapsed % 60)).padStart(2, '0')}`;
                    // 倒计时：基于 progress > 5% 后才开始预估（避免初始波动）
                    if ((h.progress || 0) > 5) {
                      const rate = (h.progress || 0) / elapsed;
                      const remainPct = Math.max(0, 100 - (h.progress || 0));
                      const etaSec = rate > 0 ? remainPct / rate : 0;
                      if (etaSec < 60) etaStr = `剩${Math.ceil(etaSec)}s`;
                      else if (etaSec < 3600) etaStr = `剩${Math.ceil(etaSec / 60)}min`;
                      else etaStr = `剩${(etaSec / 3600).toFixed(1)}h`;
                    }
                  }
                  return (
                  <div className="os-tl-node-wrap" key={h.round}>
                    <div className={`os-tl-node ${isRunning ? 'current' : isFail ? 'fail' : 'done'}`}>
                      {isRunning ? '…' : isFail ? '✕' : '✓'}
                    </div>
                    <div className="os-tl-label">
                      {h.round > 1 ? `精修${'I'.repeat(h.round)}` : '精修I'}
                    </div>
                    <div className="os-tl-stats">
                      {isFail
                        ? <span style={{ color: '#ef4444', fontSize: 11 }}>{h.error || '失败'}</span>
                        : isRunning
                          ? <>
                              {/* ★ 进度条（最小宽度 3px，确保可见） */}
                              <div style={{ width: 56, height: 5, background: '#e5e7eb', borderRadius: 3, overflow: 'hidden', margin: '2px auto' }}>
                                <div style={{ width: `${Math.max((h.progress || 0), (h.progress||0)>0?3:0)}%`, height: '100%', background: 'linear-gradient(90deg,#6366f1,#8b5cf6)', borderRadius: 3, transition: 'width .5s ease', minWidth: (h.progress||0)>0?3:0 }} />
                              </div>
                              {/* 百分比 + step信息 + 用时 + 倒计时 */}
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                                <span style={{ fontSize: 10, color: '#6366f1', fontWeight: 600 }}>{h.progress || 0}%</span>
                                {(h as any).stepInfo ? <span style={{ fontSize: 9, color: '#64748b' }}>{(h as any).stepInfo}</span> : null}
                                {elapsedStr ? <span style={{ fontSize: 9, color: '#94a3b8' }}>{elapsedStr}</span> : null}
                              </div>
                              {etaStr ? <span style={{ fontSize: 10, color: '#f59e0b', fontWeight: 500 }}>{etaStr}</span> : null}
                            </>
                          : <>
                              {h.iters.toLocaleString()}步
                              {/* v1.3：显示真实质量门禁指标（高斯/SSIM before→after），不再用假数据 */}
                              {h.metrics && (h.metrics.OUTPUT_GAUSS || 0) > 0 ? (
                                <><br /><span style={{ fontSize: 9, color: '#16a34a', fontWeight: 600 }}>
                                  高斯 {(h.metrics.SOURCE_GAUSS || 0).toLocaleString()}→{(h.metrics.OUTPUT_GAUSS || 0).toLocaleString()}
                                  {(h.metrics.OUTPUT_GAUSS || 0) > (h.metrics.SOURCE_GAUSS || 0) ? ' ▲' : ''}
                                </span></>
                              ) : null}
                              {/* P1-① SSIM 门禁指标 */}
                              {h.metrics && h.metrics.SSIM_BEFORE != null && h.metrics.SSIM_AFTER != null ? (
                                <><br /><span style={{ fontSize: 9, fontWeight: 600, color: h.metrics.IMPROVED ? '#16a34a' : '#f59e0b' }}>
                                  SSIM {Number(h.metrics.SSIM_BEFORE).toFixed(3)}→{Number(h.metrics.SSIM_AFTER).toFixed(3)}
                                  {h.metrics.IMPROVED ? ' ▲' : '（未提升）'}
                                </span></>
                              ) : null}
                            </>
                      }
                    </div>
                  </div>
                  );
                })}
              </div>
              <div className="os-refine-note">
                {refineHistory.length === 0
                  ? '暂无精修记录。调整参数后点击「开始精修」启动续训。'
                  : `已完成 ${refineHistory.length} 轮精修，还可继续 ${Math.max(0, REFINE_MAX_ROUNDS - refineHistory.length)} 轮。`}
              </div>
            </div>

            {/* 切换回初始模式的按钮 */}
            <div style={{ marginTop: 16, textAlign: 'center', display: 'flex', gap: 8, justifyContent: 'center' }}>
              <Button
                onClick={() => { setRefineEnabled(false); resetAll(); }}
                style={{ color: '#94a3b8' }}
              >
                ← 返回初始生成模式
              </Button>
              {/* 一键导入到模型库（官网绑定用） */}
              {resultUrl && (
                <Button
                  type="primary"
                  ghost
                  icon={<ExperimentOutlined />}
                  onClick={async () => {
                    try {
                      const base = getApiBase();
                      const resp = await fetch(`${base}/api/v1/experimental/opensplat/models/import`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          name: `refined_${Date.now()}.ply`,
                          source_url: resultUrl,
                          refine_rounds: refineHistory.length,
                        }),
                      });
                      if (resp.ok) {
                        message.success('已导入模型库，可在「模型列表」页签查看');
                      } else {
                        const err = await resp.json().catch(() => ({}));
                        message.warning(err.detail || '导入失败，但模型已可用');
                      }
                    } catch {
                      message.error('网络错误，模型仍可继续使用');
                    }
                  }}
                  title="将当前精修结果一键导入到模型库，方便官网随时绑定展示"
                  style={{ borderColor: '#6366f1', color: '#4338ca' }}
                >
                  📦 导入模型库
                </Button>
              )}
            </div>
          </Card>
        ) : (
          /* ========== 正常模式：左侧显示上传输入与配置（紧凑布局）========== */
          <Card
            className="os-card"
            title="输入与配置"
            extra={
              <Button
                size="small"
                icon={<SettingOutlined />}
                onClick={() => setSettingsVisible(true)}
              >
                训练设置
              </Button>
            }
          >
            {/* 上传区域：跨行大卡片，超出时内部滚动 */}
            <div
              className="os-drop"
              style={{
                marginBottom: 14,
                maxHeight: 360,
                overflowY: 'auto',
                overflowX: 'hidden',
              }}
            >
              <Upload
                multiple
                beforeUpload={beforeUpload}
                showUploadList={false}
                accept="image/*,video/*"
                style={{ width: '100%' }}
              >
                {files.length === 0 ? (
                  <div style={{ padding: '28px 12px' }}>
                    <CloudServerOutlined style={{ fontSize: 32, color: '#818cf8' }} />
                    <div style={{ marginTop: 10, fontWeight: 600, color: '#4338ca', fontSize: 14 }}>
                      点击选择图片 / 视频
                    </div>
                    <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 4 }}>
                      支持多张图片（同物体不同角度）或一段视频
                    </div>
                    <div style={{
                      marginTop: 10,
                      padding: '6px 14px',
                      borderRadius: 6,
                      background: 'linear-gradient(135deg, #fef3c7, #fde68a)',
                      border: '1px solid #f59e0b',
                      fontSize: 12,
                      color: '#92400e',
                      fontWeight: 500,
                      textAlign: 'center',
                    }}>
                      建议上传 8~30 张图片（同一物体环绕拍摄），效果最佳
                    </div>
                  </div>
                ) : (
                  <div style={{ padding: '12px' }}>
                    <div className="os-file-grid" style={{ margin: '0 auto', maxWidth: 380 }}>
                      {files.slice(0, files.length > 12 ? 11 : 12).map((f, i) => (
                        <div className="os-file-card" key={i}>
                          <div className="os-file-thumb">
                            {f.type.startsWith('video')
                              ? <CloudServerOutlined style={{ fontSize: 22, color: '#818cf8' }} />
                              : <img src={URL.createObjectURL(f)} alt={f.name} />
                            }
                          </div>
                          <div className="os-file-name" title={f.name}>{f.name}</div>
                          <Button
                            size="small"
                            type="text"
                            danger
                            className="os-file-del"
                            onClick={(e) => { e.stopPropagation(); removeFile(i); }}
                          >✕</Button>
                        </div>
                      ))}
                      {files.length > 12 && (
                        <div className="os-file-card os-file-more">
                          <div className="os-file-thumb os-file-more-thumb">
                            <div className="os-file-more-num">+{files.length - 11}</div>
                            <div className="os-file-more-sub">共 {files.length} 张</div>
                          </div>
                          <div className="os-file-name">更多…</div>
                        </div>
                      )}
                    </div>
                    <div style={{ textAlign: 'center', marginTop: 8, paddingBottom: 2 }}>
                      <Text type="secondary" style={{ fontSize: 12 }}>＋ 点击继续添加图片</Text>
                    </div>
                  </div>
                )}
              </Upload>
            </div>

            {/* 底部操作栏：设备选择 + 按钮 */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <Text strong style={{ whiteSpace: 'nowrap', fontSize: 13 }}>运行设备：</Text>
              <Segmented
                options={DEVICE_OPTIONS}
                value={device}
                onChange={(v) => setDevice(v as 'cpu' | 'gpu')}
                size="small"
                className="os-devseg"
              />
              {device === 'gpu' && gpuSupported === false && (
                <Tag color="orange" style={{ marginLeft: 4 }}>无NVIDIA，降级CPU</Tag>
              )}
              <div style={{ flex: 1 }} />
              <Button
                type="primary"
                icon={status === 'processing' ? <LoadingOutlined /> : <ExperimentOutlined />}
                loading={status === 'uploading' || status === 'processing'}
                onClick={startGeneration}
                style={{ fontWeight: 600 }}
              >
                {status === 'processing' ? `训练中…` : '开始生成'}
              </Button>
              {(status !== 'idle') && (
                <Button onClick={resetAll}>重置</Button>
              )}
            </div>
          </Card>
        ) /* end 正常模式左侧面板 */}

        {/* 右：预览（始终显示） */}
        <Card
          className="os-card"
          title="📦 高斯模型预览"
          extra={
            <Space size={8}>
              {/* ★ 持久缓存开关：控制训练任务状态是否写入 localStorage */}
              <Tooltip title={persistEnabled ? '持久缓存已开启：刷新/切换菜单后任务进度自动恢复' : '持久缓存已关闭：刷新后回到初始状态'}>
                <Button
                  size="small"
                  type={persistEnabled ? 'primary' : 'default'}
                  icon={<SaveOutlined />}
                  onClick={() => togglePersist(!persistEnabled)}
                >
                  💾 持久缓存
                </Button>
              </Tooltip>
              <Button
                icon={<PictureOutlined />}
                onClick={() => setGalleryVisible(true)}
                style={{
                  background: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)',
                  border: 'none',
                  color: 'white',
                }}
              >
                🖼️ 示例图片库
              </Button>
            </Space>
          }
        >
          {status === 'processing' && (
            <div style={{ marginBottom: 14 }}>
              <Progress percent={progress} status="active" />
              <Text type="secondary">
                OpenSplat 训练中（{device === 'cpu' ? 'CPU 较慢，请耐心等待' : 'GPU 加速中'}）…
                {stepInfo ? <span style={{ marginLeft: 8, color: '#6366f1', fontWeight: 600 }}>步 {stepInfo}</span> : null}
              </Text>
            </div>
          )}
          {status === 'error' && (
            <Alert type="error" message="生成失败" description={errorMsg || ''} showIcon style={{ marginBottom: 14 }} />
          )}
          {/* AI 智能层决策信息（早停步数 / 图片筛选统计） */}
          {aiInfo && (aiInfo.actual_steps || aiInfo.filter_rejected || aiInfo.early_stop_reason) && (
            <div className="os-ai-info">
              <div className="os-ai-title">🤖 AI 智能层报告</div>
              <div className="os-ai-items">
                {aiInfo.actual_steps && aiInfo.actual_steps !== '0' && (
                  <Tag color="green">
                    🧠 收敛早停：{aiInfo.actual_steps} 步{aiInfo.saved_ratio ? `（省 ${aiInfo.saved_ratio}% 算力）` : ''}
                  </Tag>
                )}
                {aiInfo.filter_rejected && Number(aiInfo.filter_rejected) > 0 && (
                  <Tag color="orange">
                    🖼️ 图片筛选：剔除 {aiInfo.filter_rejected} 张{aiInfo.filter_accepted ? `，保留 ${aiInfo.filter_accepted} 张` : ''}
                  </Tag>
                )}
                {aiInfo.early_stop_reason && (
                  <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 4 }}>
                    {aiInfo.early_stop_reason}
                  </Text>
                )}
              </div>
            </div>
          )}
          {resultUrl ? (
            <div className="os-preview-wrap">
              <UniversalGaussianCardV3
                modelUrl={resultUrl}
                modelFormat="ply"
                autoRotate
                showStats
                backgroundColor="#ffffff"
                title="OpenSplat 生成结果"
                onError={(e) => setErrorMsg(`高斯模型加载失败：${String(e?.message || e)}`)}
              />
            </div>
              ) : (
                <div className="os-preview-wrap" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, textAlign: 'center' }}>
                  {status === 'completed' ? (
                    <Text type="warning">生成完成，但暂无可用占位产物（mock 模式）。接入真实 openSplat 后将显示实际高斯模型。</Text>
                  ) : status === 'processing' ? (
                    <Text type="secondary">训练中，完成后自动加载…</Text>
                  ) : (
                    <Text type="secondary">上传图片并点击「开始生成」后，此处加载 3D 高斯泼溅模型。</Text>
                  )}
                </div>
              )}

              {/* 精修入口：训练完成后显示，点击切换左侧面板到精修模式 */}
              {status === 'completed' && !refineEnabled && (
                <div style={{ textAlign: 'center', marginTop: 16 }}>
                  <Button
                    type="primary"
                    size="large"
                    icon={<ThunderboltOutlined />}
                    onClick={() => {
                      // v1.3 P1-② 迭代节奏：进入精修时自动把本轮步数抬到 ≥ 1.5×source_step
                      //   - source_step 来源：上一轮 metrics.EFFECTIVE_N（精修后） 或 当前 trainIters（首轮）
                      //   - densify 窗口 = (refine_iters - source_step)/2，必须 > 0 才有新细节
                      //   - 上限 20000 对齐滑块 max，避免深链越界
                      setImportedRefineBlock(null); // 正常训练后进入精修，清除历史导入拦截
                      const lastRound = refineHistory[refineHistory.length - 1];
                      const lastEffectiveN = (lastRound && lastRound.metrics && lastRound.metrics.EFFECTIVE_N) || 0;
                      const sourceStep = lastEffectiveN || trainIters;
                      const recommended = Math.min(Math.ceil(sourceStep * 1.5), 20000);
                      if (refineIters < recommended) {
                        setRefineIters(recommended);
                        message.info(`已把本轮精修步数自动抬到 ${recommended.toLocaleString()}（建议 ≥ 1.5×源步数 ${sourceStep}），确保 densify 分裂窗口非空、每轮真实加细节`);
                      }
                      setRefineEnabled(true);
                    }}
                    style={{ borderRadius: 8, height: 44, fontSize: 14 }}
                  >
                    ⚡ 进入迭代精修模式
                  </Button>
                </div>
              )}
          </Card>

        {/* 示例图片库抽屉 */}
        <Drawer
          title="🖼️ 示例图片库"
          placement="right"
          width={800}
          open={galleryVisible}
          onClose={() => setGalleryVisible(false)}
          styles={{ body: { padding: 0 } }}
        >
          <div style={{ padding: 16 }}>
            <div className="os-examples-grid">
              {exampleImages.map((imgName) => (
                <div
                  key={imgName}
                  className={
                    'os-example-item' +
                    (files.some((f) => f.name === imgName) ? ' selected' : '')
                  }
                  onClick={() => handleExampleClick(imgName)}
                >
                  <img
                    src={getExampleImageUrl(imgName)}
                    alt={imgName}
                    className="os-example-image"
                    loading="lazy"
                    onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = 'hidden'; }}
                  />
                </div>
              ))}
            </div>
          </div>
        </Drawer>

        {/* 训练设置抽屉：用户可动态调整提升效率的参数 */}
        <Drawer
          title="⚙️ 训练设置"
          placement="right"
          width={440}
          open={settingsVisible}
          onClose={() => setSettingsVisible(false)}
        >
          <div className="os-settings">
            <div className="os-settings-desc">
              这些参数影响训练速度与质量，可动态调整以匹配你的电脑性能。修改后点击「开始生成」即生效。
            </div>

            {/* 运行设备 */}
            <div className="os-set-group">
              <div className="os-set-label">运行设备</div>
              <Segmented
                options={DEVICE_OPTIONS}
                value={device}
                onChange={(v) => setDevice(v as 'cpu' | 'gpu')}
                block
              />
              {gpuSupported === false && (
                <div className="os-set-tip warn">
                  当前设备未检测到 NVIDIA CUDA GPU，GPU 模式将自动降级为 CPU。
                </div>
              )}
              {gpuSupported === true && (
                <div className="os-set-tip ok">已检测到 NVIDIA GPU：{gpuInfo || 'CUDA 可用'}，GPU 训练速度远高于 CPU。</div>
              )}
              {gpuSupported === null && (
                <div className="os-set-tip">GPU 能力将在提交训练时由后端自动检测；本机无独立显卡时请保持 CPU。</div>
              )}
            </div>

            <Divider />

            {/* AI 智能层（引擎无关）：收敛早停省算力 + 图片前处理防失败 */}
            <div className="os-set-group">
              <div className="os-set-label">
                AI 智能层
                <Switch size="small" checked={aiEnabled} onChange={setAiEnabled} style={{ marginLeft: 8 }} />
              </div>
              <div className="os-set-ai-items">
                <div className="os-set-ai-item">
                  <span>🧠 收敛早停（省 30-60% 时间）</span>
                  <Switch size="small" checked={aiEarlyStop} disabled={!aiEnabled} onChange={setAiEarlyStop} />
                </div>
                <div className="os-set-ai-item">
                  <span>🖼️ 图片智能筛选（防失败）</span>
                  <Switch size="small" checked={aiImageFilter} disabled={!aiEnabled} onChange={setAiImageFilter} />
                </div>
                <div className="os-set-ai-item">
                  <span>🤖 参数顾问（规则/大模型分析）</span>
                  <Switch size="small" checked={aiParamAdvisor} disabled={!aiEnabled} onChange={setAiParamAdvisor} />
                </div>
              </div>
              <div className="os-set-tip">
                引擎无关的 AI 副驾驶：loss 平台期自动早停；剔除模糊/重复图；参数顾问用规则+大模型（阿里/DeepSeek）分析训练状态，给出优化建议。
              </div>
              <Button
                size="small"
                type="dashed"
                block
                icon={<SettingOutlined />}
                onClick={goToLlmlConfig}
                style={{ marginTop: 8 }}
              >
                🔑 配置 AI 模型 API（系统设置）
              </Button>
            </div>

            <Divider />

            {/* CPU 线程数 */}
            <div className="os-set-group">
              <div className="os-set-label">CPU 训练线程数</div>
              <Space style={{ width: '100%' }} align="center">
                <Slider
                  min={1}
                  max={16}
                  value={numThreads}
                  onChange={setNumThreads}
                  style={{ flex: 1 }}
                />
                <InputNumber
                  min={1}
                  max={16}
                  value={numThreads}
                  onChange={(v) => setNumThreads(Number(v) || 4)}
                  style={{ width: 70 }}
                />
              </Space>
              <div className="os-set-tip">
                线程越多越快，但过大可能爆内存。建议设为物理核心数的 1~2 倍，并留出余量给其他进程。
              </div>
            </div>

            <Divider />

            {/* 图像最大尺寸 */}
            <div className="os-set-group">
              <div className="os-set-label">特征提取图像最大边长（px）</div>
              <Space style={{ width: '100%' }} align="center">
                <Slider
                  min={800}
                  max={4000}
                  step={200}
                  value={maxImageSize}
                  onChange={setMaxImageSize}
                  style={{ flex: 1 }}
                />
                <InputNumber
                  min={800}
                  max={4000}
                  step={200}
                  value={maxImageSize}
                  onChange={(v) => setMaxImageSize(Number(v) || 2000)}
                  style={{ width: 90 }}
                />
              </Space>
              <div className="os-set-tip">
                越小越省内存/越快（对大图自动降采样），但会降低重建细节。高分辨率照片建议 2000。
              </div>
            </div>

            <Divider />

            {/* 迭代次数 */}
            <div className="os-set-group">
              <div className="os-set-label">训练迭代次数</div>
              <Space style={{ width: '100%' }} align="center">
                <Slider
                  min={1000}
                  max={30000}
                  step={1000}
                  value={trainIters}
                  onChange={setTrainIters}
                  style={{ flex: 1 }}
                />
                <InputNumber
                  min={1000}
                  max={30000}
                  step={1000}
                  value={trainIters}
                  onChange={(v) => setTrainIters(Number(v) || 3000)}
                  style={{ width: 90 }}
                />
              </Space>
              <div className="os-set-tip">
                v1.3 迭代节奏建议：初训先用 3000（较快出雏形），精修每轮步数 ≥ 1.5×源步数（如 3000→6000→12000…）逐步加细节；若一次跑到底，CPU 上 7000+ 会更久。
              </div>

              {/* v1.3 原生精进参数（初训） */}
              <Divider />
              <div className="os-set-group">
                <div className="os-set-label">SH 色彩提升间隔（越小颜色收敛越快）</div>
                <Space style={{ width: '100%' }} align="center">
                  <Slider min={300} max={2000} step={100} value={shDegreeInterval} onChange={setShDegreeInterval} style={{ flex: 1 }}
                    marks={{ 1000: '1000(推荐)' }} />
                  <InputNumber min={100} max={5000} step={100} value={shDegreeInterval} onChange={(v) => setShDegreeInterval(Number(v) || 1000)} style={{ width: 80 }} />
                </Space>
                <div className="os-set-tip">越小越早启用完整球谐色彩（颜色更丰富），但前期略增加计算。推荐 1000。</div>
                <div className="os-set-label" style={{ fontSize: 12, marginTop: 10 }}>CPU 草稿模式（输入图缩小倍数）</div>
                <Space style={{ width: '100%' }} align="center">
                  <Slider min={1} max={4} step={1} value={downscaleFactor} onChange={setDownscaleFactor} style={{ flex: 1 }}
                    marks={{ 1: '1(原图)', 2: '2', 4: '4(最快)' }} />
                  <InputNumber min={1} max={4} step={1} value={downscaleFactor} onChange={(v) => setDownscaleFactor(Number(v) || 1)} style={{ width: 70 }} />
                </Space>
                <div className="os-set-tip">输入图整体缩小 → COLMAP+训练显著加速（CPU 草稿）。越大越快但细节越少；正式出高清请用 1 并配合精修。</div>
              </div>
            </div>

            {/* 迭代精修参数（阶段 A：复用抽屉，仅初训完成后显示；后端 /refine 接口待实现，
                但参数已用真实 state 承载，阶段 C 接通后直接下发，无需重构） */}
            {refineEnabled && (
              <>
                <Divider />
                <div className="os-set-group">
                  <div className="os-set-label" style={{ color: '#4338ca' }}>⚡ 迭代精修参数（基于初训产物续训）</div>
                  <div className="os-settings-desc" style={{ background: '#f5f3ff', borderColor: '#ddd6fe' }}>
                    参数已可调整并本地保存，后端 /refine 接口就绪后「开始精修」将直接下发这些值。
                  </div>
                  {/* 迭代步数（独立 refineIters，避免污染初训 trainIters） */}
                  <div className="os-set-label" style={{ fontSize: 12, marginTop: 6 }}>本轮迭代步数</div>
                  <Space style={{ width: '100%' }} align="center">
                    <Slider min={1000} max={20000} step={1000} value={refineIters} onChange={setRefineIters} style={{ flex: 1 }} />
                    <InputNumber min={1000} max={20000} step={1000} value={refineIters} onChange={(v) => setRefineIters(Number(v) || 3000)} style={{ width: 90 }} />
                  </Space>
                  {/* SSIM 权重 */}
                  <div className="os-set-label" style={{ fontSize: 12, marginTop: 10 }}>SSIM 结构权重</div>
                  <Space style={{ width: '100%' }} align="center">
                    <Slider min={0.1} max={0.5} step={0.05} value={refineSsim} onChange={setRefineSsim} style={{ flex: 1 }} />
                    <InputNumber min={0.1} max={0.5} step={0.05} value={refineSsim} onChange={(v) => setRefineSsim(Number(v) || 0.3)} style={{ width: 70 }} />
                  </Space>
                  <div className="os-set-tip">越高越保几何结构，建议 0.2~0.4。</div>
                  {/* 分裂频率 */}
                  <div className="os-set-label" style={{ fontSize: 12, marginTop: 10 }}>分裂/剪枝频率</div>
                  <Space style={{ width: '100%' }} align="center">
                    <Slider min={20} max={200} step={10} value={refineFreq} onChange={setRefineFreq} style={{ flex: 1 }} />
                    <InputNumber min={20} max={200} step={10} value={refineFreq} onChange={(v) => setRefineFreq(Number(v) || 50)} style={{ width: 70 }} />
                  </Space>
                  <div className="os-set-tip">越密高斯增长越多但更慢，标准推荐 50。</div>
                  {/* 检查点保留数量 */}
                  <div className="os-set-label" style={{ fontSize: 12, marginTop: 10 }}>检查点保留数量</div>
                  <Space style={{ width: '100%' }} align="center">
                    <Slider min={0} max={10} step={1} value={keepCheckpoints} onChange={setKeepCheckpoints} style={{ flex: 1 }}
                      marks={{ 0: '0(不保留)', 3: '3(推荐)', 5: '5', 10: '10' }} />
                    <InputNumber min={0} max={20} step={1} value={keepCheckpoints} onChange={(v) => setKeepCheckpoints(Number(v) || 3)} style={{ width: 70 }} />
                  </Space>
                  <div className="os-set-tip">精修过程中保留的中间模型数量（均匀分布）。设为3表示只保存开始、中间、结束三个关键节点，避免产生大量无用中间模型。设为0则不保留中间检查点（仅最终产物）。</div>
                  {/* v1.3 原生精进参数（受 densify 窗口门控，窗口内生效） */}
                  <div className="os-set-label" style={{ fontSize: 12, marginTop: 10 }}>opacity 重置频率（清 floater）</div>
                  <Space style={{ width: '100%' }} align="center">
                    <Slider min={5} max={100} step={5} value={resetAlphaEvery} onChange={setResetAlphaEvery} style={{ flex: 1 }}
                      marks={{ 30: '30(推荐)' }} />
                    <InputNumber min={1} max={200} step={5} value={resetAlphaEvery} onChange={(v) => setResetAlphaEvery(Number(v) || 30)} style={{ width: 70 }} />
                  </Space>
                  <div className="os-set-tip">每隔 N 次 refine 重置过自信 opacity，清除漂浮的"糊斑"高斯。越小清得越勤，越小显花。推荐 30。</div>
                  <div className="os-set-label" style={{ fontSize: 12, marginTop: 10 }}>大块高斯屏幕占比分裂阈值</div>
                  <Space style={{ width: '100%' }} align="center">
                    <Slider min={0.02} max={0.15} step={0.01} value={splitScreenSize} onChange={setSplitScreenSize} style={{ flex: 1 }}
                      marks={{ 0.05: '0.05(推荐)' }} />
                    <InputNumber min={0.01} max={0.5} step={0.01} value={splitScreenSize} onChange={(v) => setSplitScreenSize(Number(v) || 0.05)} style={{ width: 70 }} />
                  </Space>
                  <div className="os-set-tip">把占据屏幕超此比例的大块高斯分裂成小块 → 直接破开"糊成一团"的区域，更清晰。推荐 0.05（5% 屏幕）。</div>
                  <div className="os-set-label" style={{ fontSize: 12, marginTop: 10 }}>停止按屏幕占比分裂的步数</div>
                  <Space style={{ width: '100%' }} align="center">
                    <Slider min={1000} max={8000} step={500} value={stopScreenSizeAt} onChange={setStopScreenSizeAt} style={{ flex: 1 }}
                      marks={{ 4000: '4000(推荐)' }} />
                    <InputNumber min={500} max={20000} step={500} value={stopScreenSizeAt} onChange={(v) => setStopScreenSizeAt(Number(v) || 4000)} style={{ width: 90 }} />
                  </Space>
                  <div className="os-set-tip">超过该步数后不再按屏幕占比分裂大块高斯（可避免后期过度分裂）。推荐 4000。</div>
                </div>
              </>
            )}

            <Divider />

            <div className="os-set-actions">
              <Button type="primary" onClick={() => setSettingsVisible(false)}>完成</Button>
              <Button onClick={() => { setNumThreads(4); setMaxImageSize(2000); setTrainIters(3000); setRefineIters(3000); setRefineSsim(0.3); setRefineFreq(100); setKeepCheckpoints(3); setResetAlphaEvery(30); setSplitScreenSize(0.05); setStopScreenSizeAt(4000); setShDegreeInterval(1000); setDownscaleFactor(1); }}>
                恢复默认
              </Button>
            </div>
          </div>
        </Drawer>
      </div>
    </div>
  );
};

export default OpenSplatGeneration;
