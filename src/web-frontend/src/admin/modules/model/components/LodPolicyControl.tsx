/**
 * ★ 2026-11-23 上传向导「LOD 转换」模式开关（二选一 + 持久 + 一个提示图标）
 *
 * 背景：入库自动闭环对 ≥30MB 源会直接排官方分级 LOD 建造，单模型分钟级~小时级且全机串行
 * （同一时间只跑一个）。批量提交会排到天级，本机 GPU/内存被长期占用（用户实锤
 * 「电脑自己都没法使用了」）。
 *
 * 交互（2026-11-23 用户口径：「就两个按钮 + 一个图标提示」「选择哪个保持哪个」）：
 *   · [自动转换] / [手动转换] 二选一，**选中即落库**（/settings/lod-convert-defaults
 *     的 auto_lod_on_upload）；下次打开向导仍显示上次的选择。
 *   · ⓘ 只放说明：两种模式各做什么、要立刻补转去哪点、海报/碰撞不受影响。
 * 注：切换模式不会中断已在跑的任务（那是模型列表/转换记录页的「停止」语义）。
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Button, Space, Tooltip, message } from 'antd';
import { InfoCircleOutlined } from '@ant-design/icons';
import { adminFetch } from '@/admin/core/utils/adminFetch';
import { tf } from '@/i18n/dict';

interface LodDefaultsValue {
  auto_lod_on_upload?: boolean;
  [key: string]: unknown;
}

const LodPolicyControl: React.FC = () => {
  const [autoOn, setAutoOn] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await adminFetch<{ value: LodDefaultsValue }>('/settings/lod-convert-defaults');
      setAutoOn(data?.value?.auto_lod_on_upload === true);
    } catch {
      setAutoOn(false);   // 读不到就按后端默认（手动）显示，绝不冒充自动
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const choose = async (next: boolean) => {
    if (autoOn === next || saving) return;
    setSaving(true);
    try {
      // 必须先 GET 再整体 PUT：后端 _sanitize_lod_convert 是「缺字段=回内置默认」的整表替换，
      // 只提交一个开关会把 chunk_count/extent 打回 512/8（实测踩到过）。
      const data = await adminFetch<{ value: LodDefaultsValue }>('/settings/lod-convert-defaults');
      const value: LodDefaultsValue = { ...(data?.value || {}), auto_lod_on_upload: next };
      await adminFetch<{ value: LodDefaultsValue }>('/settings/lod-convert-defaults', {
        method: 'PUT',
        body: JSON.stringify({ value }),
      });
      setAutoOn(next);
      message.success(next
        ? tf('已设为「自动」：此后 ≥30MB 的模型入库即排队建造分级 LOD')
        : tf('已设为「手动」：入库只做廉价单级流式，需要时在模型列表点「建造 LOD」'));
    } catch (e) {
      message.error(`保存失败：${(e as Error)?.message || ''}`);
    } finally {
      setSaving(false);
    }
  };

  const modeText = autoOn === null ? tf('读取中…') : tf(autoOn ? '自动转换' : '手动转换');

  return (
    <div data-lod-policy data-lod-mode={autoOn ? 'auto' : 'manual'} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <Space size={4}>
        <span style={{ fontSize: 13, fontWeight: 600 }}>{tf('LOD 转换')}</span>
        <Tooltip
          title={(
            <div style={{ lineHeight: 1.7, maxWidth: 300 }}>
              <div><b>{tf('自动转换')}</b>：{tf('入库即排队建造分级 LOD（全机串行，一个一个来）')}</div>
              <div><b>{tf('手动转换')}</b>：{tf('入库只做廉价单级流式，不自动排队；需要时在模型列表点「建造 LOD」或转换页发起')}</div>
              <div>{tf('当前：')}{modeText}{tf('（选择会保存，下次仍生效）')}</div>
              <div style={{ color: '#a6a6a6' }}>{tf('海报与碰撞体不受此开关影响，始终自动生成')}</div>
            </div>
          )}
        >
          <InfoCircleOutlined style={{ color: '#8c8c8c', cursor: 'help' }} />
        </Tooltip>
      </Space>
      <Button size="small" type={autoOn === true ? 'primary' : 'default'} loading={saving} disabled={autoOn === null} onClick={() => void choose(true)}>
        {tf('自动转换')}
      </Button>
      <Button size="small" type={autoOn === false ? 'primary' : 'default'} loading={saving} disabled={autoOn === null} onClick={() => void choose(false)}>
        {tf('手动转换')}
      </Button>
    </div>
  );
};

export default LodPolicyControl;
