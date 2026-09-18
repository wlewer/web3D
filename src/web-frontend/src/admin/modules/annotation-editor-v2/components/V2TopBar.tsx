/**
 * V2TopBar —— 重构版顶栏（专业编辑器外壳）
 *
 * 版式：左侧「模型」区块（**选择/切换 + 导入**，解决"模型不知道从哪导入"）｜中间编辑动作｜右侧保存与交付。
 * ★ 工具组**不再放在顶栏**：已收敛到左栏「工具」页签（带名称/说明/快捷键），避免两处入口（唯一真源）。
 *
 * 规范（设计稿 §5.1）：
 *   · 无模型时只有「选择模型」可点，其余控件 A2 灰显 + tooltip 说明原因
 *   · 保存态常驻可见（保存中/已保存/未同步/冲突→载入服务端）
 *   · 发布失败**不打开预览**，停留并列出阻断项
 *
 * @date 2026-09-14 / 2026-09-15 专业化改版
 */
import React, { useState } from 'react';
import { Button, Input, message, Modal, Space, Tag, Tooltip } from 'antd';
import {
  CloudUploadOutlined, DeleteOutlined, DownOutlined, ExportOutlined, EyeOutlined,
  FormOutlined, ImportOutlined, RedoOutlined, SaveOutlined, UndoOutlined,
} from '@ant-design/icons';
import { useEditorStore } from '@/components/3d/annotations/editor/editorStore';
import { useShallow } from 'zustand/react/shallow';

