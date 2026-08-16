import React from 'react';
import { Switch, InputNumber, Slider, Typography, Empty, Divider } from 'antd';
import type { TwinModelSource, TwinTransform } from '../types/twin.types';
import { eulerDegToQuat, quatToEulerDeg, round3 } from '../utils/transform';

const { Text, Title } = Typography;

export interface PropertyPanelProps {
  model?: TwinModelSource;
  onChange: (patch: Partial<TwinModelSource>) => void;
}

const IDENTITY: TwinTransform = {
  position: [0, 0, 0],
  rotation: [0, 0, 0, 1],
  scale: [1, 1, 1],
};

/**
 * 右侧属性面板：编辑选中模型的位置 / 旋转（角度）/ 缩放 / 显隐 / 不透明度。
 * 所有修改以 patch 形式回传，由页面容器统一更新 models 状态。
 */
export const PropertyPanel: React.FC<PropertyPanelProps> = ({ model, onChange }) => {
  if (!model) {
    return (
      <div style={{ padding: 16 }}>
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="未选择模型" />
      </div>
    );
  }

  const tf: TwinTransform = model.transform ?? IDENTITY;
  const euler = quatToEulerDeg(tf.rotation);
  const opacity = model.tint ? model.tint[3] : 1;

  const updateTransform = (next: Partial<TwinTransform>) => {
    onChange({ transform: { ...tf, ...next } });
  };

  const updateAxis = (
    key: 'position' | 'scale',
    axis: 0 | 1 | 2,
    value: number | null
  ) => {
    if (value === null) return;
    const arr = [...(tf[key] as [number, number, number])] as [number, number, number];
    arr[axis] = value;
    updateTransform({ [key]: arr });
  };

  const updateRotationAxis = (axis: 0 | 1 | 2, value: number | null) => {
    if (value === null) return;
    const nextEuler: [number, number, number] = [...euler];
    nextEuler[axis] = value;
    updateTransform({ rotation: eulerDegToQuat(nextEuler) });
  };

  const field = (label: string, value: number, onChangeVal: (v: number | null) => void) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <Text style={{ width: 14, fontSize: 12 }}>{label}</Text>
      <InputNumber
        size="small"
        value={round3(value)}
        step={0.1}
        onChange={onChangeVal}
        style={{ flex: 1 }}
      />
    </div>
  );

  return (
    <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12, overflowY: 'auto' }}>
      <Title level={5} style={{ margin: 0 }}>{model.name}</Title>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text strong style={{ fontSize: 12 }}>可见</Text>
        <Switch
          checked={model.visible !== false}
          onChange={v => onChange({ visible: v })}
        />
      </div>

      <Divider style={{ margin: '4px 0' }} orientation="left" plain>
        <Text type="secondary" style={{ fontSize: 11 }}>位置</Text>
      </Divider>
      {field('X', tf.position[0], v => updateAxis('position', 0, v))}
      {field('Y', tf.position[1], v => updateAxis('position', 1, v))}
      {field('Z', tf.position[2], v => updateAxis('position', 2, v))}

      <Divider style={{ margin: '4px 0' }} orientation="left" plain>
        <Text type="secondary" style={{ fontSize: 11 }}>旋转（度）</Text>
      </Divider>
      {field('X', euler[0], v => updateRotationAxis(0, v))}
      {field('Y', euler[1], v => updateRotationAxis(1, v))}
      {field('Z', euler[2], v => updateRotationAxis(2, v))}

      <Divider style={{ margin: '4px 0' }} orientation="left" plain>
        <Text type="secondary" style={{ fontSize: 11 }}>缩放</Text>
      </Divider>
      {field('X', tf.scale[0], v => updateAxis('scale', 0, v))}
      {field('Y', tf.scale[1], v => updateAxis('scale', 1, v))}
      {field('Z', tf.scale[2], v => updateAxis('scale', 2, v))}

      <Divider style={{ margin: '4px 0' }} orientation="left" plain>
        <Text type="secondary" style={{ fontSize: 11 }}>不透明度（实验）</Text>
      </Divider>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <Slider
          min={0}
          max={1}
          step={0.05}
          value={opacity}
          onChange={v => onChange({ tint: [1, 1, 1, v] })}
          style={{ flex: 1 }}
        />
        <Text style={{ fontSize: 12, width: 36 }}>{Math.round(opacity * 100)}%</Text>
      </div>
    </div>
  );
};
