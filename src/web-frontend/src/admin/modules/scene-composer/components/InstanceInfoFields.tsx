/**
 * InstanceInfoFields —— 运营信息编辑（规格 §4 M5）
 *
 * 逐字段对应前台消费点：
 *   分类 → 顶栏筛选 + 卡片胶囊 | 副标题 → 卡片第二行 | 价格 → 卡片/浮层
 *   规格（动态 N 项） → 右栏基本信息 2 列网格 | 简介 → 右栏「商品介绍」页签
 *
 * ★ 规格完全动态（2026-09-13 用户诉求「每个模型特性不一样，标题与内容自己写」）：
 *   数据层 specs 本就是 [k,v][] 数组，此前 UI 只允许改值不允许增删；现支持任意增删改，
 *   上限 12 项（防布局失控）；空标题行前台自动过滤，不会出现空格子。
 *
 * @date 2026-09-11
 */
import { AutoComplete, Button, InputNumber, Select, Space, Tag, Tooltip } from 'antd';
import { MinusCircleOutlined, PlusOutlined, QuestionCircleOutlined } from '@ant-design/icons';
import { isSafeEntityId } from '../types';
import type { SceneDimension, SceneInfo, ScenePrice } from '../types';
import { DraftText } from './DraftText';
import { tf } from '@/i18n/dict';

/** 规格行数上限（防前台网格失控） */
const MAX_SPECS = 12;

/**
 * 分类建议（顶栏筛选 + 卡片胶囊用）。
 *
 * ★ S-01/T-34（2026-09-14）：此前分类选项**误用 `SPEC_PRESETS` 的键**渲染
 *   （家具/数码/通用）——把"分类"与"规格预设"两个概念耦合在一份常量上，
 *   还导致「通用」这种无意义的分类标签。现独立成常量，各管各的。
 */
export const CATEGORY_PRESETS = ['家具', '灯具', '艺术品', '装饰摆件', '数码'];

/**
 * 规格键建议（按分类给**占位提示**，运营只填值；键本身可自由改）。
 *
 * ★ S-03/T-37：已删除「扫描年份 / 模型格式 / 高斯点数」（模型元数据，应由模型库带出）。
 * ★ B3/T-06：已删除「尺寸 / 价格」——这两项升级为**结构化字段**（上方专属控件），
 *   规格行再出现它们就是第二份真相（前台网格由结构化字段派生，规格行写了也不显示）。
 */
const SPEC_PRESETS: Record<string, string[]> = {
  家具: ['材质', '坐感', '面料'],
  数码: ['材质', '续航', '接口'],
  默认: ['材质'],
};

/** 取某分类下的规格键建议（无匹配走「默认」） */
function specPresetOf(category: string): string[] {
  return SPEC_PRESETS[category] ?? SPEC_PRESETS.默认;
}

const CURRENCY_OPTIONS = [
  { value: 'CNY', label: '¥ CNY' },
  { value: 'USD', label: '$ USD' },
  { value: 'EUR', label: '€ EUR' },
];

const DIM_UNIT_OPTIONS = [
  { value: 'mm', label: 'mm' },
  { value: 'cm', label: 'cm' },
  { value: 'm', label: 'm' },
];

/** 实体 ID 规则（2026-09-21 从行内段落收进 Tooltip） */
const ENTITY_ID_TIP =
  '选填。数据面板下钻用：填设备编号/测点编码，需与数据源 {entity_id} 占位配合。' +
  '仅允许字母数字与 _ . : -（1–64 位）；非法值不会进发布快照、下钻不生效。';

