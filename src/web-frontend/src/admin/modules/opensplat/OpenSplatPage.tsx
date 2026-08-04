/**
 * OpenSplat 高斯生成 - 独立验证页面
 *
 * 与「3D生成」同级菜单，作为本地 OpenSplat 高斯泼溅生成的独立入口。
 * 输入：多张图片 或 视频；输出：3D 高斯泼溅(PLY/SOG)，用 UniversalGaussianCardV3 预览。
 * 支持 CPU / GPU 运行设备切换（GPU 为后续扩展，后端按 device 参数下发）。
 */
import React, { useState, useRef, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Upload, Button, Alert, Card, Tag, Typography, Space, Progress, message, Segmented, Tooltip, Drawer,
  Slider, InputNumber, Divider, Switch,
} from 'antd';
import {
  ExperimentOutlined, ThunderboltOutlined, CloudServerOutlined, LoadingOutlined,
  PictureOutlined, SettingOutlined,
} from '@ant-design/icons';
import { getApiBase } from '../../../utils/apiConfig';
import { UniversalGaussianCardV3 } from '../../../components/3d';

const { Text } = Typography;

// 官方示例图片库（与专业生成页一致，可直接作为高斯训练输入）
const ALL_EXAMPLE_IMAGES = [
  '004.png', '052.png', '073.png', '075.png', '1008.png', '101.png', '1022.png', '1029.png', '1037.png', '1079.png',
  '1111.png', '1123.png', '1128.png', '1135.png', '1146.png', '1148.png', '1154.png', '1180.png', '1196.png', '1204.png',
  '1234.png', '1310.png', '1316.png', '1354.png', '1429.png', '1493.png', '1582.png', '1583.png', '1596.png', '1601.png',
  '1603.png', '1626.png', '1627.png', '1654.png', '167.png', '1670.png', '1679.png', '1687.png', '1698.png', '1715.png',
  '1735.png', '1738.png', '1744.png', '1758.png', '1772.png', '1773.png', '1778.png', '179.png', '1898.png', '191.png',
  '195.png', '197.png', '198.png', '202.png', '203.png', '218.png', '219.png', '379.png', '380.png', '419.png',
  '583.png', '888.png', '895.png', 'example_000.png', 'example_002.png'
];

// ====== 注入大气样式 ======
let cssInjected = false;
const injectCSS = () => {
  if (cssInjected) return;
  cssInjected = true;
  const style = document.createElement('style');
  style.id = '__opensplat_page';
  style.textContent = `
.os-page { max-width: 1180px; margin: 0 auto; padding: 8px 4px 40px; }
.os-hero {
  position: relative; overflow: hidden;
  border-radius: 18px; padding: 28px 32px; margin-bottom: 22px;
  background: linear-gradient(120deg, #0f172a 0%, #1e293b 45%, #312e81 100%);
  border: 1px solid rgba(99,102,241,0.25);
  box-shadow: 0 12px 40px -12px rgba(79,70,229,0.45);
}
.os-hero::before {
  content: ''; position: absolute; right: -60px; top: -60px; width: 220px; height: 220px;
  background: radial-gradient(circle, rgba(99,102,241,0.35), transparent 70%); filter: blur(8px);
}
.os-hero-title { color: #f8fafc; margin: 0 !important; letter-spacing: .5px; }
.os-hero-sub { color: #cbd5e1; margin-top: 8px !important; max-width: 720px; }
.os-tags { margin-top: 14px; }
.os-tag-soft { background: rgba(255,255,255,0.08); border-color: rgba(255,255,255,0.18); color: #e2e8f0; }
.os-grid { display: grid; grid-template-columns: 1fr 1.15fr; gap: 20px; }
@media (max-width: 920px) { .os-grid { grid-template-columns: 1fr; } }
.os-card {
  border-radius: 16px !important; border: 1px solid #e5e7eb !important;
  box-shadow: 0 6px 24px -16px rgba(15,23,42,0.25) !important; overflow: hidden;
}
.os-card .ant-card-head { border-bottom: 1px solid #f1f5f9; font-weight: 600; }
.os-drop {
  border: 1.5px dashed #c7d2fe; border-radius: 14px; padding: 26px 18px; text-align: center;
  background: linear-gradient(180deg, #fafaff, #f5f3ff); transition: all .2s ease;
  cursor: pointer;
}
.os-drop:hover { border-color: #818cf8; background: linear-gradient(180deg, #f5f3ff, #eef2ff); }
.os-filetag { background: #eef2ff; border-color: #c7d2fe; color: #4338ca; font-weight: 500; }
.os-devseg .ant-segmented-item { font-weight: 600; }
.os-preview-wrap { height: 540px; border-radius: 12px; overflow: hidden; background: #ffffff; }
.os-steps { display: flex; gap: 10px; margin: 4px 0 16px; }
.os-step {
  flex: 1; padding: 10px 12px; border-radius: 10px; background: #f8fafc; border: 1px solid #eef2f7;
  font-size: 12px; color: #64748b; text-align: center;
}
.os-step.active { background: #eef2ff; border-color: #c7d2fe; color: #4338ca; font-weight: 600; }
.os-step.done { background: #ecfdf5; border-color: #a7f3d0; color: #047857; }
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
  border: 1.5px dashed #c7d2fe; border-radius: 10px; padding: 8px 12px; text-align: center;
  background: linear-gradient(180deg, #fafaff, #f5f3ff); cursor: pointer; font-size: 13px;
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
`;
  document.head.appendChild(style);
};

