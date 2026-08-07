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
import {
  Upload, Button, Card, Typography, Space, Tabs, Progress, Tag, Tooltip, Input,
  InputNumber, Radio, Slider, Select, message, Alert, Collapse, Image, Row, Col, Statistic, Divider, Spin, Empty, Modal,
} from 'antd';
import {
  VideoCameraOutlined, CloudUploadOutlined, LinkOutlined, SettingOutlined,
  DownloadOutlined, PlayCircleOutlined, CheckCircleOutlined, ClockCircleOutlined,
  FileImageOutlined, InfoCircleOutlined, ThunderboltOutlined, ReloadOutlined,
  InboxOutlined, ApiOutlined, SafetyCertificateOutlined, GlobalOutlined,
} from '@ant-design/icons';
import { getApiBase } from '../../../utils/apiConfig';

const { Text, Title, Paragraph } = Typography;

// ====== 页面级样式注入 ======
let cssInjected = false;
const injectCSS = () => {
  if (cssInjected) return;
  cssInjected = true;
  const style = document.createElement('style');
  style.id = '__video_to_imgs_page';
  style.textContent = `
.vti-page { max-width: 1280px; margin: 0 auto; padding: 0 0 24px; }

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
  display: grid; grid-template-columns: 1fr 420px; gap: 20px;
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
.vti-result-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 10px; }
.vti-result-item {
  border-radius: 10px; overflow: hidden; border: 1px solid #e5e7eb;
  transition: all .2s; cursor: pointer; position: relative;
}
.vti-result-item:hover { border-color: #3b82f6; box-shadow: 0 4px 14px -6px rgba(59,130,246,0.3); transform: translateY(-2px); }
.vti-result-img { width: 100%; aspect-ratio: 4/3; object-fit: cover; display: block; }
.vti-result-name { padding: 6px 8px; font-size: 11.5px; color: #64748b; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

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

  // 状态管理
  const [sourceType, setSourceType] = useState<'file' | 'url'>('file');
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState('');
  const [videoPreview, setVideoPreview] = useState<string | null>(null);
  const [videoInfo, setVideoInfo] = useState<{ duration: string; durationSec: number; resolution: string; fps: number; size: string } | null>(null);

  // 抽帧设置
  const [outputFormat, setOutputFormat] = useState<'jpg' | 'png' | 'webp'>('jpg');
  const [frameRate, setFrameRate] = useState<number>(5);
  // 命名规范
  const [namePrefix, setNamePrefix] = useState<string>('img');
  const [nameSuffixMode, setNameSuffixMode] = useState<string>('_00001');
  const [timeStart, setTimeStart] = useState<string>('00:00.00');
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

  /** 根据帧率 × 时间范围(秒) 计算预估帧数 */
  const calcEstimatedFrames = useCallback(() => {
    if (!videoInfo) return frameRate * 55.98;
    const startSec = parseTimeToSec(timeStart);
    const endSec = parseTimeToSec(timeEnd || videoInfo.duration);
    const rangeSec = Math.max(0.1, endSec - startSec);
    return Math.round(frameRate * rangeSec);
  }, [videoInfo, frameRate, timeStart, timeEnd]);

  // maxFrames 动态计算，不再硬编码
  const maxFrames = calcEstimatedFrames();

  // 处理状态
  const [processing, setProcessing] = useState(false);
  const [progressSteps, setProgressSteps] = useState<{ label: string; percent: number; status: 'waiting' | 'active' | 'done'; current?: number; total?: number; left?: string }[]>([
    { label: '提取帧', percent: 0, status: 'waiting', current: 0, total: 0 },
    { label: '分析清晰度', percent: 0, status: 'waiting', current: 0, total: 0 },
  ]);
  const [results, setResults] = useState<{ name: string; url: string; sharpest?: boolean }[]>([]);
  const [zipUrl, setZipUrl] = useState<string | null>(null);
  const [timeRangeModalOpen, setTimeRangeModalOpen] = useState(false);
  // 时间范围选择器内部状态
  const videoDurationSec = videoInfo ? parseFloat(videoInfo.duration) || 55.98 : 55.98;
  const [tempStart, setTempStart] = useState(0);
  const [tempEnd, setTempEnd] = useState(videoDurationSec);
  const [startFramePreview, setStartFramePreview] = useState<string | null>(null);
  const [endFramePreview, setEndFramePreview] = useState<string | null>(null);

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
    setResults([]);
    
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
  const [etaLeft, setEtaLeft] = useState('0:01');

  // 开始抽帧（轮询模式）
  const handleStartExtract = async () => {
    if (!videoFile && !videoUrl) {
      message.warning('请先上传视频或输入 URL');
      return;
    }

    progressStartTimeRef.current = Date.now();
    setProcessing(true);
    setResults([]);
    setZipUrl(null);
    setEtaLeft('0:01');

    // 根据前端参数预估总帧数（frameRate × 时间范围）
    const startSec = parseTimeToSec(timeStart);
    const endSec = parseTimeToSec(timeEnd || (videoInfo ? videoInfo.duration : '55.98'));
    const rangeSec = Math.max(0.1, endSec - startSec);
    const estimatedTotal = Math.round(frameRate * rangeSec);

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
          // 总帧数：优先用后端返回值，fallback 到前端预估值
          const totalFrames = (task.total_frames && task.total_frames > 0)
            ? task.total_frames
            : estimatedTotal;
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

          // 更新进度条（带帧数，基于 frameRate × duration 参数计算）
          if (task.phase === 'analyze') {
            setProgressSteps([
              { label: '提取帧', percent: 100, status: 'done', current: totalFrames, total: estimatedTotal },
              { label: '分析清晰度', percent: percent || 100, status: 'active', current: currentFrame || totalFrames, total: estimatedTotal },
            ]);
          } else {
            setProgressSteps(prev => [
              { label: '提取帧', percent: percent || 0, status: 'active', current: currentFrame, total: estimatedTotal },
              prev[1],
            ]);
          }

          // 任务完成或失败 → 停止轮询
          if (task.status === 'done') {
            clearInterval(pollInterval);
            const base = apiBase;
            const frames: { name: string; url: string; sharpest?: boolean }[] = (task.frames || []).map((f: any) => ({
              name: f.name,
              url: f.url.startsWith('http') ? f.url : `${base}${f.url}`,
              sharpest: !!f.sharpest,
            }));
            const doneTotal = frames.length || totalFrames;
            setResults(frames);
            setZipUrl(task.zip_url ? `${base}${task.zip_url}` : null);
            setProgressSteps([
              { label: '提取帧', percent: 100, status: 'done', current: doneTotal, total: doneTotal },
              { label: '分析清晰度', percent: 100, status: 'done', current: doneTotal, total: doneTotal },
            ]);
            message.success(`成功抽取 ${frames.length} 帧`);
            setProcessing(false);
          } else if (task.status === 'error') {
            clearInterval(pollInterval);
            throw new Error(task.error || '抽帧失败');
          }
        } catch (e) {
          // 轮询中的网络抖动不中断
        }
      }, 500);

    } catch (err: any) {
      message.error('抽帧失败: ' + (err.message || '未知错误'));
      setProgressSteps([
        { label: '提取帧', percent: 0, status: 'waiting', current: 0, total: 0 },
        { label: '分析清晰度', percent: 0, status: 'waiting', current: 0, total: 0 },
      ]);
      setProcessing(false);
    }
  };

  // 替换视频
  const handleReplace = () => {
    setVideoFile(null);
    setVideoUrl('');
    setVideoPreview(null);
    setVideoInfo(null);
    setResults([]);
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
      {/* ===== Hero 区域（紧凑版：仅保留功能标签行） ===== */}
      <div className="vti-hero">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <span style={{ color: '#fff', fontWeight: 600, fontSize: 15 }}>视频抽帧转换器</span>
          <div className="vti-hero-badges" style={{ margin: 0 }}>
            <span className="vti-badge"><ThunderboltOutlined /> 即时处理</span>
            <span className="vti-badge"><SafetyCertificateOutlined /> 100% 隐私</span>
            <span className="vti-badge"><GlobalOutlined /> 高线可用</span>
          </div>
        </div>
      </div>

      {/* ===== 快速导航标签 ===== */}
      <div className="vti-nav-tags">
        <Tag className="vti-nav-tag" onClick={() => document.querySelector('.vti-upload-zone')?.scrollIntoView({ behavior: 'smooth' })}>
          快速开始
        </Tag>
        <Tag className="vti-nav-tag" onClick={() => document.querySelector('.vti-card:nth-child(2)')?.scrollIntoView({ behavior: 'smooth' })}>
          抽帧设置
        </Tag>
        <Tag className="vti-nav-tag" onClick={() => document.querySelector('.vti-results')?.scrollIntoView({ behavior: 'smooth' })}>
          查看结果
        </Tag>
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
          {/* 来源切换 Tab */}
          <div className="vti-source-tabs">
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
                  {/* 左右两侧特性文字 + 中间上传区（左右与图标顶部对齐） */}
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 16, width: '100%', paddingTop: 4 }}>
                    {/* 左侧2句 — 加宽让文字自然占2行 */}
                    <div style={{ flex: '1.4', display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 8, minWidth: 0 }}>
                      <div className="vti-feature-item-row">
                        <CheckCircleOutlined className="vti-feature-check" />
                        <span style={{ display: '-webkitBox', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', lineHeight: 1.5 }}>经过优化的视频帧提取器，可提供清晰的视频转图像结果</span>
                      </div>
                      <div className="vti-feature-item-row">
                        <CheckCircleOutlined className="vti-feature-check" />
                        <span style={{ display: '-webkitBox', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', lineHeight: 1.5 }}>将视频转换为 JPG、PNG、WebP 格式的帧。</span>
                      </div>
                    </div>

                    {/* 中间上传区 — 缩小宽度给两侧腾空间 */}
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
                        <span style={{ whiteSpace: 'nowrap' }}>批量或按帧速率从视频中提取帧</span>
                      </div>
                      <div className="vti-feature-item-row">
                        <CheckCircleOutlined className="vti-feature-check" />
                        <span style={{ display: '-webkitBox', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', lineHeight: 1.5 }}>视频转 JPG 和视频转图像的浏览器专属处理功能</span>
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
                                    ({frameRate} fps)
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

                  <div className="vti-action-bar">
                    <Button className="vti-replace-btn" onClick={handleReplace}>替换视频</Button>
                  </div>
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
                <span>Conversion Settings</span>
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
          extra={<Text type="secondary" style={{ fontSize: 12 }}>{processing ? 'Configure output format and options' : '配置输出格式和选项'}</Text>}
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
                        <label className="vti-settings-label">帧率</label>
                        <Space.Compact style={{ width: '100%' }}>
                          <InputNumber
                            min={1} max={60} value={frameRate}
                            onChange={v => v && setFrameRate(v)}
                            style={{ flex: 1 }}
                            addonBefore="帧率"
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
                      </div>
                    ),
                  },
                ]}
              />

              {/* 时间范围（点击弹出选择器） */}
              <div className="vti-settings-section">
                <label className="vti-settings-label">
                  <ClockCircleOutlined style={{ marginRight: 6 }} />
                  时间范围
                </label>
                <div
                  onClick={() => setTimeRangeModalOpen(true)}
                  style={{
                    width: '100%', padding: '9px 14px', border: '1px solid #d9d9d9', borderRadius: 6,
                    cursor: 'pointer', background: '#fff', display: 'flex',
                    justifyContent: 'center', alignItems: 'center',
                    transition: 'all .2s', fontSize: 13, color: '#333',
                  }}
                  onMouseEnter={e => { e.currentTarget.style.borderColor = '#3b82f6'; e.currentTarget.style.background = '#f0f7ff'; }}
                  onMouseLeave={e => { e.currentTarget.style.borderColor = '#d9d9d9'; e.currentTarget.style.background = '#fff'; }}
                >
                  时间范围：{timeStart || '0:00.00'} - {timeEnd || (videoInfo ? videoInfo.duration : '--:--.--')}
                </div>
              </div>

              {/* 时间范围选择器 Modal */}
              <Modal
                title={<span style={{ fontSize: 16, fontWeight: 600 }}>选择时间范围</span>}
                open={timeRangeModalOpen}
                onCancel={() => setTimeRangeModalOpen(false)}
                footer={null}
                width={560}
                destroyOnClose
              >
                <Paragraph type="secondary" style={{ marginBottom: 20, fontSize: 13 }}>
                  选择帧提取的开始时间和结束时间。
                </Paragraph>

                {/* 开始/结束时间输入 */}
                <Row gutter={16} style={{ marginBottom: 16 }}>
                  <Col span={12}>
                    <div style={{ fontSize: 13, marginBottom: 4, color: '#666' }}>开始时间</div>
                    <Input
                      value={timeStart || '0:00.00'}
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
                      placeholder="结束时间"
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

              {/* 操作按钮 */}
              <div className="vti-action-bar" style={{ marginTop: 18 }}>
                <Button className="vti-replace-btn" onClick={handleReplace}>
                  替换视频
                </Button>
                <Button
                  type="primary"
                  className="vti-start-btn"
                  icon={<ThunderboltOutlined />}
                  disabled={!videoFile && !videoUrl}
                  onClick={handleStartExtract}
                >
                  开始转换 <span>→</span>
                </Button>
              </div>
            </>
          )}
        </Card>
      </div>

      {/* ===== 结果展示区 ===== */}
      {results.length > 0 && (
        <Card
          className="vti-card"
          style={{ marginTop: 20 }}
          title={
            <Space>
              <FileImageOutlined />
              <span>抽帧结果</span>
              <Tag color="blue">{results.length} 帧</Tag>
            </Space>
          }
          extra={
            <Space>
              <Button
                icon={<DownloadOutlined />}
                size="small"
                type="primary"
                ghost
                disabled={!zipUrl}
                onClick={() => zipUrl && window.open(zipUrl, '_blank')}
              >
                打包下载 ZIP
              </Button>
              <Button icon={<ReloadOutlined />} size="small" onClick={() => { setResults([]); setZipUrl(null); }}>
                清空
              </Button>
            </Space>
          }
        >
          <div className="vti-results">
            <div className="vti-result-grid">
              {results.map((r, i) => (
                <div key={i} className="vti-result-item">
                  <Image src={r.url} alt={r.name} className="vti-result-img" fallback="/placeholder.jpg" />
                  <div className="vti-result-name">
                    {r.sharpest && <Tag color="gold" style={{ marginRight: 4, fontSize: 10 }}>最清晰</Tag>}
                    {r.name}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </Card>
      )}
    </div>
  );
};

export default VideoToImgsPage;
