/**
 * ★ 2026-09-01：LOD / Streamed SOG 转换参数面板
 *   - 后端唯一数据源：/api/v1/settings/lod-convert-defaults（GET 读 / PUT 写）
 *   - 保存后「下次转换任务」生效，不影响已生成的产物
 *   - 默认值 == 改造前脚本硬编码行为（256 / 16 / 0.25,0.6,1 / 3），不开开关即零影响
 *   - 与 render-defaults 共用 HomepageSettings 存储，但独立 key，两者互不影响
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, Card, Divider, Input, InputNumber, Switch, Tooltip, Typography } from 'antd';
import { ReloadOutlined, SaveOutlined, InfoCircleOutlined } from '@ant-design/icons';

// ===== 使用原生 fetch 获取数据（避免 axios 拦截器的 camelCase 转换） =====
const API_BASE = '/api/v1';

async function apiFetch<T>(url: string, options?: RequestInit): Promise<T> {
  const token = localStorage.getItem('access_token');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const fullUrl = `${API_BASE}${url}`;
  const res = await fetch(fullUrl, { ...options, headers });
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      if (body?.detail) detail = body.detail;
    } catch {
      /* ignore */
    }
    console.error(`[apiFetch] ${options?.method || 'GET'} ${fullUrl} → ${res.status}`, detail);
    throw new Error(detail);
  }
  return res.json() as Promise<T>;
}

interface LodConvertDefaults {
  scale_split_enabled: boolean;
  min_lod_splats: number;
  chunk_count: number;
  chunk_extent: number;
  lod_ratios: number[];
  iterations: number;
  timeout_sec: number;
}

/** 与后端 BUILTIN_LOD_CONVERT_DEFAULTS 保持一致的前端兜底 */
const DEFAULTS: LodConvertDefaults = {
  scale_split_enabled: false,
  min_lod_splats: 1_000_000,
  chunk_count: 256,
  chunk_extent: 16,
  lod_ratios: [0.25, 0.6, 1.0],
  iterations: 3,
  timeout_sec: 1800,
};

