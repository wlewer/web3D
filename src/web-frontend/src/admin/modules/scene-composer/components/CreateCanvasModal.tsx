/**
 * CreateCanvasModal —— 新建画板（规格 §14.1 创建三路径中的前两条）
 *
 * 为什么不做「裸新建」：直接建空画板会让用户进去面对空白，还要再找底模入口。
 * 本弹层把「命名 + 底模来源」一次问清：
 *   · 立即选择底模（推荐）：创建后直接打开模型库挑 3DGS 底模 → 选中即就位，进画板就能摆放
 *   · 稍后添加底模：先建空画板，进画板后从左栏「添加底模」再选
 *
 * 依赖纪律：创建由 workspace.createCanvas 负责（入槽位 + 激活）；
 *   底模写入由本组件在创建成功后调 store.setRoom（此时激活文档即新画板）——
 *   workspace 不反向依赖 store，职责不越界。
 *
 * @date 2026-09-13
 */
import { useEffect, useState } from 'react';
import { Input, Modal, Radio, message } from 'antd';
import { useComposer } from '../store';
import { ModelPickerDrawer } from './ModelPickerDrawer';
import type { ModelRef } from '../types';
import { tf } from '@/i18n/dict';

export function CreateCanvasModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { createCanvas, setRoom, scenes } = useComposer();
  const [name, setName] = useState('');
  const [mode, setMode] = useState<'pick' | 'later'>('pick');
  const [creating, setCreating] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);

  // 每次打开重置：默认名按库中数量递增，默认走「立即选底模」（推荐路径）
  useEffect(() => {
    if (open) {
      setName(`画板 ${scenes.length + 1}`);
      setMode('pick');
    }
  }, [open, scenes.length]);

  const handleCreate = async () => {
    setCreating(true);
    try {
      const id = await createCanvas(name.trim() || '未命名画板');
      if (!id) {
        message.warning(tf('创建失败：工作区已满（最多 3 个）或服务端不可用'));
        return;
      }
      onClose();
      message.success(tf('画板已创建'));
      if (mode === 'pick') setPickerOpen(true); // 立即选底模 → 挑完即可摆放标注
    } finally {
      setCreating(false);
    }
  };

  const handlePickModel = (model: ModelRef) => {
    // 此刻激活文档已是新画板：写入底模 + 清空默认机位/介绍
    setRoom({
      model,
      transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
      defaultCamera: null,
      description: '',
    });
    message.success(`底模「${model.name}」已就位，开始摆放与标注`);
  };

  return (
    <>
      <Modal
        open={open}
        title={tf('新建画板')}
        okText="创建画板"
        cancelText="取消"
        confirmLoading={creating}
        onOk={() => void handleCreate()}
        onCancel={onClose}
        width={460}
        destroyOnHidden
      >
        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 12, color: '#6b7590', marginBottom: 6 }}>{tf('画板名称')}</div>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={24}
            placeholder={tf('如：大佛寺前殿')}
          />
        </div>

        <div style={{ fontSize: 12, color: '#6b7590', marginBottom: 6 }}>{tf('空间底模')}</div>
        <Radio.Group value={mode} onChange={(e) => setMode(e.target.value)} style={{ width: '100%' }}>
          <Radio value="pick" style={{ display: 'block', marginBottom: 10, whiteSpace: 'normal' }}>
            <b>{tf('立即选择底模')}</b>
            <span style={{ color: 'var(--sc-text-sub)', marginLeft: 6 }}>
              — 打开模型库挑 3DGS 底模，创建后直接进入摆放标注
            </span>
          </Radio>
          <Radio value="later" style={{ display: 'block', whiteSpace: 'normal' }}>
            <b>{tf('稍后添加底模')}</b>
            <span style={{ color: 'var(--sc-text-sub)', marginLeft: 6 }}>— 先建空画板，进画板后从左栏「添加底模」再选</span>
          </Radio>
        </Radio.Group>

        <div style={{ marginTop: 14, fontSize: 12, color: '#9aa3c7' }}>
          每个画板独立发布：前台一个画板对应一个展厅链接（最多 3 个画板并列编辑）
        </div>
      </Modal>

      <ModelPickerDrawer
        open={pickerOpen}
        title={tf('为画板选择空间底模')}
        onlySplat
        onClose={() => setPickerOpen(false)}
        onPick={handlePickModel}
      />
    </>
  );
}
