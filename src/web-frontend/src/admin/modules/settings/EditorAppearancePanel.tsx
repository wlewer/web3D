/**
 * 编辑器外观 · 画布背景配色盘（后台动态控制）
 * ---------------------------------------------------------------------------
 * 用户诉求（2026-11-10）："背景黑白颜色可以通过后台动态控制，加其他 7 色，用户自己选喜好"。
 *
 * 数据流（唯一真源）：
 *   后台本页 → PUT /settings/editor-appearance → 前端每次进入编辑器 GET 同一份配置
 *   → 用户只在本机选「id」（localStorage），色值永远以后台为准（改色即全端生效）。
 *
 * 约束：
 *   - id 是前端持久化/下发的键，**创建后不要改**（改 = 用户已选的偏好失效）；
 *   - 色值只收 #rgb / #rrggbb（后端也会再钳制一次，脏色进不了库）；
 *   - 至少保留 1 个颜色，最多 16 个（面板与后端同口径）。
 */
import React, { useCallback, useEffect, useState } from 'react';
import { App, Button, Input, Space, Tag, Typography, theme } from 'antd';
import { DeleteOutlined, PlusOutlined, ReloadOutlined, SaveOutlined } from '@ant-design/icons';
import { settingsApi } from './api';
import { tf } from '@/i18n/dict';

const { Text } = Typography;
const { useToken } = theme;

interface BgItem { id: string; label: string; color: string }

const HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

const EditorAppearancePanel: React.FC = () => {
  const { token } = useToken();
  const { message } = App.useApp();
  const [items, setItems] = useState<BgItem[]>([]);
  const [defaultId, setDefaultId] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await settingsApi.getEditorAppearance();
      const v = res.data?.value;
      setItems(Array.isArray(v?.backgrounds) ? v!.backgrounds : []);
      setDefaultId(v?.defaultId ?? '');
    } catch (e) {
      console.error('[EditorAppearancePanel] 读取失败', e);
      message.error(tf('读取配色盘失败'));
    } finally {
      setLoading(false);
    }
  }, [message]);

  useEffect(() => { load(); }, [load]);

  const patch = (id: string, p: Partial<BgItem>) =>
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...p } : it)));

  const addOne = () => {
    if (items.length >= 16) { message.warning(tf('最多 16 个背景色')); return; }
    let n = items.length + 1;
    while (items.some((it) => it.id === `bg${n}`)) n += 1;
    setItems((prev) => [...prev, { id: `bg${n}`, label: `自定义${n}`, color: '#1f2937' }]);
  };

  const removeOne = (id: string) => {
    if (items.length <= 1) { message.warning(tf('至少保留 1 个背景色')); return; }
    const next = items.filter((it) => it.id !== id);
    setItems(next);
    if (defaultId === id) setDefaultId(next[0]?.id ?? '');
  };

  const save = async () => {
    const bad = items.find((it) => !HEX_RE.test(it.color));
    if (bad) { message.error(`色值不合法：${bad.label}（${bad.color}）`); return; }
    if (!items.some((it) => it.id === defaultId)) { message.error(tf('默认色必须存在于列表中')); return; }
    setSaving(true);
    try {
      const res = await settingsApi.saveEditorAppearance({ defaultId, backgrounds: items });
      const v = (res.data as any)?.value;
      if (v?.backgrounds) { setItems(v.backgrounds); setDefaultId(v.defaultId); }
      message.success(tf('已保存：所有端下次进入编辑器即生效'));
    } catch (e: any) {
      message.error(e?.response?.data?.detail || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <div style={{ marginBottom: 12, fontSize: 13, color: token.colorTextSecondary }}>
        编辑器画布背景色的唯一真源。用户在前端「设置 → 外观主题」里只选 id，
        这里改色值/名称后，编辑器刷新即生效；不影响任何场景数据与发布结果。
      </div>

      <Space style={{ marginBottom: 12 }}>
        <Button size="small" icon={<PlusOutlined />} onClick={addOne}>{tf('新增颜色')}</Button>
        <Button size="small" icon={<ReloadOutlined />} onClick={load} loading={loading}>{tf('重新读取')}</Button>
        <Button size="small" type="primary" icon={<SaveOutlined />} onClick={save} loading={saving}>{tf('保存配色盘')}</Button>
        <Text type="secondary" style={{ fontSize: 12 }}>共 {items.length} / 16</Text>
      </Space>

      <div style={{ display: 'grid', gap: 8 }}>
        {items.map((it) => (
          <div
            key={it.id}
            style={{
              display: 'flex', alignItems: 'center', gap: 10,
              padding: '8px 10px', border: `1px solid ${token.colorBorderSecondary}`,
              borderRadius: token.borderRadius, background: token.colorBgContainer,
            }}
          >
            <input
              type="color"
              value={HEX_RE.test(it.color) && it.color.length === 7 ? it.color : '#000000'}
              onChange={(e) => patch(it.id, { color: e.target.value })}
              style={{ width: 36, height: 28, border: 'none', background: 'transparent', padding: 0, cursor: 'pointer' }}
              aria-label={`${it.label} 色值`}
            />
            <Text code style={{ fontSize: 12, minWidth: 64 }}>{it.color}</Text>
            <Input
              size="small"
              value={it.label}
              onChange={(e) => patch(it.id, { label: e.target.value.slice(0, 16) })}
              style={{ width: 130 }}
              placeholder={tf('名称')}
            />
            <Input
              size="small"
              value={it.id}
              onChange={(e) => patch(it.id, { id: e.target.value.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) })}
              style={{ width: 120, fontFamily: 'monospace' }}
              placeholder={tf('id（勿改）')}
            />
            <Tag color={defaultId === it.id ? 'processing' : 'default'} style={{ cursor: 'pointer', margin: 0 }} onClick={() => setDefaultId(it.id)}>
              {defaultId === it.id ? '默认' : '设为默认'}
            </Tag>
            <Button size="small" type="text" danger icon={<DeleteOutlined />} onClick={() => removeOne(it.id)} />
          </div>
        ))}
        {items.length === 0 && <Text type="secondary">{tf('暂无配置（后端会回落内置黑白配色）')}</Text>}
      </div>
    </div>
  );
};

export default EditorAppearancePanel;
