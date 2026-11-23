/**
 * EffectsProfileDrawer —— L1-L4 特效档案编辑器（可复用）
 *
 * 用途：引擎版本「属性」→ L1-L4 特效 → 编辑档案；后续「视觉特效中心」主页面复用同一组件。
 * 只编辑声明式档案（调色/时长/tone/colorMix），不涉及任何引擎实现。
 */
import React from 'react';
import { App as AntApp, Button, Drawer, Input, InputNumber, Space, Tag } from 'antd';
import { tf } from '@/i18n/dict';

const API = '/api/v1';

/**
 * 分层观感锚点（quad/LOD 同口径；默认值 = 改前硬编码常量）。
 * 只列真正被 m15/m27 消费的字段——不放“预览/预留”控件。
 */
const TIER_KNOBS: Record<string, { field: string; label: string; hint: string; dflt: string }[]> = {
  L1: [
    { field: 'tone', label: '骨架亮度', hint: 'L1 骨架期整体亮度，默认 1.0', dflt: '1.0' },
    { field: 'colorMix', label: '微尘暖调', hint: 'L1 微尘掺真实色的比例（0=纯灰，1=全彩），默认 0.35', dflt: '0.35' },
  ],
  L2: [
    { field: 'tone', label: '起始亮度', hint: 'L2 填充起点亮度，随进度升到 1.0，默认 0.55', dflt: '0.55' },
    { field: 'colorMix', label: '起始掺色', hint: 'L2 起点掺色（默认 0.35），升到 L3 的“上色终点”', dflt: '0.35' },
  ],
  L3: [
    { field: 'colorMix', label: '上色终点', hint: 'L3 开始时达到的掺色比例，之后继续补到 1.0，默认 1.0', dflt: '1.0' },
  ],
  L4: [
    { field: 'tone', label: '终态亮度', hint: 'L4 终态亮度，默认 1.0', dflt: '1.0' },
    { field: 'colorMix', label: '终态掺色', hint: 'L4 终态掺色，默认 1.0', dflt: '1.0' },
    { field: 'skelScale', label: '终态点径', hint: 'L4 终态高斯点径（0.93=保留细颗粒层，1.0=完全原尺寸），默认 0.93', dflt: '0.93' },
  ],
};

const TIER_HINT: Record<string, string> = {
  L1: '骨架期：微尘颗粒剪影。亮度与暖调在此调。',
  L2: '填充期：从起始亮度/掺色起步，颗粒保持到交接点。',
  L3: '上色期：达到“上色终点”后继续补满，仍保持颗粒。',
  L4: '写实期：终态亮度/掺色/点径；点径 1.0 = 完全原尺寸。',
};

