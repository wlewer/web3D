/**
 * PanelInspector —— 数据面板检查器（S2）
 * ============================================================================
 * 选中画布上的数据面板 → 右栏切到本组件：位置 / 尺寸 / 组件 / 数据源绑定 / 指标字段 / 测试取数 / 删除。
 *
 * 设计边界（与实例检查器同范式）：
 *   · 编辑即 commit（onChange 直接进撤销栈，无 onBlur 暂存）；
 *   · `api.ts` 两个孤儿接口（fetchDatasourceOptions / testPanelBinding）的**首消费方**；
 *   · 面板允许**未绑定数据源**（草稿态）：展厅取帧回退演示帧（永不白屏），此处给提示而非阻塞；
 *   · 位置是锚点原值——挂实例=实例局部坐标 / 场景级=世界坐标（与发布口径同源，勿二次换算）。
 *
 * @date 2026-09-19
 */
import { useEffect, useState } from 'react';
import { Button, Checkbox, Input, InputNumber, Popconfirm, Segmented, Select, Tag, Tooltip, message } from 'antd';
import { DeleteOutlined, PlusOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { fetchDatasourceOptions, testPanelBinding, type DatasourceOption } from '../api';
import { normalizePanelYaw, type ScenePanel, type ScenePanelBinding, type ScenePanelComponent } from '../types';
import { PANEL_TEMPLATES, TEMPLATE_CATEGORY_LABEL, applyTemplateToPanel, panelTemplateOf } from '../panelTemplates';
import { panelDesignAspect } from '@/showroom/panelSurfaceRenderer';

/** 指标字段上限：与 sanitizePanels 的 6 条上限一致（超出的会在 hydrate 时被截断） */
const MAX_FIELDS = 6;

/** 各组件对字段的消费方式提示（写清「多配了会怎样」，避免运营困惑） */
const FIELD_HINT: Record<ScenePanelComponent, string> = {
  kpi: '第 1 个字段为主读数（大字），其余为副行',
  line: '仅用第 1 个字段画折线（第 2 个起不参与）',
  table: '逐行显示「显示名 / 值」，最多 6 行',
  status: '状态条列表，最多显示 4 条',
  image: '不取数：显示「图片地址」内容（数据源/字段对图片面板不生效）',
};

/** 朝向快捷角度（度，绕 Y）：0=+Z 正面 / 90=右墙 / 180=背面 / 270=左墙 */
const QUICK_YAWS = [0, 90, 180, 270];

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

  return (
    <div className="sc-panel">
      <div className="sc-panel__section">
        <div className="sc-field">
          <label>面板</label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <Tag color="blue">数据面板</Tag>
            <span className="sc-hint">{panel.instanceId ? '挂在商品（局部坐标）' : '场景级（世界坐标）'}</span>
          </div>
        </div>

        {/* 模板（P1）：一键套用版式 —— 只换「组件/尺寸/标题」，锚点、朝向、数据源、已填字段全部保留 */}
        <div className="sc-field">
          <label>模板</label>
          <Select
            size="small"
            style={{ width: '100%' }}
            placeholder={`选模板快速建立效果（${PANEL_TEMPLATES.length} 个）`}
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
              const tpl = panelTemplateOf(v);
              if (!tpl) return;
              const next = applyTemplateToPanel(panel, tpl);
              onPatch({ title: next.title, component: next.component, size: next.size });
              setTplId(v);
              message.success(`已套用模板「${tpl.name}」，字段建议见下方`);
            }}
          />
        </div>

        <div className="sc-field">
          <label>标题</label>
          <Input
            value={panel.title ?? ''}
            placeholder="展厅现场大屏标题（可留空）"
            onChange={(e) => onPatch({ title: e.target.value || undefined })}
          />
        </div>

        <div className="sc-field">
          <label>组件</label>
          <Segmented
            size="small"
            value={panel.component}
            options={[
              { label: '指标卡', value: 'kpi' },
              { label: '趋势图', value: 'line' },
              { label: '表格', value: 'table' },
              { label: '状态列', value: 'status' },
              { label: '图片', value: 'image' },
            ]}
            onChange={(v) => onPatch({ component: v as ScenePanel['component'] })}
          />
        </div>

        {/* 尺寸：只让用户改「宽」——高由组件设计比例派生（渲染层按比例建几何，改 h 不会改渲染）；
            改宽时把派生高写回 size.h，保证文档与渲染自洽（消除「改了高没反应」的死控件） */}
        <div className="sc-field">
          <label>尺寸</label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <InputNumber
              size="small"
              value={panel.size.w}
              min={0.2}
              max={6}
              step={0.05}
              prefix="宽"
              onChange={(v) => num(v, (n) => onPatch({ size: { w: n, h: Number((n * aspect).toFixed(3)) } }))}
            />
            <span className="sc-hint">
              高 {panel.size.h.toFixed(2)} m（自动 = 宽 × {aspect.toFixed(2)}）
            </span>
          </div>
        </div>

        <div className="sc-field">
          <label>位置</label>
          <div className="sc-rot3">
            {[0, 1, 2].map((i) => (
              <InputNumber
                key={i}
                size="small"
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
            ))}
          </div>
        </div>

        {/* 朝向（度，绕 Y）：渲染层 side=FrontSide，朝向不对的面板会被**背面剔除「看不见」** */}
        <div className="sc-field">
          <label>朝向</label>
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

        {/* 图片面板：用「图片地址」替代整组取数配置（不让无意义控件出现，避免死控件/误解） */}
        {panel.component === 'image' && (
          <div className="sc-field sc-field--stack">
            <label>图片</label>
            <Input
              value={binding.resource ?? ''}
              placeholder="站内相对路径（/uploads/xx.png）或 https 直链"
              onChange={(e) => patchBinding({ resource: e.target.value || undefined })}
            />
            <span className="sc-hint">跨域图片需服务端允许 CORS，否则会被浏览器安全策略拦成空白</span>
          </div>
        )}

        {panel.component !== 'image' && (
          <>
        <div className="sc-field">
          <label>数据源</label>
          <Select
            size="small"
            style={{ width: '100%' }}
            placeholder={dsOptions === null ? '加载中…' : '选择数据源（未绑定 = 演示帧）'}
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

        {/* 指标字段（≤6）：显示名 = 展厅面板文案；字段路径 = 数据源取数路径（点分） */}
        <div className="sc-field sc-field--stack">
          <label>指标字段</label>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {binding.fields.map((f, i) => (
              <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <Input
                  size="small"
                  style={{ width: 88 }}
                  value={f.label}
                  placeholder="显示名"
                  onChange={(e) => setField(i, { label: e.target.value })}
                />
                <Input
                  size="small"
                  style={{ flex: 1, minWidth: 0 }}
                  value={f.path}
                  placeholder="字段路径如 env.temperature"
                  onChange={(e) => setField(i, { path: e.target.value })}
                />
                <Input
                  size="small"
                  style={{ width: 56 }}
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
              icon={<PlusOutlined />}
              disabled={binding.fields.length >= MAX_FIELDS}
              onClick={() => patchBinding({ fields: [...binding.fields, { label: '指标', path: '' }] })}
            >
              添加字段（{binding.fields.length}/{MAX_FIELDS}）
            </Button>
            <span className="sc-hint">{FIELD_HINT[panel.component]}</span>
            {tplId && (panelTemplateOf(tplId)?.fields.length ?? 0) > 0 && (
              <span className="sc-hint">
                模板建议字段：
                {(panelTemplateOf(tplId)?.fields ?? [])
                  .map((f) => `${f.label}${f.unit ? `（${f.unit}）` : ''}`)
                  .join(' · ')}
                {' '}—— 点「添加字段」后填显示名/单位，「路径」按你的数据源填（留空会被归一清理）
              </span>
            )}
            <span className="sc-hint">字段路径留空的行，重新打开后会被归一清理</span>
          </div>
        </div>

        <div className="sc-field">
          <label>刷新</label>
          <InputNumber
            size="small"
            value={binding.refreshMs}
            min={2000}
            step={1000}
            suffix="ms"
            onChange={(v) => num(v, (n) => patchBinding({ refreshMs: Math.round(n) }))}
          />
        </div>

        {/* 实体下钻（S3.5）：展厅点商品 → 本面板按该商品的「实体 ID」重新取数（≤2s，不等轮询） */}
        <div className="sc-field sc-field--stack">
          <label>实体下钻</label>
          <Checkbox
            checked={binding.entityScope === 'selected'}
            onChange={(e) => patchBinding({ entityScope: e.target.checked ? 'selected' : undefined })}
          >
            跟随所选商品取数
          </Checkbox>
          <span className="sc-hint">
            开启后：展厅点某商品 → 本面板立刻带该商品的「实体 ID」重取一次。
            需两件事配合：① 商品「运营信息」里填了实体 ID；② 数据源地址/参数含 {'{entity_id}'} 占位
            （如 https://api/devices/{'{entity_id}'}/metrics）。缺任一样 → 面板照常显示默认数据，不报错。
          </span>
        </div>

        <div className="sc-field sc-field--stack">
          <label>取数</label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Button size="small" icon={<ThunderboltOutlined />} loading={testing} onClick={runTest}>
              测试取数
            </Button>
            {testText && (
              <Tooltip title={testText.text}>
                <Tag
                  color={testText.ok ? 'green' : 'orange'}
                  style={{
                    maxWidth: 200,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    marginInlineEnd: 0,
                  }}
                >
                  {testText.text}
                </Tag>
              </Tooltip>
            )}
          </div>
          <span className="sc-hint">登录态实取（/dashboard/frames）；展厅匿名端走 panel-frame 代理</span>
        </div>
          </>
        )}

        <div className="sc-field">
          <label>删除</label>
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
