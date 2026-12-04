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
import { App, Button, Card, ConfigProvider, Input, InputNumber, Select, Space, Switch, Tabs, Tag, Tooltip } from 'antd';
import { ReloadOutlined, SaveOutlined, InfoCircleOutlined } from '@ant-design/icons';
import { adminFetch as apiFetch } from '@/admin/core/utils/adminFetch';
import { tf } from '@/i18n/dict';

// API 请求统一走 adminFetch（含 401 自动刷新，保持原始 snake_case 不做转换）

interface LodConvertDefaults {
  scale_split_enabled: boolean;
  /**
   * ★ 2026-11-23（用户诉求）入库自动/手动 LOD 总开关。
   * false 手动（默认）= 上传/替换/导入只做廉价单级流式，分级 LOD 等人工点「建造 LOD」；
   * true 自动 = ≥30MB 源入库即排分钟~小时级 LOD 建造（历史行为，全机同一时间只跑一个）。
   */
  auto_lod_on_upload: boolean;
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
  auto_lod_on_upload: false,  // ★ 2026-11-23：默认手动，避免每个提交的模型都自动烧几小时转换
  min_lod_splats: 1_000_000,
  chunk_count: 512,
  chunk_extent: 8,
  lod_ratios: [0.05, 0.25, 0.6, 1.0],
  iterations: 1,
  timeout_sec: 7200,
  lod_chunk_min: 8,
  chunk_profile: 'safe',
  gpu_mode: 'auto',
  keep_intermediates: false,  // ★ 2026-11-19：默认关闭，转换成功即清理 _lod_tmp（源文件已在上传目录）
};

/** 设备模式下拉选项（★ 2026-10-11 实录：本机 Iris Xe 核显 GPU(auto) 组装 13m13s 一次通过） */
const GPU_MODE_OPTIONS = [
  { value: 'auto', label: tf('自动（探测硬件 GPU，无则回退 CPU）【推荐 · 本机已实测稳定】'), desc: '2026-10-11 生产实录：Iris Xe 核显走 GPU 组装 13m13s 一次通过（10 分块/48.64MB）。前提：注册表 TdrDelay/TdrDdiDelay=20 已固化（见闭环复盘文档）。保持「自动」即可获得 GPU 快转。' },
  { value: '0', label: tf('指定 GPU 适配器 0'), desc: '显式指定官方 --list-gpus 中的第一块硬件适配器（本机即 Iris Xe 核显）。与「自动」等效，用于探测异常时手动锁定。' },
  { value: 'cpu', label: tf('强制 CPU（WARP 软渲染，仅排障用）'), desc: '大模型小时级（约 40min/20万点），仅用于排查 GPU 故障时对照，勿作日常通道。' },
];

