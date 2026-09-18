/**
 * CanvasEmptyState —— 画布空态引导（设计稿 §5.7「S0 无模型」）
 *
 * 用户原话："模型都不知道从哪里导入" ⇒ 空态必须给出**两个明确出口**：
 *   ① 选择已有模型（打开模型侧栏）  ② 导入新模型（去模型管理上传）
 * 只在无模型时覆盖在画布上，不干扰有模型后的正常操作。
 *
 * @date 2026-09-15
 */
import React from 'react';
import { Button } from 'antd';
import { ImportOutlined, RightOutlined } from '@ant-design/icons';
import { useEditorStore } from '@/components/3d/annotations/editor/editorStore';
import { useShallow } from 'zustand/react/shallow';

export const CanvasEmptyState: React.FC = () => {
  const { currentModel, isZh, setShowSwitcher, showSwitcher, loadModels } = useEditorStore(useShallow((s) => ({
    currentModel: s.currentModel, isZh: s.isZh, setShowSwitcher: s.setShowSwitcher,
    showSwitcher: s.showSwitcher, loadModels: s.loadModels,
  })));
  if (currentModel || showSwitcher) return null;

  return (
    <div className="aev2-empty">
      <div className="aev2-empty__card">
        <div className="aev2-empty__eyebrow">{isZh ? '第 1 步' : 'Step 1'}</div>
        <h2 className="aev2-empty__title">{isZh ? '先选一个 3D 模型作为场地' : 'Pick a 3D model first'}</h2>
        <p className="aev2-empty__desc">
          {isZh
            ? '标注与数据看板都挂在模型上：房间/建筑/设备模型决定了空间，商品与看板再摆进去。'
            : 'Annotations and boards live on the model.'}
        </p>
        <div className="aev2-empty__actions">
          <Button type="primary" size="large" icon={<RightOutlined />}
            onClick={() => { setShowSwitcher(true); void loadModels(); }}>
            {isZh ? '选择已有模型' : 'Choose a model'}
          </Button>
          <Button size="large" icon={<ImportOutlined />}
            onClick={() => window.open('/admin/models', '_blank')}>
            {isZh ? '导入新模型' : 'Import model'}
          </Button>
        </div>
        <div className="aev2-empty__foot">
          {isZh ? '支持 3DGS（sog / splat / spz / ply）与网格（glb / gltf / stl / obj）' : 'SOG / splat / spz / ply · glb / gltf / stl / obj'}
        </div>
      </div>
    </div>
  );
};