async function jfetch(url: string, options: RequestInit = {}) {
  let token = '';
  try { token = localStorage.getItem('access_token') || ''; } catch { /* ignore */ }
  const res = await fetch(`${API}${url}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
  });
  if (!res.ok) {
    let detail = res.statusText;
    try { detail = (await res.json()).detail || detail; } catch { /* ignore */ }
    throw new Error(`${res.status} ${detail}`);
  }
  return res.json();
}

interface Props {
  open: boolean;
  profileKey: string;
  onClose: () => void;
  onSaved?: () => void;
}

export const EffectsProfileDrawer: React.FC<Props> = ({ open, profileKey, onClose, onSaved }) => {
  const { message } = AntApp.useApp();
  const [loading, setLoading] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [name, setName] = React.useState('');
  const [payload, setPayload] = React.useState<any>(null);

  React.useEffect(() => {
    if (!open) return;
    setLoading(true);
    jfetch(`/system/effects/profiles/${encodeURIComponent(profileKey)}`)
      .then((d) => { setName(d.name || ''); setPayload(d.payload || {}); })
      .catch((e) => message.error(String(e?.message || e)))
      .finally(() => setLoading(false));
  }, [open, profileKey, message]);

  const patchTier = (i: number, key: string, val: unknown) => {
    setPayload((p: any) => ({
      ...p,
      tiers: (p?.tiers || []).map((t: any, j: number) => (j === i ? { ...t, [key]: val } : t)),
    }));
  };
  const patchPost = (i: number, k: string, v: unknown) => {
    setPayload((p: any) => ({
      ...p,
      tiers: (p?.tiers || []).map((t: any, j: number) => (j === i ? { ...t, postfx: { ...(t.postfx || {}), [k]: v } } : t)),
    }));
  };

  const patchPreset = (i: number, val: number) => {
    setPayload((p: any) => {
      const presets = [...(p?.durations?.presets || [8, 15, 30])];
      presets[i] = val || 1;
      return { ...p, durations: { ...(p?.durations || {}), presets } };
    });
  };

  const save = async () => {
    if (!payload) return;
    setSaving(true);
    try {
      await jfetch(`/system/effects/profiles/${encodeURIComponent(profileKey)}`, {
        method: 'PUT',
        body: JSON.stringify({ name, payload }),
      });
      message.success(tf('已保存并发布（版本+1，已写审计）'));
      onSaved?.();
      onClose();
    } catch (e: any) {
      message.error(String(e?.message || e));
    } finally { setSaving(false); }
  };

  return (
    <Drawer
      title={`${tf('L1-L4 特效档案')} · ${profileKey}`}
      open={open}
      onClose={onClose}
      width={640}
      destroyOnHidden
      extra={(
        <Space>
          <Button onClick={onClose}>{tf('取消')}</Button>
          <Button type="primary" loading={saving} onClick={save}>{tf('保存并发布')}</Button>
        </Space>
      )}
    >
      {loading || !payload ? (
        <div style={{ padding: 24, textAlign: 'center' }}>{tf('加载中…')}</div>
      ) : (
        <Space direction="vertical" style={{ width: '100%' }} size="middle">
          <div>
            <div style={{ fontSize: 12, color: '#888', marginBottom: 4 }}>{tf('档案名称')}</div>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <div style={{ fontSize: 12, color: '#888', marginBottom: 4 }}>{tf('时长档位（秒）')}</div>
            <Space>
              {(payload.durations?.presets || [8, 15, 30]).map((v: number, i: number) => (
                <InputNumber key={i} min={1} max={600} value={v} onChange={(nv) => patchPreset(i, Number(nv) || 1)} />
              ))}
            </Space>
          </div>
          {(payload.tiers || []).map((t: any, i: number) => (
            <div key={t.key || i} style={{ border: '1px solid #f0f0f0', borderRadius: 8, padding: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                <Tag color="purple" style={{ marginInlineEnd: 0 }}>{t.key}</Tag>
                <Input value={t.grade} onChange={(e) => patchTier(i, 'grade', e.target.value)} placeholder="grayscale(.85) / sepia(.42) / saturate(1.4) …" />
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 12px', alignItems: 'center' }}>
                {TIER_KNOBS[t.key]?.map((k) => (
                  <span key={k.field} title={tf(k.hint)} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, color: '#555' }}>
                    {tf(k.label)}
                    <InputNumber
                      size="small"
                      min={0}
                      max={1}
                      step={0.01}
                      placeholder={k.dflt}
                      value={typeof t[k.field] === 'number' ? t[k.field] : undefined}
                      onChange={(v) => patchTier(i, k.field, v ?? 0)}
                    />
                  </span>
                ))}
                {t.key === 'L4' && (
                  <>
                    <span style={{ fontSize: 12, color: '#888' }}>bloom</span>
                    <InputNumber size="small" min={0} max={2} step={0.05} value={t.postfx?.bloom} onChange={(v) => patchPost(i, 'bloom', v)} />
                    <span style={{ fontSize: 12, color: '#888' }}>{tf('锐化')}</span>
                    <InputNumber size="small" min={0} max={4} step={0.1} value={t.postfx?.sharpness} onChange={(v) => patchPost(i, 'sharpness', v)} />
                    <span style={{ fontSize: 12, color: '#888' }}>{tf('暗角')}</span>
                    <InputNumber size="small" min={0} max={1} step={0.05} value={t.postfx?.vig} onChange={(v) => patchPost(i, 'vig', v)} />
                  </>
                )}
              </div>
              {TIER_HINT[t.key] && (
                <div style={{ fontSize: 11, color: '#bfbfbf', marginTop: 4 }}>{tf(TIER_HINT[t.key])}</div>
              )}
            </div>
          ))}
          <div style={{ fontSize: 12, color: '#999' }}>
            {tf('生效项：四层调色、分层亮度/掺色/点径（quad 与 LOD 同口径）、时长档位、L4 后处理（bloom/锐化/暗角）。保存会版本+1并记录审计；viewer 按「模型 > 菜单 > 引擎 > 内置」解析后生效。')}
          </div>
        </Space>
      )}
    </Drawer>
  );
};