export const V2TopBar: React.FC = () => {
  const [publishing, setPublishing] = useState(false);

  const {
    isZh, currentModel, editing, setEditing, models, loadModels,
    canUndo, canRedo, undo, redo, saving, savedFully, saveConflict, saveBanner,
    save, resolveConflictReload, forceSave, exportJSON, importJSON, showSwitcher, setShowSwitcher,
  } = useEditorStore(useShallow((s) => ({
    isZh: s.isZh, currentModel: s.currentModel, models: s.models, loadModels: s.loadModels,
    editing: s.editing, setEditing: s.setEditing,
    canUndo: s.canUndo, canRedo: s.canRedo, undo: s.undo, redo: s.redo,
    saving: s.saving, savedFully: s.savedFully, saveConflict: s.saveConflict, saveBanner: s.saveBanner,
    save: s.save, resolveConflictReload: s.resolveConflictReload, forceSave: s.forceSave,
    exportJSON: s.exportJSON, importJSON: s.importJSON,
    showSwitcher: s.showSwitcher, setShowSwitcher: s.setShowSwitcher,
  })));

  const noModel = !currentModel;
  const A2 = isZh ? '请先选择模型' : 'Select a model first';

  const handleImport = () => {
    let text = '';
    Modal.confirm({
      title: isZh ? '导入标注 JSON' : 'Import annotations JSON',
      content: (
        <Input.TextArea rows={6} placeholder='{"annotations":[...]}' style={{ fontFamily: 'monospace', fontSize: 12 }}
          onChange={(e) => { text = e.target.value; }} />
      ),
      okText: isZh ? '导入（将替换现有标注）' : 'Import (replaces)',
      cancelText: isZh ? '取消' : 'Cancel',
      onOk: () => {
        if (!text.trim()) { message.warning(isZh ? '内容为空' : 'Empty'); return; }
        try { importJSON(text); message.success(isZh ? '已导入' : 'Imported'); }
        catch (e: any) { message.error(isZh ? `导入失败：${e?.message || e}` : `Import failed`); }
      },
    });
  };

  const handlePublish = async () => {
    if (!currentModel) return;
    const token = (() => { try { return localStorage.getItem('token') || ''; } catch { return ''; } })();
    setPublishing(true);
    try {
      await save();
      const adapter = (await import('@/components/3d/annotations/api/annotationAdapter')).getAnnotationApiAdapter();
      if (!adapter?.publishModel) throw new Error(isZh ? '发布适配器未注册' : 'publish adapter missing');
      if (!token) throw new Error(isZh ? '未登录，无法发布' : 'Not signed in');
      await adapter.publishModel(currentModel.id, token);
      message.success(isZh ? '已发布快照' : 'Published');
      window.open(`/view/${currentModel.id}`, '_blank');
    } catch (e: any) {
      message.error(isZh ? `发布失败：${e?.message || e}` : `Publish failed: ${e?.message || e}`);
    } finally { setPublishing(false); }
  };

  const saveTag = (() => {
    if (saveConflict) return { color: 'error', text: isZh ? '版本冲突' : 'Conflict' };
    if (saving) return { color: 'processing', text: isZh ? '保存中…' : 'Saving…' };
    if (!savedFully) return { color: 'warning', text: isZh ? '未同步' : 'Unsaved' };
    return { color: 'success', text: isZh ? '已保存' : 'Saved' };
  })();

  return (
    <div className="aev2-top">
      {/* ── 模型区块（选择 / 导入） ── */}
      <div className="aev2-top__model">
        <span className="aev2-top__section">{isZh ? '模型' : 'MODEL'}</span>
        <button
          type="button"
          className={`aev2-modelbtn${noModel ? ' is-empty' : ''}`}
          onClick={() => { setShowSwitcher(!showSwitcher); if (!showSwitcher) void loadModels(); }}
        >
          <span className="aev2-modelbtn__name">{currentModel?.name || (isZh ? '选择模型…' : 'Select model…')}</span>
          <DownOutlined className="aev2-modelbtn__caret" />
        </button>
        <Tooltip title={isZh ? '上传新的 3D 模型（模型管理）' : 'Upload a new model'}>
          <Button size="small" icon={<ImportOutlined />} onClick={() => window.open('/admin/models', '_blank')}>
            {isZh ? '导入' : 'Import'}
          </Button>
        </Tooltip>
        {!noModel && models.length > 0 && (
          <span className="aev2-top__count">{isZh ? `可选 ${models.length} 个` : `${models.length} models`}</span>
        )}
        <Tooltip title={noModel ? A2 : (isZh ? '编辑态下才可改数据' : 'Editing required to modify')}>
          <Button
            size="small" type={editing ? 'primary' : 'default'} ghost={editing} disabled={noModel}
            icon={<FormOutlined />} onClick={() => setEditing(!editing)}
          >
            {editing ? (isZh ? '编辑中' : 'Editing') : (isZh ? '进入编辑' : 'Edit')}
          </Button>
        </Tooltip>
      </div>

      <span className="aev2-top__sep" />

      {/* ── 编辑动作 ── */}
      <div className="aev2-top__group">
        <span className="aev2-top__section">{isZh ? '编辑' : 'EDIT'}</span>
        <Space size={2}>
          <Tooltip title={isZh ? '撤销 (Ctrl+Z)' : 'Undo'}>
            <Button size="small" icon={<UndoOutlined />} disabled={!canUndo} onClick={undo} />
          </Tooltip>
          <Tooltip title={isZh ? '重做 (Ctrl+Y)' : 'Redo'}>
            <Button size="small" icon={<RedoOutlined />} disabled={!canRedo} onClick={redo} />
          </Tooltip>
          <Tooltip title={isZh ? '删除选中' : 'Delete selected'}>
            <Button size="small" icon={<DeleteOutlined />} disabled={!editing}
              onClick={() => useEditorStore.getState().deleteSelected()} />
          </Tooltip>
          <Tooltip title={isZh ? '导入 JSON（替换）' : 'Import JSON'}>
            <Button size="small" icon={<CloudUploadOutlined />} disabled={!editing} onClick={handleImport} />
          </Tooltip>
          <Tooltip title={isZh ? '导出 JSON' : 'Export JSON'}>
            <Button size="small" icon={<ExportOutlined />} onClick={exportJSON} />
          </Tooltip>
        </Space>
      </div>

      <div className="aev2-top__spacer" />

      {/* ── 保存 ── */}
      <div className="aev2-top__group">
        <Tooltip title={saveBanner || ''}>
          <Tag color={saveTag.color} style={{ marginInlineEnd: 0 }}>{saveTag.text}</Tag>
        </Tooltip>
        <Space size={2}>
          <Tooltip title={isZh ? '立即保存' : 'Save now'}>
            <Button size="small" icon={<SaveOutlined />} loading={saving} disabled={noModel} onClick={() => void save()} />
          </Tooltip>
          {saveConflict && (
            <>
              <Button size="small" danger onClick={() => void resolveConflictReload()}>{isZh ? '载入服务端' : 'Reload'}</Button>
              <Button size="small" danger type="primary" onClick={() => void forceSave()}>{isZh ? '以我的为准' : 'Force'}</Button>
            </>
          )}
        </Space>
      </div>

      <span className="aev2-top__sep" />

      {/* ── 交付 ── */}
      <div className="aev2-top__group">
        <span className="aev2-top__section">{isZh ? '交付' : 'SHIP'}</span>
        <Space size={4}>
          <Tooltip title={noModel ? A2 : (isZh ? '打开只读展示页' : 'Open viewer')}>
            <Button size="small" icon={<EyeOutlined />} disabled={noModel}
              onClick={() => currentModel && window.open(`/view/${currentModel.id}`, '_blank')}>
              {isZh ? '预览' : 'Preview'}
            </Button>
          </Tooltip>
          <Tooltip title={noModel ? A2 : (isZh ? '生成发布快照（失败将停留并报错）' : 'Publish snapshot')}>
            <Button size="small" type="primary" icon={<ExportOutlined />} loading={publishing}
              disabled={noModel || publishing} onClick={() => void handlePublish()}>
              {isZh ? '发布' : 'Publish'}
            </Button>
          </Tooltip>
        </Space>
      </div>
    </div>
  );
};
