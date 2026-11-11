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
  AimOutlined,
  AppstoreOutlined,
  DatabaseOutlined,
  DeleteOutlined,
  DragOutlined,
  PictureOutlined,
  PlusOutlined,
  QuestionCircleOutlined,
  SettingOutlined,
  ThunderboltOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import { Button, InputNumber, Modal, Segmented, Select, Switch, Tag, Tooltip, Upload, message } from 'antd';
import { fetchDatasourceOptions, testPanelBinding, uploadNoteImage, uploadNoteVideo, type DatasourceOption } from '../api';
import { compressImageFile } from '../imageCompress';
import { getEngineBase } from '@/utils/apiConfig';
import { normalizePanelYaw, type ScenePanel, type ScenePanelBinding, type ScenePanelComponent } from '../types';
import { PANEL_TEMPLATES, TEMPLATE_CATEGORY_LABEL, applyTemplateToPanel, panelTemplateOf } from '../panelTemplates';
import { panelDesignAspect } from '@/showroom/panelSurfaceRenderer';
import { DraftText } from './DraftText';
import { tf } from '@/i18n/dict';

/** 指标字段上限：与 sanitizePanels 的 6 条上限一致（超出的会在 hydrate 时被截断） */
const MAX_FIELDS = 6;

/** 各组件对字段的消费方式提示（写清「多配了会怎样」，避免运营困惑；进 Tooltip 不占行） */
const FIELD_HINT: Record<ScenePanelComponent, string> = {
  kpi: '第 1 个字段为主读数（大字），其余为副行',
  line: '仅用第 1 个字段画折线（第 2 个起不参与）',
  table: '逐行显示「显示名 / 值」，最多 6 行',
  status: '状态条列表，最多显示 4 条',
  image: '不取数：显示「图片地址」内容（数据源/字段对图片面板不生效）',
  video: '不取数：播放「视频地址」内容，mp4/webm 静音循环、无边框（数据源/字段对视频屏不生效）',
  sign: '不取数：显示「标题 + 正文」（内容区编辑，数据源/字段对展签不生效）',
  web: '不取数：整块嵌入网页（可交互）；尺寸即网页视口',
};

/** 组件简称（Select 下拉展示；与 types.ts 组件白名单一一对应） */
const COMPONENT_LABEL: Record<ScenePanelComponent, string> = {
  kpi: '指标看板',
  line: '趋势',
  table: '表格',
  status: '状态',
  image: '图片海报',
  web: '网页（可交互）',
  video: '视频屏',
  sign: '展签',
};

/** 朝向快捷角度（度，绕 Y）：0=+Z 正面 / 90=右墙 / 180=背面 / 270=左墙 */
const QUICK_YAWS = [0, 90, 180, 270];

/**
 * ★ S3.26 面板「子工具/模板」分类（对齐设计原型 `docs/展厅数据面板-真3D融合-设计原型` 的模板画廊）：
 *   数据看板 = kpi/line/table/status（实时取数，最常用）
 *   图片媒体 = image（静态海报/图，站内上传或外链同源代理）
 *   视频屏   = video（**已交付**：画布逐帧上屏 + 声音三档 + 近场音效；manifest 白名单已同步）
 *   大屏模板 = 多块面板组合编排（模板大屏，下一批）
 * 本表是「面板工具的子工具入口」单一真源：模板画廊分组、检查器选项、后续工具栏都从这里派生。
 */
const PANEL_TOOL_GROUPS: Array<{ id: string; label: string; hint: string }> = [
  { id: 'dashboard', label: tf('数据看板'), hint: '指标卡 / 趋势线 / 数据表格 / 状态条（实时取数）' },
  { id: 'media-img', label: tf('图片海报'), hint: '静态图片（本站路径或外链），无边框全出血' },
  { id: 'media-video', label: tf('视频屏'), hint: 'mp4 / webm，静音循环、无边框全出血' },
  { id: 'bigscreen', label: tf('大屏模板'), hint: '多块面板组合的大屏编排（待接入）' },
];

