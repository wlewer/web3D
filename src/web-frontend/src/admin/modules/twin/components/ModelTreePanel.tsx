import React, { useRef } from 'react';
import { Button, Switch, Typography, Empty, theme } from 'antd';
import { PlusOutlined, UploadOutlined, DeleteOutlined, EyeOutlined } from '@ant-design/icons';
import type { TwinLayer, TwinModelSource } from '../types/twin.types';

const { Text } = Typography;

export interface ModelTreePanelProps {
  layers: TwinLayer[];
  models: TwinModelSource[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onToggleModel: (id: string) => void;
  onToggleLayer: (layerId: string) => void;
  onRemove: (id: string) => void;
  onAddFile: (file: File) => void;
  onAddPreset: () => void;
}

/**
 * 左侧模型 / 图层树：负责图层与模型的增删、显隐、选择。
 * 真正的 3D 渲染在中间画布，属性编辑在右侧面板。
 */
export const ModelTreePanel: React.FC<ModelTreePanelProps> = ({
  layers,
  models,
  selectedId,
  onSelect,
  onToggleModel,
  onToggleLayer,
  onRemove,
  onAddFile,
  onAddPreset,
}) => {
  const { token } = theme.useToken();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const modelById = new Map(models.map(m => [m.id, m]));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', padding: 12, gap: 10 }}>
      <Text strong style={{ fontSize: 13 }}>模型 / 图层</Text>

      <div style={{ display: 'flex', gap: 8 }}>
        <Button
          size="small"
          icon={<UploadOutlined />}
          onClick={() => fileRef.current?.click()}
        >
          本地模型
        </Button>
        <Button size="small" icon={<PlusOutlined />} onClick={onAddPreset}>
          示例模型
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept=".ply,.sog,.spz,.splat,.json"
          style={{ display: 'none' }}
          onChange={e => {
            const f = e.target.files?.[0];
            if (f) onAddFile(f);
            e.target.value = '';
          }}
        />
      </div>

      <div style={{ flex: 1, overflowY: 'auto', border: `1px solid ${token.colorBorderSecondary}`, borderRadius: 6 }}>
        {layers.length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无图层" />}
        {layers.map(layer => {
          const layerModels = layer.modelIds
            .map(id => modelById.get(id))
            .filter((m): m is TwinModelSource => Boolean(m));
          return (
            <div key={layer.id} style={{ padding: '8px 10px', borderBottom: `1px solid ${token.colorBorderSecondary}` }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <Text strong style={{ fontSize: 12 }}>{layer.name}</Text>
                <Switch
                  size="small"
                  checked={layer.visible !== false}
                  onChange={() => onToggleLayer(layer.id)}
                />
              </div>
              <div style={{ marginTop: 6, paddingLeft: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                {layerModels.length === 0 && (
                  <Text type="secondary" style={{ fontSize: 11 }}>（空）</Text>
                )}
                {layerModels.map(m => (
                  <div
                    key={m.id}
                    onClick={() => onSelect(m.id)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '4px 6px',
                      borderRadius: 4,
                      cursor: 'pointer',
                      background: selectedId === m.id ? 'rgba(24,144,255,0.18)' : 'transparent',
                    }}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                      <EyeOutlined style={{ opacity: m.visible === false ? 0.25 : 1 }} />
                      <span style={{ opacity: m.visible === false ? 0.4 : 1 }}>{m.name}</span>
                    </span>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                      <Switch
                        size="small"
                        checked={m.visible !== false}
                        onClick={(_, e) => e.stopPropagation()}
                        onChange={() => onToggleModel(m.id)}
                      />
                      <DeleteOutlined
                        style={{ fontSize: 12, opacity: 0.6 }}
                        onClick={e => {
                          e.stopPropagation();
                          onRemove(m.id);
                        }}
                      />
                    </span>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      <Text type="secondary" style={{ fontSize: 11 }}>
        点击模型可在右侧编辑变换 / 显隐
      </Text>
    </div>
  );
};
