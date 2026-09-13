/**
 * InstanceInfoFields —— 运营信息编辑（规格 §4 M5）
 *
 * 逐字段对应前台消费点：
 *   分类 → 顶栏筛选 + 卡片胶囊 | 副标题 → 卡片第二行 | 价格 → 卡片/浮层
 *   规格 6 项 → 右栏基本信息 2×3 网格 | 简介 → 右栏「商品介绍」页签
 *
 * @date 2026-09-11
 */
import { Input, Space, Tag, Tooltip } from 'antd';
import { QuestionCircleOutlined } from '@ant-design/icons';
import type { SceneInfo } from '../types';

const { TextArea } = Input;

/** 规格键建议（规格 §4 M5：按类目预置 k/v 键，运营只填值） */
const SPEC_PRESETS: Record<string, string[]> = {
  家具: ['扫描年份', '模型格式', '高斯点数', '尺寸', '坐感', '价格'],
  数码: ['扫描年份', '模型格式', '高斯点数', '尺寸', '续航', '价格'],
  通用: ['扫描年份', '模型格式', '高斯点数', '尺寸', '材质', '价格'],
};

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

  const summaryLen = value.summary.length;
  const summaryTip = summaryLen === 0 ? '建议 60–120 字' : summaryLen < 60 ? `偏短（${summaryLen} 字）` : summaryLen > 120 ? `偏长（${summaryLen} 字）` : `合适（${summaryLen} 字）`;

  return (
    <>
      <div className="sc-field sc-field--stack">
        <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          分类
          <Tooltip title="用于顶栏筛选 + 卡片胶囊">
            <QuestionCircleOutlined style={{ color: '#8c8c8c', fontSize: 12 }} />
          </Tooltip>
        </label>
        <Space wrap size={4} style={{ marginBottom: 6 }}>
          {Object.keys(SPEC_PRESETS).map((k) => (
            <Tag.CheckableTag
              key={k}
              checked={value.category === k}
              onChange={(checked) => onChange({ category: checked ? k : '未分类' })}
            >
              {k}
            </Tag.CheckableTag>
          ))}
        </Space>
        <Input
          size="small"
          value={value.category}
          onChange={(e) => onChange({ category: e.target.value })}
          placeholder="如：家具 / 灯具 / 艺术品"
        />
      </div>

      <div className="sc-field sc-field--stack">
        <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          副标题
          <Tooltip title="卡片第二行：简称 · 位置 · 材质">
            <QuestionCircleOutlined style={{ color: '#8c8c8c', fontSize: 12 }} />
          </Tooltip>
        </label>
        <Input
          size="small"
          value={value.tagline}
          onChange={(e) => onChange({ tagline: e.target.value })}
          placeholder="沙发 · 客厅 · 布艺软包"
        />
      </div>

      <div className="sc-field sc-field--stack">
        <label>价格</label>
        <Input
          size="small"
          value={value.price}
          onChange={(e) => onChange({ price: e.target.value })}
          placeholder="¥4,680"
        />
      </div>

      <div className="sc-field sc-field--stack">
        <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          规格 6 项
          <Tooltip title="前台右栏以 2×3 网格展示">
            <QuestionCircleOutlined style={{ color: '#8c8c8c', fontSize: 12 }} />
          </Tooltip>
        </label>
        {value.specs.map(([k, v], i) => (
          <Space.Compact key={i} style={{ width: '100%', marginBottom: 4 }}>
            <Input
              size="small"
              style={{ width: '38%' }}
              value={k}
              onChange={(e) => setSpec(i, e.target.value, v)}
              placeholder={SPEC_PRESETS[value.category]?.[i] ?? SPEC_PRESETS.通用[i]}
            />
            <Input
              size="small"
              value={v}
              onChange={(e) => setSpec(i, k, e.target.value)}
              placeholder="值"
            />
          </Space.Compact>
        ))}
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
        <TextArea
          rows={5}
          value={value.summary}
          onChange={(e) => onChange({ summary: e.target.value })}
          placeholder="整厅视觉重心。3D 高斯扫描完整还原织物经纬纹理与软包塌陷感……"
        />
      </div>
    </>
  );
}
