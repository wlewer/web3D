import React, { useCallback, useMemo, useState } from 'react';
import { theme, Button, Space, Tag } from 'antd';
import { ReloadOutlined, PlayCircleOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { TwinPlayCanvas } from './components/TwinPlayCanvas';
import { ModelTreePanel } from './components/ModelTreePanel';
import { PropertyPanel } from './components/PropertyPanel';
import type { TwinModelSource, TwinLayer, TwinTransform } from './types/twin.types';

const SAMPLE_URL = '/static-models/sample.ply';

/** 构建时间戳：硬刷新后若此处变化，说明加载的是最新 bundle */
const BUILD_STAMP = '20260815-001';

const IDENTITY: TwinTransform = {
  position: [0, 0, 0],
  rotation: [0, 0, 0, 1],
  scale: [1, 1, 1],
};

const INITIAL_MODELS: TwinModelSource[] = [
  {
    id: 'sample-1',
    name: '示例模型 sample.ply',
    url: SAMPLE_URL,
    format: 'ply',
    visible: true,
    transform: { ...IDENTITY },
  },
];

const INITIAL_LAYERS: TwinLayer[] = [
  {
    id: 'layer-default',
    name: '默认图层',
    visible: true,
    modelIds: ['sample-1'],
  },
];

function detectFormat(name: string): TwinModelSource['format'] {
  const ext = name.split('.').pop()?.toLowerCase();
  if (ext === 'sog') return 'sog';
  if (ext === 'spz') return 'spz';
  if (ext === 'splat') return 'splat';
  if (ext === 'json') return 'splat';
  return 'ply';
}

/**
 * 数字联动编辑器（twin-dashboard）
 * 进程内 PlayCanvas 渲染 + 三栏编辑器骨架：
 *   左 = 模型/图层树（增删、显隐、本地上传）
 *   中 = 3D 画布（单一世界坐标，多模型叠加）
 *   右 = 属性面板（位置/旋转/缩放/显隐/不透明度）
 */
export const TwinDashboardFrame: React.FC = () => {
  const { token } = theme.useToken();
  const [models, setModels] = useState<TwinModelSource[]>(INITIAL_MODELS);
  const [layers, setLayers] = useState<TwinLayer[]>(INITIAL_LAYERS);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const selectedModel = useMemo(
    () => models.find(m => m.id === selectedId),
    [models, selectedId]
  );

  const updateModel = useCallback((id: string, patch: Partial<TwinModelSource>) => {
    setModels(prev => prev.map(m => (m.id === id ? { ...m, ...patch } : m)));
  }, []);

  const toggleModelVisible = useCallback((id: string) => {
    setModels(prev =>
      prev.map(m => (m.id === id ? { ...m, visible: m.visible === false } : m))
    );
  }, []);

  const toggleLayerVisible = useCallback((layerId: string) => {
    setLayers(prev => {
      const nextLayers = prev.map(l => (l.id === layerId ? { ...l, visible: l.visible === false } : l));
      const toggled = nextLayers.find(l => l.id === layerId);
      if (toggled) {
        setModels(mPrev =>
          mPrev.map(m =>
            toggled.modelIds.includes(m.id) ? { ...m, visible: toggled.visible !== false } : m
          )
        );
      }
      return nextLayers;
    });
  }, []);

  const removeModel = useCallback((id: string) => {
    setModels(prev => prev.filter(m => m.id !== id));
    setLayers(prev =>
      prev.map(l => ({ ...l, modelIds: l.modelIds.filter(mid => mid !== id) }))
    );
    setSelectedId(prev => (prev === id ? null : prev));
  }, []);

  const addModel = useCallback(
    (source: { name: string; url: string; format: TwinModelSource['format']; transform?: TwinTransform }) => {
      const id = `m-${Date.now()}`;
      const model: TwinModelSource = {
        id,
        name: source.name,
        url: source.url,
        format: source.format,
        visible: true,
        transform: source.transform ?? { ...IDENTITY },
      };
      setModels(prev => [...prev, model]);
      setLayers(prev =>
        prev.map(l =>
          l.id === 'layer-default' ? { ...l, modelIds: [...l.modelIds, id] } : l
        )
      );
      setSelectedId(id);
    },
    []
  );

  const addFile = useCallback(
    (file: File) => {
      const url = URL.createObjectURL(file);
      addModel({
        name: file.name,
        url,
        format: detectFormat(file.name),
      });
    },
    [addModel]
  );

  const addPreset = useCallback(() => {
    const offset = models.length;
    addModel({
      name: `示例模型 #${offset}`,
      url: SAMPLE_URL,
      format: 'ply',
      transform: {
        position: [offset * 1.5, 0, 0],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
      },
    });
  }, [addModel, models.length]);

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        background: token.colorBgLayout,
        color: token.colorText,
      }}
    >
      {/* 顶部标题栏：增强可见性，避免与页面其他区域混淆 */}
      <div
        style={{
          height: 52,
          flexShrink: 0,
          padding: '0 16px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          background: token.colorBgContainer,
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <Space size={12}>
          <span style={{ fontSize: 16, fontWeight: 600 }}>数字联动编辑器</span>
          <Tag color="blue">v{BUILD_STAMP}</Tag>
          <Tag color="default">模型 {models.length}</Tag>
          <Tag color="default">图层 {layers.length}</Tag>
        </Space>
        <Space>
          <Button
            size="small"
            icon={<ReloadOutlined />}
            onClick={() => window.location.reload()}
          >
            硬刷新
          </Button>
          <Button size="small" icon={<PlayCircleOutlined />}>预览</Button>
          <Button type="primary" size="small" icon={<ThunderboltOutlined />}>发布大屏</Button>
        </Space>
      </div>

      {/* 主体三栏 */}
      <div
        style={{
          flex: 1,
          display: 'flex',
          overflow: 'hidden',
        }}
      >
        {/* 左：模型 / 图层树 */}
        <div
          style={{
            width: 260,
            flexShrink: 0,
            background: token.colorBgContainer,
            borderRight: `1px solid ${token.colorBorderSecondary}`,
            overflow: 'hidden',
          }}
        >
          <ModelTreePanel
            layers={layers}
            models={models}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onToggleModel={toggleModelVisible}
            onToggleLayer={toggleLayerVisible}
            onRemove={removeModel}
            onAddFile={addFile}
            onAddPreset={addPreset}
          />
        </div>

        {/* 中：3D 画布 */}
        <div style={{ flex: 1, minWidth: 0, position: 'relative', overflow: 'hidden' }}>
          <TwinPlayCanvas models={models} cameraSync="outbound" />
        </div>

        {/* 右：属性面板 */}
        <div
          style={{
            width: 300,
            flexShrink: 0,
            background: token.colorBgContainer,
            borderLeft: `1px solid ${token.colorBorderSecondary}`,
            overflow: 'hidden',
          }}
        >
          <PropertyPanel model={selectedModel} onChange={patch => selectedId && updateModel(selectedId, patch)} />
        </div>
      </div>
    </div>
  );
};
