/**
 * ★ 2026-09-01：LOD / Streamed SOG 转换参数面板
 *   - 后端唯一数据源：/api/v1/settings/lod-convert-defaults（GET 读 / PUT 写）
 *   - 保存后「下次转换任务」生效，不影响已生成的产物
 *   - 字段与后端 BUILTIN_LOD_CONVERT_DEFAULTS + 官方 splat-transform CLI 严格对齐：
 *       chunk_count→--lod-chunk-count / chunk_extent→--lod-chunk-extent /
 *       lod_chunk_min→--lod-chunk-min / iterations→-i / lod_ratios→抽稀比例 /
 *       gpu_mode→-g（auto 翻译为自适应探测，绝不传非法值）
 *   - 与 render-defaults 共用 HomepageSettings 存储，但独立 key，两者互不影响
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, Card, Input, InputNumber, Select, Switch, Tabs, Tag, Tooltip } from 'antd';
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
  /** 官方 --lod-chunk-min：单块低于该高斯数(K)即不再按尺寸切分（默认 8） */
  lod_chunk_min: number;
  /** 分块档位模板：safe=本机稳定(64K/2m) / official=质量优先(512K/16m) / custom=手改 */
  chunk_profile: 'safe' | 'official' | 'custom';
  /**
   * 设备选择：'auto'（默认，自适应探测硬件 GPU，无则干净回退 CPU）/ 'cpu'（强制 CPU）/
   * 或数字适配器索引（如 '0'）。注意：'auto' 是配置语义，后端会翻译为自适应探测，绝不原样传给官方 CLI。
   */
  gpu_mode: 'auto' | 'cpu' | string;
  /**
   * 成功后是否保留服务端 _lod_tmp 里的中间 PLY（归一化 + Morton 预排序 + 各粗档）。
   * 开启后下次重建跳过前三步 CPU 慢步、只重跑 GPU 组装；不影响任何产物画质，代价是磁盘占用。
   * 模型列表的「重导 LOD」弹框可按单批次覆盖本默认值。
   */
  keep_intermediates: boolean;
}

/** 与后端 BUILTIN_LOD_CONVERT_DEFAULTS 保持一致的前端兜底（★ 2026-10-11 与 GPU 稳定实录对齐） */
const DEFAULTS: LodConvertDefaults = {
  scale_split_enabled: false,
  min_lod_splats: 1_000_000,
  chunk_count: 512,
  chunk_extent: 8,
  lod_ratios: [0.05, 0.25, 0.6, 1.0],
  iterations: 1,
  timeout_sec: 7200,
  lod_chunk_min: 8,
  chunk_profile: 'safe',
  gpu_mode: 'auto',
  keep_intermediates: true,
};

