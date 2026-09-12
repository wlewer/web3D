/**
 * InstanceInfoFields —— 运营信息编辑（规格 §4 M5）
 *
 * 逐字段对应前台消费点：
 *   分类 → 顶栏筛选 + 卡片胶囊 | 副标题 → 卡片第二行 | 价格 → 卡片/浮层
 *   规格 6 项 → 右栏基本信息 2×3 网格 | 简介 → 右栏「商品介绍」页签
 *
 * @date 2026-09-11
 */
import { Collapse, Input, Space, Tag } from 'antd';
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
    <Collapse
      ghost
      defaultActiveKey={['info']}
      items={[
        {
          key: 'info',
          label: '运营信息（M5）',
          children: (
            <>
              <div className="sc-field sc-field--stack">
                <label>分类（顶栏筛选 + 卡片胶囊）</label>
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
                <label>副标题（卡片第二行：简称 · 位置 · 材质）</label>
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
                <label>规格 6 项（右栏 2×3 网格）</label>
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
                <label>
                  商品介绍 <span style={{ color: '#8c8c8c', fontSize: 12 }}>{summaryTip}</span>
                </label>
                <TextArea
                  rows={4}
                  value={value.summary}
                  onChange={(e) => onChange({ summary: e.target.value })}
                  placeholder="整厅视觉重心。3D 高斯扫描完整还原织物经纬纹理与软包塌陷感……"
                />
              </div>
            </>
          ),
        },
      ]}
    />
  );
}
