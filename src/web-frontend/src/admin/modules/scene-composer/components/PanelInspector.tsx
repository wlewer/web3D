/**
 * PanelInspector —— 数据面板检查器（S2；布局规范化 S3.17）
 * ============================================================================
 * 选中画布上的数据面板 → 右栏切到本组件：内容 / 摆放 / 数据 / 操作。
 *
 * 设计边界（与实例检查器同范式）：
 *   · 编辑即 commit（onChange 直接进撤销栈，无 onBlur 暂存）；
 *   · 面板允许**未绑定数据源**（草稿态）：展厅取帧回退演示帧（永不白屏），此处给提示而非阻塞；
 *   · 位置是锚点原值——挂实例=实例局部坐标 / 场景级=世界坐标（与发布口径同源，勿二次换算）。
 *
 * ★ S3.17 布局规范（对齐项目 UI 约定「标题短 / 长说明一律 Tooltip / 去冗余装饰」）：
 *   · 分组标题带图标，一眼分清「内容 / 摆放 / 数据 / 操作」四段；
 *   · 行内**只留短标签**，全部长说明搬进问号 Tooltip（不再占行）；
 *   · 「组件」与「朝向」用 block 分段控件（窄栏内不被截断）；位置三轴带 X/Y/Z 前缀；
 *   · 取数相关（刷新间隔 + 测试取数）**合并为一行**，减少参数碎片感。
 *
 * @date 2026-09-20
 */