/** 设备模式下拉选项（★ 2026-10-11 实录：本机 Iris Xe 核显 GPU(auto) 组装 13m13s 一次通过） */
const GPU_MODE_OPTIONS = [
  { value: 'auto', label: '自动（探测硬件 GPU，无则回退 CPU）【推荐 · 本机已实测稳定】', desc: '2026-10-11 生产实录：Iris Xe 核显走 GPU 组装 13m13s 一次通过（10 分块/48.64MB）。前提：注册表 TdrDelay/TdrDdiDelay=20 已固化（见闭环复盘文档）。保持「自动」即可获得 GPU 快转。' },
  { value: '0', label: '指定 GPU 适配器 0', desc: '显式指定官方 --list-gpus 中的第一块硬件适配器（本机即 Iris Xe 核显）。与「自动」等效，用于探测异常时手动锁定。' },
  { value: 'cpu', label: '强制 CPU（WARP 软渲染，仅排障用）', desc: '大模型小时级（约 40min/20万点），仅用于排查 GPU 故障时对照，勿作日常通道。' },
];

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
        lod_chunk_min: Number(v.lod_chunk_min ?? DEFAULTS.lod_chunk_min),
        chunk_profile: (v.chunk_profile === 'official' || v.chunk_profile === 'custom') ? v.chunk_profile : 'safe',
        gpu_mode: (typeof v.gpu_mode === 'string' && /^(auto|cpu|\d+)$/.test(v.gpu_mode))
          ? v.gpu_mode
          : DEFAULTS.gpu_mode,
        keep_intermediates: v.keep_intermediates === true,
      };
      // ★ 2026-11-04：档位模板与数值必须一致显示 —— 库里可能还存着旧的 512/8/8，
      //   若 profile 是 safe/official，就把三个数值对齐成该模板，避免"页签说 64K、输入框却 512"。
      const PRESETS: Record<string, { chunk_count: number; chunk_extent: number; lod_chunk_min: number }> = {
        safe: { chunk_count: 64, chunk_extent: 2, lod_chunk_min: 8 },
        official: { chunk_count: 512, chunk_extent: 16, lod_chunk_min: 8 },
      };
      if (PRESETS[merged.chunk_profile]) {
        Object.assign(merged, PRESETS[merged.chunk_profile]);
      }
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

  /** ★ 2026-11-04（用户诉求）：档位模板页签 —— 一键套用整组参数，并落库（下次转换生效）。
   *  safe / official 两套与本机实测成本模型同源：块数=1.9×点数÷(K×1024)，体积=块数×2.16MiB。 */
  const PROFILE_PRESETS: Record<'safe' | 'official', { chunk_count: number; chunk_extent: number; lod_chunk_min: number }> = {
    safe: { chunk_count: 64, chunk_extent: 2, lod_chunk_min: 8 },
    official: { chunk_count: 512, chunk_extent: 16, lod_chunk_min: 8 },
  };
  const applyProfile = (p: 'safe' | 'official') => {
    const preset = PROFILE_PRESETS[p];
    setValue((v) => ({ ...v, chunk_profile: p, ...preset }));
    message.info(
      p === 'official'
        ? '已套用「质量优先 / 官方标准」：512K/块 · extent 16m（需较强 GPU，保存后下次转换生效）'
        : '已套用「本机稳定 / 自动降档」：64K/块 · extent 2m（本机实测安全，保存后下次转换生效）',
    );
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
                    <b>优先原始 PLY 直转</b>（一次量化零损失，本机已验证的主通道）。
                    无原始 PLY 的存量模型，后端自动走 SOG/SPZ 降级归一化——会触发<b>二次量化</b>，
                    色彩与位置精度<b>再降一档</b>，仅在无源可用时接受。

                    <b>为什么：</b>sog-lod 的设计意图是「<b>原始高斯 → 一次量化 → 结束</b>」，
                    <b>不要走「量化 → 再量化」</b>。

                    <b>运维建议：</b>模型入库时<b>保留 PLY 源文件</b> —— SOG 供前端展示（体积小、加载快），
                    PLY 作为再加工源（供 LOD 转换 / 重新压缩）。

                    注：耗时瓶颈 = 抽稀 merge priorities（纯 CPU 计算）+ 组装 k-means（GPU）。
                    GPU(auto) 通道实录：264MB/117万点全链路约 18 分钟（抽稀 ~4 分钟 + 组装 13 分钟）。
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

      {/* ★★ 2026-11-04（用户诉求）：分块档位模板（页签二选一，默认「本机稳定」）
          · 切换页签 = 立即套用该档的 chunk_count/extent/min（点「保存设置」后落库，下次转换生效）
          · 手改下面三个数值会自动标记为「自定义」，不再被模板覆盖 */}
      <Tabs
        size="small"
        activeKey={value.chunk_profile === 'official' ? 'official' : 'safe'}
        onChange={(k) => applyProfile(k as 'safe' | 'official')}
        style={{ marginTop: 4 }}
        items={[
          {
            key: 'safe',
            label: <span>本机稳定 / 自动降档 <Tag color="green" style={{ marginLeft: 4 }}>推荐</Tag></span>,
            children: (
              <div style={{ fontSize: 12, lineHeight: 1.9, color: '#595959' }}>
                <b>64K/块 · extent 2m · min 8K</b>（本机 Intel 核显实测跑通：3000万点 = 760 块 / 3.16 小时 / 1.64 GiB）
                <div>块数≈1.9×点数÷64K — 100万≈29块 · 1000万≈290块 · 3000万≈870块</div>
                <div>每块都短（约 12s），不会撞 Windows TDR；代价是块多、体积大（每块一份 SH 调色板）。</div>
                <div style={{ color: '#8c8c8c' }}>⚠ 官方 512K 标准在本机单块要 ~32 分钟，必被 TDR(20s) 掐断，故默认降档。</div>
              </div>
            ),
          },
          {
            key: 'official',
            label: '质量优先 / 官方标准',
            children: (
              <div style={{ fontSize: 12, lineHeight: 1.9, color: '#595959' }}>
                <b>512K/块 · extent 16m · min 8K</b>（官方 <code>--help</code> 默认值）
                <div>块数≈1.9×点数÷512K — 100万≈4块 · 1000万≈36块 · 3000万≈109块</div>
                <div>块少、体积约为「本机稳定」的 1/7.5；但单块 GPU 栅格化很重。<b>只能在较强 GPU 上跑</b>。</div>
                <div style={{ color: '#8c8c8c' }}>⚠ 本机核显上会 TDR 失败（已有自动降半块重试兜底，但会白烧一轮）。</div>
              </div>
            ),
          },
        ]}
      />
      {value.chunk_profile === 'custom' && (
        <div style={{ fontSize: 12, color: '#d46b08', marginTop: -6, marginBottom: 8 }}>
          当前为「自定义」参数（手动改过 block 值）——不会套用任何模板；点上方页签可恢复模板。
        </div>
      )}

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
            onChange={(n) => setValue((v) => ({ ...v, chunk_count: Number(n ?? DEFAULTS.chunk_count), chunk_profile: 'custom' }))}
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
            onChange={(n) => setValue((v) => ({ ...v, chunk_extent: Number(n ?? DEFAULTS.chunk_extent), chunk_profile: 'custom' }))}
            style={{ width: '100%' }}
          />
        </div>

        {/* 4b. 最小分块阈值（官方 --lod-chunk-min）*/}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start', minWidth: 0 }}>
          <FieldLabel
            title="最小分块阈值 lod_chunk_min（K）"
            desc="单块高斯数低于该值(千)即不再按尺寸切分，避免产生过多微小块。官方默认 8。调小→块更细更多，调大→块更粗更少。"
          />
          <InputNumber
            min={1}
            max={1024}
            value={value.lod_chunk_min}
            onChange={(n) => setValue((v) => ({ ...v, lod_chunk_min: Number(n ?? DEFAULTS.lod_chunk_min), chunk_profile: 'custom' }))}
            style={{ width: '100%' }}
          />
        </div>

        {/* 5. LOD 各级比例 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start', minWidth: 0 }}>
          <FieldLabel
            title="LOD 各级比例"
            desc="逗号分隔，每级为 0~1 的小数，对应源点数的抽取比例（由细到粗）。默认 0.05,0.25,0.6,1 = 最粗 5% 作 L1 剪影（首帧≤1.5s）→ 25% → 60% → 100% 全量。★ 此为 2026-10-11 GPU 稳定实录的验证组合，改动需重跑转换验证。"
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
            desc="官方 CLI -i：SH 压缩迭代次数，越大越慢。默认 1（官方 10；实测 1 快一个量级且观感无损）。"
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
            desc="单次 CLI 步骤（抽稀/组装）的超时上限。默认 7200（2 小时）：GPU(auto) 通道 264MB/117万点组装实测 795s，967MB 级线性推算约 50 分钟，7200 留足余量；极端场景上限 86400（24h）。"
          />
          <InputNumber
            min={60}
            max={86400}
            value={value.timeout_sec}
            onChange={(n) => setValue((v) => ({ ...v, timeout_sec: Number(n ?? DEFAULTS.timeout_sec) }))}
            style={{ width: '100%' }}
          />
        </div>
      </div>

      {/* ★ 设备模式（全宽，官方 -g 适配）：自动探测 / 强制 CPU / 指定索引。
          与后端 _resolve_gpu_mode() 策略一致；'auto' 不会原样传给 CLI，而是翻译为自适应探测。 */}
      <div style={{ marginTop: 14, padding: '12px 14px', background: '#fafafa', borderRadius: 8, border: '1px solid #f0f0f0' }}>
        <FieldLabel
          title="设备模式 gpu_mode（编码加速）"
          desc="转换编码用 GPU 还是 CPU。『自动』有硬件卡走 GPU（快一个量级），无则干净回退 CPU；『强制 CPU』用于无 GPU 服务器或排查 GPU 崩溃；『指定索引』对应官方 --list-gpus 的适配器序号。"
        />
        <Select
          value={value.gpu_mode}
          onChange={(val: string) => setValue((v) => ({ ...v, gpu_mode: val }))}
          style={{ width: '100%', marginTop: 6 }}
        >
          {GPU_MODE_OPTIONS.map((o) => (
            <Select.Option key={o.value} value={o.value}>
              <Tooltip title={o.desc}>{o.label}</Tooltip>
            </Select.Option>
          ))}
        </Select>
        <div style={{ fontSize: 11, color: '#8c8c8c', marginTop: 6, lineHeight: 1.6 }}>
          当前生效：保存后下次转换按此选择。★ 2026-10-11 实录：本机 Intel Iris Xe 核显走「自动」
          组装 13m13s 一次通过（4 档 LOD / 10 分块 / 48.64MB）——GPU 通道已是本机稳定快车道，
          <b>保持「自动」即可，勿选「强制 CPU」</b>（WARP 软渲染大模型小时级，仅排障用）。
          GPU 稳定前提 = 注册表 TdrDelay/TdrDdiDelay=20 + 重启（已固化，详见闭环复盘文档第八章）。
        </div>
      </div>

      {/* ★ 中间产物保留（全宽，建造策略）：只影响下次重建要重跑几步，不影响产物内容。 */}
      <div style={{ marginTop: 14, padding: '12px 14px', background: '#fafafa', borderRadius: 8, border: '1px solid #f0f0f0' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <FieldLabel
            title="保留中间 PLY keep_intermediates（下次重建只重跑组装）"
            desc="建造链路 = 解码 PLY → Morton 预排序 → 抽稀各粗档 → GPU 组装。前三步是 CPU 慢步（1449 万点实测约 35 分钟），只有第四步产出 lod-meta.json。开启后组装成功不再清 _lod_tmp，下次重导直接复用中间 PLY、只重组装；不改任何产物画质，代价是磁盘按源规模占用（1449 万点量级约 8GB：PLY 3.2GB + 三档粗 PLY）。"
          />
          <Switch
            checked={value.keep_intermediates}
            onChange={(c) => setValue((v) => ({ ...v, keep_intermediates: c }))}
          />
        </div>
        <div style={{ fontSize: 11, color: '#8c8c8c', marginTop: 6, lineHeight: 1.6 }}>
          失败/被杀时中间 PLY <b>本来就保留</b>（供秒级复用），本开关只是把同一份复用带到成功路径。
          模型列表「重导 LOD」弹框可按单批次临时覆盖此默认值。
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