const LodConvertPanel: React.FC = () => {
  const { message, modal } = App.useApp();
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
        auto_lod_on_upload: v.auto_lod_on_upload === true,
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
      message.error(tf('LOD 比例至少需 2 级，每级为 0~1 的小数，例如：0.25,0.6,1'));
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
      message.success(tf('LOD 转换参数已保存，下次转换任务生效'));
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
    <ConfigProvider componentSize="small">
    <Card loading={loading} size="small" style={{ maxWidth: 760 }}>
      {/* ★★ 2026-11-04（用户诉求·布局紧凑）：页签置顶；每页只留一行关键数字，长说明收进 ⓘ。
          切换页签 = 立即套用该档 chunk_count/extent/min（点「保存设置」落库，下次转换生效）；
          手改任一数值自动标记「自定义」，不再被模板覆盖。 */}
      <Tabs
        size="small"
        activeKey={value.chunk_profile === 'official' ? 'official' : 'safe'}
        onChange={(k) => applyProfile(k as 'safe' | 'official')}
        style={{ marginTop: 0 }}
        items={[
          {
            key: 'safe',
            label: <span>{tf('本机稳定 / 自动降档')} <Tag color="green" style={{ marginLeft: 4 }}>{tf('推荐')}</Tag></span>,
            children: (
              <div style={{ fontSize: 12, lineHeight: 1.7, color: '#595959', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <b>64K/块 · 2m · min 8K</b>
                <span>100万≈29块 · 1000万≈290块 · 3000万≈870块</span>
                <Tooltip
                  title={<div style={{ lineHeight: 1.7 }}>本机 Intel 核显实测跑通：3000万点 = 760 块 / 3.16 小时 / 1.64 GiB（每块约 12s）。代价是块多、体积大（每块一份 SH 调色板）。官方 512K 在本机单块约 32 分钟，必被 TDR(20s) 掐断，故默认降档。</div>}
                >
                  <InfoCircleOutlined style={{ color: '#8c8c8c', cursor: 'help' }} />
                </Tooltip>
              </div>
            ),
          },
          {
            key: 'official',
            label: tf('质量优先 / 官方标准'),
            children: (
              <div style={{ fontSize: 12, lineHeight: 1.7, color: '#595959', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <b>512K/块 · 16m · min 8K</b>
                <span>100万≈4块 · 1000万≈36块 · 3000万≈109块</span>
                <Tooltip
                  title={<div style={{ lineHeight: 1.7 }}>{tf('官方')} <code>--help</code> {tf('默认值。块少、体积约为「本机稳定」的 1/7.5；但单块 GPU 栅格化很重，只能在较强 GPU 上跑。本机核显会 TDR（有降半块重试兜底，但会白烧一轮）。')}</div>}
                >
                  <InfoCircleOutlined style={{ color: '#8c8c8c', cursor: 'help' }} />
                </Tooltip>
              </div>
            ),
          },
        ]}
      />
      <div style={{ fontSize: 11, color: value.chunk_profile === 'custom' ? '#d46b08' : '#8c8c8c', margin: '2px 0 6px' }}>
        {value.chunk_profile === 'custom'
          ? '当前为「自定义」参数：下面三项按你填的值执行，不套模板；点上方页签可恢复模板。'
          : '下方三项由所选模板决定；手动改动任一数值会自动转为「自定义」。'}
      </div>

      {/* ★ 两列卡片式紧凑布局（用户提议）：每行 2 个字段，字段内「标题在上、控件在下」→ 7 字段仅 4 行 */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          columnGap: 20,
          rowGap: 8,
          padding: '4px 0 0',
        }}
      >
        {/* 0. 入库自动/手动 LOD 总开关（★ 2026-11-23 用户诉求）*/}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start', minWidth: 0 }}>
          <FieldLabel
            title={tf('入库自动转换 LOD')}
            desc="关（默认，手动）：上传/替换/导入只做廉价单级流式（SOG 转换/解包），不再给每个模型自动排分钟~小时级的分级 LOD 建造；需要时随时在模型列表或上传向导点「建造 LOD」。开（自动）：≥30MB 的源入库即自动排队建造分级 LOD（历史行为，全机同一时间只跑一个，批量提交会排到天级）。保存后对下一次入库立即生效。"
          />
          <Space size={6}>
            <Switch
              checked={value.auto_lod_on_upload}
              onChange={(c) => setValue((v) => ({ ...v, auto_lod_on_upload: c }))}
              checkedChildren={tf('自动')}
              unCheckedChildren={tf('手动')}
            />
            <Tag color={value.auto_lod_on_upload ? 'green' : 'gold'} style={{ marginInlineEnd: 0 }}>
              {value.auto_lod_on_upload ? tf('入库即排 LOD 建造') : tf('LOD 全部手动触发')}
            </Tag>
          </Space>
        </div>

        {/* 1. 启用规模分流（分流开关）*/}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start', minWidth: 0 }}>
          <FieldLabel
            title={tf('启用规模分流')}
            desc="只对 <30MB 的源生效：① 未压缩源(.ply/.spz/.compressed.ply) 开+点数≥阈值→分级、否则→单级 .sog；② 已压缩源(.sog/.splat/.ksplat/.lcc) 开→分级（不看阈值）、关→单级；≥30MB 的任意源一律强制分级（不看本开关）。已有 lod-meta.json 的模型照常重建。"
          />
          <Switch
            checked={value.scale_split_enabled}
            onChange={(c) => setValue((v) => ({ ...v, scale_split_enabled: c }))}
          />
        </div>

        {/* 2. 分级阈值（与开关配套的分流阈值）*/}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start', minWidth: 0 }}>
          <FieldLabel
            title={tf('分级阈值（Gaussian 数）')}
            desc="仅对「未经压缩的源（.ply/.spz/.compressed.ply）」且文件 <30MB 生效：≥ 阈值走分级，< 阈值走单级 .sog。已压缩源(.sog/.splat/.ksplat/.lcc) <30MB 时只由「规模分流」开关决定，不看此阈值；≥30MB 的任意源一律强制分级。"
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
            title={tf('分块粒度 chunk_count（K/块）')}
            desc="每块约 N×1024 个 Gaussian。块越大，块数/体积越小，但本机实测单块 GPU 耗时超线性上升（t∝K^2.43），总耗时反而更长且易撞 TDR。官方默认 512；本机「本机稳定」档为 64（见上方页签）。"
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
            title={tf('分块世界尺寸 chunk_extent（米）')}
            desc="单个分块允许的最大空间边长（米）。越大=块越少越粗；越小=切得越细、单块更轻。官方默认 16；本机「本机稳定」档为 2（配合 64K 才不撞 TDR）。"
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
            title={tf('最小分块阈值 lod_chunk_min（K）')}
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
            title={tf('LOD 各级比例')}
            desc="逗号分隔，每项 0~1，按「由粗到细」列出各 LOD 档相对源点数的保留比例。默认 0.05,0.25,0.6,1 = 最粗 5%（远景/首屏用，lod-meta 里编号最大）→ 25% → 60% → 100%（最细层=源全量，编号 0）。等级数 = 项数；改动会改变流式过渡的档数，需重跑验证。"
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
            title={tf('SH 迭代次数')}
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
            title={tf('转换超时（秒）')}
            desc="单次 CLI 步骤的超时（秒），默认 7200。注意：GPU 组装另有硬下限 14400s（4h）——面板填更小的值对组装不生效（防止合法但慢的大场景被误杀）；抽稀等 CPU 步骤按本值。极端场景上限 86400（24h）。"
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

      {/* ★ gpu_mode 与 keep_intermediates 并排两列，省一屏高度 */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: 20, alignItems: 'start', marginTop: 12 }}>
      {/* ★ 设备模式（全宽，官方 -g 适配）：自动探测 / 强制 CPU / 指定索引。
          与后端 _resolve_gpu_mode() 策略一致；'auto' 不会原样传给 CLI，而是翻译为自适应探测。 */}
      <div>
        <FieldLabel
          title={tf('设备模式 gpu_mode（编码加速）')}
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
        <div style={{ fontSize: 11, color: '#8c8c8c', marginTop: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
          <span>{tf('当前生效：保存后下次转换按此选择。本机实测核显走「自动」一次通过 —— 保持「自动」，勿选「强制 CPU」。')}</span>
          <Tooltip
            title={<div style={{ lineHeight: 1.7 }}>2026-10-11 实录：本机 Intel Iris Xe 核显走「自动」组装 13m13s 一次通过（4 档 LOD / 10 分块 / 48.64MB）。GPU 通道是本机稳定快车道；WARP 软渲染大模型小时级，仅排障用。GPU 稳定前提 = 注册表 TdrDelay/TdrDdiDelay=20 + 重启（已固化，见闭环复盘文档第八章）。</div>}
          >
            <InfoCircleOutlined style={{ color: '#8c8c8c', cursor: 'help' }} />
          </Tooltip>
        </div>
      </div>

      {/* ★ 中间产物保留（全宽，建造策略）：只影响下次重建要重跑几步，不影响产物内容。 */}
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <FieldLabel
            title={tf('保留中间 PLY keep_intermediates（占空间，排障/反复重建才开）')}
            desc="建造链路 = 解码 PLY → Morton 预排序 → 抽稀各粗档 → GPU 组装。前三步是 CPU 慢步（1449 万点实测约 35 分钟），只有第四步产出 lod-meta.json。开启后组装成功不再清 _lod_tmp，下次重导直接复用中间 PLY、只重组装；不改任何产物画质，代价是磁盘按源规模占用（1449 万点量级约 8GB：PLY 3.2GB + 三档粗 PLY）。"
          />
          <Switch
            checked={value.keep_intermediates}
            onChange={(c) => setValue((v) => ({ ...v, keep_intermediates: c }))}
          />
        </div>
        <div style={{ fontSize: 11, color: '#8c8c8c', marginTop: 6 }}>
          失败/被杀时中间 PLY 本来就保留；本开关把同一份复用带到成功路径（「重导 LOD」可按批次临时覆盖）。容量≈源点数×0.5GB/百万点（冰河期 3000万点实测 12.5GB）。
        </div>
      </div>
      </div>

      <div style={{ marginTop: 8, textAlign: 'right' }}>
        <Button
          icon={<ReloadOutlined />}
          style={{ marginRight: 8 }}
          loading={loading}
          onClick={() => modal.confirm({
            title: tf('重新加载会丢弃未保存的改动'),
            content: tf('将用服务端已保存的配置覆盖当前表单（包括刚切换的档位页签）。继续？'),
            okText: tf('丢弃并重载'),
            cancelText: tf('取消'),
            onOk: () => load(),
          })}
        >
          重新加载
        </Button>
        <Button type="primary" icon={<SaveOutlined />} loading={saving} onClick={save}>
          保存设置
        </Button>
      </div>
    </Card>
    </ConfigProvider>
  );
};

export default LodConvertPanel;