export function InstanceInfoFields({
  value,
  onChange,
}: {
  value: SceneInfo;
  onChange: (patch: Partial<SceneInfo>) => void;
}) {
  const setSpec = (idx: number, key: string, val: string) => {
    const specs = value.specs.map((s, i) => (i === idx ? ([key, val] as [string, string]) : s));
    onChange({ specs });
  };

  /** ★ 追加规格项（上限 12） */
  const addSpec = () => {
    if (value.specs.length >= MAX_SPECS) return;
    onChange({ specs: [...value.specs, ['', ''] as [string, string]] });
  };

  /** ★ 删除规格项 */
  const removeSpec = (idx: number) => {
    onChange({ specs: value.specs.filter((_, i) => i !== idx) });
  };

  /** ★ 结构化价格补丁（B3/T-06）：三字段全空 → 归 null，不留 `{currency:'CNY'}` 空壳 */
  const patchPrice = (patch: Partial<ScenePrice>) => {
    const next: ScenePrice = { currency: 'CNY', ...value.price, ...patch };
    const has = (typeof next.amount === 'number' && Number.isFinite(next.amount)) || !!(next.note ?? '').trim();
    onChange({ price: has ? next : null });
  };

  /** ★ 结构化尺寸补丁：三个数全空 → 归 null */
  const patchDimension = (patch: Partial<SceneDimension>) => {
    const next: SceneDimension = { unit: 'mm', ...value.dimension, ...patch };
    const has = [next.w, next.h, next.d].some((n) => typeof n === 'number' && Number.isFinite(n));
    onChange({ dimension: has ? next : null });
  };

  const summaryLen = value.summary.length;
  const summaryTip = summaryLen === 0 ? '建议 60–120 字' : summaryLen < 60 ? `偏短（${summaryLen} 字）` : summaryLen > 120 ? `偏长（${summaryLen} 字）` : `合适（${summaryLen} 字）`;

  return (
    <>
      {/* ★ S-01/T-35：单一控件（AutoComplete）——可自由输入，也可从建议里选。
          旧实现同时有「可勾选标签」与「自由输入框」两个控件写同一字段，
          两者还会互不同步高亮（自由输入后标签不亮），纯困惑。 */}
      <div className="sc-field sc-field--stack">
        <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          分类
          <Tooltip title={tf('用于顶栏筛选 + 卡片胶囊；可直接输入自定义分类')}>
            <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
          </Tooltip>
        </label>
        <AutoComplete
          size="small"
          style={{ width: '100%' }}
          value={value.category}
          options={CATEGORY_PRESETS.map((c) => ({ value: c }))}
          onChange={(v) => onChange({ category: v })}
          // 失焦时把空值归一到「未分类」，避免前台胶囊空着
          onBlur={() => {
            if (!value.category.trim()) onChange({ category: '未分类' });
          }}
          placeholder={tf('如：家具 / 灯具 / 艺术品')}
          filterOption={(input, option) =>
            String(option?.value ?? '').toLowerCase().includes(input.toLowerCase())
          }
        />
      </div>

      {/* ★ 实体 ID（S3.5 实体下钻）：商品 ↔ 业务实体（设备编号 / 测点编码）。
          数据面板开启「跟随所选商品取数」时，展厅用它作 entity_id 向数据源下钻；留空 = 不参与。
          ★ 2026-09-21 提示瘦身：标签短化 + 规则段落收进 Tooltip（用户反馈「提示内容太多」）；
            非法值由输入框 error 态提示，不再占一行正文。 */}
      <div className="sc-field sc-field--stack">
        <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          实体 ID
          <Tooltip title={ENTITY_ID_TIP}>
            <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
          </Tooltip>
        </label>
        <DraftText
          size="small"
          value={value.entityId ?? ''}
          status={value.entityId && !isSafeEntityId(value.entityId) ? 'error' : undefined}
          onCommit={(v) => onChange({ entityId: v || undefined })}
          placeholder={tf('选填，如 dev-42 / sensor:01')}
        />
      </div>

      <div className="sc-field sc-field--stack">
        <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          副标题
          <Tooltip title={tf('卡片第二行：简称 · 位置 · 材质')}>
            <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
          </Tooltip>
        </label>
        <DraftText
          size="small"
          value={value.tagline}
          onCommit={(v) => onChange({ tagline: v })}
          placeholder={tf('沙发 · 客厅 · 布艺软包')}
        />
      </div>

      {/* ★ B3/T-06：价格结构化（金额+币种+备注）——旧自由文本无法排序/筛价，
          数字归数字、说不清的落备注。前台格式化统一走 formatPriceDisplay */}
      <div className="sc-field sc-field--stack">
        <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          价格
          <Tooltip title={tf('金额可排序/筛价；区间或「面议」请只填备注')}>
            <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
          </Tooltip>
        </label>
        <Space.Compact style={{ width: '100%' }}>
          <Select
            size="small"
            style={{ width: 84 }}
            value={value.price?.currency ?? 'CNY'}
            options={CURRENCY_OPTIONS}
            onChange={(currency) => patchPrice({ currency })}
          />
          <InputNumber
            size="small"
            style={{ flex: 1 }}
            min={0}
            value={value.price?.amount}
            onChange={(n) => patchPrice({ amount: typeof n === 'number' ? n : undefined })}
            placeholder={tf('金额')}
          />
        </Space.Compact>
        <DraftText
          size="small"
          style={{ marginTop: 4 }}
          value={value.price?.note ?? ''}
          onCommit={(v) => patchPrice({ note: v.trim() || undefined })}
          placeholder={tf('备注（如：含安装 / 面议）')}
        />
      </div>

      {/* ★ B3/T-06：尺寸结构化（长×宽×高 + 单位），前台网格由它派生，规格行不再手填。
          ★ 2026-09-21：标签缩短为「尺寸」（长标签在窄栏折行），构成说明进 Tooltip */}
      <div className="sc-field sc-field--stack">
        <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          尺寸
          <Tooltip title={tf('长 × 宽 × 高 + 单位；填任意一项即生效，前台规格网格由它派生')}>
            <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
          </Tooltip>
        </label>
        <Space.Compact style={{ width: '100%' }}>
          <InputNumber size="small" style={{ width: '30%' }} min={0} value={value.dimension?.w} onChange={(n) => patchDimension({ w: typeof n === 'number' ? n : undefined })} placeholder={tf('长')} />
          <InputNumber size="small" style={{ width: '30%' }} min={0} value={value.dimension?.d} onChange={(n) => patchDimension({ d: typeof n === 'number' ? n : undefined })} placeholder={tf('宽')} />
          <InputNumber size="small" style={{ width: '30%' }} min={0} value={value.dimension?.h} onChange={(n) => patchDimension({ h: typeof n === 'number' ? n : undefined })} placeholder={tf('高')} />
          <Select
            size="small"
            style={{ width: 64 }}
            value={value.dimension?.unit ?? 'mm'}
            options={DIM_UNIT_OPTIONS}
            onChange={(unit) => patchDimension({ unit })}
          />
        </Space.Compact>
      </div>

      <div className="sc-field sc-field--stack">
        <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          规格
          <Tag color="blue" style={{ marginInlineEnd: 0 }}>{value.specs.length}</Tag>
          <Tooltip title={tf('标题与内容完全自定义：每件模型的特性不同，按需增删。前台右栏以 2 列网格展示（最多 12 项）')}>
            <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
          </Tooltip>
        </label>
        {value.specs.map(([k, v], i) => (
          <Space.Compact key={i} style={{ width: '100%', marginBottom: 4 }}>
            <DraftText
              size="small"
              style={{ width: '38%' }}
              value={k}
              onCommit={(draft) => setSpec(i, draft, v)}
              placeholder={specPresetOf(value.category)[i] ?? '标题'}
            />
            <DraftText
              size="small"
              value={v}
              onCommit={(draft) => setSpec(i, k, draft)}
              placeholder={tf('内容')}
            />
            <Tooltip title={tf('删除这一项')}>
              <Button
                size="small"
                type="text"
                danger
                icon={<MinusCircleOutlined />}
                onClick={() => removeSpec(i)}
                aria-label={tf('删除规格项')}
              />
            </Tooltip>
          </Space.Compact>
        ))}
        <Button
          size="small"
          type="dashed"
          block
          icon={<PlusOutlined />}
          disabled={value.specs.length >= MAX_SPECS}
          onClick={addSpec}
          style={{ marginTop: 2 }}
        >
          添加一项{value.specs.length >= MAX_SPECS ? '（已达上限 12）' : ''}
        </Button>
      </div>

      <div className="sc-field sc-field--stack">
        <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          商品介绍
          <Tooltip title={summaryTip}>
            <QuestionCircleOutlined style={{
              color: summaryLen === 0 ? '#faad14' : (summaryLen < 60 || summaryLen > 120) ? '#faad14' : '#8c8c8c',
              fontSize: 12,
            }} />
          </Tooltip>
        </label>
        <DraftText
          multiline
          rows={5}
          value={value.summary}
          onCommit={(v) => onChange({ summary: v })}
          placeholder={tf('整厅视觉重心。3D 高斯扫描完整还原织物经纬纹理与软包塌陷感……')}
        />
      </div>
    </>
  );
}
