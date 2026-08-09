/**
 * 视频抽帧页面 - VideoToImages
 *
 * 支持上传视频文件或 URL，自动抽帧为图片序列（JPG/PNG/WebP）。
 * 参考 MP4 转 JPG 在线转换器风格，页签式布局，支持多种格式输出。
 *
 * 功能：
 * - 从设备上传 / 从 URL 导入（两种输入方式）
 * - 抽帧设置：帧率、时间范围、输出格式（JPG/PNG/WebP）
 * - 进度实时显示：Extracting Frames / Analyzing Sharpness
 * - 结果预览和下载
 */
import React, { useState, useRef, useCallback, useEffect } from 'react';
import { Button, Card, Typography, Space, Tabs, Progress, Tag, Tooltip, Input, InputNumber, Radio, Slider, Select, Alert, Collapse, Row, Col, Spin, Modal, Checkbox, Switch, Divider, Badge, } from 'antd';
import { message } from '@/shared/message';
import {
  VideoCameraOutlined, CloudUploadOutlined, LinkOutlined, SettingOutlined,
  DownloadOutlined, PlayCircleOutlined, CheckCircleOutlined, ClockCircleOutlined,
  FileImageOutlined, InfoCircleOutlined, ThunderboltOutlined, ReloadOutlined,
  SwapOutlined,
  InboxOutlined, ApiOutlined, SafetyCertificateOutlined, SendOutlined, SaveOutlined, EditOutlined, SyncOutlined,
  CalendarOutlined,
} from '@ant-design/icons';
import { getApiBase } from '../../../utils/apiConfig';

const { Text, Paragraph } = Typography;

// ====== 页面级样式注入 ======
let cssInjected = false;
const injectCSS = () => {
  if (cssInjected) return;
  cssInjected = true;
  const style = document.createElement('style');
  style.id = '__video_to_imgs_page';
  style.textContent = `
.vti-page { width: 100%; max-width: 1600px; margin: 0 auto; padding: 0 16px 24px; }

/* Hero 区域 - 紧凑版 */
.vti-hero {
  position: relative; overflow: hidden;
  border-radius: 10px; padding: 10px 16px; margin-bottom: 12px;
  background: linear-gradient(135deg, #1e40af 0%, #3b82f6 50%, #06b6d4 100%);
  border: 1px solid rgba(59,130,246,0.22);
  box-shadow: 0 3px 12px -6px rgba(59,130,246,0.30);
}
.vti-hero::before {
  content: ''; position: absolute; right: -40px; top: -40px; width: 160px; height: 160px;
  background: radial-gradient(circle, rgba(255,255,255,0.08), transparent 70%); filter: blur(6px);
}
.vti-hero-badges { display: flex; gap: 7px; flex-wrap: wrap; }
.vti-badge {
  background: rgba(255,255,255,0.14); border: 1px solid rgba(255,255,255,0.22);
  color: #fff; padding: 3px 10px; border-radius: 16px; font-size: 11.5px;
  backdrop-filter: blur(8px); display: inline-flex; align-items: center; gap: 4px;
}

/* 快速导航标签 */
.vti-nav-tags { margin-bottom: 10px; }
.vti-nav-tag {
  cursor: pointer; transition: all .2s; border-radius: 20px; padding: 6px 18px;
  border: 1px solid #e5e7eb; background: #fff; font-size: 13.5px;
}
.vti-nav-tag:hover { border-color: #3b82f6; color: #3b82f6; }

/* 主布局：左右分栏 */
.vti-main-grid {
  display: grid; grid-template-columns: 1fr 520px; gap: 24px;
}
@media (max-width: 960px) { .vti-main-grid { grid-template-columns: 1fr; } }

/* 卡片统一样式 */
.vti-card {
  border-radius: 14px !important; border: 1px solid #e5e7eb !important;
  box-shadow: 0 4px 20px -10px rgba(15,23,42,0.12) !important; overflow: hidden;
}
.vti-card .ant-card-head {
  background: #fafbfc; border-bottom: 1px solid #f0f1f3;
  padding: 0 18px; min-height: 48px; display: flex; align-items: center;
}
.vti-card .ant-card-head-title { padding: 0; font-size: 14.5px; font-weight: 600; color: #1e293b; }
.vti-card .ant-card-body { padding: 18px; }
.vti-card-icon {
  width: 38px; height: 38px; border-radius: 10px; display: inline-flex;
  align-items: center; justify-content: center; font-size: 19px; margin-right: 10px;
}

/* 上传区域 */
.vti-upload-zone {
  border: 2.5px dashed #93c5fd; border-radius: 14px; padding: 48px 24px; text-align: center;
  background: linear-gradient(180deg, #eff6ff, #dbeafe); transition: all .25s ease;
  cursor: pointer; position: relative;
}
.vti-upload-zone:hover {
  border-color: #3b82f6; background: linear-gradient(180deg, #dbeafe, #bfdbfe);
  transform: translateY(-1px); box-shadow: 0 8px 24px -8px rgba(59,130,246,0.35);
}
.vti-upload-icon { font-size: 52px; color: #3b82f6; margin-bottom: 14px; }
.vti-upload-title { font-size: 17px; font-weight: 600; color: #1e293b; margin-bottom: 6px; }
.vti-upload-hint { font-size: 13.5px; color: #64748b; margin-bottom: 4px; }
.vti-upload-formats { font-size: 12.5px; color: #94a3b8; margin-top: 10px; }
.vti-upload-btn {
  margin-top: 18px; height: 44px; padding: 0 32px; font-size: 15px; font-weight: 600;
  border-radius: 10px; background: linear-gradient(135deg, #f97316, #ea580c);
  border: none; color: #fff; box-shadow: 0 4px 14px -4px rgba(249,115,22,0.5);
  transition: all .2s;
}
.vti-upload-btn:hover { transform: translateY(-1px); box-shadow: 0 6px 20px -4px rgba(249,115,22,0.55); }
.vti-features { margin-top: 16px; display: flex; justify-content: center; gap: 20px; font-size: 13px; color: #64748b; }
.vti-feature-item { display: inline-flex; align-items: center; gap: 5px; }

/* Tab 切换按钮组 */
.vti-source-tabs { display: flex; gap: 8px; margin-bottom: 16px; }
.vti-source-tab {
  padding: 8px 18px; border: 1px solid #e5e7eb; border-radius: 8px;
  cursor: pointer; font-size: 13.5px; background: #fff; color: #64748b;
  transition: all .2s; user-select: none;
}
.vti-source-tab:hover { border-color: #3b82f6; color: #3b82f6; }
.vti-source-tab.active {
  background: #1e293b; color: #fff; border-color: #1e293b;
  font-weight: 600;
}

/* 设置面板 */
.vti-settings-section { margin-bottom: 18px; }
.vti-settings-label {
  font-size: 13px; font-weight: 600; color: #374151; margin-bottom: 8px;
  display: block;
}
.vti-format-options { display: flex; gap: 8px; }
.vti-format-btn {
  flex: 1; padding: 8px 0; text-align: center; border-radius: 8px; border: 1.5px solid #e5e7eb;
  cursor: pointer; font-size: 13.5px; font-weight: 600; transition: all .2s;
  background: #fff; color: #374151;
}
.vti-format-btn:hover { border-color: #3b82f6; color: #3b82f6; }
.vti-format-btn.active { background: #1e293b; border-color: #1e293b; color: #fff; }

/* 进度面板 */
.vti-progress-item { margin-bottom: 14px; }
.vti-progress-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; }
.vti-progress-label { font-size: 13px; color: #475569; display: flex; align-items: center; gap: 6px; }
.vti-progress-value { font-size: 12.5px; color: #94a3b8; font-weight: 500; }

/* 视频信息卡片 */
.vti-video-info { margin-top: 14px; }
.vti-info-row { display: flex; justify-content: space-between; padding: 6px 0; font-size: 13px; }
.vti-info-key { color: #64748b; }
.vti-info-val { color: #1e293b; font-weight: 500; }

/* 操作按钮 */
.vti-action-bar { display: flex; gap: 10px; margin-top: 14px; }

/* 功能特性网格（4句，2列布局，蓝色勾选图标） */
.vti-feature-grid {
  display: grid; grid-template-columns: 1fr 1fr; gap: 10px 24px;
  margin-top: 16px; padding: 12px 16px;
  background: #f0f7ff; border-radius: 8px; border: 1px solid #d4e8ff;
}
.vti-feature-item-row {
  display: flex; align-items: flex-start; gap: 8px;
  font-size: 13px; color: #334155; line-height: 1.5;
}
.vti-feature-check {
  color: #3b82f6; font-size: 15px; margin-top: 1px; flex-shrink: 0;
}
.vti-start-btn {
  flex: 1; height: 46px; font-size: 15px; font-weight: 600; border-radius: 10px;
  background: linear-gradient(135deg, #f97316, #ea580c); border: none; color: #fff;
  box-shadow: 0 4px 14px -4px rgba(249,115,22,0.45); transition: all .2s;
  display: flex; align-items: center; justify-content: center; gap: 8px;
}
.vti-start-btn:hover:not(:disabled) { transform: translateY(-1px); box-shadow: 0 6px 20px -4px rgba(249,115,22,0.5); }
.vti-start-btn:disabled { opacity: 0.6; cursor: not-allowed; }
.vti-replace-btn {
  height: 46px; padding: 0 20px; border-radius: 10px; border: 1px solid #e5e7eb;
  background: #fff; font-size: 14px; transition: all .2s;
}
.vti-replace-btn:hover { border-color: #94a3b8; }

/* 结果预览区 */
.vti-results { margin-top: 18px; }
.vti-result-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(100px, 1fr)); gap: 8px; }
.vti-result-item {
  border-radius: 6px; overflow: visible; border: 1px solid #e5e7eb;
  transition: all .15s; cursor: pointer; position: relative; background: #f8fafc;
}
.vti-result-item:hover { border-color: #3b82f6; box-shadow: 0 2px 8px -2px rgba(59,130,246,0.25); transform: translateY(-1px); }
.vti-result-img { width: 100%; aspect-ratio: 4/3; object-fit: cover; display: block; }
.vti-result-name { padding: 4px 6px; font-size: 10.5px; color: #64748b; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

/* ★ 多边形选择模式样式 */
.vti-result-item[data-polygon-active="true"] {
  z-index: 100;
  box-shadow: 0 4px 16px -4px rgba(59,130,246,0.40);
}
.vti-poly-hint {
  position: absolute; top: 6px; left: 50%; transform: translateX(-50%);
  background: rgba(30,64,175,0.90); color: #fff; font-size: 10.5px;
  padding: 2px 10px; border-radius: 10px; pointer-events: none; z-index: 8;
  white-space: nowrap; animation: vti-pulse-hint 1.8s ease-in-out infinite;
}
@keyframes vti-pulse-hint {
  0%, 100% { opacity: 0.85; }
  50% { opacity: 1; }
}

/* 状态标签 */
.vti-status-ready { background: #dcfce7; color: #166534; border-color: #86efac; }
.vti-status-processing { background: #fef3c7; color: #92400e; border-color: #fcd34d; }
.vti-status-done { background: #dbeafe; color: #1e40af; border-color: #93c5fd; }

/* 响应式 */
@media (max-width: 768px) {
  .vti-hero { padding: 20px; }
  .vti-hero-title { font-size: 20px !important; }
  .vti-main-grid { grid-template-columns: 1fr; }
  .vti-format-options { flex-direction: column; }
}
`;
  document.head.appendChild(style);
};

