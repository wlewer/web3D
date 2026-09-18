/**
 * V2StatusBar —— 状态栏（设计稿 §3.2）
 * 模式（只读/编辑）· 标注数 · 选中数 · 工具 · 保存态 · 引擎状态。
 *
 * @date 2026-09-14
 */
import React from 'react';
import { Space, Tag } from 'antd';
import { useEditorStore } from '@/components/3d/annotations/editor/editorStore';
import { getAnnotationType } from '@/components/3d/annotations/annotationTypeSchema';
import { getDataset } from '@/components/3d/annotations/dataset/datasetRegistry';
import { useAlertStore } from '../alert/alertStore';
import { useShallow } from 'zustand/react/shallow';

export const V2StatusBar: React.FC = () => {
  const { isZh, editing, annotations, selectedIds, activeTool, saving, savedFully, engineReady, currentModel } =
    useEditorStore(useShallow((s) => ({
      isZh: s.isZh, editing: s.editing, annotations: s.annotations, selectedIds: s.selectedIds,
      activeTool: s.activeTool, saving: s.saving, savedFully: s.savedFully,
      engineReady: s.engineReady, currentModel: s.currentModel,
    })));
  /** 告警计数（数据越阈值；设计稿 §5.7「告警中」态） */
  const alertCount = useAlertStore((s) => Object.keys(s.alerts).length);
  /** 已绑定数据集的对象数（数据面覆盖度） */
  const boundCount = annotations.filter((a) => !!getDataset(a.datasetId)).length;

  const tool = getAnnotationType(activeTool);
  const toolLabel = tool ? (isZh ? tool.tool.labelZh : tool.tool.labelEn) : activeTool;

  return (
    <div className="aev2-status">
      <Space size={8} wrap>
        <Tag color={editing ? 'processing' : 'default'}>{editing ? (isZh ? '编辑模式' : 'Editing') : (isZh ? '只读' : 'Read-only')}</Tag>
        <span>{isZh ? '工具' : 'Tool'}：{toolLabel}</span>
        <span>{isZh ? '标注' : 'Annotations'}：{annotations.length}</span>
        <span>{isZh ? '选中' : 'Selected'}：{selectedIds.size}</span>
        <span>{isZh ? '已绑数据' : 'Bound'}：{boundCount}/{annotations.length}</span>
        {alertCount > 0 && <Tag color="error">{isZh ? `告警 ${alertCount}` : `Alerts ${alertCount}`}</Tag>}
        <span>{isZh ? '模型' : 'Model'}：{currentModel?.name || '—'}</span>
      </Space>
      <Space size={8}>
        <Tag color={engineReady ? 'success' : 'default'}>{isZh ? '引擎' : 'Engine'}：{engineReady ? 'ready' : 'loading'}</Tag>
        <Tag color={saving ? 'processing' : savedFully ? 'success' : 'warning'}>
          {saving ? (isZh ? '保存中' : 'Saving') : savedFully ? (isZh ? '已同步' : 'Synced') : (isZh ? '未同步' : 'Dirty')}
        </Tag>
      </Space>
    </div>
  );
};