const LodConvertPanel: React.FC = () => {
  const { message } = App.useApp();
  const [value, setValue] = useState<LodConvertDefaults>(DEFAULTS);
  const [ratiosText, setRatiosText] = useState<string>(DEFAULTS.lod_ratios.join(','));
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiFetch<{ value: Partial<LodConvertDefaults> }>('/settings/lod-convert-defaults');
      const v = data?.value || {};
      const merged: LodConvertDefaults = {
        scale_split_enabled: v.scale_split_enabled === true,
        min_lod_splats: Number(v.min_lod_splats ?? DEFAULTS.min_lod_splats),
        chunk_count: Number(v.chunk_count ?? DEFAULTS.chunk_count),
        chunk_extent: Number(v.chunk_extent ?? DEFAULTS.chunk_extent),
        lod_ratios:
          Array.isArray(v.lod_ratios) && v.lod_ratios.length >= 2
            ? v.lod_ratios.map(Number)
            : DEFAULTS.lod_ratios,
        iterations: Number(v.iterations ?? DEFAULTS.iterations),
        timeout_sec: Number(v.timeout_sec ?? DEFAULTS.timeout_sec),
      };
      setValue(merged);
      setRatiosText(merged.lod_ratios.join(','));
    } catch (err) {
      console.error('加载 LOD 转换配置失败', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const save = async () => {
    // 前端先校验比例：至少 2 级、每级 0~1（后端 _sanitize_lod_convert 仍会兜底）
    const ratios = ratiosText
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0 && n <= 1);
    if (ratios.length < 2) {
      message.error('LOD 比例至少需 2 级，每级为 0~1 的小数，例如：0.25,0.6,1');
      return;
    }

    setSaving(true);
    try {
      const res = await apiFetch<{ value: LodConvertDefaults }>('/settings/lod-convert-defaults', {
        method: 'PUT',
        body: JSON.stringify({ value: { ...value, lod_ratios: ratios } }),
      });
      const saved = res.value || value;
      setValue({ ...saved, lod_ratios: ratios });
      setRatiosText((saved.lod_ratios || ratios).join(','));
      message.success('LOD 转换参数已保存，下次转换任务生效');
    } catch (err: any) {
      message.error(err?.message || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  /** 单字段行：左说明右控件 */
  /** 字段标题（不带控件）—— 用于左右两列 grid 布局，左列堆标题、右列堆控件 */
  const FieldLabel: React.FC<{ title: string; desc: string }> = ({ title, desc }) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
      <div style={{ fontWeight: 600 }}>{title}</div>
      <Tooltip title={desc}>
        <InfoCircleOutlined style={{ color: '#8c8c8c', cursor: 'help', fontSize: 14 }} />
      </Tooltip>
    </div>
  );

  return (
    <Card loading={loading} style={{ maxWidth: 760 }}>
      {/* ★ 左右并排两个 Alert（紧凑利用 drawer 宽度，info + warning 并列） */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          columnGap: 12,
          alignItems: 'start',
        }}
      >
        <Alert
          type="info"
          style={{ padding: '8px 0', border: 'none', borderRadius: 0 }}
          message={
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              Streamed SOG 分级转换参数
              <Tooltip
                title={
                  <div style={{ whiteSpace: 'pre-line', lineHeight: 1.7 }}>
                    官方建议：≥ 100 万 Gaussian 才生成分级 Streamed SOG；更小的模型用单文件 .sog 反而更快（体积优势）。
                    默认「规模分流」关闭，行为与改造前一致。
                    各字段详细说明见下面各标题旁的 ⓘ 图标（鼠标悬停查看）。
                  </div>
                }
              >
                <InfoCircleOutlined style={{ cursor: 'help', fontSize: 14 }} />
              </Tooltip>
            </span>
          }
          description={<span style={{ fontSize: 12 }}>官方建议 ≥ 100 万走分级，默认「规模分流」关闭。ⓘ 看完整说明。</span>}
        />

        {/* ★ 源格式硬性约束：标题始终可见（防踩坑），详细说明收进 ⓘ 避免占空间 */}
        <Alert
          type="warning"
          style={{ padding: '8px 0', border: 'none', borderRadius: 0, marginTop: 0 }}
          message={
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              ⚠ 源格式必须是原始 PLY（output.ply）
              <Tooltip
                title={
                  <div style={{ whiteSpace: 'pre-line', lineHeight: 1.7 }}>
                    <b>不支持直接读 SOG / SPZ 等已压缩格式</b>作为 LOD 转换输入 —— 脚本与后端均只读 output.ply。

                    <b>为什么：</b>从 SOG 还原再压会触发<b>二次量化</b>，色彩与位置精度<b>再降一档</b>。
                    sog-lod 的设计意图是「<b>原始高斯 → 一次量化 → 结束</b>」，
                    <b>不要走「量化 → 再量化」</b>。

                    <b>运维建议：</b>模型入库时<b>保留 PLY 源文件</b> —— SOG 供前端展示（体积小、加载快），
                    PLY 作为再加工源（供 LOD 转换 / 重新压缩）。

                    注：耗时与源格式无关，瓶颈是 SH k-means（iterations 控制）；
                    CPU 模式实测约 0.011 秒/点，100 万点约 3 小时。
                  </div>
                }
              >
                <InfoCircleOutlined style={{ cursor: 'help', fontSize: 14 }} />
              </Tooltip>
            </span>
          }
          description={<span style={{ fontSize: 12 }}>二次量化会损精度。ⓘ 看完整说明（4 段）。</span>}
        />
      </div>

      {/* ★ 两列卡片式紧凑布局（用户提议）：每行 2 个字段，字段内「标题在上、控件在下」→ 7 字段仅 4 行 */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          columnGap: 20,
          rowGap: 16,
          padding: '12px 0',
        }}
      >
        {/* 1. 启用规模分流（分流开关）*/}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start', minWidth: 0 }}>
          <FieldLabel
            title="启用规模分流"
            desc="开启后：源 PLY 点数低于阈值的模型改生成单文件 .sog（符合官方建议）。已有 lod-meta.json 的模型不受影响，仍重建分级产物。"
          />
          <Switch
            checked={value.scale_split_enabled}
            onChange={(c) => setValue((v) => ({ ...v, scale_split_enabled: c }))}
          />
        </div>

        {/* 2. 分级阈值（与开关配套的分流阈值）*/}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start', minWidth: 0 }}>
          <FieldLabel
            title="分级阈值（Gaussian 数）"
            desc="源 PLY 点数 ≥ 该值走分级 Streamed SOG，< 走单文件 .sog。口径为源 PLY 点数（非 lod-meta.json 的堆叠总量）。"
          />
          <InputNumber
            min={1}
            disabled={!value.scale_split_enabled}
            value={value.min_lod_splats}
            onChange={(n) => setValue((v) => ({ ...v, min_lod_splats: Number(n ?? DEFAULTS.min_lod_splats) }))}
            style={{ width: '100%' }}
          />
        </div>

        {/* 3. 分块粒度 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start', minWidth: 0 }}>
          <FieldLabel
            title="分块粒度 chunk_count（K/块）"
            desc="每块约 N×1024 个 Gaussian。值越大块越少越大。官方默认 512，本项目默认 256。"
          />
          <InputNumber
            min={16}
            max={4096}
            value={value.chunk_count}
            onChange={(n) => setValue((v) => ({ ...v, chunk_count: Number(n ?? DEFAULTS.chunk_count) }))}
            style={{ width: '100%' }}
          />
        </div>

        {/* 4. 分块世界尺寸 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start', minWidth: 0 }}>
          <FieldLabel
            title="分块世界尺寸 chunk_extent（米）"
            desc="空间分箱的边长（世界单位）。官方默认 16，与本项目一致。"
          />
          <InputNumber
            min={1}
            max={1024}
            value={value.chunk_extent}
            onChange={(n) => setValue((v) => ({ ...v, chunk_extent: Number(n ?? DEFAULTS.chunk_extent) }))}
            style={{ width: '100%' }}
          />
        </div>

        {/* 5. LOD 各级比例 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start', minWidth: 0 }}>
          <FieldLabel
            title="LOD 各级比例"
            desc="逗号分隔，每级为 0~1 的小数，对应源点数的抽取比例。默认 0.25,0.6,1 = 轮廓 25% → 中等 60% → 完整 100%。"
          />
          <Input
            value={ratiosText}
            onChange={(e) => setRatiosText(e.target.value)}
            placeholder="0.25,0.6,1"
            style={{ width: '100%' }}
          />
        </div>

        {/* 6. SH 迭代次数 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start', minWidth: 0 }}>
          <FieldLabel
            title="SH 迭代次数"
            desc="写入 SOG 时的球谐压缩迭代次数，越大越慢、压缩越好。默认 3。"
          />
          <InputNumber
            min={1}
            max={10}
            value={value.iterations}
            onChange={(n) => setValue((v) => ({ ...v, iterations: Number(n ?? DEFAULTS.iterations) }))}
            style={{ width: '100%' }}
          />
        </div>

        {/* 7. 转换超时（单列，右侧留白）*/}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start', minWidth: 0 }}>
          <FieldLabel
            title="转换超时（秒）"
            desc="单次转换任务的超时上限。超大场景（数千万点）可适当调高。默认 1800（30 分钟）。"
          />
          <InputNumber
            min={60}
            max={7200}
            value={value.timeout_sec}
            onChange={(n) => setValue((v) => ({ ...v, timeout_sec: Number(n ?? DEFAULTS.timeout_sec) }))}
            style={{ width: '100%' }}
          />
        </div>
      </div>

      <div style={{ marginTop: 16, textAlign: 'right' }}>
        <Button icon={<ReloadOutlined />} style={{ marginRight: 8 }} onClick={load} loading={loading}>
          重新加载
        </Button>
        <Button type="primary" icon={<SaveOutlined />} loading={saving} onClick={save}>
          保存设置
        </Button>
      </div>
    </Card>
  );
};

export default LodConvertPanel;