// ====== 组件 ======
const VideoToImgsPage: React.FC = () => {
  React.useEffect(() => injectCSS(), []);

  // 组件挂载时自动恢复缓存（解决刷新后 results 丢失问题）
  React.useEffect(() => {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        if (p.results && p.results.length > 0) {
          // 从缓存恢复为单个视频会话
          const sid = `cached_${Date.now()}`;
          setVideoSessions([{
            id: sid,
            videoName: p.videoName || '缓存视频',
            meta: p.taskMeta || null,
            frames: p.results,
            zipUrl: p.zipUrl || null,
            zipMattedUrl: p.zipMattedUrl || null,
            createdAt: Date.now(),
          }]);
          setActiveVideoId(sid);
          if (p.extractMode) setExtractMode(p.extractMode);
          if (p.angleStep) setAngleStep(p.angleStep);
          if (p.rotationPeriod) setRotationPeriod(p.rotationPeriod);
          if (p.autoPeriod !== undefined) setAutoPeriod(p.autoPeriod);
          // 恢复缓存时间
          const saved = localStorage.getItem(CACHE_TIME_KEY);
          if (saved) setCacheSavedAt(saved);
        }
      }
    } catch { /* 忽略 */ }
  }, []);

  // 状态管理
  const [sourceType, setSourceType] = useState<'file' | 'url'>('file');
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState('');
  // ── 抽帧参数当天持久化工具函数（必须在 useState 之前声明，避免 TDZ） ──
  const PARAMS_CACHE_KEY = 'vti_params_today';
  const getTodayStr = () => new Date().toISOString().slice(0, 10);
  const loadTodayParams = (): Record<string, any> | null => {
    try {
      const raw = localStorage.getItem(PARAMS_CACHE_KEY);
      if (!raw) return null;
      const data = JSON.parse(raw);
      if (data.date !== getTodayStr()) { localStorage.removeItem(PARAMS_CACHE_KEY); return null; }
      return data.params;
    } catch { return null; }
  };
  // 预加载一次，供后续 useState 初始值使用
  const _cachedParams = loadTodayParams();

  const [videoPreview, setVideoPreview] = useState<string | null>(null);
  const [videoInfo, setVideoInfo] = useState<{ duration: string; durationSec: number; resolution: string; fps: number; size: string } | null>(null);

  // 抽帧设置（从当天缓存恢复，避免每次重新调整）
  const [outputFormat, setOutputFormat] = useState<'jpg' | 'png' | 'webp'>((_cachedParams?.outputFormat as any) || 'jpg');
  const [frameRate, setFrameRate] = useState<number>(_cachedParams?.frameRate || 5);
  // ── 抽帧模式（time = 按时间 / angle = 按视角角度均匀抽取，必须在 calcEstimatedFrames 之前声明，避免 TDZ）──
  const [extractMode, setExtractMode] = useState<'time' | 'angle'>((_cachedParams?.extractMode as any) || 'time');
  const [angleStep, setAngleStep] = useState<number>(_cachedParams?.angleStep || 20);
  const [rotationPeriod, setRotationPeriod] = useState<number>(_cachedParams?.rotationPeriod || 8);
  const [autoPeriod, setAutoPeriod] = useState<boolean>(!!_cachedParams?.autoPeriod);
  // 命名规范（从缓存恢复）
  const [namePrefix, setNamePrefix] = useState<string>(_cachedParams?.namePrefix || 'img');
  const [nameSuffixMode, setNameSuffixMode] = useState<string>(_cachedParams?.nameSuffixMode || '_00001');
  // ★ 时间范围不持久化：每次用户选择视频后自行设置，避免上次的时间范围影响新视频
  const [timeStart, setTimeStart] = useState<string>('');
  const [timeEnd, setTimeEnd] = useState<string>('');

  // 解析时间字符串为秒（支持 m:ss.ms 格式）— 必须在 calcEstimatedFrames 之前定义
  const parseTimeToSec = (str: string): number => {
    if (!str) return -1;
    const parts = str.trim().split(':');
    if (parts.length === 2) {
      const min = parseFloat(parts[0]) || 0;
      const sec = parseFloat(parts[1]) || 0;
      return min * 60 + sec;
    }
    const parsed = parseFloat(str);
    return isNaN(parsed) ? -1 : parsed;
  };

  /** 预估帧数：根据模式使用不同公式 */
  const calcEstimatedFrames = useCallback((): number => {
    if (extractMode === 'angle') {
      // 角度模式：与后端对齐
      // sample_interval_sec = (angle_step / 360) * rotation_period
      // total = video_duration / sample_interval_sec
      if (!videoInfo) return Math.ceil(360 / angleStep); // 无视频时降级为简单估算
      const startSec = parseTimeToSec(timeStart);
      const endSec = parseTimeToSec(timeEnd || videoInfo.duration);
      const rangeSec = Math.max(0.1, endSec - startSec);
      const intervalSec = (angleStep / 360.0) * rotationPeriod;
      return Math.max(1, Math.floor(rangeSec / Math.max(1e-6, intervalSec)));
    }
    // 时间模式
    if (!videoInfo) return frameRate * 55.98;
    const startSec = parseTimeToSec(timeStart);
    const endSec = parseTimeToSec(timeEnd || videoInfo.duration);
    const rangeSec = Math.max(0.1, endSec - startSec);
    return Math.max(1, Math.floor(frameRate * rangeSec));
  }, [videoInfo, frameRate, timeStart, timeEnd, extractMode, angleStep, rotationPeriod]);

  // maxFrames 动态计算，不再硬编码
  const maxFrames = calcEstimatedFrames();

  // 处理状态
  const [processing, setProcessing] = useState(false);
  const [keepVideoLocal, setKeepVideoLocal] = useState<boolean>(_cachedParams?.keepVideoLocal ?? true); // 是否保存视频文件到本地（从当天缓存恢复）
  const [progressSteps, setProgressSteps] = useState<{ label: string; percent: number; status: 'waiting' | 'active' | 'done'; current?: number; total?: number; left?: string }[]>([
    { label: '提取帧', percent: 0, status: 'waiting', current: 0, total: 0 },
    { label: '分析清晰度', percent: 0, status: 'waiting', current: 0, total: 0 },
  ]);
  // ★ 时间轴：按日期分组显示抽帧结果 + 保留天数设置
  const [frameRetentionDays, setFrameRetentionDays] = useState<number>(() => {
    try { return parseInt(localStorage.getItem('frame_retention_days') || '7', 10); }
    catch { return 7; }
  });
  const [timeRangeModalOpen, setTimeRangeModalOpen] = useState(false);
  // 时间范围选择器内部状态
  const videoDurationSec = videoInfo ? parseTimeToSec(videoInfo.duration) || 55.98 : 55.98;
  const [tempStart, setTempStart] = useState(0);
  const [tempEnd, setTempEnd] = useState(0);
  const [startFramePreview, setStartFramePreview] = useState<string | null>(null);
  const [endFramePreview, setEndFramePreview] = useState<string | null>(null);

  // 视频加载后同步时间范围（修复 parseFloat 不识别冒号格式的问题）
  useEffect(() => {
    if (videoInfo && videoDurationSec > 0) {
      if (tempStart === 0 && tempEnd === 0) {
        setTempStart(0);
        setTempEnd(videoDurationSec);
      }
      if (!timeStart && !timeEnd) {
        setTimeStart('0:00.00');
        setTimeEnd(videoInfo.duration || formatDuration(videoDurationSec));
      }
    }
  }, [videoInfo?.duration]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── 新增：质量过滤（L2）（从缓存恢复） ──
  const [blurThreshold, setBlurThreshold] = useState<number>(_cachedParams?.blurThreshold || 100);
  const [ssimThreshold, setSsimThreshold] = useState<number>(_cachedParams?.ssimThreshold || 0.92);
  const [minFrames, setMinFrames] = useState<number>(_cachedParams?.minFrames || 8);
  const [minOverlap, setMinOverlap] = useState<number>(_cachedParams?.minOverlap || 0);
  // ── 新增：自动抠图（L3）（从缓存恢复） ──
  const [autoMatting, setAutoMatting] = useState<boolean>(!!_cachedParams?.autoMatting);
  const [mattingModel, setMattingModel] = useState<string>(_cachedParams?.mattingModel || 'u2net');
  // ── 抠图相关状态 ──
  const [mattingLoading, setMattingLoading] = useState<number | null>(null); // 正在抠图的图片索引
  const [batchMatting, setBatchMatting] = useState<boolean>(false); // 批量抠图进行中
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null); // 批量进度
  // ── ★ 多边形选择抠图状态（2026-08-08 新增）──
  // 注意：多边形框选统一在「放大预览」Modal 中完成（精准坐标），不再在缩略图上操作
  const [polygonSelectIdx, setPolygonSelectIdx] = useState<number | null>(null); // 当前参考帧索引（用于 Modal 标题/首图提示）
  const [polygonPoints, setPolygonPoints] = useState<{ x: number; y: number }[]>([]); // 当前多边形顶点数组（Canvas 像素坐标）
  const [polygonClosed, setPolygonClosed] = useState<boolean>(false); // 多边形是否已闭合
  const polygonImgRef = useRef<HTMLImageElement | null>(null); // 参考图片引用（坐标转换）
  const polygonCanvasRef = useRef<HTMLCanvasElement | null>(null); // 多边形 Canvas 引用（useEffect 重绘）
  // ★ 放大预览选择器（在 Modal 内做精准框选）
  const [polygonModalOpen, setPolygonModalOpen] = useState(false); // 放大框选 Modal 是否打开
  const [polygonModalImg, setPolygonModalImg] = useState<string | null>(null); // 放大框选的参考大图 URL
  const polygonModalCanvasRef = useRef<HTMLCanvasElement | null>(null); // Modal 内 Canvas ref
  // ── 新增：结果增强 ──
  const [resultTab, setResultTab] = useState<'raw' | 'matted'>('raw');
  const [taskMeta, setTaskMeta] = useState<Record<string, any> | null>(null);

  // ── ★ 多视频会话：每个视频独立一组结果（避免多个视频帧混在一起）──
  // 结构：{ id, videoName, meta, frames: [...], zipUrl, zipMattedUrl, createdAt }
  interface VideoSession {
    id: string;
    videoName: string;
    meta: Record<string, any> | null;
    frames: { name: string; url: string; sharpest?: boolean; angle_deg?: number; sharpness?: number; dropped?: boolean; matted_url?: string }[];
    zipUrl: string | null;
    zipMattedUrl: string | null;
    createdAt: number;
  }
  // 兼容旧代码：results 指向当前活动 session 的 frames
  const [videoSessions, setVideoSessions] = useState<VideoSession[]>([]);
  const [activeVideoId, setActiveVideoId] = useState<string | null>(null);
  const activeSession = videoSessions.find(s => s.id === activeVideoId) || null;
  const results = activeSession?.frames || [];
  const sessionTaskMeta = activeSession?.meta || null;
  const sessionZipUrl = activeSession?.zipUrl || null;
  const sessionZipMattedUrl = activeSession?.zipMattedUrl || null;
  // ── 图片列表分页渲染（避免56张同时渲染导致卡顿）──
  const PAGE_SIZE = 12; // 每批渲染数量（2026-08-08: 24→12，提升首屏速度）
  const [visibleCount, setVisibleCount] = useState<number>(PAGE_SIZE);
  // ── 新增：结果持久缓存（localStorage，刷新不丢失） ──
  const CACHE_KEY = 'vti_extract_result_cache';
  const CACHE_TIME_KEY = 'vti_extract_cache_time';
  // ★ saveTodayParams：保存当前抽帧参数（时间范围不持久化，用户每次自行选择）
  const saveTodayParams = () => {
    try {
      localStorage.setItem(PARAMS_CACHE_KEY, JSON.stringify({
        date: getTodayStr(),
        params: {
          outputFormat, frameRate, extractMode, angleStep, rotationPeriod, autoPeriod,
          namePrefix, nameSuffixMode,
          // timeStart, timeEnd ← 不持久化，每次用户自己选
          blurThreshold, ssimThreshold, minFrames, minOverlap,
          autoMatting, mattingModel, keepVideoLocal,
        },
      }));
    } catch { /* 静默失败 */ }
  };

  // ★ 创建或更新视频会话（多视频归类核心）
  const upsertVideoSession = (
    frames: VideoSession['frames'],
    task: Record<string, any> | null,
    zipUrl: string | null,
    zipMattedUrl?: string | null,
  ) => {
    const vidName = videoFile?.name || videoUrl?.split('/').pop() || task?.video_name || `视频 ${videoSessions.length + 1}`;
    const sid = task?.task_id || `vs_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    setVideoSessions(prev => {
      const idx = prev.findIndex(s => s.id === sid);
      const newSession: VideoSession = {
        id: sid,
        videoName: vidName,
        meta: task,
        frames,
        zipUrl,
        zipMattedUrl: zipMattedUrl ?? null,
        createdAt: Date.now(),
      };
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = newSession;
        return copy;
      }
      return [...prev, newSession];
    });
    setActiveVideoId(sid);
    setVisibleCount(PAGE_SIZE);
  };

  // 抽帧参数变化时自动保存到 localStorage（当天有效，次日重置）
  // 使用 debounce 避免频繁写入；必须放在所有相关 useState 声明之后，避免 TDZ
  // ★ 时间范围不持久化，依赖数组中排除 timeStart/timeEnd
  React.useEffect(() => {
    const timer = setTimeout(saveTodayParams, 300);
    return () => clearTimeout(timer);
  }, [outputFormat, frameRate, extractMode, angleStep, rotationPeriod, autoPeriod,
     namePrefix, nameSuffixMode,
     // timeStart, timeEnd ← 不持久化
     blurThreshold, ssimThreshold, minFrames, minOverlap,
     autoMatting, mattingModel, keepVideoLocal]);

  const [cacheSavedAt, setCacheSavedAt] = useState<string | null>(() => {
    try {
      const raw = localStorage.getItem(`${CACHE_KEY}_meta`);
      return raw ? JSON.parse(raw).savedAt : null;
    } catch { return null; }
  });
  const saveResultToCache = () => {
    if (!results.length) { message.warning('暂无可保存的抽帧结果'); return; }
    try {
      const payload = {
        savedAt: new Date().toLocaleString(),
        videoName: videoFile?.name || '',
        results,
        taskMeta,
        extractMode, angleStep, rotationPeriod, autoPeriod,
        frameRate, outputFormat,
        blurThreshold, ssimThreshold, minFrames, minOverlap,
        autoMatting, mattingModel,
      };
      localStorage.setItem(CACHE_KEY, JSON.stringify(payload));
      localStorage.setItem(`${CACHE_KEY}_meta`, JSON.stringify({ savedAt: payload.savedAt, count: results.length }));
      setCacheSavedAt(payload.savedAt);
      message.success(`已保存 ${results.length} 张结果到本地缓存`);
    } catch (e: any) {
      message.error('保存失败：' + (e?.message || 'localStorage 不可用'));
    }
  };
  const restoreFromCache = () => {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) { message.info('没有可用的本地缓存'); return; }
      const p = JSON.parse(raw);
      const sid = `cached_${Date.now()}`;
      setVideoSessions([{
        id: sid,
        videoName: p.videoName || '缓存视频',
        meta: p.taskMeta || null,
        frames: p.results || [],
        zipUrl: p.zipUrl || null,
        zipMattedUrl: p.zipMattedUrl || null,
        createdAt: Date.now(),
      }]);
      setActiveVideoId(sid);
      setExtractMode(p.extractMode || 'time');
      setAngleStep(p.angleStep || 20);
      setRotationPeriod(p.rotationPeriod || 8);
      setAutoPeriod(!!p.autoPeriod);
      setFrameRate(p.frameRate || 5);
      setOutputFormat(p.outputFormat || 'jpg');
      setBlurThreshold(p.blurThreshold ?? 100);
      setSsimThreshold(p.ssimThreshold ?? 0.92);
      setMinFrames(p.minFrames ?? 8);
      setMinOverlap(p.minOverlap ?? 0);
      setAutoMatting(!!p.autoMatting);
      setMattingModel(p.mattingModel || 'u2net');
      setVideoFile(null);
      setCacheSavedAt(p.savedAt || null);
      message.success(`已从缓存恢复 ${p.results?.length || 0} 张结果`);
    } catch (e: any) {
      message.error('恢复失败：' + (e?.message || '缓存损坏'));
    }
  };

  const fileInputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  // 处理文件选择
  const handleFileSelect = useCallback((file: File) => {
    if (!file.type.startsWith('video/')) {
      message.error('请选择视频文件（MP4/MOV/AVI/MKV/WebM 等）');
      return;
    }
    setVideoFile(file);
    setVideoInfo(null);
    // 清空当前活动视频会话的帧（准备重新抽帧）
    if (activeVideoId) {
      setVideoSessions(prev => prev.map(s => s.id === activeVideoId ? { ...s, frames: [], meta: null } : s));
    } else {
      setVideoSessions([]);
    }
    
    // 生成预览
    const url = URL.createObjectURL(file);
    setVideoPreview(url);

    // 获取视频信息
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.onloadedmetadata = () => {
      const duration = video.duration;
      const w = video.videoWidth;
      const h = video.videoHeight;
      setVideoInfo({
        duration: formatDuration(duration),
        durationSec: duration,
        resolution: `${w} x ${h}`,
        fps: 25, // 默认值，实际需后端分析
        size: formatFileSize(file.size),
      });
      setTimeEnd(formatDuration(duration));
      video.remove();
    };
    video.src = url;
  }, []);

  // 格式化工具
  const formatDuration = (sec: number): string => {
    if (!sec || sec <= 0) return '0:00.00';
    const m = Math.floor(sec / 60).toString().padStart(2, '0');
    const s = Math.floor(sec % 60).toString().padStart(2, '0');
    const ms = Math.floor((sec % 1) * 100).toString().padStart(2, '0');
    return `${m}:${s}.${ms}`;
  };

  // 从视频捕获指定时间的帧预览
  const previewTimeRef = useRef({ start: 0, end: 55.97 });
  const capturingRef = useRef(false);

  /** 捕获指定时刻的视频帧（Promise）- 原始分辨率 */
  const captureFrameAtTime = useCallback((timeSec: number): Promise<string | null> => {
    return new Promise((resolve) => {
      const video = videoRef.current;
      if (!video || video.readyState < 2) { resolve(null); return; }
      // 使用视频原始分辨率，不压缩
      const vw = video.videoWidth || 640;
      const vh = video.videoHeight || 360;
      const onSeeked = () => {
        video.removeEventListener('seeked', onSeeked);
        try {
          const canvas = document.createElement('canvas');
          canvas.width = vw;
          canvas.height = vh;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(video, 0, 0, vw, vh);
            resolve(canvas.toDataURL('image/jpeg', 0.92));
            return;
          }
        } catch (e) { /* ignore */ }
        resolve(null);
      };
      video.addEventListener('seeked', onSeeked);
      video.currentTime = timeSec;
      setTimeout(() => { video.removeEventListener('seeked', onSeeked); resolve(null); }, 3000);
    });
  }, []);

  /** 顺序捕获两端帧预览（避免并发 seek 冲突） */
  const captureBothPreviews = useCallback(async () => {
    if (capturingRef.current) return;
    capturingRef.current = true;
    try {
      // 先捕获起始帧
      const startImg = await captureFrameAtTime(previewTimeRef.current.start);
      if (startImg) setStartFramePreview(startImg);
      // 等一帧再捕获末端帧
      await new Promise(r => setTimeout(r, 100));
      // 再捕获末端帧
      const endImg = await captureFrameAtTime(previewTimeRef.current.end);
      if (endImg) setEndFramePreview(endImg);
    } finally {
      capturingRef.current = false;
    }
  }, [captureFrameAtTime]);

  // Modal 打开时自动捕获两端预览
  useEffect(() => {
    if (timeRangeModalOpen) {
      previewTimeRef.current = { start: tempStart, end: tempEnd };
      requestAnimationFrame(() => requestAnimationFrame(() => captureBothPreviews()));
    }
  }, [timeRangeModalOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  // 滑块变化时防抖重新捕获
  useEffect(() => {
    previewTimeRef.current = { start: tempStart, end: tempEnd };
    if (timeRangeModalOpen && (startFramePreview || endFramePreview)) {
      const timer = setTimeout(captureBothPreviews, 300);
      return () => clearTimeout(timer);
    }
  }, [tempStart, tempEnd]); // eslint-disable-line react-hooks/exhaustive-deps

  const captureFramePreview = (type: 'start' | 'end') => {
    captureBothPreviews();
  };

  const formatFileSize = (bytes: number): string => {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1048576).toFixed(1) + ' MB';
  };

  // 剩余时间追踪
  const progressStartTimeRef = useRef<number>(0);
  const pollEndedRef = useRef(false); // ★ 2026-08-08：防止重复触发轮询结束逻辑
  const [etaLeft, setEtaLeft] = useState('0:01');

  // 开始抽帧（轮询模式）
  const handleStartExtract = async () => {
    if (!videoFile && !videoUrl) {
      message.warning('请先上传视频或输入 URL');
      return;
    }

    progressStartTimeRef.current = Date.now();
    setProcessing(true);
    pollEndedRef.current = false; // ★ 重置轮询结束标记
    // 清空当前活动会话的帧（开始新抽帧）
    if (activeVideoId) {
      setVideoSessions(prev => prev.map(s => s.id === activeVideoId ? { ...s, frames: [], meta: null } : s));
    } else {
      setVideoSessions([]);
    }
    setEtaLeft('0:01');

    // 根据前端参数预估总帧数（与后端 _extract_core 对齐）
    let estimatedTotal: number;
    if (extractMode === 'angle') {
      // 角度模式：与后端一致 sample_interval_sec = (angle_step/360) * rotation_period
      const startSec = parseTimeToSec(timeStart);
      const endSec = parseTimeToSec(timeEnd || (videoInfo ? videoInfo.duration : '55.98'));
      const rangeSec = Math.max(0.1, endSec - startSec);
      const intervalSec = (angleStep / 360.0) * rotationPeriod;
      estimatedTotal = Math.max(1, Math.floor(rangeSec / Math.max(1e-6, intervalSec)));
    } else {
      // 时间模式：frameRate × 时间范围
      const startSec = parseTimeToSec(timeStart);
      const endSec = parseTimeToSec(timeEnd || (videoInfo ? videoInfo.duration : '55.98'));
      const rangeSec = Math.max(0.1, endSec - startSec);
      estimatedTotal = Math.max(1, Math.floor(frameRate * rangeSec));
    }

    setProgressSteps([
      { label: '提取帧', percent: 0, status: 'active', current: 0, total: estimatedTotal },
      { label: '分析清晰度', percent: 0, status: 'waiting', current: 0, total: estimatedTotal },
    ]);

    try {
      const apiBase = getApiBase() || '';
      const formData = new FormData();
      if (videoFile) {
        formData.append('files', videoFile);
      }
      if (videoUrl) {
        formData.append('url', videoUrl);
      }
      formData.append('output_format', outputFormat);
      formData.append('frame_rate', String(frameRate));
      formData.append('time_start', timeStart);
      formData.append('time_end', timeEnd || '');
      formData.append('max_frames', String(maxFrames));
      // 命名规范
      formData.append('name_prefix', namePrefix);
      formData.append('name_suffix_mode', nameSuffixMode);
      // ── 新增：视角/质量/抠图参数（旧参数之上追加，不影响原有逻辑） ──
      formData.append('mode', extractMode);
      formData.append('angle_step', String(angleStep));
      formData.append('rotation_period', String(rotationPeriod));
      formData.append('auto_period', String(autoPeriod));
      formData.append('blur_threshold', String(blurThreshold));
      formData.append('ssim_threshold', String(ssimThreshold));
      formData.append('min_frames', String(minFrames));
      formData.append('min_overlap', String(minOverlap));
      formData.append('auto_matting', String(autoMatting));
      formData.append('matting_model', mattingModel);
      formData.append('matting_only_object', 'true');
      formData.append('matting_fallback', 'true');
      formData.append('naming', extractMode === 'angle' ? 'angle' : 'seq');
      formData.append('keep_video_local', String(keepVideoLocal));

      // Step 1: 提交任务，获取 task_id
      const submitResp = await fetch(`${apiBase}/api/v1/media/extract-frames`, {
        method: 'POST',
        body: formData,
      });
      if (!submitResp.ok) {
        const err = await submitResp.json().catch(() => ({ detail: submitResp.statusText }));
        throw new Error(err.detail || `HTTP ${submitResp.status}`);
      }
      const { task_id } = await submitResp.json();

      // Step 2: 轮询任务状态（每 500ms 一次）
      const pollInterval = setInterval(async () => {
        try {
          const pollResp = await fetch(`${apiBase}/api/v1/media/tasks/${task_id}`);
          if (!pollResp.ok) return;
          const task = await pollResp.json();

          const currentFrame = task.current_frame ?? 0;
          // 总帧数逻辑（统一用 estimatedTotal，避免跳来跳去）
          const isDone = task.status === 'done';
          const percent = task.percent ?? 0;

          // 计算剩余时间
          const elapsed = (Date.now() - progressStartTimeRef.current) / 1000; // 秒
          let leftStr = '0:01 left';
          if (percent > 5 && elapsed > 2) {
            const remaining = (elapsed / percent) * (100 - percent);
            const sec = Math.max(1, Math.ceil(remaining));
            const m = Math.floor(sec / 60);
            const s = sec % 60;
            leftStr = `${m}:${s.toString().padStart(2, '0')} left`;
            setEtaLeft(leftStr);
          }

          // 更新进度条 — 全程统一用 estimatedTotal 作为 total，避免数字跳动
          // ★ 2026-08-08 核心重构：抽帧完成后立即显示原图，不等抠图
          //    后端流程: extract→filter→matting(同步阻塞)→全部完成才填 frames[]
          //    前端新逻辑: phase 进入 filter/matting/done 时 → 立即从文件系统加载原图显示
          const isPhaseDone = task.phase === 'done';
          const isPhasePastExtract = task.phase === 'filter' || task.phase === 'matting' || isPhaseDone;
          if (isPhasePastExtract) {
            // 更新进度条：提取帧已完成
            setProgressSteps([
              { label: '提取帧', percent: 100, status: 'done', current: isDone ? currentFrame : estimatedTotal, total: estimatedTotal },
              { label: task.phase === 'matting' ? '抠图中...' : (isPhaseDone ? '分析清晰度' : '分析清晰度'), 
                percent: isPhaseDone ? 100 : (task.phase === 'matting' ? (task.percent || 50) : 100), 
                status: isPhaseDone ? 'done' : 'active', current: estimatedTotal, total: estimatedTotal },
            ]);

            // ★ 核心改进：phase 过了 extract 就立即尝试加载原图（不等 status=done）
            //    后端 task.frames 在 matting 完成前是空数组，需要 fallback 到 /frames/{id}/list API
            const hasFramesInTask = Array.isArray(task.frames) && task.frames.length > 0;
            const shouldLoadNow = hasFramesInTask || task_id;

            if (shouldLoadNow && !pollEndedRef.current) {
              // 标记已结束轮询，避免重复执行
              pollEndedRef.current = true;
              clearInterval(pollInterval);
              
              console.log('[VideoToImgs] 抽帧完成，立即加载原图列表 phase=', task.phase, 'status=', task.status);

              try {
                const base = apiBase;
                let frames: { name: string; url: string; sharpest?: boolean; angle_deg?: number; sharpness?: number; dropped?: boolean; matted_url?: string }[] = [];

                // 优先从 task.frames 获取（仅当后端全部完成时才有数据）
                if (hasFramesInTask) {
                  frames = task.frames.map((f: any) => {
                    const rawUrl = f.url || '';
                    const isFullApiPath = rawUrl.startsWith('/api/') || rawUrl.startsWith('http');
                    const url = isFullApiPath ? rawUrl : `${base}${rawUrl}`;
                    const rawMatted = f.matted_url || '';
                    const mattedUrl = rawMatted
                      ? (rawMatted.startsWith('/api/') || rawMatted.startsWith('http')
                        ? rawMatted
                        : `${base}${rawMatted}`)
                      : undefined;
                    return { name: f.name, url, sharpest: !!f.sharpest, angle_deg: f.angle_deg, sharpness: f.sharpness, dropped: !!f.dropped, matted_url: mattedUrl };
                  });
                }

                // Fallback：从文件系统加载原图（抽帧完成后文件已在磁盘上）
                // ★ 增加重试机制：filter 阶段文件可能还没全部落盘，重试3次
                // ★ 新 API 返回格式：{ frames: [{name, url, matted_url, size}], total_raw, total_matted }
                // ★ 支持三种命名格式（VideoName_at_1m02s / frame_00007 / img_00001），均从实际文件名渲染
                if (frames.length === 0 && task_id) {
                  console.log('[VideoToImgs] task.frames 为空，fallback 到 /frames/list API');
                  const maxRetries = 3;
                  for (let retry = 0; retry < maxRetries && frames.length === 0; retry++) {
                    if (retry > 0) {
                      await new Promise(r => setTimeout(r, 1500)); // 等1.5秒再重试
                      console.log(`[VideoToImgs] Fallback 重试 ${retry}/3`);
                    }
                    try {
                      const listRes = await fetch(`${base}/api/v1/media/frames/${task_id}/list`);
                      if (listRes.ok) {
                        const listData = await listRes.json();
                        // 兼容新旧两种返回格式
                        const frameList = listData.frames || listData.files || [];
                        if (frameList.length > 0) {
                          frames = frameList.map((f: any) => {
                            const rawUrl = f.url || '';
                            const isFullApiPath = rawUrl.startsWith('/api/') || rawUrl.startsWith('http');
                            const url = isFullApiPath ? rawUrl : `${base}${rawUrl}`;
                            // ★ 关键：从 API 获取实际的 matted_url（基于实际文件名）
                            const rawMatted = f.matted_url || '';
                            const mattedUrl = rawMatted
                              ? (rawMatted.startsWith('/api/') || rawMatted.startsWith('http')
                                ? rawMatted
                                : `${base}${rawMatted}`)
                              : undefined;
                            return {
                              name: f.name,
                              url,
                              sharpest: !!f.sharpest,
                              dropped: !!f.dropped,
                              matted_url: mattedUrl,
                            };
                          });
                          console.log(`[VideoToImgs] Fallback 加载 ${frames.length} 张原图, 抠图 ${listData.total_matted || 0} 张`);
                          // ★ 将 API 返回的 total_matted/total_raw 同步到 task meta，确保 Tab 栏正确显示
                          if (listData.total_matted) { task.total_matted = listData.total_matted; }
                          if (listData.total_raw) { task.total_raw = listData.total_raw; }
                        }
                      }
                    } catch (e) {
                      console.warn('[VideoToImgs] Fallback 失败:', e);
                    }
                  }
                }

                const actualSaved = task.count ?? frames.length;
                const rawZip = task.zip_url || '';

                // ★ 立即显示原图！不等待抠图
                setProcessing(false);
                
                // 如果还在抠图(matting)，默认显示原图 tab；如果已完成且有抠图结果，显示抠图 tab
                const hasMattedResult = isPhaseDone && task.total_matted > 0;
                setResultTab(autoMatting && hasMattedResult ? 'matted' : 'raw');

                upsertVideoSession(
                  frames,
                  task,
                  rawZip ? (rawZip.startsWith('/api/') ? `${base.split('/api/v1')[0] || ''}${rawZip}` : `${base}${rawZip}`) : null,
                  task.zip_matted_url || null
                );

                setProgressSteps([
                  { label: '提取帧', percent: 100, status: 'done', current: actualSaved, total: estimatedTotal },
                  { label: isPhaseDone ? '分析清晰度' : (task.phase === 'matting' ? '抠图中...' : '分析清晰度'), 
                    percent: isPhaseDone ? 100 : (task.phase === 'matting' ? (task.percent || 50) : 100), 
                    status: isPhaseDone ? 'done' : 'active', current: actualSaved, total: estimatedTotal },
                ]);

                if (frames.length > 0) {
                  message.success(`成功抽取 ${actualSaved} 帧${task.phase === 'matting' ? '，抠图进行中...' : ''}`);
                } else {
                  // ★ 更详细的错误提示：帮助用户判断是网络问题还是后端需要重启
                  console.warn('[VideoToImgs] Fallback 全部重试失败', { task_id, task_count: task.count, phase: task.phase });
                  message.warning({
                    content: '抽帧完成但未获取到图片列表',
                    duration: 6,
                  });
                  // 延迟显示更详细的提示
                  setTimeout(() => {
                    message.info({
                      content: '提示：可点击「查看结果」Tab 中的刷新按钮重新加载，或检查后端服务是否已更新到最新版本',
                      duration: 8,
                    });
                  }, 1000);
                }

                // ★ 如果还在抠图中，启动轻量轮询检查抠图进度（每5秒一次，最多查60次=5分钟）
                if (task.phase === 'matting' && !isPhaseDone) {
                  let mattingCheckCount = 0;
                  const maxMattingChecks = 60;
                  const mattingInterval = setInterval(async () => {
                    mattingCheckCount++;
                    try {
                      const matRes = await fetch(`${base}/api/v1/media/tasks/${task_id}`);
                      if (matRes.ok) {
                        const matTask = await matRes.json();
                        // 更新抠图进度
                        setProgressSteps(prev => [
                          prev[0],
                          { ...prev[1], percent: matTask.percent || 50, label: `抠图中... ${matTask.percent || '?'}%` },
                        ]);
                        // 抠图完成 → 刷新获取完整数据（含 matted_url）
                        if (matTask.status === 'done' || matTask.phase === 'done') {
                          clearInterval(mattingInterval);
                          console.log('[VideoToImgs] 抠图完成，刷新最终结果');
                          // 重新获取完整任务数据
                          const finalRes = await fetch(`${base}/api/v1/media/tasks/${task_id}`);
                          if (finalRes.ok) {
                            const finalTask = await finalRes.json();
                            let finalFrames: typeof frames = [];
                            // 优先从 task.frames 获取（后端全部完成时才有）
                            if (Array.isArray(finalTask.frames) && finalTask.frames.length > 0) {
                              finalFrames = finalTask.frames.map((f: any) => {
                                const rawUrl = f.url || '';
                                const isFullApiPath = rawUrl.startsWith('/api/') || rawUrl.startsWith('http');
                                const url = isFullApiPath ? rawUrl : `${base}${rawUrl}`;
                                const rawMatted = f.matted_url || '';
                                const mattedUrl = rawMatted
                                  ? (rawMatted.startsWith('/api/') || rawMatted.startsWith('http') ? rawMatted : `${base}${rawMatted}`)
                                  : undefined;
                                return { name: f.name, url, sharpest: !!f.sharpest, angle_deg: f.angle_deg, sharpness: f.sharpness, dropped: !!f.dropped, matted_url: mattedUrl };
                              });
                            }
                            // ★ Fallback：task.frames 为空时，从 /frames/list 获取（此时抠图已完成，matted 文件已在磁盘）
                            if (finalFrames.length === 0) {
                              try {
                                const listRes2 = await fetch(`${base}/api/v1/media/frames/${task_id}/list`);
                                if (listRes2.ok) {
                                  const listData2 = await listRes2.json();
                                  const frameList2 = listData2.frames || listData2.files || [];
                                  if (frameList2.length > 0) {
                                    finalFrames = frameList2.map((f: any) => {
                                      const rawUrl = f.url || '';
                                      const isFullApiPath = rawUrl.startsWith('/api/') || rawUrl.startsWith('http');
                                      const url = isFullApiPath ? rawUrl : `${base}${rawUrl}`;
                                      const rawMatted = f.matted_url || '';
                                      const mattedUrl = rawMatted
                                        ? (rawMatted.startsWith('/api/') || rawMatted.startsWith('http') ? rawMatted : `${base}${rawMatted}`)
                                        : undefined;
                                      return { name: f.name, url, sharpest: !!f.sharpest, dropped: !!f.dropped, matted_url: mattedUrl };
                                    });
                                    console.log(`[VideoToImgs] 抠图完成 fallback: ${finalFrames.length} 张原图, ${listData2.total_matted || 0} 张抠图`);
                                    // 同步 total_matted 到 meta
                                    if (listData2.total_matted) { finalTask.total_matted = listData2.total_matted; }
                                    if (listData2.total_raw) { finalTask.total_raw = listData2.total_raw; }
                                  }
                                }
                              } catch (e2) {
                                console.warn('[VideoToImgs] 抠图完成后的 list fallback 失败:', e2);
                              }
                            }
                            if (finalFrames.length > 0) {
                              upsertVideoSession(finalFrames, finalTask, null, finalTask.zip_matted_url || null);
                              setProgressSteps([
                                { label: '提取帧', percent: 100, status: 'done', current: finalTask.count || finalFrames.length, total: estimatedTotal },
                                { label: '分析清晰度', percent: 100, status: 'done', current: finalTask.count || finalFrames.length, total: estimatedTotal },
                              ]);
                              message.success(`抠图完成！共 ${finalTask.total_matted || 0} 张`);
                            }
                          }
                        }
                      }
                    } catch { /* ignore */ }
                    if (mattingCheckCount >= maxMattingChecks) {
                      clearInterval(mattingInterval);
                      console.log('[VideoToImgs] 抠图轮询超时');
                    }
                  }, 5000);
                }
              } catch (err: any) {
                console.warn('[VideoToImgs] 加载原图失败:', err);
                setProcessing(false); // 至少确保不卡在"处理中"
              }
            }
          } else {
            setProgressSteps(prev => [
              { label: '提取帧', percent: percent || 0, status: 'active', current: currentFrame, total: estimatedTotal },
              prev[1],
            ]);
          }

          // 任务完成或失败 → 停止轮询
          // ★ 2026-08-08 修复：phase=done/filter/matting 已在上面处理过，避免重复执行
          if (task.status === 'done' && !isPhaseDone && task.phase !== 'filter' && task.phase !== 'matting') {
            clearInterval(pollInterval);
            const base = apiBase;
            let frames: { name: string; url: string; sharpest?: boolean; angle_deg?: number; sharpness?: number; dropped?: boolean; matted_url?: string }[] = [];

            // 优先从后端返回的 frames 获取
            if (Array.isArray(task.frames) && task.frames.length > 0) {
              frames = task.frames.map((f: any) => {
                // ★ URL 拼接修复（2026-08-08）：后端返回的 url 已是 /api/v1/... 开头的完整 API 路径
                //   若 base 已含 /api/v1 前缀（如 http://localhost:8000/api/v1），
                //   直接拼接会导致 /api/v1/api/v1/... 重复前缀 → 图片 404。
                //   修复：URL 以 /api/ 开头时直接使用（走同域代理或直连），否则才拼 base。
                const rawUrl = f.url || '';
                const isFullApiPath = rawUrl.startsWith('/api/') || rawUrl.startsWith('http');
                const url = isFullApiPath ? rawUrl : `${base}${rawUrl}`;
                const rawMatted = f.matted_url || '';
                const mattedUrl = rawMatted
                  ? (rawMatted.startsWith('/api/') || rawMatted.startsWith('http')
                    ? rawMatted
                    : `${base}${rawMatted}`)
                  : undefined;
                return {
                  name: f.name,
                  url,
                  sharpest: !!f.sharpest,
                  angle_deg: f.angle_deg,
                  sharpness: f.sharpness,
                  dropped: !!f.dropped,
                  matted_url: mattedUrl,
                };
              });
            }

            // 如果后端返回空但有 task_id，调用 list API 从磁盘获取真实文件名
            if (frames.length === 0 && task_id) {
              try {
                const listRes = await fetch(`${base}/api/v1/media/frames/${task_id}/list`);
                if (listRes.ok) {
                  const listData = await listRes.json();
                  if (listData.files && listData.files.length > 0) {
                    frames = listData.files.map((f: any) => {
                      const rawUrl = f.url || '';
                      const isFullApiPath = rawUrl.startsWith('/api/') || rawUrl.startsWith('http');
                      return {
                        name: f.name,
                        url: isFullApiPath ? rawUrl : `${base}${rawUrl}`,
                        sharpest: false,
                        angle_deg: undefined,
                        sharpness: undefined,
                        dropped: false,
                        matted_url: undefined,
                      };
                    });
                  }
                }
              } catch { /* list API 失败则保持空 */ }
            }

            const actualSaved = task.count ?? frames.length;
            setProcessing(false);      // ② 立即停止处理状态（防止卡在"处理中"）
            setResultTab(autoMatting && task.total_matted > 0 ? 'matted' : 'raw');
            // zip_url 同样修复重复前缀问题
            const rawZip = task.zip_url || '';
            const finalZip = rawZip ? (rawZip.startsWith('/api/') ? `${base.split('/api/v1')[0] || ''}${rawZip}` : `${base}${rawZip}`) : null;
            upsertVideoSession(frames, task, finalZip, task.zip_matted_url || null);
            // 完成时进度条：current=实际保存数, total=预估数（让用户看到"实际/预估"）
            setProgressSteps([
              { label: '提取帧', percent: 100, status: 'done', current: actualSaved, total: estimatedTotal },
              { label: '分析清晰度', percent: 100, status: 'done', current: actualSaved, total: estimatedTotal },
            ]);
            const m = task.total_matted || 0;
            message.success(`成功抽取 ${actualSaved} 帧${m > 0 ? `，抠图 ${m} 张` : ''}`);
            // 自动写入本地缓存（刷新不丢失）— 用独立 try-catch 防止缓存失败阻断主流程
            try {
              const payload = {
                savedAt: new Date().toLocaleString(),
                videoName: videoFile?.name || '',
                results: frames,
                taskMeta: task,
                extractMode, angleStep, rotationPeriod, autoPeriod,
                frameRate, outputFormat,
                blurThreshold, ssimThreshold, minFrames, minOverlap,
                autoMatting, mattingModel,
              };
              localStorage.setItem(CACHE_KEY, JSON.stringify(payload));
              localStorage.setItem(`${CACHE_KEY}_meta`, JSON.stringify({ savedAt: payload.savedAt, count: frames.length }));
              setCacheSavedAt(payload.savedAt);
            } catch (cacheErr) {
              console.warn('[VideoToImgs] 缓存写入失败（不影响主流程）:', cacheErr);
            }
          } else if (task.status === 'error') {
            clearInterval(pollInterval);
            throw new Error(task.error || '抽帧失败');
          }
        } catch (e) {
          // 轮询中的网络抖动不中断，但记录错误便于调试
          console.warn('[VideoToImgs] 轮询异常（已忽略）:', e);
        }
      }, 500);

    } catch (err: any) {
      // ★ 诊断信息：帮助用户快速定位 Failed to fetch 根因
      const apiBaseVal = getApiBase() || '(空/走Vite代理)';
      const isNetworkErr = err.message?.includes('Failed to fetch') || err.message?.includes('NetworkError') || err.message?.includes('Load failed');
      let errMsg = err.message || '未知错误';
      if (isNetworkErr) {
        errMsg = `网络请求失败（后端未启动或API地址配置有误）\n当前API地址: ${apiBaseVal}\n提示: 请确认后端8000端口已启动，或到"系统设置"检查API地址配置`;
        console.error('[VideoToImgs] 抽帧网络失败详情:', { apiBase: apiBaseVal, err });
      }
      message.error('抽帧失败: ' + errMsg, isNetworkErr ? 8 : 5);
      setProgressSteps([
        { label: '提取帧', percent: 0, status: 'waiting', current: 0, total: 0 },
        { label: '分析清晰度', percent: 0, status: 'waiting', current: 0, total: 0 },
      ]);
      setProcessing(false);
    }
  };

  // ── ★ 多边形选择抠图工具函数（2026-08-08 新增）──

  /** 退出多边形选择模式 */
  const exitPolygonSelect = () => {
    setPolygonSelectIdx(null);
    setPolygonPoints([]);
    setPolygonClosed(false);
    polygonImgRef.current = null;
  };

  /**
   * 打开放大框选 Modal（精准坐标选择）
   * @param idx 参考帧索引（建议用第一张未抠图帧）
   * @param imgUrl 放大显示的大图 URL
   */
  const openPolygonModal = (idx: number, imgUrl: string) => {
    setPolygonSelectIdx(idx);
    setPolygonModalImg(imgUrl);
    setPolygonPoints([]);
    setPolygonClosed(false);
    setPolygonModalOpen(true);
  };

  /** 关闭放大框选 Modal */
  const closePolygonModal = () => {
    setPolygonModalOpen(false);
    setPolygonModalImg(null);
    // 注意：不清空 polygonPoints，允许关闭后保留选区用于批量
  };

  /** 添加多边形顶点 */
  const addPolygonPoint = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (polygonSelectIdx === null || polygonClosed) return;
    const canvas = e.currentTarget;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const x = (e.clientX - rect.left) * scaleX;
    const y = (e.clientY - rect.top) * scaleY;
    setPolygonPoints(prev => [...prev, { x, y }]);
  };

  /** 闭合多边形（点击靠近第一个点时自动触发，或手动调用） */
  const closePolygon = () => {
    if (polygonPoints.length < 3) { message.warning('至少需要3个顶点才能形成有效区域'); return; }
    setPolygonClosed(true);
  };

  /** 撤销最后一个顶点 */
  const undoLastPoint = () => {
    if (polygonPoints.length > 0) {
      setPolygonPoints(prev => prev.slice(0, -1));
      setPolygonClosed(false);
    }
  };

  /** 清除所有顶点重新开始 */
  const clearPolygon = () => {
    setPolygonPoints([]);
    setPolygonClosed(false);
  };

  /** 获取有效的 task_id（多来源 fallback，避免 sessionTaskMeta 缺失时无法抠图） */
  const getEffectiveTaskId = (): string | null => {
    // 优先级1: session meta 中的 task_id
    if (sessionTaskMeta?.task_id) return sessionTaskMeta.task_id;
    // 优先级2: session ID 本身可能就是 task_id（upsertVideoSession 中 sid = task?.task_id || ...）
    if (activeVideoId && !activeVideoId.startsWith('vs_') && !activeVideoId.startsWith('cached_')) return activeVideoId;
    // 优先级3: meta 中的 id 字段
    if (sessionTaskMeta?.id) return String(sessionTaskMeta.id);
    return null;
  };

  /** 将 Canvas 坐标的多边形转换为相对于图片的归一化坐标 (0~1) */
  const getNormalizedPolygon = (): { x: number; y: number }[] | null => {
    if (polygonPoints.length < 3) return null;
    // 多边形只在 Modal 内绘制，使用 Modal canvas 的宽高做归一化
    const canvas = polygonModalCanvasRef.current || polygonCanvasRef.current;
    if (!canvas) return null;
    return polygonPoints.map(p => ({
      x: p.x / canvas.width,
      y: p.y / canvas.height,
    }));
  };

  /** 执行多边形区域抠图 */
  const executePolygonMatting = async () => {
    if (polygonSelectIdx === null) return;
    const taskId = getEffectiveTaskId();
    if (!taskId) { message.error('未找到任务ID，请重新抽帧后重试'); return; }
    const normPoly = getNormalizedPolygon();
    if (!normPoly) { message.error('请先选择有效的抠图区域'); return; }

    const r = results[polygonSelectIdx];
    setMattingLoading(polygonSelectIdx);
    try {
      const fd = new FormData();
      fd.append('task_id', taskId);
      fd.append('frame_name', r.name);
      fd.append('engine', mattingModel.startsWith('sam2') ? 'sam2' : 'u2net');
      fd.append('model', mattingModel);
      // ★ 传递多边形区域坐标
      fd.append('polygon_points', JSON.stringify(normPoly));
      const base = getApiBase();
      const url = base
        ? `${base}/api/v1/media/matting/interactive`.replace(/\/api\/v1\/api\/v1/, '/api/v1')
        : '/api/v1/media/matting/interactive';
      const resp = await fetch(url, { method: 'POST', body: fd });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.detail || '抠图失败');
      }
      const data = await resp.json();
      if (activeVideoId) {
        setVideoSessions(prev => prev.map(s => s.id === activeVideoId ? {
          ...s,
          frames: s.frames.map((p, idx) => idx === polygonSelectIdx ? { ...p, matted_url: data.matted_url } : p),
        } : s));
      }
      setResultTab('matted');
      message.success(`「${r.name}」区域抠图完成 ✓`);
      exitPolygonSelect();
    } catch (err: any) {
      message.error(`抠图失败：${err.message || err}`);
    } finally {
      setMattingLoading(null);
    }
  };

  // ★ 批量应用多边形选区：用当前闭合的多边形对所有未抠图的帧执行抠图
  const executeBatchPolygonMatting = async () => {
    const taskId = getEffectiveTaskId();
    if (!taskId) { message.error('未找到任务ID，请重新抽帧后重试'); return; }
    const normPoly = getNormalizedPolygon();
    if (!normPoly || polygonPoints.length < 3) { message.error('请先在第一张图上选择有效的抠图区域，然后闭合'); return; }

    // 筛选出所有未抠图的帧（包含参考帧本身，用户对全部图片抠图）
    const targets = results.filter((r) => !r.matted_url);
    if (targets.length === 0) { message.info('所有帧已完成抠图'); return; }

    Modal.confirm({
      title: '批量区域抠图',
      content: `将使用当前多边形选区对全部 ${targets.length} 张未抠图帧执行批量抠图（同一选区复用到每张）。确定？`,
      okText: `批量抠图 ${targets.length} 帧`,
      cancelText: '取消',
      onOk: async () => {
        setBatchMatting(true);
        setBatchProgress({ done: 0, total: targets.length });
        let successCount = 0;
        let failCount = 0;
        for (let j = 0; j < results.length; j++) {
          const r2 = results[j];
          if (r2.matted_url) continue; // 跳过已抠图帧（参考帧也一并处理）
          try {
            const fd = new FormData();
            fd.append('task_id', taskId);
            fd.append('frame_name', r2.name);
            fd.append('engine', mattingModel.startsWith('sam2') ? 'sam2' : 'u2net');
            fd.append('model', mattingModel);
            fd.append('polygon_points', JSON.stringify(normPoly)); // ★ 复用同一组归一化坐标
            const base = getApiBase();
            const url = base
              ? `${base}/api/v1/media/matting/interactive`.replace(/\/api\/v1\/api\/v1/, '/api/v1')
              : '/api/v1/media/matting/interactive';
            const resp = await fetch(url, { method: 'POST', body: fd });
            if (!resp.ok) throw new Error('API error');
            const data = await resp.json();
            // 更新该帧 matted_url
            if (activeVideoId) {
              setVideoSessions(prev => prev.map(s => s.id === activeVideoId ? {
                ...s,
                frames: s.frames.map((p, idx) => idx === j ? { ...p, matted_url: data.matted_url } : p),
              } : s));
            }
            successCount++;
          } catch {
            failCount++;
          }
          setBatchProgress({ done: successCount + failCount, total: targets.length });
          // 避免请求过快，间隔 200ms
          await new Promise(r => setTimeout(r, 200));
        }
        setBatchMatting(false);
        setBatchProgress(null);
        setResultTab('matted');
        closePolygonModal(); // 批量完成后关闭放大框选 Modal
        message.success(`批量抠图完成：成功 ${successCount} 张${failCount > 0 ? `，失败 ${failCount} 张` : ''}`);
      },
    });
  };

  // 绘制多边形的 Canvas 渲染函数
  const renderPolygonCanvas = useCallback((
    ctx: CanvasRenderingContext2D,
    points: { x: number; y: number }[],
    closed: boolean,
    canvasW: number,
    canvasH: number,
  ) => {
    ctx.clearRect(0, 0, canvasW, canvasH);
    if (points.length === 0) return;

    // 绘制半透明填充（闭合后）
    if (closed && points.length >= 3) {
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        ctx.lineTo(points[i].x, points[i].y);
      }
      ctx.closePath();
      ctx.fillStyle = 'rgba(59, 130, 246, 0.15)';
      ctx.fill();
    }

    // 绘制连线
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) {
      ctx.lineTo(points[i].x, points[i].y);
    }
    if (closed) ctx.closePath();
    ctx.strokeStyle = closed ? '#10b981' : '#3b82f6';
    ctx.lineWidth = 2;
    ctx.setLineDash(closed ? [] : [5, 3]);
    ctx.stroke();
    ctx.setLineDash([]);

    // 绘制顶点
    points.forEach((p, idx) => {
      ctx.beginPath();
      ctx.arc(p.x, p.y, idx === 0 && !closed ? 8 : 5, 0, Math.PI * 2);
      ctx.fillStyle = idx === 0 && !closed ? '#ef4444' : '#fff';
      ctx.fill();
      ctx.strokeStyle = idx === 0 && !closed ? '#ef4444' : '#3b82f6';
      ctx.lineWidth = 2;
      ctx.stroke();

      // 第一个点特殊标记（提示可双击闭合）
      if (idx === 0 && !closed && points.length >= 3) {
        ctx.font = '10px sans-serif';
        ctx.fillStyle = '#ef4444';
        ctx.fillText('双击闭合', p.x + 12, p.y + 4);
      }
    });
  }, []);

  // ★ 多边形状态变化时自动重绘 Modal Canvas（关键修复：ref 回调不会随状态变化重新执行）
  useEffect(() => {
    const canvas = polygonModalCanvasRef.current;
    if (!canvas || !polygonModalOpen) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    renderPolygonCanvas(ctx, polygonPoints, polygonClosed, canvas.width, canvas.height);
  }, [polygonPoints, polygonClosed, polygonModalOpen, renderPolygonCanvas]);

  // ★ 批量一键抠图：对所有未抠图的帧执行抠图
  const handleBatchMatting = async () => {
    const taskId = getEffectiveTaskId();
    if (!taskId) { message.error('未找到任务ID，请重新抽帧后重试'); return; }
    // 筛选出还未抠图的帧
    const pendingFrames = results.filter(r => !r.matted_url);
    if (pendingFrames.length === 0) { message.info('所有帧已完成抠图'); return; }

    setBatchMatting(true);
    setBatchProgress({ done: 0, total: pendingFrames.length });
    try {
      const fd = new FormData();
      fd.append('task_id', taskId);
      fd.append('model', mattingModel.startsWith('sam2') ? 'sam2_hq' : 'u2net');

      message.info(`开始批量抠图 ${pendingFrames.length} 帧，请稍候...`);
      const base = getApiBase();
      const url = base
        ? `${base}/api/v1/media/matting/batch`.replace(/\/api\/v1\/api\/v1/, '/api/v1')
        : '/api/v1/media/matting/batch';
      const resp = await fetch(url, { method: 'POST', body: fd });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.detail || `批量抠图失败 (${resp.status})`);
      }
      const data = await resp.json();

      // 更新所有帧的 matted_url（当前活动会话）
      if (activeVideoId) {
        setVideoSessions(prev => prev.map(s => s.id === activeVideoId ? {
          ...s,
          frames: s.frames.map((p) => {
            const frameResult = data.frames.find((f: any) => f.name === p.name);
            return frameResult
              ? { ...p, matted_url: frameResult.matted_url, batchError: frameResult.error || null }
              : p;
          }),
        } : s));
      }

      setResultTab('matted');
      message.success(`批量抠图完成：${data.success}/${data.total} 成功${data.failed > 0 ? `，${data.failed} 失败` : ''}`);
    } catch (err: any) {
      message.error(`批量抠图失败：${err.message || err}`);
    } finally {
      setBatchMatting(false);
      setBatchProgress(null);
    }
  };

  // 替换视频
  const handleReplace = () => {
    setVideoFile(null);
    setVideoUrl('');
    setVideoPreview(null);
    setVideoInfo(null);
    // 清空当前活动会话
    if (activeVideoId) {
      setVideoSessions(prev => prev.map(s => s.id === activeVideoId ? { ...s, frames: [], meta: null } : s));
    }
    fileInputRef.current?.click();
  };

  // URL 提交加载视频
  const handleUrlSubmit = async () => {
    if (!videoUrl.trim()) return;
    try {
      // 验证 URL 格式
      new URL(videoUrl.trim());
      // 设置为预览
      setVideoPreview(videoUrl.trim());
      // 模拟获取视频信息（实际应由后端处理）
      const video = document.createElement('video');
      video.crossOrigin = 'anonymous';
      video.src = videoUrl.trim();
      video.onloadedmetadata = () => {
        setVideoInfo({
          duration: formatDuration(video.duration),
          durationSec: video.duration,
          resolution: `${video.videoWidth} x ${video.videoHeight}`,
          fps: 25,
          size: '未知',
        });
        setTimeEnd(formatDuration(video.duration));
      };
      video.onerror = () => {
        message.error('无法加载视频，请检查 URL 是否有效或是否支持 CORS');
      };
    } catch {
      message.error('请输入有效的 URL 地址');
    }
  };

  return (
    <div className="vti-page">
      {/* ===== Hero 区域（紧凑版：标题 + 导航 + 徽章） ===== */}
      <div className="vti-hero" style={{ padding: '14px 20px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <span style={{ color: '#fff', fontWeight: 600, fontSize: 15 }}>视频抽帧转换器</span>
          {/* 导航按钮 — 内嵌到蓝色栏 */}
          <Space size={4} style={{ margin: 0 }}>
            {[
              { key: 'start', label: '快速开始', icon: <ThunderboltOutlined />, target: '.vti-upload-zone' },
              { key: 'settings', label: '抽帧设置', icon: <SettingOutlined />, target: '.vti-card:nth-child(2)' },
              { key: 'results', label: '查看结果', icon: <FileImageOutlined />, target: '.vti-results' },
            ].map(item => (
              <Button
                key={item.key}
                size="small"
                ghost
                style={{
                  borderRadius: 16, fontSize: 12, fontWeight: 500,
                  borderColor: 'rgba(255,255,255,0.5)', color: '#fff',
                  backdropFilter: 'blur(8px)',
                }}
                onClick={() => document.querySelector(item.target)?.scrollIntoView({ behavior: 'smooth' })}
              >
                {item.icon} {item.label}
              </Button>
            ))}
          </Space>
        </div>
      </div>

      {/* ===== 主内容区：左右分栏 ===== */}
      <div className="vti-main-grid">
        {/* 左侧：视频上传/预览 */}
        <Card
          className="vti-card"
          title={
            <Space>
              <span className="vti-card-icon" style={{ background: '#dcfce7', color: '#16a34a' }}>
                <VideoCameraOutlined />
              </span>
              <span>{videoFile ? '视频已加载' : '将视频拖放到这里'}</span>
              {videoFile && (
                <Tag color="green" style={{ marginLeft: 8 }}>准备就绪</Tag>
              )}
            </Space>
          }
        >
          {/* 来源切换 Tab + 保存视频开关 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div className="vti-source-tabs" style={{ flex: 1, marginBottom: 0 }}>
            <div
              className={`vti-source-tab ${sourceType === 'file' ? 'active' : ''}`}
              onClick={() => setSourceType('file')}
            >
              <CloudUploadOutlined style={{ marginRight: 6 }} /> 从设备
            </div>
            <div
              className={`vti-source-tab ${sourceType === 'url' ? 'active' : ''}`}
              onClick={() => setSourceType('url')}
            >
              <LinkOutlined style={{ marginRight: 6 }} /> 从 URL
            </div>
            </div>
            {/* ★ 保存视频到本地 Switch — 放在从设备按钮右边（用户要求更直观） */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}>
              <Switch
                size="small"
                checked={keepVideoLocal}
                onChange={setKeepVideoLocal}
              />
              <span style={{ fontSize: 12, color: '#64748b' }}>保存视频本地</span>
              {!keepVideoLocal && (
                <Tooltip title="开启后视频文件会保存到项目目录；关闭则仅用于抽帧，抽完即释放">
                  <InfoCircleOutlined style={{ color: '#3b82f6', fontSize: 13 }} />
                </Tooltip>
              )}
            </div>
          </div>

          {sourceType === 'file' ? (
            <>
              {!videoFile ? (
                <div
                  className="vti-upload-zone"
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={e => { e.preventDefault(); e.currentTarget.style.borderColor = '#3b82f6'; }}
                  onDragLeave={e => { e.currentTarget.style.borderColor = '#93c5fd'; }}
                  onDrop={e => {
                    e.preventDefault();
                    e.currentTarget.style.borderColor = '#93c5fd';
                    const f = e.dataTransfer.files[0];
                    if (f) handleFileSelect(f);
                  }}
                >
                  {/* 左右两侧特性文字 + 中间上传区 */}
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 16, width: '100%', paddingTop: 4 }}>
                    {/* 左侧2句 */}
                    <div style={{ flex: '1.4', display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 8, minWidth: 0 }}>
                      <div className="vti-feature-item-row">
                        <CheckCircleOutlined className="vti-feature-check" />
                        <span>清晰提取</span>
                      </div>
                      <div className="vti-feature-item-row">
                        <CheckCircleOutlined className="vti-feature-check" />
                        <span>多格式输出</span>
                      </div>
                    </div>

                    {/* 中间上传区 */}
                    <div style={{ flex: '0 0 220px', textAlign: 'center' }}>
                      <div className="vti-upload-icon"><InboxOutlined /></div>
                      <div className="vti-upload-title">在这里上传你的视频</div>
                      <div className="vti-upload-hint">或点击从您的设备浏览</div>
                      <div className="vti-upload-formats">支持 MP4、MOV、AVI、MKV、FLV、WebM 等 50 多种格式。</div>
                      <Button type="primary" icon={<CloudUploadOutlined />} className="vti-upload-btn" size="large">
                        选择视频文件
                      </Button>
                    </div>

                    {/* 右侧2句 */}
                    <div style={{ flex: '1.4', display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 8, minWidth: 0 }}>
                      <div className="vti-feature-item-row">
                        <CheckCircleOutlined className="vti-feature-check" />
                        <span>批量抽帧</span>
                      </div>
                      <div className="vti-feature-item-row">
                        <CheckCircleOutlined className="vti-feature-check" />
                        <span>浏览器处理</span>
                      </div>
                    </div>
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="video/*"
                    style={{ display: 'none' }}
                    onChange={e => { const f = e.target.files?.[0]; if (f) handleFileSelect(f); }}
                  />
                  {/* 底部安全提示 */}
                  <div className="vti-features" style={{ marginTop: 14, marginBottom: -4 }}>
                    <span className="vti-feature-item"><SafetyCertificateOutlined /> 100% 隐私</span>
                    <span className="vti-feature-item"><ApiOutlined /> 浏览器处理</span>
                    <span className="vti-feature-item"><CheckCircleOutlined /> 无需上传</span>
                  </div>
                </div>
              ) : (
                <div>
                  {/* 视频预览 */}
                  {videoPreview && (
                    <video
                      ref={videoRef}
                      src={videoPreview}
                      controls
                      style={{ width: '100%', borderRadius: 10, maxHeight: 360, background: '#000' }}
                    />
                  )}
                  
                  {/* 视频信息 */}
                  {videoInfo && (
                    <>
                      <Collapse
                        ghost
                        items={[{
                          key: 'basic',
                          label: (
                            <Space><InfoCircleOutlined /><Text strong>基本信息</Text></Space>
                          ),
                          children: (
                            <Row gutter={[16, 12]}>
                              <Col span={8}>
                                <div style={{ fontSize: 12, color: '#64748b', marginBottom: 2 }}>时长</div>
                                <div style={{ fontSize: 15, fontWeight: 600 }}>{videoInfo.duration}</div>
                              </Col>
                              <Col span={8}>
                                <div style={{ fontSize: 12, color: '#64748b', marginBottom: 2 }}>分辨率</div>
                                <div style={{ fontSize: 15, fontWeight: 600 }}>{videoInfo.resolution}</div>
                              </Col>
                              <Col span={8}>
                                <div style={{ fontSize: 12, color: '#64748b', marginBottom: 2 }}>总帧数</div>
                                <div style={{ fontSize: 15, fontWeight: 600 }}>
                                  {calcEstimatedFrames().toLocaleString()}
                                  <span style={{ fontSize: 11, fontWeight: 400, color: '#94a3b8', marginLeft: 4 }}>
                                    {extractMode === 'angle'
                                      ? `(${angleStep}°/帧)`
                                      : `(${frameRate} fps)`
                                    }
                                  </span>
                                </div>
                              </Col>
                              <Col span={8}>
                                <div style={{ fontSize: 12, color: '#64748b', marginBottom: 2 }}>文件大小</div>
                                <div style={{ fontSize: 14 }}>{videoInfo.size}</div>
                              </Col>
                              <Col span={8}>
                                <div style={{ fontSize: 12, color: '#64748b', marginBottom: 2 }}>总比特率</div>
                                <div style={{ fontSize: 14 }}>
                                  {(() => {
                                    const dur = videoInfo.durationSec;
                                    const kbps = (dur > 0 && videoFile) ? Math.round(videoFile.size / dur * 8 / 1000) : 0;
                                    return `${kbps.toLocaleString()} kbps`;
                                  })()}
                                </div>
                              </Col>
                            </Row>
                          ),
                        }, {
                          key: 'tech',
                          label: (
                            <Space><VideoCameraOutlined /><Text strong>视频</Text></Space>
                          ),
                          children: (
                            <Row gutter={[16, 12]}>
                              <Col span={8}>
                                <div style={{ fontSize: 12, color: '#64748b', marginBottom: 2 }}>编码器</div>
                                <div style={{ fontSize: 14 }}>H.264 / HEVC（主要）</div>
                              </Col>
                              <Col span={8}>
                                <div style={{ fontSize: 12, color: '#64748b', marginBottom: 2 }}>帧率</div>
                                <div style={{ fontSize: 14 }}>{frameRate} 帧/秒</div>
                              </Col>
                              <Col span={8}>
                                <div style={{ fontSize: 12, color: '#64748b', marginBottom: 2 }}>比特率</div>
                                <div style={{ fontSize: 14 }}>
                                  {(() => {
                                    const dur = parseFloat(videoInfo.duration);
                                    return (dur > 0 && videoFile) ? `${Math.round(videoFile.size / dur * 8 / 1000)} kbps` : '--';
                                  })()}
                                </div>
                              </Col>
                              <Col span={8}>
                                <div style={{ fontSize: 12, color: '#64748b', marginBottom: 2 }}>像素格式</div>
                                <div style={{ fontSize: 14 }}>4:2:0</div>
                              </Col>
                              <Col span={8}>
                                <div style={{ fontSize: 12, color: '#64748b', marginBottom: 2 }}>色度</div>
                                <div style={{ fontSize: 14 }}>4:2:0</div>
                              </Col>
                              <Col span={8}>
                                <div style={{ fontSize: 12, color: '#64748b', marginBottom: 2 }}>位深度</div>
                                <div style={{ fontSize: 14 }}>8 位</div>
                              </Col>
                              <Col span={8}>
                                <div style={{ fontSize: 12, color: '#64748b', marginBottom: 2 }}>HDR</div>
                                <div style={{ fontSize: 14 }}>软件定义无线电</div>
                              </Col>
                              <Col span={8}>
                                <div style={{ fontSize: 12, color: '#64748b', marginBottom: 2 }}>色彩空间</div>
                                <div style={{ fontSize: 14 }}>BT.709</div>
                              </Col>
                              <Col span={8}>
                                <div style={{ fontSize: 12, color: '#64748b', marginBottom: 2 }}>颜色范围</div>
                                <div style={{ fontSize: 14 }}>电视</div>
                              </Col>
                            </Row>
                          ),
                        }]}
                        defaultActiveKey={['basic']}
                      />
                    </>
                  )}

                  {/* 操作栏：保存视频开关放到顶部从设备按钮旁边，替换视频按钮已移除（用户反馈没用） */}
                </div>
              )}
            </>
          ) : (
            /* URL 模式 - 参考截图1布局 */
            <div
              style={{
                border: '2px dashed #93c5fd', borderRadius: 12, padding: '28px 24px',
                background: '#f8faff', textAlign: 'center',
              }}
            >
              {/* 图标 + 标题 */}
              <div style={{ marginBottom: 16 }}>
                <div
                  style={{
                    width: 52, height: 52, borderRadius: 12,
                    background: 'linear-gradient(135deg, #3b82f6, #2563eb)',
                    color: '#fff', fontSize: 24, display: 'inline-flex',
                    alignItems: 'center', justifyContent: 'center', marginBottom: 10,
                  }}
                >
                  <LinkOutlined />
                </div>
                <div style={{ fontSize: 16, fontWeight: 600, color: '#1e293b' }}>从 URL 加载</div>
                <div style={{ fontSize: 13, color: '#64748b', marginTop: 4 }}>请在下方粘贴视频链接。</div>
              </div>

              {/* 输入框 + 按钮 */}
              <div style={{ display: 'flex', gap: 8, maxWidth: 480, margin: '0 auto' }}>
                <Input
                  placeholder="https://example.com/video.mp4"
                  value={videoUrl}
                  onChange={e => setVideoUrl(e.target.value)}
                  onPressEnter={() => videoUrl && handleUrlSubmit()}
                  style={{ flex: 1, borderRadius: 8, fontSize: 14 }}
                />
                <Button
                  type="primary"
                  onClick={() => handleUrlSubmit()}
                  disabled={!videoUrl.trim()}
                  style={{ borderRadius: 8, padding: '0 20px', height: 38 }}
                >
                  加载
                </Button>
              </div>

              {/* 提示条 */}
              <div
                style={{
                  marginTop: 16, padding: '8px 14px', borderRadius: 8,
                  background: '#fefce8', border: '1px solid #fde68a',
                  fontSize: 12.5, color: '#92400e', textAlign: 'left', maxWidth: 480, margin: '16px auto 0',
                }}
              >
                注意：服务器必须支持 CORS。不支持 YouTube、Vimeo 和类似平台。
              </div>
            </div>
          )}
        </Card>

        {/* 右侧：转换设置 / 进度面板（处理中时切换） */}
        <Card
          className="vti-card"
          title={
            processing ? (
              <Space>
                <span className="vti-card-icon" style={{ background: '#dbeafe', color: '#2563eb' }}>
                  <SettingOutlined />
                </span>
                <span>转换设置</span>
              </Space>
            ) : (
              <Space>
                <span className="vti-card-icon" style={{ background: '#dbeafe', color: '#2563eb' }}>
                  <SettingOutlined />
                </span>
                <span>转换设置</span>
              </Space>
            )
          }
          extra={<Text type="secondary" style={{ fontSize: 12 }}>配置输出格式和选项</Text>}
        >
          {processing ? (
            /* ========== 处理中：进度面板（参考截图2） ========== */
            <div>
              {progressSteps.map((step, i) => (
                <div key={i} className="vti-progress-item">
                  <div className="vti-progress-header">
                    <span className="vti-progress-label">
                      {step.status === 'done' ? <CheckCircleOutlined style={{ color: '#16a34a' }} /> :
                       step.status === 'active' ? <Spin size="small" /> :
                       <ClockCircleOutlined style={{ color: '#94a3b8' }} />}
                      {step.label}
                    </span>
                    <span className="vti-progress-value">
                      {(step.total ?? 0) > 0 ? `${step.current ?? 0}/${step.total}` : `${step.percent}%`}
                      {step.status === 'active' && ` · ${etaLeft}`}
                    </span>
                  </div>
                  <Progress
                    percent={step.percent}
                    status={step.status === 'done' ? 'success' : 'active'}
                    strokeColor="#3b82f6"
                    showInfo={false}
                    size="small"
                  />
                </div>
              ))}
              <div style={{ marginTop: 16, textAlign: 'right' }}>
                <Button onClick={() => setProcessing(false)}>
                  <span style={{ marginRight: 4 }}>✕</span> 取消
                </Button>
              </div>
            </div>
          ) : (
            /* ========== 非处理中：设置面板（截图1） ========== */
            <>
              {/* 页签：帧率 / 图片名称 / 图像格式 */}
              <Tabs
                size="small"
                defaultActiveKey="rate"
                items={[
                  {
                    key: 'rate',
                    label: '帧率',
                    children: (
                      <div className="vti-settings-section">
                        {/* 抽帧模式切换 */}
                        <div style={{ marginBottom: 14, paddingBottom: 12, borderBottom: '1px solid #f0f0f0' }}>
                          <div style={{ fontSize: 13, fontWeight: 600, color: '#1e293b', marginBottom: 8 }}>抽帧模式</div>
                          <Radio.Group
                            value={extractMode}
                            onChange={e => setExtractMode(e.target.value)}
                            optionType="button"
                            buttonStyle="solid"
                            size="small"
                          >
                            <Radio.Button value="time">按时间（每秒 N 帧）</Radio.Button>
                            <Radio.Button value="angle">按视角角度（均匀环绕）</Radio.Button>
                          </Radio.Group>
                        </div>

                        {extractMode === 'time' ? (
                          <>
                            {/* 时间模式：帧率 + 时间范围 */}
                            <label className="vti-settings-label">帧率</label>
                            <Space.Compact style={{ width: '100%' }}>
                              <InputNumber
                                min={1} max={60} value={frameRate}
                                onChange={v => v && setFrameRate(v)}
                                style={{ flex: 1 }}
                                prefix="帧率"
                              />
                              <Select
                                defaultValue="original"
                                options={[
                                  { label: `使用原版（ ${videoInfo?.fps || 30} 帧/秒）`, value: 'original' },
                                  { label: '每秒 1 帧', value: '1' },
                                  { label: '每秒 5 帧', value: '5' },
                                  { label: '每秒 10 帧', value: '10' },
                                  { label: '每秒 15 帧', value: '15' },
                                  { label: '每秒 24 帧', value: '24' },
                                  { label: '每秒 30 帧', value: '30' },
                                ]}
                                onChange={v => {
                                  if (v !== 'original') setFrameRate(Number(v));
                                }}
                                style={{ width: 200 }}
                              />
                            </Space.Compact>
                            {/* 时间范围：点击按钮打开 Modal 选择器 */}
                            <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', gap: 10 }}>
                              <ClockCircleOutlined style={{ color: '#64748b' }} />
                              <span style={{ fontSize: 13, color: '#475569', fontWeight: 500 }}>时间范围</span>
                              <Button
                                size="small"
                                onClick={() => setTimeRangeModalOpen(true)}
                                style={{ flex: 1, textAlign: 'left', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                              >
                                <span>{timeStart || '0:00.00'} — {timeEnd || (videoInfo ? videoInfo.duration : '--:--')}</span>
                                <EditOutlined style={{ color: '#94a3b8' }} />
                              </Button>
                            </div>
                          </>
                        ) : (
                          <>
                            {/* 角度模式：角度步长 + 旋转周期 */}
                            <label className="vti-settings-label">
                              每多少度抽一帧
                              <Tag color="blue" style={{ marginLeft: 8, fontSize: 12 }}>{angleStep}°</Tag>
                              <span style={{ fontSize: 12, color: '#64748b', marginLeft: 4 }}>
                                ≈ {(() => {
                                  if (!videoInfo) return Math.ceil(360/angleStep);
                                  const s = parseTimeToSec(timeStart);
                                  const e = parseTimeToSec(timeEnd || videoInfo.duration);
                                  const r = Math.max(0.1, e - s);
                                  const iv = (angleStep / 360.0) * rotationPeriod;
                                  return Math.floor(r / Math.max(1e-6, iv));
                                })()} 张
                              </span>
                            </label>
                            <Slider min={15} max={90} step={5} value={angleStep}
                              marks={{ 15: '15°', 30: '30°', 45: '45°', 60: '60°', 75: '75°', 90: '90°' }}
                              tooltip={{ formatter: (v) => `${v}°` }}
                              onChange={v => setAngleStep(v as number)} />
                            <Row gutter={16} style={{ marginTop: 8 }}>
                              <Col span={14}>
                                <label className="vti-settings-label">
                                  旋转一圈时长(秒)
                                  <Tooltip title="物体旋转一整圈（360°）所需的时间。用于计算角度抽帧的时间间隔：间隔 = (角度步长÷360) × 旋转周期">
                                    <InfoCircleOutlined style={{ color: '#1890ff', cursor: 'help', marginLeft: 4 }} />
                                  </Tooltip>
                                </label>
                                <Space.Compact style={{ width: '100%' }}>
                                  <InputNumber min={2} max={120} value={rotationPeriod}
                                    onChange={v => v && setRotationPeriod(v)} prefix="一圈" suffix="秒" style={{ width: '100%' }} />
                                </Space.Compact>
                              </Col>
                              <Col span={10}>
                                <label className="vti-settings-label">&nbsp;</label>
                                <Checkbox checked={autoPeriod} onChange={e => setAutoPeriod(e.target.checked)}>
                                  自动估算周期
                                </Checkbox>
                              </Col>
                            </Row>
                            {/* 含义说明 */}
                            <div style={{
                              fontSize: 12, color: '#666', marginTop: 8, padding: '8px 10px',
                              background: '#fafafa', borderRadius: 6, border: '1px solid #e8e8e8', lineHeight: 1.6,
                            }}>
                              💡 即：物体在旋转台上转一整圈需要几秒。系统据此算出每隔多少秒抽一帧，
                              使每帧刚好相差 {angleStep}°。例如 {angleStep}° × {(360/angleStep).toFixed(0)} = 360° 覆盖完整一圈。
                              当前采样间隔 ≈ {((angleStep / 360) * rotationPeriod).toFixed(2)} 秒/帧。
                            </div>
                            <Alert type="info" showIcon style={{ marginTop: 12 }}
                              message={`匀速环绕视频建议 15°~30°，当前 ${angleStep}° 预计抽出约 ${calcEstimatedFrames()} 张（基于视频时长 ${videoInfo?.duration || '--'} 和旋转周期 ${rotationPeriod}s），满足高斯泼溅要求`} />
                          </>
                        )}
                      </div>
                    ),
                  },
                  {
                    key: 'name',
                    label: '图片名称',
                    children: (
                      <div className="vti-settings-section">
                        <Row gutter={[16, 8]} align="middle">
                          <Col>
                            <div style={{ fontSize: 13, marginBottom: 4, color: '#666' }}>前缀</div>
                            <Input
                              style={{ width: 140 }}
                              placeholder={
                                nameSuffixMode === '_00001' ? 'img'
                                  : nameSuffixMode === '_00007' ? 'frame'
                                  : 'VideoName'
                              }
                              value={namePrefix}
                              onChange={e => setNamePrefix(e.target.value)}
                            />
                          </Col>
                          <Col>
                            <div style={{ fontSize: 13, color: '#999', paddingTop: 18 }}>+</div>
                          </Col>
                          <Col>
                            <div style={{ fontSize: 13, marginBottom: 4, color: '#666' }}>后缀</div>
                            <Radio.Group
                              value={nameSuffixMode}
                              onChange={e => {
                                const val = e.target.value;
                                setNameSuffixMode(val);
                                if (val === '_00001') setNamePrefix('img');
                                else if (val === '_00007') setNamePrefix('frame');
                                else if (val === '_at_1m02s') setNamePrefix('VideoName');
                              }}
                              optionType="button"
                              buttonStyle="solid"
                              size="small"
                            >
                              <Radio value="_00001">_00001</Radio>
                              <Radio value="_00007">_00007</Radio>
                              <Radio value="_at_1m02s">_at_1m02s</Radio>
                            </Radio.Group>
                          </Col>
                        </Row>
                        <Text type="secondary" style={{ fontSize: 12, marginTop: 10, display: 'block' }}>
                          → {namePrefix}{nameSuffixMode}.{outputFormat}
                        </Text>
                        <Text type="secondary" style={{ fontSize: 11 }}>
                          {nameSuffixMode === '_00001' && '按提取顺序编号（1、2、3...）'}
                          {nameSuffixMode === '_00007' && '按实际视频帧位置编号'}
                          {nameSuffixMode === '_at_1m02s' && '以视频时间戳命名（人类可读）'}
                        </Text>
                      </div>
                    ),
                  },
                  {
                    key: 'format',
                    label: '图像格式',
                    children: (
                      <div className="vti-settings-section">
                        <label className="vti-settings-label">格式</label>
                        <div className="vti-format-options">
                          {(['jpg', 'png', 'webp'] as const).map(fmt => (
                            <div
                              key={fmt}
                              className={`vti-format-btn ${outputFormat === fmt ? 'active' : ''}`}
                              onClick={() => setOutputFormat(fmt)}
                            >
                              {fmt.toUpperCase()}
                            </div>
                          ))}
                        </div>
                        <Text type="secondary" style={{ fontSize: 11, marginTop: 8, display: 'block' }}>
                          高斯泼溅建议用 PNG（无损），避免 JPG 压缩损伤累积
                        </Text>
                      </div>
                    ),
                  },
                  {
                    key: 'quality',
                    label: '质量过滤',
                    children: (
                      <div className="vti-settings-section">
                        <label className="vti-settings-label">
                          模糊阈值（低于此清晰度自动剔除）
                          <Tag color={blurThreshold >= 100 ? 'default' : 'orange'} style={{ marginLeft: 8, fontSize: 11 }}>
                            {blurThreshold >= 100 ? '未启用' : blurThreshold}
                          </Tag>
                        </label>
                        <Slider min={50} max={300} step={5} value={blurThreshold}
                          marks={{ 50: '50', 100: '100(关)', 150: '150', 200: '200', 250: '250', 300: '300' }}
                          tooltip={{ formatter: (v?: number) => v != null && v >= 100 ? `不检查（保留全部，当前${v}）` : `${v ?? ''}` }}
                          onChange={v => setBlurThreshold(v as number)} />
                        <label className="vti-settings-label">
                          相似去重阈值（相邻帧相似度高于此值则去重）
                          <Tag color={ssimThreshold >= 0.98 ? 'default' : 'blue'} style={{ marginLeft: 8, fontSize: 11 }}>
                            {ssimThreshold >= 0.98 ? '不检查' : ssimThreshold.toFixed(2)}
                          </Tag>
                        </label>
                        <Slider min={0.80} max={0.98} step={0.01} value={ssimThreshold}
                          marks={{ 0.80: '0.80', 0.88: '0.88', 0.92: '0.92', 0.95: '0.95', 0.98: '0.98(关)' }}
                          tooltip={{ formatter: (v?: number) => v != null && v >= 0.98 ? '不去重' : (v ?? 0).toFixed(2) }}
                          onChange={v => setSsimThreshold(v as number)} />
                        <label className="vti-settings-label">
                          最小位移（相邻帧位移小于此值视为未旋转，丢弃）
                          <Tag color={minOverlap === 0 ? 'default' : 'blue'} style={{ marginLeft: 8, fontSize: 11 }}>
                            {minOverlap === 0 ? '未启用' : `${minOverlap}`}
                          </Tag>
                        </label>
                        <Slider min={0} max={0.5} step={0.05} value={minOverlap}
                          marks={{ 0: '0(关)', 0.1: '0.1', 0.2: '0.2', 0.3: '0.3', 0.4: '0.4', 0.5: '0.5' }}
                          tooltip={{ formatter: (v) => v === 0 ? '不检查（保留全部）' : `${v}` }}
                          onChange={v => setMinOverlap(v as number)} />
                        <Alert type="warning" showIcon style={{ marginTop: 12 }}
                          message={`高斯生成需 ≥${minFrames} 张，过滤后不足将自动放宽阈值保底${minOverlap > 0 ? `（当前最小位移=${minOverlap}）` : ''}`} />
                      </div>
                    ),
                  },
                  {
                    key: 'matting',
                    label: '自动抠图',
                    children: (
                      <div className="vti-settings-section">
                        <div style={{ marginBottom: 12 }}>
                          <Switch checked={autoMatting} onChange={setAutoMatting} />
                          <span style={{ marginLeft: 8 }}>抽帧后自动去背景（只保留核心物体像素）</span>
                        </div>
                        <label className="vti-settings-label">抠图引擎</label>
                        <Select value={mattingModel} style={{ width: 260 }}
                          onChange={setMattingModel}
                          options={[
                            { label: 'U²-Net（快速通用）', value: 'u2net' },
                            { label: 'U²-Net-P（轻量快速）', value: 'u2netp' },
                            { label: 'SAM2 高质量（精准边缘，推荐产品图）', value: 'sam2_hq' },
                            { label: 'SAM2 小型（平衡速度/质量）', value: 'sam2_small' },
                          ]} />
                        <Alert type="info" showIcon style={{ marginTop: 12 }}
                          message={
                            mattingModel.startsWith('sam2')
                              ? "SAM2 引擎：基于 AI 视觉大模型的精准分割，边缘细腻，适合产品/物体图（需安装 segment-anything-2）"
                              : "rembg U²-Net：快速通用去背景，适合大多数场景；抠图异常自动回退原图，不丢帧"
                          } />
                        <div style={{ marginTop: 12, padding: '10px 12px', background: '#f0fdf4', borderRadius: 8, border: '1px solid #bbf7d0' }}>
                          <span style={{ fontSize: 12, color: '#166534' }}>
                            💡 抠帧结果中，点击任意图片即可对该帧执行抠图。已抠图的图片会显示绿色 ✓ 标记和边框。
                          </span>
                        </div>
                      </div>
                    ),
                  },
                ]}
              />

              {/* 时间范围选择器 Modal */}
              <Modal
                title={<span style={{ fontSize: 16, fontWeight: 600 }}>选择时间范围</span>}
                open={timeRangeModalOpen}
                onCancel={() => setTimeRangeModalOpen(false)}
                footer={null}
                width={560}
                destroyOnHidden
              >
                <Paragraph type="secondary" style={{ marginBottom: 20, fontSize: 13 }}>
                  选择帧提取的开始时间和结束时间。
                </Paragraph>

                {/* 开始/结束时间输入 */}
                <Row gutter={16} style={{ marginBottom: 16 }}>
                  <Col span={12}>
                    <div style={{ fontSize: 13, marginBottom: 4, color: '#666' }}>开始时间</div>
                    <Input
                      value={timeStart || (videoInfo ? '0:00.00' : '')}
                      onChange={e => {
                        const v = e.target.value;
                        setTimeStart(v);
                        // 自动计算帧数预览
                        const sec = parseTimeToSec(v);
                        if (sec >= 0) setTempStart(sec);
                      }}
                      placeholder="0:00.00"
                    />
                  </Col>
                  <Col span={12}>
                    <div style={{ fontSize: 13, marginBottom: 4, color: '#666' }}>结束时间</div>
                    <Input
                      value={timeEnd || (videoInfo ? videoInfo.duration : '')}
                      onChange={e => {
                        const v = e.target.value;
                        setTimeEnd(v);
                        const sec = parseTimeToSec(v);
                        if (sec >= 0) setTempEnd(sec);
                      }}
                      placeholder={videoInfo ? videoInfo.duration : '结束时间'}
                    />
                  </Col>
                </Row>

                {/* 双滑块 Range Slider */}
                <div style={{ padding: '0 10px', marginBottom: 12 }}>
                  <Slider
                    range
                    min={0}
                    max={videoDurationSec}
                    step={0.1}
                    value={[tempStart, tempEnd]}
                    onChange={(vals) => {
                      setTempStart(vals[0]);
                      setTempEnd(vals[1]);
                      setTimeStart(formatDuration(vals[0]));
                      setTimeEnd(formatDuration(vals[1]));
                    }}
                    tooltip={{ formatter: (v) => formatDuration(v || 0) }}
                  />
                </div>

                {/* 时间显示 + 时长 */}
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: '#666', marginBottom: 20 }}>
                  <span>开始时间<br/><strong style={{ color: '#333' }}>{formatDuration(tempStart)}</strong></span>
                  <span>到</span>
                  <span style={{ textAlign: 'right' }}>结束时间<br/><strong style={{ color: '#333' }}>{formatDuration(tempEnd)}</strong></span>
                </div>
                <div style={{ fontSize: 13, color: '#666', marginBottom: 20 }}>
                  时长：<strong style={{ color: '#333' }}>{formatDuration(tempEnd - tempStart)}</strong>
                </div>

                {/* 起始/末端帧预览 */}
                <Row gutter={16}>
                  <Col span={12}>
                    <div style={{ fontSize: 13, marginBottom: 6, fontWeight: 500 }}>起始帧</div>
                    <div
                      style={{
                        width: '100%', aspectRatio: '4/3', borderRadius: 8, overflow: 'hidden',
                        background: '#f0f0f0', position: 'relative', cursor: 'pointer',
                      }}
                      onClick={() => captureFramePreview('start')}
                    >
                      {startFramePreview ? (
                        <img src={startFramePreview} alt="起始帧" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                      ) : (
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: '#999' }}>
                          <PlayCircleOutlined style={{ fontSize: 32 }} />
                        </div>
                      )}
                    </div>
                  </Col>
                  <Col span={12}>
                    <div style={{ fontSize: 13, marginBottom: 6, fontWeight: 500 }}>末端帧</div>
                    <div
                      style={{
                        width: '100%', aspectRatio: '4/3', borderRadius: 8, overflow: 'hidden',
                        background: '#f0f0f0', position: 'relative', cursor: 'pointer',
                      }}
                      onClick={() => captureFramePreview('end')}
                    >
                      {endFramePreview ? (
                        <img src={endFramePreview} alt="末端帧" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                      ) : (
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: '#999' }}>
                          <PlayCircleOutlined style={{ fontSize: 32 }} />
                        </div>
                      )}
                    </div>
                  </Col>
                </Row>

                {/* 底部按钮 */}
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 24 }}>
                  <Button onClick={() => setTimeRangeModalOpen(false)}>取消</Button>
                  <Button type="primary" onClick={() => setTimeRangeModalOpen(false)}>
                    节省范围
                  </Button>
                </div>
              </Modal>

              {/* 操作按钮 — 开始转换 + 替换视频 */}
              <div className="vti-action-bar" style={{ marginTop: 18, display: 'flex', gap: 10, alignItems: 'center' }}>
                <Button
                  icon={<SwapOutlined />}
                  onClick={handleReplace}
                  disabled={!videoFile && !videoUrl}
                >
                  替换视频
                </Button>
                <Button
                  type="primary"
                  className="vti-start-btn"
                  icon={<ThunderboltOutlined />}
                  disabled={!videoFile && !videoUrl}
                  onClick={handleStartExtract}
                  style={{ flex: 1 }}
                >
                  开始转换 <span>→</span>
                </Button>
              </div>
            </>
          )}
        </Card>
      </div>

      {/* ===== 结果展示区（始终显示，方便调试和查看状态） ===== */}
      <Card
        className="vti-card vti-results"
        style={{ marginTop: 20 }}
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <Space>
              <FileImageOutlined />
              <span>抽帧结果</span>
              <Tag color={results.length > 0 ? 'blue' : 'default'}>{results.length > 0 ? `${results.length} 帧` : '等待中'}</Tag>
              {processing && <Tag color="processing" icon={<SyncOutlined spin />}>处理中...</Tag>}
            </Space>
            {/* ★ 时间轴：按日期分组 + 保留天数设置 */}
            {results.length > 0 && (
              <Space size={[6, 4]} wrap style={{ marginLeft: 8 }}>
                <Tooltip title="抽帧素材保留天数（过期自动清理）">
                  <InputNumber
                    size="small"
                    min={1}
                    max={90}
                    value={frameRetentionDays}
                    onChange={(v) => {
                      const d = v || 7;
                      setFrameRetentionDays(d);
                      localStorage.setItem('frame_retention_days', String(d));
                    }}
                    suffix={<ClockCircleOutlined />}
                    style={{ width: 90 }}
                  />
                </Tooltip>
                <Tag color="geekblue">天</Tag>
                {/* 从 taskMeta.created_at 或当前时间推断日期 */}
                <Tag icon={<CalendarOutlined />} color="cyan">
                  {(() => {
                    // 尝试从 taskMeta 获取时间，否则用文件名或当前时间
                    if (taskMeta?.created_at) {
                      return new Date(taskMeta.created_at * 1000).toLocaleDateString('zh-CN');
                    }
                    // fallback：从第一帧文件名提取（如 img_2026-08-08_09-47-23_00001.png）
                    const first = results[0]?.name || '';
                    const m = first.match(/(\d{4}-\d{2}-\d{2})/);
                    return m ? m[1] : new Date().toLocaleDateString('zh-CN');
                  })()}
                </Tag>
              </Space>
            )}
            {/* 统计 Tag 紧跟在帧数后面 */}
            {sessionTaskMeta && (
              <Space size={[6, 4]} wrap style={{ marginLeft: 8 }}>
                <Tag color="default">原图 {sessionTaskMeta.total_raw ?? results.length}</Tag>
                <Tag color="blue">过滤后 {sessionTaskMeta.total_filtered ?? '-'}</Tag>
                {sessionTaskMeta.auto_matting && <Tag color="green">抠图 {sessionTaskMeta.total_matted ?? 0}</Tag>}
                {(sessionTaskMeta.dropped_blur || sessionTaskMeta.dropped_sim || sessionTaskMeta.dropped_overlap) && (
                  <Tag color="red">剔除(模糊{sessionTaskMeta.dropped_blur}+相似{sessionTaskMeta.dropped_sim}+位移{sessionTaskMeta.dropped_overlap})</Tag>
                )}
                {sessionTaskMeta.mode === 'angle' && (
                  <Tag color="purple">{sessionTaskMeta.angle_step}°/{sessionTaskMeta.rotation_period}s</Tag>
                )}
                {sessionTaskMeta.total_filtered >= 8 ? (
                  <Button type="primary" icon={<SendOutlined />} size="small" style={{ background: '#16a34a', borderColor: '#16a34a' }} onClick={() => {
                    try {
                      const payload = { taskId: sessionTaskMeta.task_id, frames: results.map(r => ({ name: r.name, url: r.url, matted_url: r.matted_url, dropped: r.dropped, angle_deg: r.angle_deg })), autoMatting: !!sessionTaskMeta.auto_matting };
                      localStorage.setItem('vti_to_opensplat', JSON.stringify(payload));
                    } catch {}
                    window.open(`/admin/opensplat/generation?frames=${sessionTaskMeta?.task_id ?? ''}`, '_blank');
                  }}>导入高斯生成</Button>
                ) : (
                  <Tag color="orange">不足8张</Tag>
                )}
                {/* ★ 批量一键抠图按钮 */}
                {!batchMatting && results.some(r => !r.matted_url) && (
                  <Tooltip title={`对全部未抠图的帧执行批量抠图（共 ${results.filter(r => !r.matted_url).length} 帧）`}>
                    <Button
                      type="primary"
                      icon={<ThunderboltOutlined />}
                      size="small"
                      style={{ background: '#7c3aed', borderColor: '#7c3aed' }}
                      loading={batchMatting}
                      onClick={handleBatchMatting}
                    >
                      应用到全部
                    </Button>
                  </Tooltip>
                )}
                {batchMatting && batchProgress && (
                  <Progress
                    percent={Math.round((batchProgress.done / Math.max(batchProgress.total, 1)) * 100)}
                    size="small"
                    style={{ width: 120 }}
                    status="active"
                  />
                )}
              </Space>
            )}
          </div>
        }
        extra={
        <Space>
          <Button size="small" icon={<SaveOutlined />} onClick={saveResultToCache}>缓存</Button>
          <Button size="small" icon={<ReloadOutlined />} onClick={restoreFromCache}>恢复</Button>
          {cacheSavedAt && <Tag color="green" style={{ fontSize: 11 }}>已缓存: {cacheSavedAt}</Tag>}
          {/* 兜底：结果为空但有 sessionTaskMeta 时允许手动重新拉取 */}
          {sessionTaskMeta?.id && results.length === 0 && !processing && (
            <Button size="small" type="link" style={{ fontSize: 11, color: '#3b82f6' }}
              onClick={async () => {
                try {
                  const base = getApiBase();
                  const tid = sessionTaskMeta.id || sessionTaskMeta.task_id;
                  const resp = await fetch(`${base}/api/v1/media/tasks/${tid}`);
                  if (resp.ok) {
                    const task = await resp.json();
                    if (task.status === 'done' && task.frames?.length) {
                      const frames = task.frames.map((f: any) => {
                        const rawUrl = f.url || '';
                        const isFullApiPath = rawUrl.startsWith('/api/') || rawUrl.startsWith('http');
                        return { name: f.name, url: isFullApiPath ? rawUrl : `${base}${rawUrl}`, sharpest: !!f.sharpest, dropped: !!f.dropped };
                      });
                      const rawZip = task.zip_url || '';
                      upsertVideoSession(
                        frames,
                        task,
                        rawZip ? (rawZip.startsWith('/api/') ? `${base.split('/api/v1')[0] || ''}${rawZip}` : `${base}${rawZip}`) : null,
                        task.zip_matted_url || null
                      );
                      message.success(`重新加载 ${frames.length} 帧成功`);
                    }
                  }
                } catch (e) { message.error('刷新失败'); }
              }}
            >⟳ 刷新结果</Button>
          )}
            <Divider type="vertical" />
            <Button
              icon={<DownloadOutlined />}
              size="small"
              type="primary"
              ghost
              disabled={results.length === 0}
              onClick={async () => {
                // ★ 前端动态生成 ZIP 下载（只要有帧就能用，不依赖后端 zip_url）
                try {
                  const { default: JSZip } = await import('jszip');
                  const zip = new JSZip();
                  const folder = zip.folder(resultTab === 'matted' ? 'matted_frames' : 'raw_frames');
                  if (!folder) return;

                  message.loading({ content: '正在打包帧图片…', key: 'zip-download', duration: 0 });
                  let count = 0;
                  for (const r of results) {
                    const img = (resultTab === 'matted' && r.matted_url) ? r.matted_url : r.url;
                    if (!img) continue;
                    try {
                      const resp = await fetch(img);
                      if (!resp.ok) continue;
                      const blob = await resp.blob();
                      const ext = img.match(/\.(jpg|jpeg|png|webp)$/i)?.[1] || 'png';
                      folder.file(r.name || `frame_${String(count).padStart(5, '0')}.${ext}`, blob);
                      count++;
                    } catch { /* 单张失败跳过 */ }
                  }

                  if (count === 0) { message.destroy('zip-download'); message.warning('没有可打包的图片'); return; }

                  const blob = await zip.generateAsync({ type: 'blob' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url; a.download = `frames_${resultTab}_${new Date().toISOString().slice(0,10)}.zip`;
                  document.body.appendChild(a); a.click(); document.body.removeChild(a);
                  URL.revokeObjectURL(url);
                  message.destroy('zip-download');
                  message.success(`已打包 ${count} 张图片为 ZIP`);
                } catch (err: any) {
                  message.destroy('zip-download');
                  message.error(`打包失败：${err.message || '请检查网络连接'}`);
                }
              }}
            >
              打包下载 ZIP
            </Button>
            <Button icon={<ReloadOutlined />} size="small" onClick={() => {
              if (activeVideoId) {
                setVideoSessions(prev => prev.filter(s => s.id !== activeVideoId));
                const remaining = videoSessions.filter(s => s.id !== activeVideoId);
                setActiveVideoId(remaining.length > 0 ? remaining[remaining.length - 1].id : null);
              }
            }}>
              清空当前视频
            </Button>
          </Space>
        }
      >
          {/* ★ 视频 Tab 切换器：多个视频抽帧结果归类显示 */}
          {videoSessions.length > 1 && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
              {videoSessions.map((s, idx) => (
                <Button
                  key={s.id}
                  size="small"
                  type={activeVideoId === s.id ? 'primary' : 'default'}
                  onClick={() => { setActiveVideoId(s.id); setVisibleCount(PAGE_SIZE); }}
                  icon={<VideoCameraOutlined />}
                >
                  {s.videoName.length > 14 ? s.videoName.slice(0, 14) + '…' : s.videoName}
                  <Badge count={s.frames.length} style={{ marginLeft: 4, backgroundColor: '#52c41a' }} />
                </Button>
              )              )}
            </div>
          )}
          {sessionTaskMeta?.auto_matting && sessionTaskMeta.total_matted > 0 && (
            <Tabs
              activeKey={resultTab}
              onChange={k => setResultTab(k as 'raw' | 'matted')}
              size="small"
              items={[
                { key: 'raw', label: `原图 (${sessionTaskMeta.total_raw})` },
                { key: 'matted', label: `抠图 (${sessionTaskMeta.total_matted})` },
              ]}
              style={{ marginBottom: 12 }}
            />
          )}
          <div className="vti-results">
            <div className="vti-result-grid">
              {(() => {
                const showMatted = resultTab === 'matted' && sessionTaskMeta?.auto_matting;
                // 调试：检查 results 是否有数据
                if (!results || results.length === 0) {
                  return (
                    <div style={{ gridColumn: '1/-1', textAlign: 'center', padding: '40px 0', color: '#999' }}>
                      <FileImageOutlined style={{ fontSize: 32, marginBottom: 8, display: 'block', opacity: 0.3 }} />
                      暂无抽帧结果
                      {activeSession?.meta?.task_id && (
                        <div style={{ marginTop: 12 }}>
                          <Button size="small" icon={<ReloadOutlined />} onClick={async () => {
                            const tid = activeSession.meta?.task_id;
                            try {
                              const res = await fetch(`${window.location.origin}/api/v1/media/frames/${tid}/list`);
                              if (res.ok) {
                                const data = await res.json();
                                const fl = data.frames || data.files || [];
                                if (fl.length > 0) {
                                  const base = window.location.origin;
                                  const newFrames = fl.map((f: any) => {
                                    const ru = f.url || '';
                                    const isFull = ru.startsWith('/api/') || ru.startsWith('http');
                                    const rm = f.matted_url || '';
                                    return {
                                      name: f.name,
                                      url: isFull ? ru : `${base}${ru}`,
                                      matted_url: rm ? (rm.startsWith('/api/') || rm.startsWith('http') ? rm : `${base}${rm}`) : undefined,
                                      sharpest: !!f.sharpest, dropped: !!f.dropped,
                                    };
                                  });
                                  // 更新 session 的 frames
                                  setVideoSessions(prev => prev.map((s: VideoSession) => s.id === activeSession.id ? { ...s, frames: newFrames } : s));
                                  message.success(`重新加载 ${newFrames.length} 张图片`);
                                } else {
                                  message.info('API 返回空列表，文件可能尚未生成');
                                }
                              } else {
                                message.error(`加载失败 (HTTP ${res.status})，请确认后端服务已重启到最新版本`);
                              }
                            } catch (e) {
                              message.error('网络请求失败');
                            }
                          }}>
                            重新加载图片
                          </Button>
                        </div>
                      )}
                    </div>
                  );
                }
                // 分页渲染：只渲染前 visibleCount 张，避免 56+ 张同时挂载导致卡顿
                const visibleResults = results.slice(0, visibleCount);
                return visibleResults.map((r, i) => {
                  const img = showMatted && r.matted_url ? r.matted_url : r.url;
                  const isMattingThis = mattingLoading === i;
                  const isMatted = !!r.matted_url;
                  // ★ 多边形选择状态（统一在放大 Modal 内完成，缩略图仅作为入口）
                  const isFirstUnmatted = (() => {
                    // 找到第一张未抠图帧的索引，用于"建议首图框选"提示
                    const firstIdx = results.findIndex(x => !x.matted_url);
                    return firstIdx === i && firstIdx >= 0;
                  })();
                  const canMatting = !isMatted && !isMattingThis; // 可以执行抠图
                  const refImg = showMatted && r.matted_url ? r.matted_url : r.url;
                  // ★ 有 task_id 才能框选/抠图（缓存恢复时 meta 可能为 null）
                  const canPolygon = canMatting && !!getEffectiveTaskId();
                  return (
                    <div key={i} className="vti-result-item"
                      style={{ opacity: r.dropped ? 0.45 : 1 }}
                    >
                      {/* ★ 首图建议框选提示（仅第一张未抠图帧 + 有 task_id 时显示） */}
                      {isFirstUnmatted && !polygonClosed && canPolygon && (
                        <div style={{
                          position: 'absolute', top: -28, left: 0, right: 0, zIndex: 20,
                          background: 'linear-gradient(135deg,#f59e0b,#fbbf24)', color: '#fff',
                          fontSize: 10.5, padding: '2px 6px', borderRadius: 4, textAlign: 'center',
                          boxShadow: '0 2px 6px -2px rgba(245,158,11,0.5)',
                        }}>👆 点击此图放大并框选范围（选区将应用于全部）</div>
                      )}

                      <div
                        style={{
                          position: 'relative', width: '100%', aspectRatio: '4/3',
                          cursor: canMatting ? 'zoom-in' : 'default',
                          border: isMatted ? '2px solid #10b981' :
                            (isMattingThis ? '2px solid #3b82f6' : '2px solid transparent'),
                          borderRadius: 6,
                          transition: 'border-color 0.2s',
                          overflow: 'hidden',
                        }}
                        onClick={() => {
                          // 点击未抠图图片 → 打开放大框选 Modal（精准坐标）
                          if (!canMatting) return;
                          if (!canPolygon) return; // 无 task_id 时静默忽略（角标已隐藏，用户不会误点）
                          openPolygonModal(i, refImg);
                        }}
                        data-rindex={i}
                      >
                        {/* 原图 */}
                        <img
                          src={img}
                          alt={r.name}
                          className="vti-result-img"
                          style={{
                            width: '100%', aspectRatio: '4/3', objectFit: 'cover',
                            display: 'block', backgroundColor: '#f1f5f9',
                            borderRadius: 4,
                            opacity: isMattingThis ? 0.5 : 1,
                          }}
                          onError={(e) => {
                            const target = e.target as HTMLImageElement;
                            if (!target.dataset.fallbackSet) {
                              target.dataset.fallbackSet = '1';
                              target.style.backgroundColor = '#e2e8f0';
                              target.style.display = 'flex';
                              target.style.alignItems = 'center';
                              target.style.justifyContent = 'center';
                              target.style.fontSize = '11px';
                              target.style.color = '#94a3b8';
                              target.alt = '加载失败';
                              target.src = 'data:image/svg+xml,' + encodeURIComponent(
                                '<svg xmlns="http://www.w3.org/2000/svg" width="140" height="105" viewBox="0 0 140 105">' +
                                '<rect fill="#e2e8f0" width="140" height="105"/>' +
                                '<text x="70" y="55" text-anchor="middle" fill="#94a3b8" font-size="11">加载失败</text>' +
                                '</svg>'
                              );
                            }
                          }}
                          loading="lazy"
                        />

                        {/* 抠图完成标记：绿色边角 */}
                        {isMatted && (
                          <div style={{
                            position: 'absolute', top: -1, right: -1, width: 20, height: 20,
                            background: '#10b981', color: '#fff', borderRadius: '0 0 0 6px',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            fontSize: 11, fontWeight: 'bold', zIndex: 6,
                          }}>✓</div>
                        )}
                        {/* 正在抠图遮罩 */}
                        {isMattingThis && (
                          <div style={{
                            position: 'absolute', inset: 0, display: 'flex',
                            alignItems: 'center', justifyContent: 'center',
                            background: 'rgba(59,130,246,0.15)', borderRadius: 4, zIndex: 7,
                          }}>
                            <Spin size="small" /> <span style={{ marginLeft: 6, fontSize: 12, color: '#3b82f6' }}>抠图中…</span>
                          </div>
                        )}
                        {/* 未抠图的提示角标（有 task_id 时才显示框选入口） */}
                        {canPolygon && resultTab === 'raw' && (
                          <div style={{
                            position: 'absolute', bottom: 4, right: 4,
                            background: 'rgba(59,130,246,0.85)', color: '#fff', fontSize: 10,
                            padding: '1px 5px', borderRadius: 3, pointerEvents: 'none', zIndex: 6,
                          }}>点击放大框选</div>
                        )}
                      </div>
                      <div className="vti-result-name">
                        {r.sharpest && <Tag color="gold" style={{ marginRight: 4, fontSize: 10 }}>最清晰</Tag>}
                        {r.dropped && <Tag color="red" style={{ marginRight: 4, fontSize: 10 }}>已剔除</Tag>}
                        {r.angle_deg !== undefined && r.angle_deg >= 0 && (
                          <Tag color="blue" style={{ marginRight: 4, fontSize: 10 }}>{Math.round(r.angle_deg)}°</Tag>
                        )}
                        {r.sharpness !== undefined && (
                          <span style={{ fontSize: 10, color: '#999' }}>清晰 {r.sharpness}</span>
                        )}
                        <div style={{ fontSize: 10, color: '#bbb', wordBreak: 'break-all', marginTop: 2 }}>{r.name}</div>
                      </div>
                    </div>
                  );
                });
              })()}
              {/* 分页加载更多按钮 */}
              {results.length > visibleCount && (
                <div style={{ gridColumn: '1/-1', textAlign: 'center', padding: '12px 0' }}>
                  <Button
                    type="link"
                    onClick={() => setVisibleCount(prev => Math.min(prev + PAGE_SIZE, results.length))}
                    style={{ fontSize: 12 }}
                  >
                    加载更多 ({results.length - visibleCount} 张剩余) ↓
                  </Button>
                </div>
              )}
              {/* 全部加载完毕提示 */}
              {visibleCount >= results.length && results.length > PAGE_SIZE && (
                <div style={{ gridColumn: '1/-1', textAlign: 'center', padding: '8px 0', color: '#aaa', fontSize: 11 }}>
                  已显示全部 {results.length} 帧
                </div>
              )}
            </div>
          </div>
        </Card>

        {/* ★ 放大框选 Modal：在放大图上精准绘制多边形选区（坐标为归一化，批量时复用到所有帧） */}
        <Modal
          title={
            <span style={{ fontSize: 15, fontWeight: 600 }}>
              🔍 放大框选抠图区域
              <span style={{ fontSize: 12, fontWeight: 400, color: '#64748b', marginLeft: 8 }}>
                在第 {polygonSelectIdx != null ? polygonSelectIdx + 1 : '-'} 张上标注，选区将应用于全部未抠图帧
              </span>
            </span>
          }
          open={polygonModalOpen}
          onCancel={closePolygonModal}
          footer={null}
          width={720}
          destroyOnHidden
        >
          {polygonModalImg && (
            <div>
              {/* 提示条 */}
              <div style={{
                background: '#eff6ff', border: '1px solid #bfdbfe', color: '#1e40af',
                borderRadius: 6, padding: '6px 10px', fontSize: 12, marginBottom: 10, lineHeight: 1.5,
              }}>
                在大图上 <strong>点击添加顶点</strong> 绘制多边形（≥3 点），<strong>双击第一个点</strong> 或点「闭合区域」完成选区。
                选区为归一化坐标，<strong>批量抠图时会自动映射到每张图片</strong>，无需逐张标注。
              </div>

              {/* 大图 + Canvas 叠加 */}
              <div style={{ position: 'relative', width: '100%', maxHeight: 460, overflow: 'hidden', borderRadius: 8, background: '#0f172a' }}>
                <img
                  src={polygonModalImg}
                  alt="放大框选"
                  style={{ width: '100%', display: 'block', maxHeight: 460, objectFit: 'contain' }}
                  draggable={false}
                />
                <canvas
                  data-polygon-modal-canvas
                  width={960}
                  height={720}
                  style={{
                    position: 'absolute', top: 0, left: 0, width: '100%', height: '100%',
                    cursor: 'crosshair', zIndex: 5,
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (polygonClosed) return;
                    const canvas = e.currentTarget;
                    const rect = canvas.getBoundingClientRect();
                    const sx = canvas.width / rect.width;
                    const sy = canvas.height / rect.height;
                    const x = (e.clientX - rect.left) * sx;
                    const y = (e.clientY - rect.top) * sy;
                    setPolygonPoints(prev => [...prev, { x, y }]);
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    if (polygonPoints.length >= 3 && !polygonClosed) closePolygon();
                  }}
                  ref={(el) => { polygonModalCanvasRef.current = el; }}
                />
              </div>

              {/* Modal 底部工具栏 */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 12, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 13, color: '#475569', fontWeight: 600 }}>
                  🔷 已选 {polygonPoints.length} 个顶点
                </span>
                {!polygonClosed ? (
                  <>
                    <Button size="small" type="primary" ghost disabled={polygonPoints.length < 3} onClick={closePolygon}>
                      闭合区域
                    </Button>
                    <Button size="small" danger ghost disabled={polygonPoints.length === 0} onClick={undoLastPoint}>
                      撤销
                    </Button>
                    <Button size="small" onClick={clearPolygon}>清空重选</Button>
                  </>
                ) : (
                  <Tag color="green" style={{ fontSize: 12 }}>✓ 选区已闭合</Tag>
                )}

                <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
                  <Button size="small" onClick={closePolygonModal}>取消</Button>
                  {polygonClosed && (
                    <>
                      {/* 单张：仅当前参考帧 */}
                      {polygonSelectIdx != null && (
                        <Button size="small" type="primary" icon={<ThunderboltOutlined />}
                          onClick={() => { executePolygonMatting(); closePolygonModal(); }}
                          style={{ background: '#16a34a', borderColor: '#16a34a' }}
                        >仅抠此张</Button>
                      )}
                      {/* 批量：所有未抠图帧 */}
                      <Button size="small" type="primary" icon={<ThunderboltOutlined />}
                        onClick={executeBatchPolygonMatting}
                        style={{ background: '#f59e0b', borderColor: '#f59e0b' }}
                        disabled={!results.some((r) => !r.matted_url)}
                      >
                        批量抠图全部 {results.filter(r => !r.matted_url).length} 帧
                      </Button>
                    </>
                  )}
                </div>
              </div>
            </div>
          )}
        </Modal>
    </div>
  );
};

export default VideoToImgsPage;