import { useEffect, useState } from 'react';
import {
  AppstoreOutlined,
  DatabaseOutlined,
  DeleteOutlined,
  DragOutlined,
  PictureOutlined,
  PlusOutlined,
  QuestionCircleOutlined,
  SettingOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { Button, Input, InputNumber, Popconfirm, Segmented, Select, Switch, Tag, Tooltip, message } from 'antd';
import { fetchDatasourceOptions, testPanelBinding, type DatasourceOption } from '../api';
import { normalizePanelYaw, type ScenePanel, type ScenePanelBinding, type ScenePanelComponent } from '../types';
import { PANEL_TEMPLATES, TEMPLATE_CATEGORY_LABEL, applyTemplateToPanel, panelTemplateOf } from '../panelTemplates';
import { panelDesignAspect } from '@/showroom/panelSurfaceRenderer';

/** 指标字段上限：与 sanitizePanels 的 6 条上限一致（超出的会在 hydrate 时被截断） */
const MAX_FIELDS = 6;

/** 各组件对字段的消费方式提示（写清「多配了会怎样」，避免运营困惑；进 Tooltip 不占行） */
const FIELD_HINT: Record<ScenePanelComponent, string> = {
  kpi: '第 1 个字段为主读数（大字），其余为副行',
  line: '仅用第 1 个字段画折线（第 2 个起不参与）',
  table: '逐行显示「显示名 / 值」，最多 6 行',
  status: '状态条列表，最多显示 4 条',
  image: '不取数：显示「图片地址」内容（数据源/字段对图片面板不生效）',
};

/** 组件简称（窄栏内 5 段不分截断；与 types.ts 组件白名单一一对应） */
const COMPONENT_LABEL: Record<ScenePanelComponent, string> = {
  kpi: '指标',
  line: '趋势',
  table: '表格',
  status: '状态',
  image: '图片',
};

/** 朝向快捷角度（度，绕 Y）：0=+Z 正面 / 90=右墙 / 180=背面 / 270=左墙 */
const QUICK_YAWS = [0, 90, 180, 270];

/** 分组标题（图标 + 短字）：右栏的「秩序骨架」 */
function Group({ icon, text }: { icon: React.ReactNode; text: string }) {
  return (
    <div className="sc-insp__group" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      {icon}
      <span>{text}</span>
    </div>
  );
}

/**
 * 字段标签（可选 Tooltip）：长说明的唯一去处。
 * ★ 用**标签本体**做触发器（虚线下划线 + help 光标），不再塞问号图标——
 *   右栏标签列固定 52px（`.sc-field > label`），加图标会把「指标字段」等挤成两行（实测布局走形）。
 */
function Label({ text, tip }: { text: string; tip?: React.ReactNode }) {
  if (!tip) return <label>{text}</label>;
  return (
    <Tooltip title={tip}>
      <label style={{ cursor: 'help', borderBottom: '1px dotted #c9ced6' }}>{text}</label>
    </Tooltip>
  );
}

export function PanelInspector({
  panel,
  onPatch,
  onDelete,
}: {
  panel: ScenePanel;
  onPatch: (patch: Partial<Omit<ScenePanel, 'id'>>) => void;
  onDelete: () => void;
}) {
  const [dsOptions, setDsOptions] = useState<DatasourceOption[] | null>(null);
  const [testing, setTesting] = useState(false);
  const [testText, setTestText] = useState<{ ok: boolean; text: string } | null>(null);
  /** 当前套用的模板 id（仅用于展示建议字段；**不落库** —— 面板不引用模板，契约①） */
  const [tplId, setTplId] = useState('');

  // 数据源下拉：进入时取一次；失败降级为空列表（当前 id 仍直显，不阻塞编辑）
  useEffect(() => {
    let alive = true;
    fetchDatasourceOptions()
      .then((list) => alive && setDsOptions(list))
      .catch(() => alive && setDsOptions([]));
    return () => {
      alive = false;
    };
  }, []);

  const binding = panel.binding;
  /** 组件设计宽高比：渲染层按「宽 × 比例」建几何，故高度是派生值（改宽时同步写回 size.h，保持文档自洽） */
  const aspect = panelDesignAspect(panel.component);
  const patchBinding = (patch: Partial<ScenePanelBinding>) => onPatch({ binding: { ...binding, ...patch } });
  const setField = (i: number, patch: Partial<ScenePanelBinding['fields'][number]>) =>
    patchBinding({ fields: binding.fields.map((f, idx) => (idx === i ? { ...f, ...patch } : f)) });

  /** InputNumber 受控包装：只接受有限数字（null/NaN 一律忽略，避免污染文档） */
  const num = (v: number | null, apply: (n: number) => void) => {
    if (typeof v === 'number' && Number.isFinite(v)) apply(v);
  };

  const runTest = async () => {
    if (!binding.datasourceId) {
      message.warning('先绑定数据源再测试');
      return;
    }
    setTesting(true);
    setTestText(null);
    try {
      const r = await testPanelBinding(binding.datasourceId, binding.fields);
      if (r.error) setTestText({ ok: false, text: `取数失败：${r.error}` });
      else if (r.fallback) setTestText({ ok: false, text: '数据源不可用 → 展厅将回退演示帧（永不白屏）' });
      else {
        const kv = Object.entries(r.data ?? {})
          .map(([k, v]) => `${k}=${String(v)}`)
          .join('，');
        setTestText({ ok: true, text: kv || '取数成功（未配置字段，返回空）' });
      }
    } catch (e) {
      setTestText({ ok: false, text: `测试异常：${(e as Error).message}` });
    } finally {
      setTesting(false);
    }
  };

  const tpl = tplId ? panelTemplateOf(tplId) : undefined;

  return (
    <div className="sc-panel">
      {/* 头部：类型 + 锚定方式（一行，坐标口径进 Tooltip） */}
      <div className="sc-insp__head">
        <Tag color="blue" style={{ marginInlineEnd: 0 }}>数据面板</Tag>
        <span className="sc-hint" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {panel.instanceId ? '挂商品' : '场景级'}
          <Tooltip
            title={
              panel.instanceId
                ? '挂在商品上：位置是**实例局部坐标**（随商品一起移动，重贴/换商品不用重放）'
                : '场景级：位置是**世界坐标**（与底模同坐标系，不随商品移动）'
            }
          >
            <QuestionCircleOutlined style={{ color: '#8c8c8c', fontSize: 12 }} />
          </Tooltip>
        </span>
      </div>

      <div className="sc-panel__section">
        {/* ── 内容：模板 / 标题 / 组件 / 尺寸 ── */}
        <Group icon={<AppstoreOutlined style={{ fontSize: 11 }} />} text="内容" />
        <div className="sc-field">
          <Label text="模板" tip={`快速套用版式（共 ${PANEL_TEMPLATES.length} 个，按场景分组）；套用会覆盖标题/组件/尺寸`} />
          <Select
            size="small"
            style={{ width: '100%' }}
            placeholder="快速套用版式"
            allowClear
            showSearch
            optionFilterProp="label"
            value={tplId || undefined}
            options={Object.entries(TEMPLATE_CATEGORY_LABEL).map(([cat, label]) => ({
              label,
              options: PANEL_TEMPLATES.filter((t) => t.category === cat).map((t) => ({
                label: `${t.name}｜${t.note}`,
                value: t.id,
              })),
            }))}
            onChange={(v) => {
              if (!v) {
                setTplId('');
                return;
              }
              const next = panelTemplateOf(v);
              if (!next) return;
              const applied = applyTemplateToPanel(panel, next);
              onPatch({ title: applied.title, component: applied.component, size: applied.size });
              setTplId(v);
              message.success(`已套用模板「${next.name}」`);
            }}
          />
        </div>
        <div className="sc-field">
          <Label text="标题" tip="展厅现场大屏标题，可留空（面板仍显示数值）" />
          <Input
            value={panel.title ?? ''}
            placeholder="可留空"
            onChange={(e) => onPatch({ title: e.target.value || undefined })}
          />
        </div>
        <div className="sc-field">
          <Label text="组件" tip="指标卡=主读数大字；趋势=单线折线；表格=名值行；状态=状态条；图片=静态图（不取数）" />
          <Segmented
            size="small"
            block
            value={panel.component}
            options={(Object.keys(COMPONENT_LABEL) as ScenePanelComponent[]).map((c) => ({
              label: COMPONENT_LABEL[c],
              value: c,
            }))}
            onChange={(v) => onPatch({ component: v as ScenePanel['component'] })}
          />
        </div>
        {/* 尺寸：只改「宽」——高由组件设计比例派生（改宽时把派生高写回，文档与渲染自洽） */}
        <div className="sc-field">
          <Label text="尺寸" tip={`高由组件比例自动派生：高 = 宽 × ${aspect.toFixed(2)}（不可单独改）`} />
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <InputNumber
              size="small"
              value={panel.size.w}
              min={0.05}
              max={5}
              step={0.01}
              prefix="宽"
              onChange={(v) => num(v, (n) => onPatch({ size: { w: n, h: Number((n * aspect).toFixed(3)) } }))}
            />
            <span className="sc-hint">高 {panel.size.h.toFixed(2)} m</span>
          </div>
        </div>
        {tpl && tpl.fields.length > 0 && (
          <div className="sc-field">
            <Label text="建议字段" tip="模板给出的字段建议（仅供参考；到下方「数据」里添加同名字段即可）" />
            <Tooltip
              title={tpl.fields
                .map((f) => `${f.label}${f.unit ? `（${f.unit}）` : ''}${f.hint ? ` — ${f.hint}` : ''}`)
                .join('\n')}
            >
              <Tag style={{ marginInlineEnd: 0, maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {tpl.fields.map((f) => `${f.label}${f.unit ? `(${f.unit})` : ''}`).join(' · ')}
              </Tag>
            </Tooltip>
          </div>
        )}

        {/* ── 摆放：位置 / 朝向 ── */}
        <Group icon={<DragOutlined style={{ fontSize: 11 }} />} text="摆放" />
        <div className="sc-field">
          <Label text="位置" tip="画布上直接拖彩色箭头最直观；这里用于精调（单位：米，世界坐标）。三轴分别是 X/Y/Z" />
          <div className="sc-rot3">
            {(['X', 'Y', 'Z'] as const).map((axis, i) => (
              <div key={axis} style={{ minWidth: 0 }}>
                <div style={{ fontSize: 10, color: '#8c8c8c', lineHeight: '12px', marginBottom: 2 }}>{axis}</div>
                <InputNumber
                  size="small"
                  style={{ width: '100%' }}
                  value={panel.anchor[i]}
                  step={0.05}
                  onChange={(v) =>
                    num(v, (n) => {
                      const a: [number, number, number] = [panel.anchor[0], panel.anchor[1], panel.anchor[2]];
                      a[i] = n;
                      onPatch({ anchor: a });
                    })
                  }
                />
              </div>
            ))}
          </div>
        </div>
        <div className="sc-field">
          <Label
            text="朝向"
            tip="绕竖直轴的角度，0°=正面朝 +Z。若面板突然看不见，多半是背对视角被剔除了——调这里即可"
          />
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
            <Segmented
              size="small"
              value={QUICK_YAWS.includes(panel.rotationY ?? 0) ? (panel.rotationY ?? 0) : ''}
              options={QUICK_YAWS.map((v) => ({ label: `${v}°`, value: v }))}
              onChange={(v) => num(Number(v), (n) => onPatch({ rotationY: normalizePanelYaw(n) }))}
            />
            <InputNumber
              size="small"
              value={panel.rotationY ?? 0}
              step={15}
              suffix="°"
              onChange={(v) => num(v, (n) => onPatch({ rotationY: Number(normalizePanelYaw(n).toFixed(2)) }))}
            />
          </div>
        </div>

        {/* ── 数据：图片面板只给地址；其余给取数配置（不让无意义控件出现） ── */}
        {panel.component === 'image' ? (
          <>
            <Group icon={<PictureOutlined style={{ fontSize: 11 }} />} text="图片" />
            <div className="sc-field sc-field--stack">
              <Label text="图片地址" tip="站内相对路径（/uploads/xx.png）或 https 直链；跨域图片需服务端允许 CORS，否则会被拦成空白" />
              <Input
                value={binding.resource ?? ''}
                placeholder="/uploads/xx.png 或 https://…"
                onChange={(e) => patchBinding({ resource: e.target.value || undefined })}
              />
            </div>
          </>
        ) : (
          <>
            <Group icon={<DatabaseOutlined style={{ fontSize: 11 }} />} text="数据" />
            <div className="sc-field">
              <Label text="数据源" tip="未绑定 = 展厅显示演示帧（永不白屏）；停用的数据源不可选" />
              <Select
                size="small"
                style={{ width: '100%' }}
                placeholder="选择数据源"
                loading={dsOptions === null}
                allowClear
                showSearch
                optionFilterProp="label"
                value={binding.datasourceId || undefined}
                options={(dsOptions ?? []).map((d) => ({
                  label: `${d.name}（${d.type}）`,
                  value: d.id,
                  disabled: !d.isActive,
                }))}
                onChange={(v) => patchBinding({ datasourceId: v ?? '' })}
              />
            </div>

            {/* 指标字段（≤6）：显示名 = 展厅面板文案；路径 = 数据源 JSON 取数路径 */}
            <div className="sc-field sc-field--stack">
              <Label
                text="指标字段"
                tip={`${FIELD_HINT[panel.component]}；路径留空的行会被自动清理；最多 ${MAX_FIELDS} 条`}
              />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {binding.fields.map((f, i) => (
                  <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <Input
                      size="small"
                      style={{ width: 84 }}
                      value={f.label}
                      placeholder="显示名"
                      onChange={(e) => setField(i, { label: e.target.value })}
                    />
                    <Input
                      size="small"
                      style={{ flex: 1, minWidth: 0 }}
                      value={f.path}
                      placeholder="env.temperature"
                      onChange={(e) => setField(i, { path: e.target.value })}
                    />
                    <Input
                      size="small"
                      style={{ width: 52 }}
                      value={f.unit ?? ''}
                      placeholder="单位"
                      onChange={(e) => setField(i, { unit: e.target.value || undefined })}
                    />
                    <Button
                      size="small"
                      type="text"
                      danger
                      icon={<DeleteOutlined />}
                      onClick={() => patchBinding({ fields: binding.fields.filter((_, idx) => idx !== i) })}
                    />
                  </div>
                ))}
                <Button
                  size="small"
                  block
                  icon={<PlusOutlined />}
                  disabled={binding.fields.length >= MAX_FIELDS}
                  onClick={() => patchBinding({ fields: [...binding.fields, { label: '指标', path: '' }] })}
                >
                  添加字段 {binding.fields.length}/{MAX_FIELDS}
                </Button>
              </div>
            </div>

            {/* 取数：刷新间隔 + 实体下钻 + 测试 —— 合并成紧凑两行，参数不再碎片化 */}
            <div className="sc-field">
              <Label text="刷新" tip="展厅面板按此间隔轮询取数（最小 2000ms；离屏或过远会自动暂停）" />
              <InputNumber
                size="small"
                value={binding.refreshMs}
                min={2000}
                step={1000}
                suffix="ms"
                onChange={(v) => num(v, (n) => patchBinding({ refreshMs: Math.round(n) }))}
              />
              <span style={{ flex: 1 }} />
              <Button size="small" icon={<ThunderboltOutlined />} loading={testing} onClick={runTest}>
                测试
              </Button>
            </div>

            <div className="sc-field">
              <Label
                text="实体下钻"
                tip="开启后：展厅点某商品 → 本面板立刻带该商品的「实体 ID」重取一次。需配合：① 商品「运营信息」里填了实体 ID；② 数据源地址含 {entity_id} 占位。缺任一样 → 面板照常显示默认数据，不报错"
              />
              <Switch
                size="small"
                checked={binding.entityScope === 'selected'}
                onChange={(v) => patchBinding({ entityScope: v ? 'selected' : undefined })}
              />
              <span style={{ flex: 1 }} />
              {testText && (
                <Tooltip title={testText.text}>
                  <Tag
                    color={testText.ok ? 'green' : 'orange'}
                    style={{
                      maxWidth: 180,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      marginInlineEnd: 0,
                    }}
                  >
                    {testText.ok ? '取数正常' : '取数异常'}
                  </Tag>
                </Tooltip>
              )}
            </div>
          </>
        )}

        {/* ── 操作：删除（危险动作单独成组，与编辑字段隔离） ── */}
        <Group icon={<SettingOutlined style={{ fontSize: 11 }} />} text="操作" />
        <div className="sc-field">
          <Popconfirm
            title="删除该数据面板？"
            description="可 Ctrl+Z 撤销"
            okText="删除"
            cancelText="取消"
            onConfirm={onDelete}
          >
            <Button size="small" danger icon={<DeleteOutlined />}>
              删除面板
            </Button>
          </Popconfirm>
        </div>
      </div>
    </div>
  );
}