/** 模板卡片的迷你示意图（纯 CSS/SVG，无新依赖）——让「套用模板」像选图一样直观 */
function TemplatePreview({ component }: { component: ScenePanelComponent }) {
  const box: React.CSSProperties = { height: 54, borderRadius: 6, background: '#0f172a', border: '1px solid #1e293b', padding: 8, display: 'flex', gap: 6, alignItems: 'flex-end', overflow: 'hidden' };
  if (component === 'line') {
    return (
      <div style={box}>
        <svg width="100%" height="100%" viewBox="0 0 120 40" preserveAspectRatio="none">
          <polyline points="0,32 20,24 40,27 60,14 80,18 100,7 120,10" fill="none" stroke="#38d0ff" strokeWidth="2" />
        </svg>
      </div>
    );
  }
  if (component === 'table') {
    return (
      <div style={{ ...box, flexDirection: 'column', gap: 4, alignItems: 'stretch' }}>
        {[0, 1, 2].map((i) => (
          <div key={i} style={{ display: 'flex', gap: 4 }}>
            <span style={{ flex: 1, height: 6, background: '#1e3a5f', borderRadius: 3 }} />
            <span style={{ width: 22, height: 6, background: '#38d0ff', opacity: 0.7, borderRadius: 3 }} />
          </div>
        ))}
      </div>
    );
  }
  if (component === 'status') {
    return (
      <div style={{ ...box, flexDirection: 'column', gap: 5, alignItems: 'stretch', justifyContent: 'center' }}>
        {['#3ddc97', '#ffd08a', '#8b98b8'].map((c) => (
          <span key={c} style={{ height: 7, borderRadius: 4, background: c, opacity: 0.85 }} />
        ))}
      </div>
    );
  }
  if (component === 'image') {
    return (
      <div style={{ ...box, alignItems: 'center', justifyContent: 'center' }}>
        <span style={{ width: 40, height: 30, borderRadius: 4, background: 'linear-gradient(135deg,#1e3a5f,#38d0ff55)', border: '1px solid #38d0ff66' }} />
      </div>
    );
  }
  return (
    <div style={{ ...box, alignItems: 'center', justifyContent: 'space-between' }}>
      <span style={{ fontSize: 22, fontWeight: 700, color: '#8ff0c4', lineHeight: 1 }}>88</span>
      <span style={{ display: 'flex', gap: 3, alignItems: 'flex-end' }}>
        {[14, 22, 9, 18].map((h, i) => (
          <span key={i} style={{ width: 6, height: h, background: '#38d0ff', opacity: 0.65, borderRadius: 2 }} />
        ))}
      </span>
    </div>
  );
}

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
  onLocate,
}: {
  panel: ScenePanel;
  onPatch: (patch: Partial<Omit<ScenePanel, 'id'>>) => void;
  onDelete: () => void;
  /** ★ 镜头对准面板（2026-09-21）：海报体积小/易落远，画布里找不到就点这里一键飞到跟前 */
  onLocate?: () => void;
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
  /** ★ 子工具类型分族（2026-09-21）：看板族才有模板/组件/建议字段；海报/视频/展签按各自参数裁剪 */
  const isDashboard = ['kpi', 'line', 'table', 'status'].includes(panel.component);
  /** 组件设计宽高比：渲染层按「宽 × 比例」建几何，故高度是派生值（改宽时同步写回 size.h，保持文档自洽） */
  const aspect = panelDesignAspect(panel.component);
  const patchBinding = (patch: Partial<ScenePanelBinding>) => onPatch({ binding: { ...binding, ...patch } });
  /**
   * ★ 真外链判定（2026-09-21）：http(s) 且 origin 既非本页、也非引擎后端（getEngineBase）才算外链。
   * 上一版只比 window.location.origin → dev 下上传产物（localhost:8000/...）被误报为外链。
   */
  const isExternalMedia = (() => {
    const res = binding.resource ?? '';
    if (!/^https?:\/\//i.test(res)) return false;
    try {
      const u = new URL(res);
      const here = new URL(window.location.href);
      if (u.origin === here.origin) return false;
      const base = getEngineBase();
      if (base) {
        const b = new URL(base, here.href);
        if (u.origin === b.origin) return false;
      }
      return true;
    } catch { return false; }
  })();
  const setField = (i: number, patch: Partial<ScenePanelBinding['fields'][number]>) =>
    patchBinding({ fields: binding.fields.map((f, idx) => (idx === i ? { ...f, ...patch } : f)) });

  /** InputNumber 受控包装：只接受有限数字（null/NaN 一律忽略，避免污染文档） */
  const num = (v: number | null, apply: (n: number) => void) => {
    if (typeof v === 'number' && Number.isFinite(v)) apply(v);
  };

  const runTest = async () => {
    if (!binding.datasourceId) {
      message.warning(tf('先绑定数据源再测试'));
      return;
    }
    setTesting(true);
    setTestText(null);
    try {
      const r = await testPanelBinding(binding.datasourceId, binding.fields);
      if (r.error) setTestText({ ok: false, text: `取数失败：${r.error}` });
      else if (r.fallback) setTestText({ ok: false, text: tf('数据源不可用 → 展厅将回退演示帧（永不白屏）') });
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
  /** ★ S3.26 模板库画廊开关（对齐原型「各式效果可调用模板」） */
  const [galleryOpen, setGalleryOpen] = useState(false);
  /** 套用模板（Select 与画廊共用同一口子，单一真源） */
  const applyTemplate = (id: string) => {
    const next = panelTemplateOf(id);
    if (!next) return;
    const applied = applyTemplateToPanel(panel, next);
    onPatch({ title: applied.title, component: applied.component, size: applied.size });
    setTplId(id);
    message.success(`已套用模板「${next.name}」`);
  };

  return (
    <div className="sc-panel">
      {/* 头部：类型 + 锚定方式（一行，坐标口径进 Tooltip） */}
      <div className="sc-insp__head">
        <Tag color="blue" style={{ marginInlineEnd: 0 }}>{tf('数据面板')}</Tag>
        <span className="sc-hint" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {panel.instanceId ? '挂商品' : '场景级'}
          <Tooltip
            title={
              panel.instanceId
                ? '挂在商品上：位置是**实例局部坐标**（随商品一起移动，重贴/换商品不用重放）'
                : '场景级：位置是**世界坐标**（与底模同坐标系，不随商品移动）'
            }
          >
            <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
          </Tooltip>
        </span>
      </div>

      <div className="sc-panel__section">
        {/* ── 内容：按子工具类型裁剪（2026-09-21 用户定稿「面板内容只体现子工具本身」）——
            看板族 = 模板/标题/组件/尺寸；海报/视频 = 标题/尺寸（媒体区给地址）；
            展签 = 标题/正文/尺寸。看板专属控件（模板/组件/建议字段）不对媒体/展签出现 */}
        <Group icon={<AppstoreOutlined style={{ fontSize: 11 }} />} text="内容" />
        {isDashboard && (
        <div className="sc-field">
          <Label text="模板" tip={`快速套用版式（共 ${PANEL_TEMPLATES.length} 个，按场景分组）；套用会覆盖标题/组件/尺寸。也可点「模板库」按效果图挑选`} />
          <Select
            size="small"
            style={{ flex: 1, minWidth: 0 }}
            placeholder={tf('快速套用版式')}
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
            onChange={(v) => (v ? applyTemplate(v) : setTplId(''))}
          />
          <Button size="small" icon={<AppstoreOutlined />} onClick={() => setGalleryOpen(true)}>
            模板库
          </Button>
        </div>
        )}

        {/* ★ S3.26 模板库画廊（对齐设计原型）：按「子工具分类」分组的卡片，点卡片即套用（仅看板族） */}
        {isDashboard && (
        <Modal
          title={tf('模板库 · 点卡片套用')}
          open={galleryOpen}
          onCancel={() => setGalleryOpen(false)}
          footer={null}
          width={760}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {PANEL_TOOL_GROUPS.map((g) => (
              <div key={g.id}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>{g.label}</span>
                  <span style={{ fontSize: 11, color: 'var(--sc-text-sub)' }}>{g.hint}</span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: 10 }}>
                  {g.id === 'dashboard'
                    ? PANEL_TEMPLATES.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => {
                            applyTemplate(t.id);
                            setGalleryOpen(false);
                          }}
                          style={{
                            textAlign: 'left', cursor: 'pointer', padding: 8, borderRadius: 8,
                            border: tplId === t.id ? '1px solid #3b82f6' : '1px solid #2b3244',
                            background: tplId === t.id ? 'rgba(59,130,246,.10)' : '#141a26',
                          }}
                        >
                          <TemplatePreview component={t.component} />
                          <div style={{ fontSize: 12, marginTop: 6, fontWeight: 600 }}>{t.name}</div>
                          <div style={{ fontSize: 11, color: 'var(--sc-text-sub)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {TEMPLATE_CATEGORY_LABEL[t.category]}｜{t.note}
                          </div>
                        </button>
                      ))
                    : (
                      <div style={{ gridColumn: '1 / -1', fontSize: 12, color: 'var(--sc-text-sub)', padding: '10px 2px' }}>
                        {g.id === 'media-img'
                          ? '图片海报：把「组件」切到「图片」并在「图片」区填地址即可（模板套用后自动切换）'
                          : g.id === 'media-video'
                            ? '视频屏：把「组件」切到「视频」并填视频地址（mp4/webm，静音循环、无边框）'
                            : '大屏模板：多块面板组合编排（模板大屏），下一批交付'}
                      </div>
                    )}
                </div>
              </div>
            ))}
          </div>
        </Modal>
        )}
        <div className="sc-field">
          <Label
            text="标题"
            tip={
              panel.component === 'sign'
                ? '展签卡上展示的标题'
                : panel.component === 'image' || panel.component === 'video'
                  ? '编辑器列表 / 场景体检用名（海报与视频无边框，前台不显示标题）'
                  : '展厅现场大屏标题，可留空（面板仍显示数值）'
            }
          />
          <DraftText
            value={panel.title ?? ''}
            placeholder={tf('可留空')}
            onCommit={(v) => onPatch({ title: v || undefined })}
          />
        </div>
        {/* ★ 组件切换仅看板族可见（2026-09-21 用户定稿）：海报/视频/展签的类型由子工具决定，
            在此暴露全部 7 种组件 = 诱导误切 + 冗余。要换类型 → 选项栏换子工具重新落点 */}
        {isDashboard && (
        <div className="sc-field">
          <Label text="组件" tip="指标卡=主读数大字；趋势=单线折线；表格=名值行；状态=状态条" />
          <Select
            size="small"
            style={{ flex: 1, minWidth: 0 }}
            value={panel.component}
            options={(Object.keys(COMPONENT_LABEL) as ScenePanelComponent[])
              .filter((c) => c !== 'image' && c !== 'video' && c !== 'sign')
              .map((c) => ({ label: COMPONENT_LABEL[c], value: c }))}
            onChange={(v) => onPatch({ component: v as ScenePanel['component'] })}
          />
        </div>
        )}

        {/* ★ 渲染方式（2026-11-07 M3）：逐面板覆盖全局开关。
            为什么必须有：同一场景里"海报要贴墙、看板要浮起来"是常态；
            只有全局开关时作者只能二选一，等于逼他放弃其中一半效果。 */}
        <div className="sc-field">
          <Label
            text="渲染方式"
            tip="贴片：可被几何遮挡、能进截图，但字随距离变小且不可交互；浮层：恒定像素、字永远清晰、页签/翻页可点，但不进截图；自动：交互型浮动、媒体留贴片"
          />
          <Segmented
            size="small"
            block
            value={panel.renderMode ?? 'auto'}
            options={[
              { value: 'auto', label: tf('自动') },
              { value: 'surface', label: tf('贴片') },
              { value: 'overlay', label: tf('浮层') },
            ]}
            onChange={(v) => onPatch({ renderMode: v as 'surface' | 'overlay' | 'auto' })}
          />
        </div>
        {/* ★ 展签正文（component='sign'）：内容即 title + text，无数据源/字段 */}
        {panel.component === 'sign' && (
          <div className="sc-field sc-field--stack">
            <Label text="正文" tip="展签卡上展示的讲解文字（支持换行；空则显示引导占位）" />
            <DraftText
              multiline
              rows={3}
              maxLength={300}
              value={panel.text ?? ''}
              onCommit={(v) => onPatch({ text: v || undefined })}
              placeholder={tf('这块展签要讲什么……')}
            />
          </div>
        )}
        {/* ★ 展签自动讲解（2026-11-09）：模板「默认开启解读播放」落位后为开，可按面板单独关。
            展厅里点这块展签即朗读「标题 + 正文」——点击本身就是手势，符合浏览器自动播放策略 */}
        {panel.component === 'sign' && (
          <div className="sc-field">
            <Label text="自动讲解" tip="展厅点击展签即朗读标题与正文；发布时自动合成语音文件（无文件时用浏览器 TTS）" />
            <Switch
              size="small"
              checked={panel.autoRead === true}
              onChange={(v) => onPatch({ autoRead: v || undefined })}
            />
          </div>
        )}
        {/* 尺寸：只改「宽」——高由组件设计比例派生（改宽时把派生高写回，文档与渲染自洽）；
            ★ 海报例外（2026-09-22）：加载原图后按原图比例自适应，此处为加载前占位比例 */}
        <div className="sc-field">
          <Label
            text="尺寸"
            tip={
              panel.component === 'image'
                ? `宽为设定值；高按原图比例自适应（加载原图后自动更新，当前占位比例 ${aspect.toFixed(2)}）`
                : `高由组件比例自动派生：高 = 宽 × ${aspect.toFixed(2)}（不可单独改）`
            }
          />
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <InputNumber
              size="small"
              value={panel.size.w}
              min={0.05}
              max={1000}
              step={0.01}
              prefix="宽"
              onChange={(v) => num(v, (n) => onPatch({ size: { w: n, h: Number((n * aspect).toFixed(3)) } }))}
            />
            <span className="sc-hint">高 {panel.size.h.toFixed(2)} m</span>
          </div>
        </div>
        {isDashboard && tpl && tpl.fields.length > 0 && (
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
          <Label
            text="位置"
            tip={panel.instanceId
              ? '画布上直接拖彩色箭头最直观；这里用于精调（单位：米，实例局部坐标——随挂载商品移动）。三轴配色与 Gizmo 一致：X红 / Y绿 / Z蓝。移动时镜头保持不动。'
              : '画布上直接拖彩色箭头最直观；这里用于精调（单位：米，世界坐标）。三轴配色与 Gizmo 一致：X红 / Y绿 / Z蓝。移动时镜头保持不动。'}
          />
          <div className="sc-rot3">
            {(['X', 'Y', 'Z'] as const).map((axis, i) => (
              <div key={axis} style={{ minWidth: 0 }}>
                {/* ★ 轴标彩色（2026-09-22 用户参考图定稿）：与 Gizmo 三轴同色，一眼对应 */}
                <div
                  style={{
                    fontSize: 10, fontWeight: 600, textAlign: 'center', lineHeight: '13px', marginBottom: 2,
                    color: axis === 'X' ? '#ff5b5b' : axis === 'Y' ? '#5ec269' : '#4d9dff',
                  }}
                >
                  {axis}
                </div>
                <InputNumber
                  size="small"
                  style={{ width: '100%' }}
                  aria-label={`位置 ${axis}`}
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
          <InputNumber
            size="small"
            style={{ width: 96 }}
            value={panel.rotationY ?? 0}
            step={15}
            suffix="°"
            onChange={(v) => num(v, (n) => onPatch({ rotationY: Number(normalizePanelYaw(n).toFixed(2)) }))}
          />
        </div>
        <div className="sc-field">
          <Label text="快捷角度" tip="常用朝向一键切换（0°=朝 +Z，90°=朝 +X，180°=朝 -Z，270°=朝 -X）" />
          <Segmented
            size="small"
              value={QUICK_YAWS.includes(panel.rotationY ?? 0) ? (panel.rotationY ?? 0) : ''}
              options={QUICK_YAWS.map((v) => ({ label: `${v}°`, value: v }))}
              onChange={(v) => num(Number(v), (n) => onPatch({ rotationY: normalizePanelYaw(n) }))}
            />
        </div>

        {/* ── 数据：图片/视频面板只给地址、展签无数据；其余给取数配置（不让无意义控件出现） ── */}
        {panel.component === 'image' || panel.component === 'video' ? (
          <>
            <Group icon={<PictureOutlined style={{ fontSize: 11 }} />} text={panel.component === 'video' ? '视频' : '图片'} />
            <div className="sc-field sc-field--stack">
              <Label
                text={panel.component === 'video' ? '视频地址' : '图片地址'}
                tip={
                  panel.component === 'video'
                    ? '推荐用「上传」传站内片源（MP4/WebM ≤200MB）；展厅静音循环播放、无边框全出血'
                    : '推荐用「上传」走站内同域；外链图床多数禁止跨域（如百度图片）会显示加载失败'
                }
              />
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <DraftText
                  style={{ flex: 1, minWidth: 0 }}
                  value={binding.resource ?? ''}
                  placeholder={panel.component === 'video' ? 'https://…/demo.mp4' : '/app/scene-notes/xx.jpg 或 https://…'}
                  onCommit={(v) => patchBinding({ resource: v || undefined })}
                />
                {/* ★ 站内上传（2026-09-21 图片 / 09-22 视频）：与标注配图同管线（→ /app/scene-notes 同域落盘）。
                    外链直链多数不回 CORS 头或带防盗链 → 贴片必然加载失败，上传是唯一可靠路径。
                    图片走压缩；视频原样上传（≤200MB，后端分块落盘，前端豁免全局超时） */}
                {(panel.component === 'image' || panel.component === 'video') && (
                  <Upload
                    accept={panel.component === 'video' ? 'video/mp4,video/webm' : 'image/*'}
                    showUploadList={false}
                    beforeUpload={async (file) => {
                      try {
                        if (panel.component === 'video') {
                          if (file.size > 200 * 1024 * 1024) {
                            message.error(tf('视频不能超过 200MB，请先压缩'));
                            return false;
                          }
                          const url = await uploadNoteVideo(file);
                          patchBinding({ resource: url });
                          message.success(tf('视频已上传，发布后自动静音循环播放'));
                        } else {
                          const up = await compressImageFile(file);
                          const url = await uploadNoteImage(up);
                          patchBinding({ resource: url });
                          message.success(tf('图片已上传'));
                        }
                      } catch (err) {
                        message.error(`上传失败：${err instanceof Error ? err.message : tf('未知错误')}`);
                      }
                      return false;   // 手动接管：不走 antd 默认上传
                    }}
                  >
                    <Button size="small" icon={<UploadOutlined />} type="primary" ghost>
                      上传
                    </Button>
                  </Upload>
                )}
              </div>
              {/* 外链风险前置警示（★ 只对真外链：站内相对路径/本域/引擎后端 origin 都不算外链，
                  2026-09-21 修正——上传产物此前被误报；09-22 扩展到视频直链） */}
              {isExternalMedia && (
                <div className="sc-panel__warn">
                  外链将经本站同源代理播放（已规避跨域限制）；若上游有防盗链/鉴权仍可能加载失败，此时请点「上传」换站内地址。
                </div>
              )}
              {/* ★ 视频声音模式（2026-09-22 用户定稿）：默认静音合规自动播放；近场自动=观众走近小声出声 */}
              {panel.component === 'video' && (
                <div className="sc-field">
                  <Label
                    text="声音"
                    tip="静音=永不发声；近场自动=默认静音，观众走近视频（≤6 米）小声出声、走远自动关闭；始终出声=发布后一直有声（浏览器要求观众先点过页面任意位置）"
                  />
                  <Segmented
                    size="small"
                    style={{ width: '100%' }}
                    value={panel.audioMode ?? 'near'}
                    options={[
                      { label: tf('静音'), value: 'muted' },
                      { label: tf('近场自动'), value: 'near' },
                      { label: tf('始终出声'), value: 'always' },
                    ]}
                    onChange={(v) => onPatch({ audioMode: v as ScenePanel['audioMode'] })}
                  />
                </div>
              )}
            </div>
          </>
        ) : panel.component === 'sign' ? (
          /* ★ 展签：内容即标题+正文（上方「内容」区），无数据概念 —— 隐藏整段取数配置 */
          null
        ) : (
          <>
            <Group icon={<DatabaseOutlined style={{ fontSize: 11 }} />} text="数据" />
            <div className="sc-field">
              <Label text="数据源" tip="未绑定 = 展厅显示演示帧（永不白屏）；停用的数据源不可选" />
              <Select
                size="small"
                style={{ width: '100%' }}
                placeholder={tf('选择数据源')}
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
                    <DraftText
                      size="small"
                      style={{ width: 84 }}
                      value={f.label}
                      placeholder={tf('显示名')}
                      onCommit={(draft) => setField(i, { label: draft })}
                    />
                    <DraftText
                      size="small"
                      style={{ flex: 1, minWidth: 0 }}
                      value={f.path}
                      placeholder="env.temperature"
                      onCommit={(draft) => setField(i, { path: draft })}
                    />
                    <DraftText
                      size="small"
                      style={{ width: 52 }}
                      value={f.unit ?? ''}
                      placeholder={tf('单位')}
                      onCommit={(draft) => setField(i, { unit: draft || undefined })}
                    />
                    <Button
                      size="small"
                      type="text"
                      danger
                      icon={<DeleteOutlined />}
                      aria-label={`删除字段 ${i + 1}`}
                      onClick={() => patchBinding({ fields: binding.fields.filter((_, idx) => idx !== i) })}
                    />
                  </div>
                ))}
                <Button
                  size="small"
                  block
                  icon={<PlusOutlined />}
                  disabled={binding.fields.length >= MAX_FIELDS}
                  onClick={() => patchBinding({ fields: [...binding.fields, { label: tf('指标'), path: '' }] })}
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
                aria-label={tf('刷新间隔')}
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
                aria-label={tf('实体下钻')}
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
          {onLocate && (
            <Button size="small" icon={<AimOutlined />} onClick={onLocate} style={{ marginRight: 8 }}>
              对准面板
            </Button>
          )}
          <Tooltip title={tf('删除该数据面板（可通过「撤销」恢复）')}>
            <Button size="small" danger icon={<DeleteOutlined />} onClick={onDelete}>
              删除面板
            </Button>
          </Tooltip>
        </div>
      </div>
    </div>
  );
}
