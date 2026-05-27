/**
 * SuperSplat 模型预览弹窗
 * 使用官方 @playcanvas/supersplat-viewer，完整复刻官网预览体验
 *
 * 架构:
 * - viewer 静态文件 (index.html/css/js) 部署在 backend/static/supersplat-viewer/
 * - 通过后端 /app/ 静态路由访问：/app/supersplat-viewer/index.html
 * - iframe 加载: /app/supersplat-viewer/index.html?content=<PLY_URL>&noui=false&ministats=true
 * - viewer 通过 ?content= 参数读取 PLY 文件并渲染 3D 高斯泼溅场景
 * - 全部官网功能可用: 轨道/飞行/步行模式、色调映射、设置面板、操作指南等
 */
import React, { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import { Modal, Button, Tooltip, Space, Tag, message } from 'antd';
import {
  ExpandOutlined,
  CompressOutlined,
  ReloadOutlined,
  DownloadOutlined,
  InfoCircleOutlined,
  EyeOutlined,
} from '@ant-design/icons';

// ====== 路径解析 ======
// SuperSplat 模型存储在 D:\HBuilderProjects\web3D\models\supersplat\{modelId}/
// 前端通过 /static-models/supersplat/{modelId}/ 访问

/** 将 Windows 绝对路径转为前端访问 URL */
const resolvePlyUrl = (plyPath?: string | null): string => {
  if (!plyPath) return '';
  const normalized = plyPath.replace(/\\/g, '/');
  const match = normalized.match(/supersplat\/([^/]+)\/(.+)$/);
  if (match) {
    return `/static-models/supersplat/${match[1]}/${match[2]}`;
  }
  if (normalized.startsWith('http://') || normalized.startsWith('https://')) {
    return normalized;
  }
  if (normalized.startsWith('/')) {
    return normalized;
  }
  return '';
};

/** 获取 PLY 文件访问 URL（仅使用数据库记录，不做推测性推断） */
const getPlyUrl = (plyPath?: string | null, outputDir?: string | null): string => {
  if (plyPath) {
    return resolvePlyUrl(plyPath);
  }
  if (outputDir) {
    return resolvePlyUrl(outputDir + '/output.ply');
  }
  return '';
};

/** 本地 SuperSplat Viewer 基础地址 */
const VIEWER_BASE = '/app/supersplat-viewer/index.html';

// ====== Props ======
interface SupersplatPreviewModalProps {
  visible: boolean;
  model: {
    model_id: string;
    title?: string | null;
    gaussian_count?: number | null;
    compressed_size?: number | null;
    ply_size?: number | null;
    ply_path?: string | null;
    output_dir?: string | null;
    downloaded_files?: number | null;
  } | null;
  onClose: () => void;
}

// ====== 组件 ======
export const SupersplatPreviewModal: React.FC<SupersplatPreviewModalProps> = ({
  visible,
  model,
  onClose,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  const plyUrl = useMemo(
    () => getPlyUrl(model?.ply_path, model?.output_dir),
    [model],
  );

  // hasPly: 仅 ply_path 有值才确认 PLY 文件存在
  // output_dir 存在不代表 PLY 已生成（如 8c77631c: 下载完成但未转换）
  const hasPly = !!model?.ply_path;

  // viewer iframe URL
  const viewerUrl = useMemo(() => {
    if (!plyUrl) return '';
    return `${VIEWER_BASE}?content=${encodeURIComponent(plyUrl)}&ministats=true&autoframe=1`;
  }, [plyUrl]);

  // 工具函数
  const fmtNum = (n?: number | null) => {
    if (!n && n !== 0) return '-';
    if (n >= 10000) return `${(n / 10000).toFixed(1)}万`;
    return n.toLocaleString();
  };

  const fmtSize = (mb?: number | null) => {
    if (!mb) return '-';
    if (mb >= 1024) return `${(mb / 1024).toFixed(1)}GB`;
    return `${mb.toFixed(1)}MB`;
  };

  // 全屏切换
  const handleFullscreen = useCallback(() => {
    if (!containerRef.current) return;
    if (!document.fullscreenElement) {
      containerRef.current.requestFullscreen?.();
      setIsFullscreen(true);
    } else {
      document.exitFullscreen?.();
      setIsFullscreen(false);
    }
  }, []);

  // 刷新预览
  const handleRefresh = useCallback(() => {
    setRefreshKey(k => k + 1);
  }, []);

  // 下载 PLY
  const handleDownload = useCallback(() => {
    if (plyUrl && model) {
      const a = document.createElement('a');
      a.href = plyUrl;
      a.download = `${model.model_id}.ply`;
      a.click();
      message.success('开始下载 PLY 文件');
    }
  }, [plyUrl, model]);

  // 监听全屏变化
  useEffect(() => {
    const handler = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', handler);
    return () => document.removeEventListener('fullscreenchange', handler);
  }, []);

  if (!model) return null;

  const modalWidth = isFullscreen ? '100vw' : 1000;
  const modalHeight = isFullscreen ? 'calc(100vh - 110px)' : 600;

  return (
    <Modal
      title={
        <Space wrap>
          <EyeOutlined />
          <span>3D 高斯泼溅预览</span>
          <Tag color="blue">{model.model_id}</Tag>
          {model.gaussian_count ? <Tag color="purple">{fmtNum(model.gaussian_count)} 点</Tag> : null}
        </Space>
      }
      open={visible}
      onCancel={onClose}
      width={modalWidth}
      style={isFullscreen ? { top: 0, paddingBottom: 0, maxWidth: '100vw' } : {}}
      styles={{ body: { padding: 0, height: modalHeight } }}
      footer={
        <Space>
          {hasPly && (
            <>
              <Button icon={<ReloadOutlined />} onClick={handleRefresh}>刷新预览</Button>
              <Button type="primary" icon={<DownloadOutlined />} onClick={handleDownload}>
                下载 PLY
              </Button>
            </>
          )}
          <Button icon={<InfoCircleOutlined />}
            onClick={() => window.open(`https://superspl.at/s?id=${model.model_id}`, '_blank')}
          >
            官网查看
          </Button>
        </Space>
      }
      destroyOnHidden
      maskClosable={false}
    >
      <div
        ref={containerRef}
        style={{
          width: '100%',
          height: '100%',
          background: '#000',
          borderRadius: '0 0 8px 8px',
          overflow: 'hidden',
          position: 'relative',
        }}
      >
        {/* 有 PLY: 加载官方 viewer */}
        {hasPly && viewerUrl && (
          <>
            <iframe
              key={refreshKey}
              src={viewerUrl}
              allow="xr-spatial-tracking; fullscreen"
              style={{
                width: '100%',
                height: '100%',
                border: 'none',
                display: 'block',
              }}
            />
            {/* 悬浮工具栏 — 叠在 viewer 上方 */}
            <div
              style={{
                position: 'absolute',
                top: 8,
                right: 8,
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                padding: '4px 8px',
                background: 'rgba(0,0,0,0.7)',
                borderRadius: 6,
                backdropFilter: 'blur(10px)',
                zIndex: 100,
              }}
            >
              <Tooltip title="刷新预览">
                <Button
                  type="text" size="small"
                  icon={<ReloadOutlined />}
                  onClick={handleRefresh}
                  style={{ color: '#ddd' }}
                />
              </Tooltip>
              <Tooltip title="下载 PLY">
                <Button
                  type="text" size="small"
                  icon={<DownloadOutlined />}
                  onClick={handleDownload}
                  style={{ color: '#ddd' }}
                />
              </Tooltip>
              <div style={{ width: 1, height: 16, background: 'rgba(255,255,255,0.2)' }} />
              <Tooltip title={isFullscreen ? '退出全屏' : '全屏'}>
                <Button
                  type="text"
                  size="small"
                  icon={isFullscreen ? <CompressOutlined /> : <ExpandOutlined />}
                  onClick={handleFullscreen}
                  style={{ color: '#ddd' }}
                />
              </Tooltip>
            </div>
          </>
        )}

        {/* 无 PLY 文件 */}
        {!hasPly && (
          <div
            style={{
              width: '100%',
              height: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexDirection: 'column',
              gap: 16,
            }}
          >
            <div style={{ fontSize: 48 }}>📦</div>
            <div style={{ fontSize: 16, color: '#ccc' }}>PLY 文件暂不可用</div>
            <div style={{ fontSize: 13, color: '#999', maxWidth: 400, textAlign: 'center' }}>
              需要先下载并转换模型为 PLY 格式。下载完成后会自动转换。
            </div>
            <Button
              type="primary"
              icon={<InfoCircleOutlined />}
              onClick={() => window.open(`https://superspl.at/s?id=${model.model_id}`, '_blank')}
            >
              在 SuperSplat 官网查看
            </Button>
          </div>
        )}
      </div>
    </Modal>
  );
};

export default SupersplatPreviewModal;
