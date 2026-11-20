/**
 * 模型格式转换工具 v3.0
 * 聚焦 JSON+WebP 流式格式（SOG 非打包模式），这是所有模型流式加载最可靠的方式
 * 异步后台上传 + 实时进度轮询 + 内联预览 + localStorage 持久化
 *
 * 格式转换核心引擎：@playcanvas/splat-transform@3.10.0（官方最新，根目录统一依赖）
 *   - 开源地址：https://github.com/playcanvas/splat-transform
 *   - 将 GSplat 数据通过 Google libwebp WASM 编码为 WebP 纹理
 *   - libwebp 开源地址：https://github.com/webmproject/libwebp
 *   - 输出格式：SOG 非打包模式 → meta.json + .webp 纹理文件；LOD 流式 → lod-meta.json + 分块目录
 *
 * 核心设计理念：
 * - 默认目标格式始终为"自动转流式渲染"（JSON+WebP），全局只有一个核心转换方向
 * - 支持从文件上传、模型库、本地目录三种来源
 * - 界面紧凑无浪费空间
 */
import React, { useState, useEffect, useCallback, useRef } from 'react';
import UnifiedTable from '@/admin/components/UnifiedTable';
import { Upload, Button, Select, Space, Tag, Progress, Typography, Empty, Tooltip, Modal, List, Alert, Divider, Drawer, theme } from 'antd';
import { message } from '@/shared/message';
import {
  InboxOutlined, SwapOutlined, DownloadOutlined,
  CheckCircleOutlined, CloseCircleOutlined, LoadingOutlined,
  ClockCircleOutlined, FileTextOutlined, DeleteOutlined, WarningOutlined,
  DatabaseOutlined, EyeOutlined, FolderOpenOutlined, StopOutlined,
  PauseCircleOutlined, PlayCircleOutlined, ExperimentOutlined, ReloadOutlined,
} from '@ant-design/icons';
import { axiosInstance } from '@/admin/core/providers';
import { modelApi } from '@/admin/modules/model/api';
import { useResolvedViewerBase } from '@/core/template/useResolvedViewerBase';
import LodConvertPanel from './LodConvertPanel';
import { tf } from '@/i18n/dict';

const { Text } = Typography;
const { Option } = Select;

/* ========== 仅保留核心目标格式 ========== */
const FORMAT_OPTIONS = [
  { value: 'auto',    label: tf('🔄 自动转流式'), desc: 'GSplat → meta.json + .webp（推荐，全部模型都用这个）', color: '#52c41a' },
  { value: 'sog-lod', label: tf('分级 LOD（流式）'), desc: '官方流式分级：粗25% → 中60% → 完整100%，引擎先载最粗层秒出首帧。≥100万点大模型建议选这个', color: '#fa8c16' },
  { value: 'sog',     label: 'SOG',            desc: '超压缩打包格式',                                        color: '#eb2f96' },
  { value: 'ply',     label: 'PLY',            desc: '标准点云',                                              color: '#52c41a' },
  { value: 'compressed.ply', label: 'C-PLY',   desc: '压缩点云',                                              color: '#13c2c2' },
  { value: 'spz',     label: 'SPZ',            desc: 'SuperSplat 压缩格式',                                   color: '#2f54eb' },
  { value: 'glb',     label: 'GLB',            desc: 'glTF 二进制',                                           color: '#1677ff' },
  { value: 'html',    label: tf('独立查看器'),      desc: '生成独立 HTML 页面',                                    color: '#1677ff' },
  { value: 'webp',    label: tf('WEBP 截图'),       desc: 'GPU 离线渲染为图像',                                    color: '#eb2f96' },
];

/* ========== 支持的 GSplat 源格式 ========== */
const GSPLAT_FORMATS = ['ply', 'spz', 'sog', 'splat', 'compressed.ply', 'ksplat'];

interface OutputFile {
  name: string;
  size: number;
  size_mb: number;
  path: string;
  mtime: string;
}

interface ConvertRecord {
  id: string;
  fileName: string;
  sourceFormat: string;
  targetFormat: string;
  fileSize: string;
  // 'error' 是早期落库的失败态字面值，后端现写 'failed'；保留在联合里，
  // 否则下面的 `status === 'error'` 判据会被 tsc 判成永不成立（TS2367）而成为死代码。
  status: 'pending' | 'queued' | 'converting' | 'running' | 'paused' | 'completed' | 'partial' | 'failed' | 'error' | 'waiting';
  progress: number;
  message: string;
  /** 失败归类（后端给）：memory=内存不足可重试 / interrupted=服务中断可重试 / error=真错误 */
  failureKind?: 'memory' | 'orphan' | 'interrupted' | 'error';
  outputPath?: string;
  modelId?: string;
  startedAt?: string;
  outputFiles?: OutputFile[];
  taskDir?: string;
  generatedCount?: number;
  expectedCount?: number;
  taskId?: string;
  createdAt: string;
  elapsed?: string;
  // ★ 2026-11-04（用户诉求）：高斯点数 / 档位 / 分块碎片数（后端按产物 lod-meta.json 反算）
  gaussians?: number;
  lodLevels?: number;
  lodLevelCounts?: number[];
  lodChunkCounts?: number[];
  lodChunkTotal?: number;
  chunkTier?: string;
  lodChunkK?: number;
  lodChunkExtent?: number;
}

/**
 * ★ 时间解析统一入口（修复「刚完成却显示 8 小时前」）：
 * 后端 DB 的 created_at/updated_at 是 UTC 裸时间（无时区后缀，如 2026-10-10T13:58:51），
 * JS new Date() 会把无时区 ISO 串当【本地时间】→ 全体偏差时区偏移（UTC+8 下正好 8 小时）。
 * 规则：形如 YYYY-MM-DDTHH:MM:SS（含毫秒变体）且无 Z/±hh:mm 后缀 → 视为 UTC 补 'Z'；
 * 其余（含 'Z'、含 ± 偏移、或本地 toLocaleString 格式）原样解析。
 */
function parseConvertTs(t: string): Date {
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(t.trim())) {
    return new Date(t.trim() + 'Z');
  }
  return new Date(t);
}

/** ★ 2026-11-03：按**服务端真实起点**算“已运行”。此前用页面打开时刻计时（刷新即归零）。
 *  ★ 2026-11-03（#62 展示准确性）：等待执行的任务（queued/waiting/paused）并没有在干活，
 *    再叫「已运行」会把排队 1 小时演成转换 1 小时（实测冰河期等建造槽位即此情形）。 */
function fmtElapsedSince(iso?: string, status?: ConvertRecord['status']): string {
  if (!iso) return '';
  const t = parseConvertTs(iso).getTime();
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.floor((Date.now() - t) / 1000));
  const prefix = status === 'paused' ? '已暂停'
    : (status === 'queued' || status === 'waiting' || status === 'pending') ? '已等待'
      : '已运行';
  if (s >= 3600) return `${prefix} ${Math.floor(s / 3600)}小时${Math.floor((s % 3600) / 60)}分`;
  if (s >= 60) return `${prefix} ${Math.floor(s / 60)}分${s % 60}秒`;
  return `${prefix} ${s}秒`;
}

/** 真实转换链路（不是「源格式 ⇒ 目标格式」两截）。
 *  后端 LOD 管线：SOG/SPZ/JSON →（归一化）**PLY** →（逐档抽稀 + GPU 栅格化）**LOD-SOG**；
 *  碰撞：lod-meta/meta.json →（体素化）**碰撞体**；流式：SOG → **meta.json 纹理**。
 *  之前直接拿 source_format ⇒ target_format 拼，SOG 直接跳到 LOD-SOG、JSON 变成"碰撞体"，
 *  中间的 PLY 完全看不见，所以看起来"格式对不上"。 */
function formatChain(r: ConvertRecord): string[] {
  const src = String(r.sourceFormat || '').toLowerCase();
  const tf = String(r.targetFormat || '').toLowerCase();
  const tid = String(r.taskId || '');
  const srcLabel = src && src !== 'unknown' ? src.toUpperCase() : '';
  if (tf.includes('collision') || tid.startsWith('auto-col-')) {
    return ['meta.json', '碰撞体'];
  }
  if (tf.includes('lod') || tid.startsWith('auto-lod-') || tid.startsWith('batch-lod-')) {
    // ★ 2026-11-09（用户诉求）：链路末段显示为 **LOD**，不再写 "LOD-SOG"
    //   （产物本质是 lod-meta.json + 分块，后缀 -sog 只是内部 stream_format 取值，易让人误解格式）
    return [srcLabel || '未知', 'PLY', 'LOD'];
  }
  if (tf === 'streaming' || tf === 'auto') {
    return [srcLabel || '未知', '流式 SOG'];
  }
  return [srcLabel || '未知'];
}

/** 高斯点数人类可读：≥1亿→X.XX亿；≥1万→X.X万；否则原样（千分位）。 */
function fmtGauss(n?: number): string {
  if (!n || n <= 0) return '—';
  if (n >= 1e8) return `${(n / 1e8).toFixed(2)}亿`;
  if (n >= 1e4) return `${(n / 1e4).toFixed(1)}万`;
  return n.toLocaleString();
}