const DEVICE_OPTIONS = [
  { label: (<span><CloudServerOutlined /> CPU</span>), value: 'cpu' },
  { label: (<span><ThunderboltOutlined /> GPU</span>), value: 'gpu' },
];

export const OpenSplatGeneration: React.FC = () => {
  injectCSS();
  const navigate = useNavigate();
  const goToLlmlConfig = () => navigate('/settings/api-keys');
  const [files, setFiles] = useState<File[]>([]);
  const [device, setDevice] = useState<'cpu' | 'gpu'>('cpu');
  const [taskId, setTaskId] = useState<string | null>(null);
  const [status, setStatus] = useState<'idle' | 'uploading' | 'processing' | 'completed' | 'error'>('idle');
  const [progress, setProgress] = useState(0);
  const [resultUrl, setResultUrl] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [galleryVisible, setGalleryVisible] = useState(false);
  const galleryLoaded = useRef<Set<string>>(new Set());
  const pollRef = useRef<number | null>(null);
  // 训练设置（用户可动态调优）
  const [settingsVisible, setSettingsVisible] = useState(false);
  const [numThreads, setNumThreads] = useState(4);
  const [maxImageSize, setMaxImageSize] = useState(2000);
  const [trainIters, setTrainIters] = useState(7000);
  // 设备说明（gpu 是否可用，由后端返回；这里默认展示，未检测前不阻断）
  const [gpuSupported, setGpuSupported] = useState<boolean | null>(null);
  const [gpuInfo, setGpuInfo] = useState('');
  // AI 智能层（引擎无关，收敛早停省算力 + 图片前处理防失败 + 参数顾问）
  const [aiEnabled, setAiEnabled] = useState(true);
  const [aiEarlyStop, setAiEarlyStop] = useState(true);
  const [aiImageFilter, setAiImageFilter] = useState(true);
  const [aiParamAdvisor, setAiParamAdvisor] = useState(false);
  const [aiInfo, setAiInfo] = useState<any>(null);

  // 从示例图片库选择一张图，作为高斯训练输入加入 files（去重同名）
  const handleExampleClick = async (imageName: string) => {
    try {
      const imagePath = `/app/example_images/${imageName}`;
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
      setProgress(25);
      startPolling(data.uid || data.task_id);
    } catch (err: any) {
      setStatus('error');
      setErrorMsg(err?.message || '提交失败');
    }
  };

  const startPolling = (uid?: string) => {
    if (!uid) return;
    const base = getApiBase();
    pollRef.current = window.setInterval(async () => {
      try {
        const resp = await fetch(`${base}/api/v1/experimental/task/${uid}`);
        if (!resp.ok) return;
        const data = await resp.json();
        const p = data?.progress ?? data?.percent ?? 0;
        setProgress((prev) => Math.max(prev, Number(p) || 40));
        if (data?.ai) setAiInfo(data.ai);   // AI 智能层决策信息
        if (data?.status === 'completed' || data?.state === 'completed') {
          if (pollRef.current) window.clearInterval(pollRef.current);
          let url: string = data.result_url || data.model_url || data.ply_url || '';
          if (url && url.startsWith('/')) url = `${getApiBase()}${url}`;
          setResultUrl(url || null);
          setStatus('completed'); setProgress(100);
        } else if (data?.status === 'failed' || data?.state === 'failed') {
          if (pollRef.current) window.clearInterval(pollRef.current);
          setStatus('error'); setErrorMsg(data?.error || '生成失败');
        }
      } catch { /* 轮询容错 */ }
    }, 2000);
  };

  const resetAll = () => {
    if (pollRef.current) window.clearInterval(pollRef.current);
    setFiles([]); setTaskId(null); setStatus('idle'); setProgress(0);
    setResultUrl(null); setErrorMsg(null);
  };

  const stepClass = (s: number) => {
    if (s === 1 && (status === 'idle')) return 'os-step';
    if (s === 1 && (status !== 'idle')) return 'os-step done';
    if (s === 2 && (status === 'processing' || status === 'completed')) return 'os-step active';
    if (s === 2 && status === 'completed') return 'os-step done';
    if (s === 3 && status === 'completed') return 'os-step done';
    return 'os-step';
  };

  return (
    <div className="os-page">
      <div className="os-steps">
        <div className={stepClass(1)}>① 上传输入</div>
        <div className={stepClass(2)}>② 高斯训练 {device.toUpperCase()}</div>
        <div className={stepClass(3)}>③ 预览结果</div>
      </div>

      <div className="os-grid">
        {/* 左：输入与配置 */}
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
          <Space style={{ marginBottom: 12 }} className="os-devseg">
            <Text strong>运行设备：</Text>
            <Segmented
              options={DEVICE_OPTIONS}
              value={device}
              onChange={(v) => setDevice(v as 'cpu' | 'gpu')}
            />
            {device === 'gpu' && gpuSupported === false && (
              <Tag color="orange">本机无 NVIDIA，将自动降级 CPU</Tag>
            )}
          </Space>

          {/* 无图：大上传框 */}
          {files.length === 0 && (
            <Upload
              multiple
              beforeUpload={beforeUpload}
              showUploadList={false}
              accept="image/*,video/*"
            >
              <div className="os-drop">
                <CloudServerOutlined style={{ fontSize: 30, color: '#818cf8' }} />
                <div style={{ marginTop: 10, fontWeight: 600, color: '#4338ca' }}>
                  点击选择图片 / 视频
                </div>
                <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 4 }}>
                  支持多张图片（同物体不同角度）或一段视频
                </div>
              </div>
            </Upload>
          )}

          {/* 有图：小入口 + 文件展示 */}
          {files.length > 0 && (
            <>
              <Upload
                multiple
                beforeUpload={beforeUpload}
                showUploadList={false}
                accept="image/*,video/*"
              >
                <div className="os-drop-mini">
                  <span style={{ fontSize: 13 }}>＋</span>
                  <span style={{ fontWeight: 600, color: '#4338ca' }}>继续添加图片</span>
                </div>
              </Upload>

              {files.length === 1 ? (
                // 单图：大图预览，方便看清效果
                <div className="os-single-preview">
                  <div className="os-single-thumb">
                    {files[0].type.startsWith('video')
                      ? <CloudServerOutlined style={{ fontSize: 40, color: '#818cf8' }} />
                      : <img src={URL.createObjectURL(files[0])} alt={files[0].name} />}
                  </div>
                  <div className="os-single-name" title={files[0].name}>{files[0].name}</div>
                  <Button
                    size="small"
                    type="text"
                    danger
                    className="os-single-del"
                    onClick={() => removeFile(0)}
                  >✕ 移除</Button>
                </div>
              ) : (
                // 多图：统一小缩略图网格，最多显示三行，超出用 +N 标识总数
                (() => {
                  const total = files.length;
                  // 15 个以内正常小图；15~30 个用更小缩略图塞进三行
                  const isLarge = total >= 15;
                  // 最多渲染数量：小图三行约 18 个，大图三行约 12 个
                  const maxVisible = isLarge ? 12 : 18;
                  const visible = Math.min(total, maxVisible);
                  const hidden = total - visible;
                  return (
                    <div className={'os-file-grid' + (isLarge ? ' os-file-grid-sm' : '')} style={{ marginTop: 12 }}>
                      {files.slice(0, visible).map((f, i) => (
                        <div className="os-file-card" key={i}>
                          <div className="os-file-thumb">
                            {f.type.startsWith('video')
                              ? <CloudServerOutlined style={{ fontSize: 26, color: '#818cf8' }} />
                              : <img src={URL.createObjectURL(f)} alt={f.name} />}
                          </div>
                          <div className="os-file-name" title={f.name}>{f.name}</div>
                          <Button
                            size="small"
                            type="text"
                            danger
                            className="os-file-del"
                            onClick={() => removeFile(i)}
                          >✕</Button>
                        </div>
                      ))}
                      {hidden > 0 && (
                        <div className="os-file-card os-file-more">
                          <div className="os-file-thumb os-file-more-thumb">
                            <div className="os-file-more-num">+{hidden}</div>
                            <div className="os-file-more-sub">共 {total} 张</div>
                          </div>
                          <div className="os-file-name">更多图片…</div>
                        </div>
                      )}
                    </div>
                  );
                })()
              )}
            </>
          )}

          <Space style={{ marginTop: 18 }}>
            <Button
              type="primary"
              size="large"
              icon={status === 'processing' ? <LoadingOutlined /> : <ExperimentOutlined />}
              loading={status === 'uploading' || status === 'processing'}
              onClick={startGeneration}
            >
              {status === 'processing' ? `训练中 (${device.toUpperCase()})…` : '开始生成高斯泼溅'}
            </Button>
            {(status !== 'idle') && <Button onClick={resetAll}>重置</Button>}
          </Space>
        </Card>

        {/* 右：预览 */}
        <Card
          className="os-card"
          title="📦 高斯模型预览"
          extra={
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
          }
        >
          {status === 'processing' && (
            <div style={{ marginBottom: 14 }}>
              <Progress percent={progress} status="active" />
              <Text type="secondary">
                OpenSplat 训练中（{device === 'cpu' ? 'CPU 较慢，请耐心等待' : 'GPU 加速中'}）…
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
              {ALL_EXAMPLE_IMAGES.map((imgName) => (
                <div
                  key={imgName}
                  className={
                    'os-example-item' +
                    (files.some((f) => f.name === imgName) ? ' selected' : '')
                  }
                  onClick={() => handleExampleClick(imgName)}
                >
                  <img
                    src={`/app/example_images/${imgName}`}
                    alt={imgName}
                    className="os-example-image"
                    loading="lazy"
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
                线程越多越快，但过大可能爆内存。本机 i7-1360P（12核16线程）建议 4~8。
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
                  onChange={(v) => setTrainIters(Number(v) || 7000)}
                  style={{ width: 90 }}
                />
              </Space>
              <div className="os-set-tip">
                迭代越多质量越高但耗时越长。CPU 下 7000 约 4-5h，30000 约 20h；GPU 建议 30000。
              </div>
            </div>

            <Divider />

            <div className="os-set-actions">
              <Button type="primary" onClick={() => setSettingsVisible(false)}>完成</Button>
              <Button onClick={() => { setNumThreads(4); setMaxImageSize(2000); setTrainIters(7000); }}>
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