const ModelConvertPage: React.FC = () => {
  const FORMAT_STORAGE_KEY = 'web3d-model-convert-target-format';
  const [targetFormat, setTargetFormat] = useState(() => {
    try { return localStorage.getItem(FORMAT_STORAGE_KEY) || 'auto'; } catch { return 'auto'; }
  });
  // ★ 格式选择持久化：切换时立即保存
  const handleFormatChange = (val: string) => {
    setTargetFormat(val);
    try { localStorage.setItem(FORMAT_STORAGE_KEY, val); } catch { /* ignore */ }
  };

  // ★ 当前生效 LOD 转换参数概览：让操作员一眼看到 chunk/比例/超时配置，避免盲跑
  //   失败任务（截图案例：超时 60 分钟）往往源于此参数不匹配场景规模
  const [lodCfg, setLodCfg] = useState<any>(null);
  // ★ 抽屉开关：点击顶部 ParamBar 的「LOD 当前参数」标签触发
  const [showLodDrawer, setShowLodDrawer] = useState(false);

  // 抽成函数：mount + Drawer 关闭后都可重拉，保证顶部概览与抽屉保存值一致
  const loadLodCfg = useCallback(() => {
    fetch('/api/v1/settings/lod-convert-defaults')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d?.value) setLodCfg(d.value); })
      .catch(() => { /* 接口不可用时静默，不影响主流程 */ });
  }, []);

  useEffect(() => { loadLodCfg(); }, [loadLodCfg]);

  const [fileList, setFileList] = useState<any[]>([]);
  const [records, setRecords] = useState<ConvertRecord[]>([]);
  /** 当前可用内存（MB）：页面顶部展示，配合"内存不足"失败让原因自证（LOD 闸门 ≥5GB） */
  const [memAvailMb, setMemAvailMb] = useState<number | null>(null);
  const [libraryModalOpen, setLibraryModalOpen] = useState(false);
  const [libraryModels, setLibraryModels] = useState<any[]>([]);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [retryLoading, setRetryLoading] = useState<string | null>(null);
  const [selectedLibraryModels, setSelectedLibraryModels] = useState<string[]>([]);
  const [previewRecord, setPreviewRecord] = useState<ConvertRecord | null>(null);
  const [previewVisible, setPreviewVisible] = useState(false);
  const [localPathModal, setLocalPathModal] = useState(false);
  const [localScanResults, setLocalScanResults] = useState<any[]>([]);
  const [localScanLoading, setLocalScanLoading] = useState(false);
  const [localSelectedFile, setLocalSelectedFile] = useState<string | null>(null);
  const [showAllInLibrary, setShowAllInLibrary] = useState(false);
  // ★ 大文件串行开关（后端默认开启防 OOM；客户可关闭改并行自行权衡风险）
  const [serializeLarge, setSerializeLarge] = useState(true);
  const SERIALIZE_LOCK_KEY = 'web3d-model-convert-serialize-large';

  const pollTimers = useRef<Map<string, NodeJS.Timeout>>(new Map());
  // ★ 2026-10-31 审查修复：startPolling 的 deps 是 []，直接读闭包里的 records 拿到的是
  //   首帧空数组 ⇒ wasRunning 恒 false ⇒「转换完成」提示从来不弹（用户以为页面卡住）。
  //   用 ref 镜像最新 records，轮询回调里按 ref 判断本次是不是「从运行中变为终态」。
  const recordsRef = useRef<ConvertRecord[]>([]);
  const allModels = useRef<any[]>([]);
  const { token } = theme.useToken();

  // ========== 轮询 ==========
  const startPolling = useCallback((recordId: string, taskId: string, silent = false) => {
    const old = pollTimers.current.get(recordId);
    if (old) clearInterval(old);

    const startTime = Date.now();
    let currentInterval = 5000;

    const pollOnce = async () => {
      try {
        const res = await axiosInstance.get(`/settings/model-convert/status/${taskId}`, { timeout: 8000 });
        const data = res.data as any;
        const elapsed = Math.floor((Date.now() - startTime) / 1000);
        const elapsedStr = elapsed >= 60 ? `${Math.floor(elapsed / 60)}分${elapsed % 60}秒` : `${elapsed}秒`;

        const rec = recordsRef.current.find((x) => x.id === recordId);
        if (data.status === 'completed') {
          clearInterval(timer);
          pollTimers.current.delete(recordId);
          const resolvedTargetFormat = data.format || data.target_format || data.targetFormat || '';
          const resolvedOutputPath = data.outputPath || data.output_path || '';
          setRecords(prev => prev.map(r =>
            r.id === recordId ? {
              ...r, status: 'completed', progress: 100,
              message: data.message || '转换完成',
              outputPath: resolvedOutputPath,
              outputFiles: data.outputFiles || r.outputFiles,
              taskDir: data.taskDir || (resolvedOutputPath ? resolvedOutputPath.replace(/meta\.json$/, '') : r.taskDir),
              targetFormat: resolvedTargetFormat || r.targetFormat,
              elapsed: `耗时 ${elapsedStr}`,
            } : r
          ));
          // ★ 只对"本轮轮询期间从运行中变为完成"的任务弹窗
          //   loadHistory 加载的已完成记录不弹（避免每次刷新都弹）
          const wasRunning = rec?.status === 'converting' || rec?.status === 'running';
          if (wasRunning) {
            message.success({ content: `转换完成: ${data.message || ''}`, key: `convert-ok-${taskId}`, duration: 3 });
          }
          return;
        }
        if (data.status === 'failed') {
          clearInterval(timer);
          pollTimers.current.delete(recordId);
          setRecords(prev => prev.map(r =>
            r.id === recordId ? {
              ...r, status: 'failed', progress: 0,
              message: data.message || '转换失败', elapsed: `耗时 ${elapsedStr}`,
            } : r
          ));
          // ★ 仅对非预期性失败（非 OOM/内存不足）弹出提示；OOM 等资源限制已在表格行内显示详情
          //   silent=true（loadHistory 历史轮询）不弹：用户没在跟踪这个任务，不应每次刷新都弹错
          const msg = data.message || '';
          const isOom = /oom|内存不足|0xC0000006/i.test(msg);
          if (!silent) {
            if (!isOom) {
              message.error(`转换失败: ${msg}`);
            } else {
              message.warning(`转换因内存不足终止（${rec?.fileName ?? ''}）`);
            }
          }
          return;
        }
        // ★ 按状态分别处理（queued/paused 保持原状态，不误转为 converting）
        if (data.status === 'queued') {
          setRecords(prev => prev.map(r =>
            r.id === recordId ? {
              ...r, status: 'queued', progress: 0,
              message: data.message || '排队等待中...', elapsed: `已排队 ${elapsedStr}`,
            } : r
          ));
        } else if (data.status === 'paused') {
          setRecords(prev => prev.map(r =>
            r.id === recordId ? {
              ...r, status: 'paused', progress: data.progress || 0,
              message: data.message || '已暂停', elapsed: `已暂停 ${elapsedStr}`,
            } : r
          ));
        } else {
          const pct = data.progress || 0;
          setRecords(prev => prev.map(r =>
            r.id === recordId ? {
              ...r, status: 'converting', progress: pct,
              message: data.message || '转换中...', elapsed: `已运行 ${elapsedStr}`,
              outputFiles: data.output_files || data.outputFiles || r.outputFiles,
              taskDir: data.output_path || data.outputPath || data.taskDir || r.taskDir,
              // ★ 后端用 snake_case（generated_count），兼容两种命名
              generatedCount: data.generated_count ?? data.generatedCount ?? r.generatedCount,
              expectedCount: data.expected_count ?? data.expectedCount ?? r.expectedCount,
            } : r
          ));
        }

        const elapsedMs = Date.now() - startTime;
        if (elapsedMs > 10 * 60 * 1000 && currentInterval !== 30000) {
          currentInterval = 30000;
          clearInterval(timer);
          timer = setInterval(pollOnce, currentInterval);
          // ★ 关键：间隔变化后同步更新 map 中的引用，否则后续取消/停止清不掉真实运行的定时器
          pollTimers.current.set(recordId, timer);
        } else if (elapsedMs > 2 * 60 * 1000 && currentInterval !== 10000) {
          currentInterval = 10000;
          clearInterval(timer);
          timer = setInterval(pollOnce, currentInterval);
          pollTimers.current.set(recordId, timer);
        }
      } catch { /* 轮询失败等下次 */ }
    };

    let timer = setInterval(pollOnce, currentInterval);
    pollTimers.current.set(recordId, timer);
  }, []);

  useEffect(() => {
    let alive = true;
    axiosInstance.get('/settings/model-convert/system-memory', { timeout: 5000 })
      .then((r) => { if (alive) setMemAvailMb(Number((r.data as { availableMb?: number })?.availableMb) || null); })
      .catch(() => { /* 忽略：拿不到就不显示 */ });
    return () => { alive = false; };
  }, []);

  // ========== 数据持久化 ==========
  const STORAGE_KEY = 'model_convert_records_v3';

  const loadHistory = useCallback(async () => {
    try {
      const res = await axiosInstance.get('/settings/model-convert/history', { timeout: 10000 });
      const dbRecords: ConvertRecord[] = (res.data || []).map((r: any) => ({
        id: r.taskId || r.id || '',
        fileName: r.fileName || r.file_name || '',
        sourceFormat: r.sourceFormat || r.source_format || '',
        targetFormat: r.targetFormat || r.target_format || (r.outputPath?.toLowerCase()?.includes('meta.json') ? 'auto' : ''),
        // ★ 2026-11-03：关联的模型 id（auto-lod/批量路径有）。有它说明**已完成原地入库**，
        //   前台会自动按新 URL 加载 LOD，无需再点「导入模型库」。
        modelId: r.modelId || r.model_id || '',
        startedAt: r.started_at || r.startedAt || '',
        fileSize: r.fileSize || r.file_size || '',
        // ★ 修复：完整映射所有后端状态，不再把 queued/converting/running/paused 误映射为 completed
        status: (
          r.status === 'completed' ? 'completed' :
          r.status === 'failed' ? 'failed' :
          r.status === 'queued' ? 'queued' :
          r.status === 'paused' ? 'paused' :
          r.status === 'running' || r.status === 'converting' ? 'converting' :
          'pending'
        ) as ConvertRecord['status'],
        progress: r.progress || (r.status === 'completed' ? 100 : 0),
        message: r.message || '',
        failureKind: (r.failureKind || r.failure_kind || undefined) as ConvertRecord['failureKind'],
        outputPath: r.outputPath || r.output_path || '',
        taskId: r.taskId || r.task_id || r.id,
        createdAt: r.createdAt || r.created_at || '',
        generatedCount: r.generated_count ?? r.generatedCount,
        expectedCount: r.expected_count ?? r.expectedCount,
        // ★ 2026-11-04：高斯点数 / 档位 / 分块碎片（后端按产物 lod-meta.json 反算，可能缺省）
        gaussians: r.gaussians ?? undefined,
        lodLevels: r.lodLevels ?? r.lod_levels ?? undefined,
        lodLevelCounts: r.lodLevelCounts ?? r.lod_level_counts ?? undefined,
        lodChunkCounts: r.lodChunkCounts ?? r.lod_chunk_counts ?? undefined,
        lodChunkTotal: r.lodChunkTotal ?? r.lod_chunk_total ?? undefined,
        chunkTier: r.chunkTier ?? r.chunk_tier ?? undefined,
        lodChunkK: r.lodChunkK ?? r.lod_chunk_k ?? undefined,
        lodChunkExtent: r.lodChunkExtent ?? r.lod_chunk_extent ?? undefined,
      }));

      const localRecords: ConvertRecord[] = [];
      // ★ 也收集已完成的本地记录（用于覆盖 DB 中过期的 running 状态）
      const localCompletedMap = new Map<string, ConvertRecord>();
      try {
        const saved = localStorage.getItem(STORAGE_KEY);
        if (saved) {
          const parsed = JSON.parse(saved) as ConvertRecord[];
          for (const r of parsed) {
            if (r.status === 'converting' || r.status === 'queued' || r.status === 'paused') {
              localRecords.push({ ...r, message: tf('页面刷新，尝试恢复...') });
            } else if ((r.status === 'completed' || r.status === 'failed') && r.taskId) {
              localCompletedMap.set(r.taskId, r);
            }
          }
        }
      } catch { /* ignore */ }

      // ★ 用 taskId 去重 + 本地已完成记录覆盖 DB 过期状态
      const merged: ConvertRecord[] = [];
      const seenTaskIds = new Set<string>();

      for (const dbR of dbRecords) {
        const tid = dbR.taskId ?? '';
        seenTaskIds.add(tid);
        // 如果本地有同一任务的已完成/失败记录，用本地的（更准确）
        const localDone = localCompletedMap.get(tid);
        if (localDone && (localDone.status === 'completed' || localDone.status === 'failed')) {
          merged.push(localDone);
        } else {
          merged.push(dbR);
        }
      }
      // 补充 DB 中没有的活跃任务
      for (const lr of localRecords) {
        if (lr.taskId && !seenTaskIds.has(lr.taskId)) {
          seenTaskIds.add(lr.taskId);
          merged.push(lr);
        }
      }
      // ★ 排序：运行中/排队/暂停的任务置顶，已完成/失败按时间倒序
      merged.sort((a, b) => {
        const order: Record<string, number> = { converting: 0, queued: 1, paused: 2, pending: 3, failed: 4, completed: 5 };
        const oa = order[a.status] ?? 5;
        const ob = order[b.status] ?? 5;
        if (oa !== ob) return oa - ob;
        return parseConvertTs(b.createdAt).getTime() - parseConvertTs(a.createdAt).getTime();
      });
      setRecords(merged);

      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(merged)); } catch { /* ignore */ }

      // ★ 修复：给所有活跃状态记录重启轮询（DB 加载的 running/queued/paused + localStorage）
      //   之前只给 localStorage 重启，导致刷新后 DB 中的运行中任务进度永远冻结
      const allActive = [
        ...dbRecords.filter(r => r.status === 'converting' || r.status === 'queued' || r.status === 'paused'),
        ...localRecords,
      ];
      for (const r of allActive) {
        // ★ 加载历史时静默轮询：用户没在跟踪，不应每次刷新都把历史超时任务弹一次"转换失败"
        if (r.taskId) startPolling(r.id, r.taskId, true);
      }
    } catch {
      try {
        const saved = localStorage.getItem(STORAGE_KEY);
        if (saved) {
          const parsed = JSON.parse(saved) as ConvertRecord[];
          const fixed = parsed.map(r =>
            r.status === 'converting'
              ? { ...r, status: 'failed' as const, progress: 0, message: tf('后端不可用，任务状态丢失') }
              : r
          );
          setRecords(fixed);
        }
      } catch { /* ignore */ }
    }
  }, [STORAGE_KEY, startPolling]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  // 同步后端大文件串行开关状态（刷新页面后保持客户上次选择）
  useEffect(() => {
    const saved = (() => { try { return localStorage.getItem(SERIALIZE_LOCK_KEY); } catch { return null; } })();
    if (saved !== null) setSerializeLarge(saved === '1');
    axiosInstance.get('/settings/model-convert/serialize-large')
      .then((r: any) => {
        const v = !!r?.data?.serialize_large;
        setSerializeLarge(v);
        try { localStorage.setItem(SERIALIZE_LOCK_KEY, v ? '1' : '0'); } catch { /* ignore */ }
      })
      .catch(() => { /* 接口不可用时保留本地值 */ });
  }, []);

  // 切换大文件串行开关 → 同步后端
  const handleToggleSerialize = async (next: boolean) => {
    setSerializeLarge(next);
    try { localStorage.setItem(SERIALIZE_LOCK_KEY, next ? '1' : '0'); } catch { /* ignore */ }
    try {
      await axiosInstance.post('/settings/model-convert/serialize-large', { enabled: next });
    } catch (err: any) {
      message.error(`切换失败: ${err?.response?.data?.detail || err.message}`);
      // 失败回滚
      setSerializeLarge(!next);
    }
  };

  useEffect(() => {
    recordsRef.current = records;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(records)); } catch { /* ignore */ }
  }, [records]);

  useEffect(() => {
    return () => {
      pollTimers.current.forEach(t => clearInterval(t));
      pollTimers.current.clear();
    };
  }, []);

  const fetchLibraryModels = useCallback(async () => {
    setLibraryLoading(true);
    try {
      // ★ 复用 modelApi.getList（与 /admin/models 一致），避免独立 axios 路径差异
      // 注意：IModelListParams 用 camel(pageSize)，modelApi 层负责转 snake 下发后端
      const res = await modelApi.getList({ page: 1, pageSize: 200 });
      const body = res.data as any;
      allModels.current = body.data || [];
      // 显示所有可转换为流式格式的 GSplat 模型（含已转换过的，后者标记"已转"不可选）
      const convertible = allModels.current.filter((m: any) =>
        GSPLAT_FORMATS.includes((m.format || '').toLowerCase())
      );
      setLibraryModels(convertible);
    } catch {
      message.error(tf('加载模型列表失败'));
    } finally {
      setLibraryLoading(false);
    }
  }, []);

  // ★ 续传补全：对 partial 状态任务复用原 input 重新转换
  const handleRetry = useCallback(async (taskId: string, fileName?: string) => {
    setRetryLoading(taskId);
    try {
      const res = await axiosInstance.post(`/settings/model-convert/retry/${taskId}`);
      if (res.data?.success) {
        message.success(`已启动续传: ${fileName || taskId}`);
        await loadHistory();
      } else {
        message.error(res.data?.message || '续传启动失败');
      }
    } catch (e: any) {
      message.error(`续传失败: ${e?.response?.data?.detail || e?.message || '未知错误'}`);
    } finally {
      setRetryLoading(null);
    }
  }, []);

  // ★ 打开转换目录（系统文件管理器）
  const handleOpenDir = useCallback(async (taskId: string) => {
    try {
      const res = await axiosInstance.get(`/settings/model-convert/open-dir/${taskId}`);
      if (res.data?.success) {
        message.success(tf('已打开文件夹'));
      } else {
        message.error(res.data?.message || '打开文件夹失败');
      }
    } catch (e: any) {
      message.error(`打开失败: ${e?.response?.data?.detail || e?.message}`);
    }
  }, []);

  // 切换显示全部/仅可转换
  const filteredLibraryModels = showAllInLibrary
    ? allModels.current
    : libraryModels;
  // ★ 是否已是 LOD 流式（2026-10-10 修订）：只有升级到 lod-sog 才算「已转」不可再选；
  //   单文件流式（meta.json/SOG 包）允许再转 —— LOD 是最终形态，转换后原地升级原型。
  const isLodModel = (m: any) =>
    (m as any).streamFormat === 'lod-sog' || !!m.has_lod || !!m.hasLod ||
    (m as any).stream_format === 'lod-sog' ||
    /lod-meta\.json/i.test(m.stream_url || m.streamUrl || '');
  const canConvert = (m: any) => {
    const fmt = (m.format || '').toLowerCase();
    if (!GSPLAT_FORMATS.includes(fmt)) return false; // 不可转换的格式
    if (isLodModel(m)) return false;                 // 已是 LOD → 无需再转
    return true;                                     // 静态源 / 单文件流式 → 均可转 LOD
  };
  /** 判断模型是否已转换过流式格式（现口径 = 已是 LOD） */
  const isAlreadyConverted = (m: any) => isLodModel(m);

  // ========== 提交转换 ==========
  const submitConvert = async (file: File, ext: string, autoLod: boolean = true) => {
    const recordId = Date.now().toString() + Math.random().toString(36).slice(2);
    const sizeMB = file.size / (1024 * 1024);
    // ★ 大文件动态提醒（2026-10-09 重构）：不再写死 50MB——按本机真实内存动态决策。
    //   估算峰值 = 体积 × 10（CPU 解码保守上界）；仅当峰值可能吃紧（> 可用内存 60%）
    //   或文件 > 1GB 时才弹确认。16GB 机器转 80MB~1GB 模型不应再误弹窗。
    const estPeakMB = Math.round(sizeMB * 10);
    let totalMB = 16 * 1024;   // 接口异常兜底：按 16GB 机器评估
    let availableMB = 8 * 1024;
    try {
      const memRes = await axiosInstance.get('/settings/model-convert/system-memory', { timeout: 3000 });
      const mem: any = memRes?.data;
      if (mem?.availableMb > 0) {
        totalMB = mem.totalMb || totalMB;
        availableMB = mem.availableMb;
      }
    } catch { /* 内存接口异常走兜底值，不阻断提交 */ }
    const memTight = estPeakMB > availableMB * 0.6;
    if (sizeMB > 1024 || memTight) {
      const fmtGB = (mb: number) => `${(mb / 1024).toFixed(1)}GB`;
      const confirmed = await new Promise<boolean>((resolve) => {
        Modal.confirm({
          title: tf('大文件转换确认'),
          content: `文件 "${file.name}" (${sizeMB.toFixed(1)}MB)，CPU 解码内存峰值约 ${estPeakMB > 1024 ? fmtGB(estPeakMB) : `${estPeakMB}MB`}。本机内存 ${fmtGB(totalMB)}（当前可用 ${fmtGB(availableMB)}）。${memTight ? '峰值可能吃紧，建议关闭其他占用内存的程序后再转。' : '文件较大，转换耗时可能较长（CPU 模式数十分钟级）。'}是否继续？`,
          okText: tf('继续提交'),
          cancelText: tf('取消'),
          onOk: () => resolve(true),
          onCancel: () => resolve(false),
        });
      });
      if (!confirmed) return;
    }
    // ★ 库内同文件零复制（2026-10-10）：所选文件若与模型库某条记录完全同源
    //   （文件名一致 + 字节数一致），直接引用库内原路径提交（from-library，
    //   后端点云复用原文件不落 input.* 副本），也免去浏览器重复上传大文件。
    const libMatch = (allModels.current as any[]).find((m) => {
      const url: string = m.modelUrl || m.model_url || '';
      const base = url.split(/[\\/]/).pop() || '';
      return base === file.name && Number(m.fileSize) === file.size;
    });
    if (libMatch) {
      await submitLibraryConvert(libMatch);
      return;
    }
    const pending: ConvertRecord = {
      id: recordId, fileName: file.name,
      sourceFormat: ext, targetFormat,
      fileSize: (file.size / 1024 / 1024).toFixed(1) + 'MB',
      status: 'converting', progress: 0,
      message: tf('正在提交任务...'),
      createdAt: new Date().toLocaleString('zh-CN'),
      elapsed: '0秒',
    };
    setRecords(prev => [pending, ...prev]);

    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('target_format', targetFormat);
      formData.append('quality', 'standard');
      // ★ 单传(autoLod=true)入库即自动建 LOD；批量(autoLod=false)走快速单文件，
      //   留待「批量转 LOD」按钮触发，避免占用转换通道影响批量入库性能。
      formData.append('auto_lod', autoLod ? 'true' : 'false');
      const res = await axiosInstance.post('/settings/model-convert/upload', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
        timeout: 300000,
      });
      const taskId = res.data.taskId;
      if (!taskId) {
        setRecords(prev => prev.map(r =>
          r.id === recordId ? { ...r, status: 'failed', progress: 0, message: tf('未获取到 task_id') } : r
        ));
        return;
      }
      setRecords(prev => prev.map(r =>
        r.id === recordId ? { ...r, taskId, message: tf('任务已提交，等待处理...') } : r
      ));
      startPolling(recordId, taskId);
    } catch (err: any) {
      const msg = err?.response?.data?.detail || err?.message || '提交失败';
      setRecords(prev => prev.map(r =>
        r.id === recordId ? { ...r, status: 'failed', progress: 0, message: msg } : r
      ));
    }
  };

  const handleConvert = async () => {
    if (fileList.length === 0) { message.warning(tf('请先上传文件')); return; }
    const files = [...fileList];
    // ★ 单文件 → 入库即自动建 LOD(auto_lod=true)；多文件批量 → 跳过自动建 LOD，
    //   走快速单文件 SOG，由「批量转 LOD」按钮统一触发，避免占用通道拖慢批量入库。
    const isBatch = files.length > 1;
    for (const file of files) {
      const ext = file.name.split('.').pop()?.toLowerCase() || '';
      await submitConvert(file, ext, !isBatch);
    }
    setFileList([]);
  };

  const submitLibraryConvert = async (model: any) => {
    const recordId = Date.now().toString() + Math.random().toString(36).slice(2);
    const pending: ConvertRecord = {
      id: recordId, fileName: model.name,
      sourceFormat: model.format, targetFormat,
      fileSize: model.fileSize ? (model.fileSize / 1024 / 1024).toFixed(1) + 'MB' : '-',
      status: 'converting', progress: 0,
      message: tf('正在提交任务...'),
      createdAt: new Date().toLocaleString('zh-CN'), elapsed: '0秒',
    };
    setRecords(prev => [pending, ...prev]);

    try {
      const res = await axiosInstance.post('/settings/model-convert/from-library', {
        model_id: model.id,
        target_format: targetFormat,
        quality: 'standard',
      }, { timeout: 180000 });
      const taskId = res.data.taskId;
      if (!taskId) {
        setRecords(prev => prev.map(r =>
          r.id === recordId ? { ...r, status: 'failed', progress: 0, message: tf('未获取到 task_id') } : r
        ));
        return;
      }
      setRecords(prev => prev.map(r =>
        r.id === recordId ? { ...r, taskId, message: tf('任务已提交，等待处理...') } : r
      ));
      startPolling(recordId, taskId);
    } catch (err: any) {
      const msg = err?.response?.data?.detail || err?.message || '提交失败';
      setRecords(prev => prev.map(r =>
        r.id === recordId ? { ...r, status: 'failed', progress: 0, message: msg } : r
      ));
    }
  };

  const handleLibraryConvert = async () => {
    if (selectedLibraryModels.length === 0) { message.warning(tf('请选择模型')); return; }
    setLibraryModalOpen(false);
    for (const modelId of selectedLibraryModels) {
      const model = libraryModels.find((m: any) => m.id === modelId);
      if (model) await submitLibraryConvert(model);
    }
    setSelectedLibraryModels([]);
  };

  // ========== 下载 ==========
  const handleDownload = (record: ConvertRecord) => {
    const isStreaming = record.targetFormat === 'auto' ||
      record.outputPath?.toLowerCase().endsWith('meta.json');
    const isLod = record.targetFormat === 'sog-lod' ||
      record.outputPath?.toLowerCase().endsWith('lod-meta.json');
    const baseName = record.fileName.replace(/\.[^.]+$/, '');
    const downloadName = isLod ? `${baseName}-lod.zip`
      : isStreaming ? `${baseName}-streaming.zip` : `${baseName}.${record.targetFormat}`;

    if (record.taskId) {
      const a = document.createElement('a');
      a.href = `/api/v1/settings/model-convert/download/${record.taskId}`;
      a.download = downloadName;
      a.click();
    } else if (record.outputPath) {
      const match = record.outputPath.match(/models[\\/](.+)$/);
      if (match) {
        const a = document.createElement('a');
        if (isStreaming) {
          a.href = `/api/v1/settings/model-convert/download/${record.id}`;
        } else {
          a.href = `/static-models/${match[1].replace(/\\/g, '/')}`;
        }
        a.download = downloadName;
        a.click();
      } else {
        message.warning(tf('无法确定文件下载地址'));
      }
    } else {
      message.warning(tf('文件目录不可用'));
    }
  };

  // ========== 导入模型库 ==========
  const handleImportToLibrary = async (record: ConvertRecord) => {
    const filePath = record.outputPath || '';
    if (!filePath) { message.warning(tf('无法获取文件路径')); return; }

    // ★ 检测流式格式: targetFormat 为 "auto" 或路径指向 meta.json / converted 目录
    const isStreaming = record.targetFormat === 'auto' ||
      filePath.toLowerCase().endsWith('meta.json') ||
      filePath.toLowerCase().includes('converted');

    try {
      const payload: any = {
        name: record.fileName.replace(/\.[^.]+$/, ''),  // 入库名去掉扩展名，便于匹配原型记录
        format: isStreaming ? 'streaming' : (record.targetFormat === 'auto' ? 'ply' : record.targetFormat),
        file_path: filePath,
        original_name: record.fileName,  // 保留原始文件名，后端据此匹配已有 SOG/SPZ 原型记录
      };

      // 流式格式附带额外数据
      if (isStreaming) {
        payload.metadata_json = {
          streaming: true,
          source: 'local_conversion',
          task_id: record.taskId || '',
          original_name: record.fileName,
        };
      }

      const res = await axiosInstance.post('/models/import', payload);
      const data = res.data;

      if (data.is_streaming) {
        // ★ 提示从简（2026-10-10）：一句话说清结果即可；审核状态由模型列表
        //   徽标（LOD/SOG）与「待审核」筛选呈现，不堆文字（AntD 自带成功图标，无需 ✅）
        const label = data.metadata?.stream_format === 'sog-bundle' ? 'SOG' : 'LOD';
        message.success(
          data.upserted
            ? `${data.name || record.fileName} 已更新为 ${label} 流式`
            : `${data.name || record.fileName} 已导入（待审核）`,
          3
        );
      } else {
        message.success(data.message || '已导入模型库');
      }
    } catch (e: any) {
      const detail = e?.response?.data?.detail;
      message.error(typeof detail === 'string' ? detail : '导入失败');
      console.error('[ModelConvert] import to library failed', e);
    }
  };

  // ========== 本地目录扫描 ==========
  const loadLocalDirs = useCallback(async () => {
    setLocalScanLoading(true);
    try {
      const res = await axiosInstance.get('/settings/model-convert/scan-local-dirs', { timeout: 10000 });
      setLocalScanResults(res.data || []);
    } catch {
      message.error(tf('扫描本地目录失败'));
      setLocalScanResults([]);
    } finally {
      setLocalScanLoading(false);
    }
  }, []);

  const handleRegisterSelected = async () => {
    if (!localSelectedFile) { message.warning(tf('请先选择一个文件')); return; }
    const recordId = Date.now().toString() + Math.random().toString(36).slice(2);
    setRecords(prev => [{
      id: recordId, fileName: localSelectedFile.split(/[\\/]/).pop() || localSelectedFile,
      sourceFormat: localSelectedFile.split('.').pop()?.toLowerCase() || '',
      targetFormat: localSelectedFile.split('.').pop()?.toLowerCase() || '',
      fileSize: '-',
      status: 'converting', progress: 50,
      message: tf('正在注册本地文件...'),
      createdAt: new Date().toLocaleString('zh-CN'), elapsed: '0秒',
    }, ...prev]);

    try {
      const res = await axiosInstance.post('/settings/model-convert/register-local', {
        file_path: localSelectedFile,
        name: localSelectedFile.split(/[\\/]/).pop() || '本地模型',
      }, { timeout: 10000 });
      const data = res.data;
      setRecords(prev => prev.map(r =>
        r.id === recordId ? {
          id: data.taskId || recordId,
          fileName: data.fileName || '',
          sourceFormat: data.format || '',
          targetFormat: data.format || '',
          fileSize: data.fileSize || '',
          status: 'completed' as const, progress: 100,
          message: data.message || '已注册',
          outputPath: data.outputPath || localSelectedFile,
          taskId: data.taskId,
          createdAt: new Date().toLocaleString('zh-CN'),
          elapsed: '即时',
        } : r
      ));
      message.success(data.message || '文件已注册到列表');
      setLocalSelectedFile(null);
      setLocalPathModal(false);
    } catch (err: any) {
      const msg = err?.response?.data?.detail || err?.message || '注册失败';
      setRecords(prev => prev.map(r =>
        r.id === recordId ? { ...r, status: 'failed' as const, progress: 0, message: msg } : r
      ));
      message.error(`注册失败: ${msg}`);
    }
  };

  // ★ 动态解析渲染引擎（默认全局 stable 的 iframe 引擎），后台可改/绑定，避免硬编码 viewer26
  const { base: resolvedViewerBase, loading: viewerLoading } = useResolvedViewerBase('iframe');

  // ========== 预览 ==========
  const buildViewerUrl = (record: ConvertRecord): string => {
    if (!record.outputPath) return '';
    const pathMatch = record.outputPath.match(/models[\\/](.+)$/);
    if (!pathMatch) return '';
    const relativeUrl = '/static-models/' + pathMatch[1].replace(/\\/g, '/');
    // ★ 引擎入口与全站一致：动态解析（Hook 已返回含入口的完整路径，解析完成前 base 为空）
    //   不再剥离 /index.html 重拼 —— 对任意引擎入口（index.html / viewer.html / 无尾页）都健壮
    if (!resolvedViewerBase) return '';
    return `${resolvedViewerBase}?content=${encodeURIComponent(relativeUrl)}&ministats=true`;
  };

  const handlePreview = (record: ConvertRecord) => {
    const url = buildViewerUrl(record);
    // ★ 引擎 base 仍在解析中（刚挂载）时，提示稍候而非直接报错打不开
    if (!url) {
      if (viewerLoading) { message.info(tf('渲染引擎解析中，请稍候再试')); }
      else { message.warning(tf('无法解析预览路径')); }
      return;
    }
    setPreviewRecord(record);
    setPreviewVisible(true);
  };


  // ========== 上传配置 ==========
  const uploadProps = {
    name: 'file',
    multiple: true,
    accept: `.${GSPLAT_FORMATS.join(',.')}`,
    fileList,
    beforeUpload: (file: File) => {
      const ext = file.name.split('.').pop()?.toLowerCase() || '';
      if (!GSPLAT_FORMATS.includes(ext)) { message.error(`不支持 ${ext} 格式，仅支持 GSplat 格式`); return Upload.LIST_IGNORE; }
      setFileList(prev => [...prev, file as any]);
      return false;
    },
    onRemove: (file: any) => setFileList(prev => prev.filter(f => f.uid !== file.uid)),
  };

  const statusConfig: Record<string, { color: string; icon: React.ReactNode; label: string }> = {
    pending: { color: 'default', icon: <ClockCircleOutlined />, label: tf('等待中') },
    converting: { color: 'processing', icon: <LoadingOutlined />, label: tf('转换中') },
    completed: { color: 'success', icon: <CheckCircleOutlined />, label: tf('已完成') },
    partial: { color: 'warning', icon: <WarningOutlined />, label: tf('部分完成') },
    failed: { color: 'error', icon: <CloseCircleOutlined />, label: tf('失败') },
    error: { color: 'error', icon: <CloseCircleOutlined />, label: tf('失败') },
  };

  const columns = [
    {
      title: tf('文件名'), dataIndex: 'fileName', key: 'fileName', width: 170, ellipsis: true,
      render: (text: string) => (
        <Space size={4}><FileTextOutlined /><Text ellipsis style={{ maxWidth: 130 }}>{text}</Text></Space>
      ),
    },
    {
      title: tf('格式'), key: 'format', width: 190,
      render: (_: any, r: ConvertRecord) => {
        const steps = formatChain(r);
        return (
          <Space size={3} wrap>
            {steps.map((s, i) => (
              <React.Fragment key={i}>
                {i > 0 && <SwapOutlined style={{ fontSize: 10, color: token.colorTextTertiary }} />}
                <Tag
                  color={i === 0 ? 'blue' : (i === steps.length - 1 ? (s === '碰撞体' ? 'cyan' : 'green') : 'default')}
                  style={{ marginInlineEnd: 0 }}
                >
                  {s}
                </Tag>
              </React.Fragment>
            ))}
          </Space>
        );
      },
    },
    { title: tf('大小'), dataIndex: 'fileSize', key: 'fileSize', width: 75 },
    {
      // ★ 2026-11-04（用户诉求）：一列看全「高斯点数 / 点数档位 / 层级与文件碎片数」，
      //   数据全部来自产物 lod-meta.json（counts + filenames 前缀 + asset.chunkGaussians），
      //   可与实际落盘目录逐档对数，判断分块是否切对了。鼠标悬停看逐档明细。
      title: tf('高斯点数/分块'), key: 'gaussCol', width: 190,
      render: (_: any, r: ConvertRecord) => {
        if (!r.gaussians) {
          // ★ 2026-11-09（用户诉求）：「转换中」也要看得到进度，不再只有一根横杠。
          //   点数/档位/分块只能由**产物 lod-meta.json** 反算（后端），转换完成前拿不到；
          //   但「已产出 X / Y 块」和「抽稀 LODn（N 点 / r%）」后端已实时写进任务 message，
          //   这里直接解析展示（悬停看完整 message），完成后自动切回精确统计。
          const running = r.status === 'converting' || r.status === 'queued'
            || r.status === 'pending' || r.status === 'paused';
          if (running) {
            const msg = String(r.message || '');
            const chunk = msg.match(/已产出\s*(\d+)\s*\/\s*(\d+)\s*块/);
            const decim = msg.match(/抽稀\s*LOD\d+\s*粗档（([\d,]+)\s*点\s*\/\s*(\d+)%）/);
            const line1 = chunk ? `分块 ${chunk[1]}/${chunk[2]}` : (decim ? `抽稀 ${decim[1]} 点` : '构建中…');
            const line2 = chunk ? `组装中 · ${r.progress}%` : (decim ? `LOD 抽稀 ${decim[2]}% · ${r.progress}%` : `${r.progress}%`);
            return (
              <Tooltip title={msg || '等待后端状态…'}>
                <div>
                  <Text style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>{line1}</Text>
                  <Text type="secondary" style={{ fontSize: 10, display: 'block' }}>{line2}</Text>
                </div>
              </Tooltip>
            );
          }
          return <Text type="secondary" style={{ fontSize: 10 }}>—</Text>;
        }
        const total = r.lodChunkTotal ?? 0;
        const lvCounts = r.lodLevelCounts || [];
        const chCounts = r.lodChunkCounts || [];
        const k = r.lodChunkK || 0;
        const actual = k ? `${k}K${r.lodChunkExtent ? '/' + r.lodChunkExtent + 'm' : ''}` : '';
        const expect = k ? lvCounts.map((n) => Math.ceil(n / (k * 1024))).join(' / ') : '—';
        const tip = [
          `最细层(源全量)：${r.gaussians.toLocaleString()} 点`,
          `各档点数：${lvCounts.map((n) => n.toLocaleString()).join(' / ') || '—'}`,
          `各档分块：${chCounts.join(' / ') || '—'}（合计 ${total}）`,
          `自动档位：${r.chunkTier || '—'}`,
          `实际分块：${actual || '—'}`,
          `期望块数(按实际 K)：${expect}`,
        ].join('\n');
        return (
          <Tooltip title={<pre style={{ margin: 0, fontSize: 11, whiteSpace: 'pre-wrap' }}>{tip}</pre>}>
            <div>
              <Space size={4} wrap>
                <Text strong style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>{fmtGauss(r.gaussians)}</Text>
                {r.chunkTier && (
                  <Tag color="purple" style={{ marginInlineEnd: 0, fontSize: 10 }}>
                    {r.chunkTier.split(' · ')[0]}
                  </Tag>
                )}
              </Space>
              <Text type="secondary" style={{ fontSize: 10, display: 'block' }}>
                {r.lodLevels ?? 0} 档 · {total} 块{actual ? ` · ${actual}` : ''}
              </Text>
            </div>
          </Tooltip>
        );
      },
    },
    {
      title: tf('进度/状态'), key: 'progressCol', width: 155,
      render: (_: any, r: ConvertRecord) => (
        r.status === 'converting' ? (
          <Space size={6}>
            <Progress type="circle" percent={r.progress} size={24}
              strokeColor={{ '0%': token.colorPrimary, '100%': token.colorSuccess }} />
            <div>
              <Text style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums', display: 'block' }}>{r.progress}%</Text>
              {(r.startedAt ? fmtElapsedSince(r.startedAt, r.status) : r.elapsed) && (
                <Text type="secondary" style={{ fontSize: 10 }}>
                  {r.startedAt ? fmtElapsedSince(r.startedAt, r.status) : r.elapsed}
                </Text>
              )}
            </div>
          </Space>
        ) : (
          <Space size={4}>
            {/* ★ 有补全按钮时隐藏原状态标签，避免冗余 */}
            {!(r.status === 'partial' || (['pending','queued','waiting'].includes(r.status) && (r.message||'').includes('webp'))) && (
              (r.status === 'failed' || r.status === 'error') && r.failureKind && r.failureKind !== 'error' ? (
                <Tooltip title={r.failureKind === 'memory'
                  ? tf('LOD 建造需要 ≥5GB 可用内存（大模型需先稀释）：关掉占内存的程序/浏览器后点右侧「重试」即可')
                  : r.failureKind === 'interrupted'
                    ? tf('转换进程被中断（服务重启/被杀）：直接点右侧「重试」重新排队')
                    : (r.message || '')}>
                  <Tag color="warning">
                    <WarningOutlined /> {r.failureKind === 'memory' ? tf('内存不足') : r.failureKind === 'interrupted' ? tf('服务中断') : tf('已归档')}
                  </Tag>
                </Tooltip>
              ) : (
                <Tag color={statusConfig[r.status]?.color || 'default'}>
                  {statusConfig[r.status]?.icon} {statusConfig[r.status]?.label}
                </Tag>
              )
            )}
            {/* ★ 补全转换按钮：partial 或 有残留文件的排队任务 */}
            {(r.status === 'partial' || (['pending','queued','waiting'].includes(r.status) && (r.message||'').includes('webp'))) && (
              <Button
                size="small" type="primary" ghost
                loading={retryLoading === r.taskId}
                onClick={() => handleRetry(r.taskId ?? '', r.fileName)}
              >
                补全转换
              </Button>
            )}
            {r.status === 'completed' && r.targetFormat === 'auto' && (
              <Tag color="volcano" style={{ fontSize: 10, padding: '0 4px' }}>🎬流式</Tag>
            )}
          </Space>
        )
      ),
    },
    {
      title: tf('路径/消息'), key: 'outputPath', width: 280, ellipsis: true,
      render: (_: any, r: ConvertRecord) => {
        // ★ 完成时：可点击路径（点击打开文件夹）
        if (r.outputPath && r.status === 'completed') {
          const pathMatch = r.outputPath.match(/models[\\/](.+)$/);
          const displayPath = pathMatch ? pathMatch[1] : r.outputPath.split(/[\\/]/).pop();
          const fullUrl = pathMatch ? `/static-models/${pathMatch[1].replace(/\\/g, '/')}` : '';
          // ★ 2026-11-03：碰撞体任务要显示「碰撞体」而不是「流式」。
          //   旧判据用 outputPath 是否含 'converted' ⇒ 碰撞体的 scene.voxel.json 也在
          //   converted/ 下，于是被误标成 🎬流式（用户截图实锤）。
          const isCollisionOutput = r.targetFormat === 'collision'
            || /scene\.voxel\.json$/i.test(r.outputPath || '')
            || /^碰撞体/.test(r.fileName || '');
          const isStreamingOutput = !isCollisionOutput && (
            r.targetFormat === 'auto' ||
            r.outputPath.toLowerCase().endsWith('meta.json') ||
            r.outputPath.toLowerCase().includes('converted'));
          return (
            <Space size={4}>
              {isCollisionOutput && (
                <Tag color="geekblue" style={{ fontSize: 10, padding: '0 4px', flexShrink: 0 }}>🧱碰撞体</Tag>
              )}
              {isStreamingOutput && (
                <Tag color="volcano" style={{ fontSize: 10, padding: '0 4px', flexShrink: 0 }}>🎬流式</Tag>
              )}
              <Tooltip title={fullUrl || r.outputPath + '\n(点击打开文件夹)'}>
                <a
                  onClick={() => { const op = r.outputPath; const tidMatch = op ? op.match(/converted[/\\]([a-f0-9-]+)/) : null; handleOpenDir(r.taskId || tidMatch?.[1] || ''); }}
                  style={{ fontSize: 11, color: token.colorPrimary, cursor: 'pointer' }}
                >
                  {displayPath}
                </a>
              </Tooltip>
            </Space>
          );
        }
        // ★ 运行中：显示已生成文件数 N/M + 可点击路径
        if (r.status === 'converting' || r.status === 'running') {
          const gen = r.generatedCount;
          const exp = r.expectedCount;
          const hasFiles = gen != null && exp != null && gen > 0 && exp > 0;
          return (
            <Space size={4}>
              {hasFiles ? (
                <>
                  <Text style={{ fontSize: 12, fontWeight: 600, color: token.colorSuccess }}>
                    📦 {gen}/{exp}
                  </Text>
                  <Progress
                    percent={Math.round(gen / exp * 100)}
                    size="small"
                    strokeColor={token.colorSuccess}
                    showInfo={false}
                    style={{ width: 50 }}
                  />
                </>
              ) : (
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {r.message?.slice(0, 40) || '准备中...'}
                </Text>
              )}
              {/* ★ 有 taskId 就显示可点击路径：优先真实产物相对路径（converted/<模型目录>/lod-meta.json），
                  DB 记录在任务开始时即写入 output_path；无 outputPath 的旧记录回退 taskId 展示。
                  点击统一走 open-dir/{taskId}，端点内部解析真实目录（status.json → DB → converted 直开） */}
              {r.taskId && (
                <a
                  onClick={() => handleOpenDir(r.taskId || '')}
                  style={{ fontSize: 10, color: token.colorTextSecondary, cursor: 'pointer' }}
                >
                  {r.outputPath
                    ? (r.outputPath.match(/models[\\/](.+)$/)?.[1] ?? r.outputPath).replace(/\\/g, '/')
                    : `converted/${r.taskId.slice(0, 8)}...`}
                </a>
              )}
            </Space>
          );
        }
        // ★ 部分完成 / 排队中有残留文件：可点击路径（简洁单行）
        if ((r.status === 'partial' || r.status === 'pending' || r.status === 'queued' || r.status === 'waiting') && r.taskId) {
          const isPartial = r.status === 'partial';
          const hasWebpHint = (r.message || '').includes('webp');
          const convertedPath = `converted/${r.taskId.slice(0, 8)}-...`;
          const fullDirPath = `models/converted/${r.taskId}`;
          return (
            <Space size={4}>
              {isPartial && (
                <Tag color="warning" style={{ fontSize: 10, padding: '0 4px' }}>⚠️部分</Tag>
              )}
              {!isPartial && hasWebpHint && (
                <Tag color="orange" style={{ fontSize: 10, padding: '0 4px' }}>📦有残留</Tag>
              )}
              <Tooltip title={`${fullDirPath}\n${r.message || ''}\n(点击打开文件夹)`}>
                <a
                  onClick={() => handleOpenDir(r.taskId || '')}
                  style={{ fontSize: 11, color: isPartial ? token.colorWarning : token.colorTextSecondary, cursor: 'pointer' }}
                >
                  {convertedPath}
                </a>
              </Tooltip>
            </Space>
          );
        }
        // ★ 排队中/暂停/失败：显示消息
        const msg = r.message?.length > 55 ? r.message.slice(0, 55) + '...' : r.message;
        return <Text type="secondary" style={{ fontSize: 11 }}>{msg || '-'}</Text>;
      },
    },
    { title: tf('时间'), dataIndex: 'createdAt', key: 'createdAt', width: 140,
      render: (t: string) => {
        if (!t) return <Text type="secondary">-</Text>;
        const d = parseConvertTs(t);
        const now = Date.now();
        const diff = now - d.getTime();
        // 相对时间
        let rel = '';
        if (diff < 60000) rel = '刚刚';
        else if (diff < 3600000) rel = `${Math.floor(diff / 60000)}分钟前`;
        else if (diff < 86400000) rel = `${Math.floor(diff / 3600000)}小时前`;
        else if (diff < 2592000000) rel = `${Math.floor(diff / 86400000)}天前`;
        else rel = d.toLocaleDateString('zh-CN');
        // 绝对时间 tooltip
        return (
          <Tooltip title={d.toLocaleString('zh-CN', { hour12: false })}>
            <Text style={{ fontSize: 12 }}>{rel}</Text>
          </Tooltip>
        );
      },
    },
    {
      // ★ 2026-11-20：操作列只有一个按钮组，150 过宽浪费横向空间；收到 112 后
      //   把宽度让给「路径/消息」，减少省略造成的二次点开。
      title: tf('操作'), key: 'actions', width: 112, fixed: 'right' as const,
      render: (_: any, record: ConvertRecord) => (
        <Space size="small" wrap>
          {/* 碰撞体诊断日志统一在 /admin/ai/logs 的「Debug 日志」面板（scope=collision）查看 */}
          {/* ====== 排队中（等待串行锁）：取消 + 立即启动 ====== */}
          {record.status === 'queued' && record.taskId && (
            <>
              <Tooltip title={tf('立即启动（跳过队列直接开始转换，大文件并发可能 OOM）')}>
                <Button type="link" size="small" icon={<PlayCircleOutlined />} style={{ color: '#52c41a', fontWeight: 600 }}
                  onClick={async () => {
                    try {
                      const r = await axiosInstance.post(`/settings/model-convert/force-start/${record.taskId}`);
                      // ★ 2026-10-30：碰撞体任务是 DB-only 状态，后端可能回 success=false 并给出原因
                      //   （已完成 / 已失败 / 找不到记录）——按"提示"处理，别再用红色报错吓人
                      const msg = r.data?.message || (r.data?.success ? '任务已强制启动' : '该任务当前无法强制启动');
                      if (r.data?.success) message.success(msg, 6);
                      else message.warning(msg, 8);
                    } catch (err: any) {
                      const detail = err?.response?.data?.detail;
                      if (err?.response?.status === 400) message.warning(detail || '该任务当前无法强制启动', 8);
                      else message.error(`启动失败: ${detail || err.message}`);
                    }
                  }}
                />
              </Tooltip>
              <Tooltip title={tf('取消排队（从等待队列移除）')}>
                <Button type="link" size="small" icon={<CloseCircleOutlined />}
                  onClick={async () => {
                    try {
                      const r = await axiosInstance.post(`/settings/model-convert/cancel/${record.taskId}`);
                      if (r.data?.success) {
                        message.success(tf('已取消排队'));
                        const t = pollTimers.current.get(record.id); if (t) { clearInterval(t); pollTimers.current.delete(record.id); }
                        setRecords(prev => prev.map(r => r.id === record.id ? { ...r, status: 'failed' as const, message: tf('已取消排队') } : r));
                      }
                    } catch (err: any) { message.error(`取消失败: ${err?.response?.data?.detail || err.message}`); }
                  }}
                />
              </Tooltip>
            </>
          )}

          {/* ====== 运行中：暂停 + 停止 ====== */}
          {record.status === 'converting' && record.taskId && (
            <>
              <Tooltip title={tf('暂停转换（进程挂起，保留内存状态，可随时恢复）')}>
                <Button type="link" size="small" icon={<PauseCircleOutlined />}
                  onClick={async () => {
                    try {
                      const r = await axiosInstance.post(`/settings/model-convert/pause/${record.taskId}`);
                      if (r.data?.success) {
                        message.success(tf('任务已暂停'));
                        setRecords(prev => prev.map(r => r.id === record.id ? { ...r, status: 'paused' as const } : r));
                      }
                    } catch (err: any) { message.error(`暂停失败: ${err?.response?.data?.detail || err.message}`); }
                  }}
                />
              </Tooltip>
              <Tooltip title={tf('停止此转换任务（终止进程，不可恢复）')}>
                <Button type="link" size="small" icon={<StopOutlined />} danger
                  onClick={async () => {
                    try {
                      const r = await axiosInstance.post(`/settings/model-convert/cancel/${record.taskId}`);
                      if (r.data?.success) {
                        message.success(tf('任务已停止'));
                        const t = pollTimers.current.get(record.id); if (t) { clearInterval(t); pollTimers.current.delete(record.id); }
                        setRecords(prev => prev.map(r => r.id === record.id ? { ...r, status: 'failed' as const, message: tf('已由用户手动停止') } : r));
                      }
                    } catch (err: any) { message.error(`停止失败: ${err?.response?.data?.detail || err.message}`); }
                  }}
                />
              </Tooltip>
            </>
          )}

          {/* ====== 已暂停：继续 + 停止 ====== */}
          {record.status === 'paused' && record.taskId && (
            <>
              <Tooltip title={tf('继续运行（恢复挂起的进程）')}>
                <Button type="link" size="small" icon={<PlayCircleOutlined />} style={{ color: '#52c41a' }}
                  onClick={async () => {
                    try {
                      const r = await axiosInstance.post(`/settings/model-convert/resume/${record.taskId}`);
                      if (r.data?.success) {
                        message.success(tf('任务已恢复运行'));
                        setRecords(prev => prev.map(r => r.id === record.id ? { ...r, status: 'converting' as const } : r));
                      }
                    } catch (err: any) { message.error(`恢复失败: ${err?.response?.data?.detail || err.message}`); }
                  }}
                />
              </Tooltip>
              <Tooltip title={tf('停止此转换任务')}>
                <Button type="link" size="small" icon={<StopOutlined />} danger
                  onClick={async () => {
                    try {
                      const r = await axiosInstance.post(`/settings/model-convert/cancel/${record.taskId}`);
                      if (r.data?.success) {
                        message.success(tf('任务已停止'));
                        setRecords(prev => prev.map(r => r.id === record.id ? { ...r, status: 'failed' as const, message: tf('已由用户手动停止') } : r));
                      }
                    } catch (err: any) { message.error(`停止失败: ${err?.response?.data?.detail || err.message}`); }
                  }}
                />
              </Tooltip>
            </>
          )}

          {/* ====== 已完成：下载/预览/导入 ====== */}
          {record.status === 'completed' && (() => {
            // ★ 2026-11-01 用户反馈：碰撞体转换的产物是 scene.voxel.json/bin（不是可预览的模型，
            //   也不该进模型库）——这类行只保留「下载」，否则按钮点了只会报错/误导。
            const isCollisionTask = String((record as any).targetFormat || '').toLowerCase() === 'collision';
            return (
              <>
                <Tooltip title={tf('下载')}><Button type="link" size="small" icon={<DownloadOutlined />}
                  onClick={() => handleDownload(record)} /></Tooltip>
                {!isCollisionTask && (
                  <Tooltip title={tf('预览')}><Button type="link" size="small" icon={<EyeOutlined />}
                    onClick={() => handlePreview(record)} /></Tooltip>
                )}
                {!isCollisionTask && record.outputPath && (
                  record.modelId ? (
                    // ★ 2026-11-03：该记录已关联模型且转换成功即**原地入库**（LOD/流式会改写
                    //   模型的 model_url/stream_format），前台 showcase 自动按新地址加载
                    //   ⇒ 不再提供「导入模型库」，避免误导出重复记录。
                    <Tooltip title={tf('已自动入库：转换完成后会直接改写该模型的地址与格式，前台自动使用，无需再导入')}>
                      <Tag color="success" style={{ fontSize: 10, padding: '0 4px', cursor: 'help' }}>{tf('已入库')}</Tag>
                    </Tooltip>
                  ) : (
                    <Tooltip title={record.targetFormat === 'auto' ? '导入流式格式到模型库' : '导入模型库'}>
                      <Button type="link" size="small"
                        icon={record.targetFormat === 'auto'
                          ? <span style={{ fontSize: 12 }}>🎬</span>
                          : <DatabaseOutlined />}
                        style={record.targetFormat === 'auto' ? { color: '#fa541c' } : {}}
                        onClick={() => handleImportToLibrary(record)} /></Tooltip>
                  )
                )}
              </>
            );
          })()}
          {record.status === 'failed' && record.taskId && (
            <Tooltip title={tf('重试（断点续做：复用已完成的粗档，只补未完成层级）')}>
              <Button type="link" size="small" icon={<ReloadOutlined />}
                loading={retryLoading === record.taskId}
                onClick={async () => {
                  setRetryLoading(record.taskId!);
                  try {
                    const res = await axiosInstance.post(`/settings/model-convert/retry/${record.taskId}`);
                    message.success(res?.data?.message || '已重新排队');
                    loadHistory();
                  } catch (err: any) {
                    message.error(`重试失败: ${err?.response?.data?.detail || err.message}`);
                  } finally { setRetryLoading(null); }
                }} />
            </Tooltip>
          )}
          <Tooltip title={tf('删除')}><Button type="link" size="small" icon={<DeleteOutlined />} danger
            onClick={() => {
              // ★ 2026-11-03（用户硬约束）：源文件（上传的 sog/ply…）**永不删除**；
              //   这里只允许额外清理"转换生成且失败"的产物（converted/<名称>/ 含 _lod_tmp）。
              //   已完成任务的产物正被模型引用 ⇒ 后端会拒绝，这里也提示不要勾。
              let delArtifacts = false;
              const isFailed = record.status === 'failed' || record.status === 'error';
              Modal.confirm({
                title: `删除转换记录：${record.fileName || record.id}`,
                width: 520,
                content: (
                  <div style={{ fontSize: 13, lineHeight: 1.9 }}>
                    <div>{tf('默认只删除记录与状态文件（run.log / status.json）。')}</div>
                    {isFailed ? (
                      <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginTop: 8 }}>
                        <input type="checkbox" defaultChecked
                          onChange={(e) => { delArtifacts = e.target.checked; }} />
                        <span>
                          同时删除<b>{tf('转换失败生成的产物')}</b>（converted/&lt;名称&gt;/，含 _lod_tmp 中间文件）
                          <div style={{ color: '#999', fontSize: 12 }}>{tf('实测残留可达数 GB~数十 GB，建议勾选以释放空间')}</div>
                        </span>
                      </label>
                    ) : (
                      <div style={{ color: '#999', marginTop: 8 }}>
                        该记录不是失败状态：其产物正被模型引用，不能在此删除（如需释放空间请先删除对应模型）。
                      </div>
                    )}
                    <div style={{ marginTop: 10, padding: '6px 8px', background: '#fff7e6', border: '1px solid #ffe58f', borderRadius: 4, color: '#ad6800' }}>
                      ⚠️ 模型<b>{tf('源文件永不删除')}</b>（上传的 .sog/.ply/.spz 等是用户资产，本操作不会触碰）
                    </div>
                  </div>
                ),
                okText: tf('删除'), okButtonProps: { danger: true }, cancelText: tf('取消'),
                onOk: async () => {
                  if (record.taskId) { const t = pollTimers.current.get(record.id); if (t) { clearInterval(t); pollTimers.current.delete(record.id); } }
                  setRecords(prev => prev.filter(r => r.id !== record.id));
                  try {
                    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
                    localStorage.setItem(STORAGE_KEY, JSON.stringify(saved.filter((r: any) => r.id !== record.id)));
                  } catch { /* ignore */ }
                  try {
                    const res = await axiosInstance.delete(`/settings/model-convert/history/${record.id}`, {
                      params: delArtifacts ? { delete_artifacts: 1 } : {},
                    });
                    const d = res?.data || {};
                    if (delArtifacts && d.freed_gb) {
                      message.success(`已删除，释放 ${d.freed_gb} GB`);
                    }
                    if (Array.isArray(d.skipped) && d.skipped.length) {
                      message.warning(d.skipped.join('；'));
                    }
                  } catch (err: any) {
                    message.error(`删除失败: ${err?.response?.data?.detail || err.message}`);
                    loadHistory();
                  }
                },
              });
            }} /></Tooltip>
        </Space>
      ),
    },
  ];

  const viewerUrl = previewRecord ? buildViewerUrl(previewRecord) : '';

  return (
    <div style={{ padding: '0 12px 24px 12px' }}>
      {/* ========== 顶部操作条（单行紧凑 + 标题合并） ========== */}
      <div style={{
        display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
        padding: '8px 12px', marginBottom: 10,
        background: '#fff', borderRadius: 8, border: '1px solid #f0f0f0',
      }}>
        {/* 左侧：标题 + 记录数（替代原 UnifiedTable toolbar 行）*/}
        <Space size={6}>
          <SwapOutlined style={{ color: token.colorPrimary }} />
          <Text strong style={{ fontSize: 14 }}>{tf('转换记录')}</Text>
          <Text type="secondary" style={{ fontSize: 11 }}>({records.length} 条)</Text>
          {(() => {
            const fails = records.filter((r) => r.status === 'failed' || r.status === 'error');
            if (!fails.length && memAvailMb == null) return null;
            const mem = fails.filter((r) => r.failureKind === 'memory').length;
            const itr = fails.filter((r) => r.failureKind === 'interrupted').length;
            const oth = fails.length - mem - itr;
            const memTight = memAvailMb != null && memAvailMb < 5 * 1024;
            // ★ 2026-11-20 布局收敛：长句改为两枚小徽标，详情进 Tooltip，不再挤压右侧按钮。
            return (
              <>
                {fails.length > 0 && (
                  <Tooltip title={
                    <span>
                      {tf('失败')} {fails.length}：{tf('内存不足')} {mem} · {tf('服务中断')} {itr} · {tf('其它')} {oth}
                      <br />{tf('内存不足=可用内存<5GB（可重试）；服务中断=进程被杀/重启（可重试）；其它看消息列')}
                    </span>
                  }>
                    <Tag color="error" style={{ marginInlineEnd: 0, cursor: 'help' }}>{tf('失败')} {fails.length}</Tag>
                  </Tooltip>
                )}
                {memAvailMb != null && (
                  <Tooltip title={memTight
                    ? tf('LOD 转换需 ≥5GB 可用内存；建议先关闭占内存的程序再重试')
                    : tf('当前可用内存（LOD 闸门 ≥5GB）')}>
                    <Tag color={memTight ? 'warning' : 'default'} style={{ marginInlineEnd: 0, cursor: 'help' }}>
                      {tf('内存')} {(memAvailMb / 1024).toFixed(1)}GB
                    </Tag>
                  </Tooltip>
                )}
              </>
            );
          })()}
        </Space>

        <Divider type="vertical" style={{ margin: '0 4px', height: 18 }} />

        {/* 上传：单按钮 + 文件名 */}
        <Upload {...uploadProps} showUploadList={false}>
          <Button size="small" icon={<InboxOutlined />}>{tf('选择文件')}</Button>
        </Upload>
        {fileList.length > 0 && (
          <Space size={6} wrap>
            {fileList.map((f: any) => (
              <span key={f.uid} style={{
                display: 'inline-flex', alignItems: 'center', gap: 6, height: 26,
                padding: '0 8px 0 10px', borderRadius: 13,
                background: '#e6f4ff', color: '#0958d9', fontSize: 12, maxWidth: 200,
              }}>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.name}</span>
                <span style={{ cursor: 'pointer', fontWeight: 700, opacity: 0.6 }}
                  onClick={(e) => { e.stopPropagation(); setFileList(prev => prev.filter(x => x.uid !== f.uid)); }}>✕</span>
              </span>
            ))}
          </Space>
        )}

        {/* 格式：默认流式，直接显示当前值 */}
        <Select value={targetFormat} onChange={handleFormatChange}
          size="small" style={{ width: 160 }}
          styles={{ popup: { root: { minWidth: 220 } } }}>
          {FORMAT_OPTIONS.map(f => (
            <Option key={f.value} value={f.value}>
              <Tooltip title={f.desc}>{f.label}</Tooltip>
            </Option>
          ))}
        </Select>

        {/* ★ 当前 LOD 转换生效参数（点击标签 → 右侧抽屉显示完整配置表单） */}
        {lodCfg && (
          <Tooltip title={tf('点击打开抽屉：编辑 LOD 转换参数（chunk 粒度 / 比例 / 超时 / 最小分块 / 设备模式 / 规模分流）')}>
            <Tag
              icon={<ExperimentOutlined />}
              color="processing"
              style={{ cursor: 'pointer', fontSize: 12 }}
              onClick={() => setShowLodDrawer(true)}
            >
              LOD 参数 分流={lodCfg.scale_split_enabled ? '开' : '关'} · GPU={lodCfg.gpu_mode || 'auto'} · ⚙ 点击编辑
            </Tag>
          </Tooltip>
        )}

        {/* 转换按钮紧跟格式下拉（操作流：准备→选格式→触发） */}
        <Button type="primary" size="small" icon={<SwapOutlined />}
          onClick={handleConvert} disabled={fileList.length === 0}>
          转换 {fileList.length > 0 ? `(${fileList.length})` : ''}
        </Button>

        <div style={{ flex: 1 }} />

        {/* 右侧次要动作 */}
        <Button size="small" icon={<DatabaseOutlined />}
          onClick={() => { setLibraryModalOpen(true); fetchLibraryModels(); }}>{tf('模型库')}</Button>
        <Button size="small" icon={<FolderOpenOutlined />}
          onClick={() => { setLocalSelectedFile(null); loadLocalDirs(); setLocalPathModal(true); }}>{tf('本地模型库')}</Button>

        <Divider type="vertical" style={{ margin: '0 4px', height: 18 }} />

        {/* 大文件串行开关：默认开启（防 OOM）；客户点开「暂停串行」后改并行，自行权衡内存风险 */}
        <Tooltip title={serializeLarge
          ? '大文件(>50MB)已自动串行，防止内存溢出崩溃。点击可「暂停串行」改为并行'
          : '已暂停串行：大文件将并行转换，速度更快但可能内存溢出。点击恢复串行'}>
          <Button
            size="small"
            type={serializeLarge ? 'default' : 'primary'}
            danger={!serializeLarge}
            icon={<ClockCircleOutlined />}
            onClick={() => handleToggleSerialize(!serializeLarge)}
          >
            {serializeLarge ? '串行防溢出' : '⚡并行模式'}
          </Button>
        </Tooltip>
      </div>

      {/* ========== 模型库选择弹窗 ========== */}
      <Modal title={
        <Space>
          <DatabaseOutlined />从模型库选择
          {!showAllInLibrary && (
            <Tag color="green" style={{ margin: 0, fontSize: 11 }}>
              GSplat {libraryModels.length}/{allModels.current.filter((m: any) => GSPLAT_FORMATS.includes((m.format || '').toLowerCase())).length}
            </Tag>
          )}
        </Space>
      }
        open={libraryModalOpen}
        onCancel={() => { setLibraryModalOpen(false); setSelectedLibraryModels([]); setShowAllInLibrary(false); }}
        onOk={handleLibraryConvert}
        okText={`转换所选 (${selectedLibraryModels.length})`}
        width={920} styles={{ body: { padding: '12px' } }}>
        {/* 过滤开关 */}
        <div style={{ marginBottom: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text style={{ fontSize: 12, color: token.colorTextTertiary }}>
            {showAllInLibrary
              ? `全部 ${allModels.current.length} 个模型（已灰显不可转换格式）`
              : `共 ${libraryModels.length} 个 GSplat 模型（已 LOD 的不可选；单流式可再升级 LOD）`}
          </Text>
          <Button size="small" type={showAllInLibrary ? 'primary' : 'default'}
            onClick={() => setShowAllInLibrary(!showAllInLibrary)}>
            {showAllInLibrary ? '仅看可转换' : `显示全部 (${allModels.current.length})`}
          </Button>
        </div>
        {libraryLoading ? (
          <div style={{ textAlign: 'center', padding: 30 }}><LoadingOutlined style={{ fontSize: 28 }} /></div>
        ) : filteredLibraryModels.length === 0 ? (
          <Empty description={showAllInLibrary ? '模型库暂无数据' : '模型库中没有可转换的 GSplat 格式模型'} />
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, maxHeight: 420, overflow: 'auto' }}>
            {filteredLibraryModels.map((item: any) => {
              const isSelected = selectedLibraryModels.includes(item.id);
              const convertible = canConvert(item);
              const converted = isAlreadyConverted(item);
              return (
                <div key={item.id}
                  onClick={() => {
                    if (!convertible && !showAllInLibrary) return;
                    // 已转换的模型也不允许选中（避免重复）
                    if (converted) return;
                    setSelectedLibraryModels(prev =>
                      isSelected ? prev.filter(id => id !== item.id) : [...prev, item.id]
                    );
                  }}
                  style={{
                    background: isSelected ? token.colorPrimaryBg : token.colorBgContainer,
                    border: isSelected ? `1px solid ${token.colorPrimary}`
                      : convertible ? `1px solid ${token.colorBorder}`
                      : `1px solid ${token.colorErrorBorder || token.colorError}`,
                    borderRadius: 6, padding: 6, cursor: convertible ? 'pointer' : 'not-allowed',
                    position: 'relative', opacity: convertible ? 1 : 0.45,
                  }}>
                  {/* ★ 海报区：3/2 宽高比（更紧凑，不再正方形） */}
                  <div style={{
                    width: '100%', aspectRatio: '3/2', borderRadius: 4, overflow: 'hidden',
                    background: token.colorFillSecondary,
                    display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 20,
                  }}>
                    {item.thumbnailUrl && (
                      <img src={item.thumbnailUrl}
                        style={{ width: '100%', height: '100%', objectFit: 'cover', position: 'absolute', inset: 0 }}
                        onError={(e: any) => { e.target.style.display = 'none'; }} alt="" />
                    )}
                    <FileTextOutlined style={{ color: token.colorTextQuaternary }} />
                  </div>
                  {isSelected && (
                    <div style={{
                      position: 'absolute', top: 3, right: 3, width: 20, height: 20,
                      borderRadius: '50%', background: token.colorPrimary, color: '#fff',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      fontSize: 11, fontWeight: 'bold', zIndex: 2,
                    }}>✓</div>
                  )}
                  {/* 标签：已转换(蓝) > 可转(绿) > 不可转(红) */}
                  {converted ? (
                    <div style={{
                      position: 'absolute', top: 3, left: 3, zIndex: 2,
                      background: token.colorPrimary, color: '#fff',
                      fontSize: 10, padding: '0 5px', borderRadius: 3, lineHeight: '16px',
                    }}>✓已LOD</div>
                  ) : convertible ? (
                    <div style={{
                      position: 'absolute', top: 3, left: 3, zIndex: 2,
                      background: token.colorSuccess, color: '#fff',
                      fontSize: 10, padding: '0 5px', borderRadius: 3, lineHeight: '16px',
                    }}>✓可转</div>
                  ) : null}
                  <div style={{ fontSize: 11, color: token.colorText, fontWeight: 600, marginTop: 4,
                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {item.displayName || item.name}
                  </div>
                  <div style={{ display: 'flex', gap: 4, alignItems: 'center', marginTop: 2, flexWrap: 'wrap' }}>
                    <Tag style={{ fontSize: 9, lineHeight: '14px', margin: 0 }}
                      color={convertible ? 'green' : 'red'}>
                      {(item.format || '未知').toUpperCase()}
                    </Tag>
                    {converted ? (
                      <Tag style={{ fontSize: 9, lineHeight: '14px', margin: 0, color: '#1890ff' }}>
                        LOD 流式
                      </Tag>
                    ) : convertible ? (
                      <Tag style={{ fontSize: 9, lineHeight: '14px', margin: 0, color: token.colorPrimary }}>
                        →LOD
                      </Tag>
                    ) : null}
                    <Text style={{ fontSize: 10, color: token.colorTextTertiary }}>
                      {item.fileSize ? `${(item.fileSize / 1024 / 1024).toFixed(1)}MB` : '-'}
                    </Text>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Modal>

      {/* ========== 本地路径导入弹窗 ========== */}
      <Modal title={<Space><FolderOpenOutlined />{tf('从本地目录选择模型')}</Space>}
        open={localPathModal}
        onCancel={() => { setLocalPathModal(false); setLocalSelectedFile(null); }}
        onOk={handleRegisterSelected}
        okText={localSelectedFile ? `注册 (${localSelectedFile.split(/[\\/]/).pop()})` : '请先选择文件'}
        okButtonProps={{ disabled: !localSelectedFile }}
        width={680}>
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12, fontSize: 12 }}
          message="本入口仅把已存在的本地文件直接登记到列表（免上传、免转换）。顶部「格式」选择器对此弹窗无效——如需按当前格式转换，请用「选择文件」或「模型库」。"
        />
        {localScanLoading ? (
          <div style={{ textAlign: 'center', padding: '30px 0' }}>
            <LoadingOutlined style={{ fontSize: 28, color: token.colorPrimary }} />
            <div style={{ marginTop: 10, color: token.colorTextTertiary, fontSize: 12 }}>{tf('正在扫描模型目录...')}</div>
          </div>
        ) : localScanResults.length === 0 ? (
          <Empty description={tf('本地未找到模型文件')} />
        ) : (
          <div>
            {(() => {
              const groups: Record<string, any[]> = { converted: [], supersplat: [] };
              localScanResults.forEach((r: any) => {
                if (r.dir === 'converted') groups.converted.push(r);
                else groups.supersplat.push(r);
              });
              const renderItem = (item: any) => {
                const isSelected = localSelectedFile === item.path;
                const colorMap: Record<string, string> = { ply: '#52c41a', splat: '#1677ff', sog: '#eb2f96', glb: '#722ed1' };
                return (
                  <List.Item
                    onClick={() => setLocalSelectedFile(isSelected ? null : item.path)}
                    style={{ cursor: 'pointer', background: isSelected ? token.colorPrimaryBg : undefined, borderRadius: 6, padding: '4px 10px' }}
                    extra={
                      <Space size={6}>
                        <Tag color={colorMap[item.format] || 'default'}>{item.format.toUpperCase()}</Tag>
                        <Text style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>{item.size_mb}MB</Text>
                      </Space>
                    }>
                    <List.Item.Meta
                      avatar={<FileTextOutlined style={{ fontSize: 20, color: isSelected ? token.colorPrimary : token.colorTextTertiary }} />}
                      title={
                        <Space size={6}>
                          <Text style={{ fontSize: 12 }}>{item.name}</Text>
                          <Tag style={{ fontSize: 9, lineHeight: '14px' }}>{item.dir}</Tag>
                        </Space>
                      }
                      description={
                        <Text type="secondary" style={{ fontSize: 10, fontFamily: 'Consolas, monospace' }} ellipsis>
                          {item.path}
                        </Text>
                      }
                    />
                  </List.Item>
                );
              };
              return (
                <>
                  <div style={{ fontSize: 12, fontWeight: 600, color: token.colorSuccess, margin: '4px 0 4px' }}>
                    ✅ 已转换的流式资产（直接预览，免转换）
                  </div>
                  {groups.converted.length === 0 ? (
                    <Text type="secondary" style={{ fontSize: 11 }}>（无）</Text>
                  ) : (
                    <List dataSource={groups.converted} rowKey="path" style={{ maxHeight: 200, overflow: 'auto' }} renderItem={renderItem} />
                  )}
                  <div style={{ fontSize: 12, fontWeight: 600, color: token.colorWarning, margin: '12px 0 4px' }}>
                    ⚠️ 源文件（如需转换请用顶部「选择文件」上传）
                  </div>
                  {groups.supersplat.length === 0 ? (
                    <Text type="secondary" style={{ fontSize: 11 }}>（无）</Text>
                  ) : (
                    <List dataSource={groups.supersplat} rowKey="path" style={{ maxHeight: 200, overflow: 'auto' }} renderItem={renderItem} />
                  )}
                </>
              );
            })()}
          </div>
        )}
      </Modal>

      {/* ========== 预览弹窗 ========== */}
      <Modal title={`预览: ${previewRecord?.fileName || ''}`}
        open={previewVisible}
        onCancel={() => { setPreviewVisible(false); setPreviewRecord(null); }}
        footer={null} width={1000}
        styles={{ body: { padding: 0, height: 600, overflow: 'hidden' } }}
        destroyOnHidden>
        {viewerUrl ? (
          <iframe src={viewerUrl}
            style={{ width: '100%', height: '100%', border: 'none', display: 'block' }}
            allow="xr-spatial-tracking; fullscreen"
            onLoad={() => { message.destroy('preview-loading'); message.success({ content: tf('预览加载完成'), key: 'preview-loaded', duration: 2 }); }}
            onError={() => { message.destroy('preview-loading'); message.error(tf('预览加载失败')); }}
          />
        ) : (
          <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: token.colorTextTertiary }}>
            无法加载预览
          </div>
        )}
      </Modal>

      {/* ========== 转换记录 ========== */}

      {/* ★ LOD 转换参数抽屉（点击 ParamBar 标签触发；列表界面原样保留不被替换） */}
      <Drawer
        title={tf('LOD 转换参数（同时控制单条转换与批量脚本）')}
        placement="right"
        open={showLodDrawer}
        onClose={() => { setShowLodDrawer(false); loadLodCfg(); }}
        width={760}
        destroyOnHidden
      >
        <LodConvertPanel />
      </Drawer>

      <UnifiedTable
        storageKey="admin_model_convert"
        size="small"
        rowKey="id"
        columns={columns}
        dataSource={records}
        scroll={{ x: 900 }}
        pagination={{ pageSize: 10, showSizeChanger: true, showQuickJumper: true }}
        emptyText={<Empty description={tf('暂无记录，上传文件开始转换')} />}
      />
    </div>
  );
};

export default ModelConvertPage;
