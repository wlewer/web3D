/**
 * card（文物/景区讲解卡片）标注类型插件 —— 自包含，注册即长出工具按钮、属性分组、渲染器。
 *
 * 对齐《标注编辑器插件化设计方案》：一个 registerAnnotationType = 一个插件，
 * store / 工具栏 / 属性面板 / 快捷键 零改动。
 *
 * 内容布局来自 panelKit/panel-kit.js 的模板注册表：同一份模板既驱动这里的编辑器 DOM 面板，
 * 也驱动运行时的世界坐标面板（Canvas 贴图），因此后台换模板/换区块，两边同时生效。
 */
import type { ModelAnnotation } from '../types/ModelAnnotationTypes';
import type { AnnotationRenderer } from '../registry';
import { registerAnnotationType, BASE_PROPERTY_GROUPS, type PropertyGroup } from '../annotationTypeSchema';
import { buildSpec, TEMPLATES, SKINS, registerTemplate, resolveCardContent, templateSize } from './panel-kit.js';
import { renderCardBlocks, cardShellStyle } from './cardRenderer';
import { buildApiUrl } from '@/utils/apiConfig';
import { registerFieldRenderer, type FieldRendererComponent } from '../FieldRenderer';

const SKIN_OPTIONS = Object.keys(SKINS).map((v) => ({ value: v, labelZh: SKINS[v].label, labelEn: v }));

/** 模板磁贴渲染器：下拉 + 按 templateSize 真实长宽比排布的磁贴（点选即切） */
const TplTilesRenderer: FieldRendererComponent = ({ field, value, isZh, onChange }) => (
  <div className="field">
    <label>{isZh ? field.labelZh : field.labelEn}</label>
    <select value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
      {(field.options ?? []).map((o) => (
        <option key={String(o.value)} value={String(o.value)}>{isZh ? o.labelZh : o.labelEn}</option>
      ))}
    </select>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
      {(field.options ?? []).map((o) => {
        const sz = templateSize(String(o.value));
        const w = sz ? Math.max(28, Math.min(84, sz[0] * 18)) : 56;
        const h = sz ? Math.max(24, Math.min(64, sz[1] * 18)) : 40;
        const active = String(value ?? '') === String(o.value);
        return (
          <button
            key={String(o.value)}
            type="button"
            title={isZh ? o.labelZh : o.labelEn}
            onClick={() => onChange(o.value)}
            style={{
              width: w, height: h, padding: 0, cursor: 'pointer', fontSize: 10,
              border: active ? '2px solid #3b82f6' : '1px solid rgba(255,255,255,0.18)',
              borderRadius: 4, background: active ? 'rgba(59,130,246,0.18)' : 'rgba(255,255,255,0.04)',
              color: 'inherit', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            }}
          >
            {String(o.value).replace(/^tpl-?/, '').slice(0, 6)}
          </button>
        );
      })}
    </div>
  </div>
);

registerFieldRenderer('tplTiles', TplTilesRenderer);


/**
 * 后台「面板管理」维护的模板在这里并入：先按内置注册保证离线可用，
 * 拉到服务端模板后再整体覆盖注册（注册表是 Map.set，天然幂等）。
 * 失败静默——后台不可达时编辑器仍能用内置模板，不能因为一次网络错误让卡片功能消失。
 */
async function mergeServerTemplates(): Promise<void> {
  try {
    // 必须走项目约定的 buildApiUrl：VITE_API_BASE_URL 只到主机名（http://localhost:8000），
    // 自己拼 base + '/panel-templates' 会丢掉 /api/v1 前缀 → 404（本次实测踩过）。
    const res = await fetch(buildApiUrl('/api/v1/panel-templates'));
    if (!res.ok) return;
    const json = await res.json();
    const list: any[] = json?.data || [];
    for (const t of list) {
      if (!t?.id || !Array.isArray(t.blocks) || !t.blocks.length) continue;
      // size 必须"服务端没给就保留内置值"：整条覆盖会把前端模板自带的形状抹掉，
      // 于是 11 套版式又退回同一块板子（实测长宽比全部 1.56）。
      registerTemplate(t.id, {
        label: t.name, skin: t.skin, blocks: t.blocks, kind: t.kind,
        size: t.data?.size || TEMPLATES[t.id]?.size, fromServer: true,
      });
    }
    registerAnnotationType(buildCardSchema());
  } catch {
    /* 离线/未登录：保留内置模板 */
  }
}

/** 编辑器用扁平字段写入（FieldRenderer 只认一级 key），这里归一成内核的卡片形状 */
function toCardData(ann: ModelAnnotation & Record<string, any>) {
  const media = ann.media;
  return {
    title: ann.title,
    subtitle: ann.subtitle,
    panel: ann.panel || { template: ann.cardTemplate, skin: ann.cardSkin, blocks: ann.cardBlocks },
    trigger: ann.trigger || { nearM: ann.cardNearM, farM: ann.cardFarM ?? ann.maxDist },
    narration: ann.narration || { text: ann.cardNarration, audio: ann.cardAudio || null },
    chapters: ann.chapters || [],
    links: ann.links || [],
    poster: ann.cardPoster || (media?.type === 'image' ? media.dataUrl : ann.image) || null,
    video: ann.cardVideo || (media?.type === 'video' ? media.dataUrl : null) || null,
    // 新版式内容：解析规则在内核（panel-kit.js 的 resolveCardContent），
    // 世界坐标侧走同一个函数 —— 两边规则分开写必然分裂，本轮已经实测分裂过一次。
    ...resolveCardContent(ann),
  };
}

/** 属性分组每次取当前注册表：后台新增的模板要能立刻出现在下拉里 */
const buildPropertyGroups = (): PropertyGroup[] => [
  ...BASE_PROPERTY_GROUPS,
  {
    id: 'card', icon: '🎴', titleZh: '卡片与模板', titleEn: 'Card & Template', defaultOpen: true,
    fields: [
      {
        key: 'cardTemplate', type: 'tplTiles', labelZh: '面板模板', labelEn: 'Template',
        // 11 套模板只写中文名，运营无从判断点下去会变成什么：label 里带上
        // 区块配重与展板形状，"选版式"这件事在选择框里就能完成，不用来回试。
        // type 用 tplTiles：在下拉下面再排一排按 templateSize 真实长宽比画的磁贴（点即切）。
        options: Object.keys(TEMPLATES).map((v) => {
          const sz = templateSize(v);
          const sig = (TEMPLATES[v].blocks || []).filter((b: string) => b !== 'distance' && b !== 'divider').join('·');
          return {
            value: v,
            labelZh: `${TEMPLATES[v].label}（${(TEMPLATES[v].blocks || []).length} 块${sz ? ` ${sz[0]}×${sz[1]}m` : ''}｜${sig}）`,
            labelEn: v,
          };
        }),
      },
      { key: 'cardSkin', type: 'select', labelZh: '皮肤', labelEn: 'Skin', options: SKIN_OPTIONS },
      { key: 'cardPoster', type: 'text', labelZh: '海报 URL', labelEn: 'Poster URL' },
      { key: 'cardVideo', type: 'text', labelZh: '视频 URL', labelEn: 'Video URL' },
      // 新版式的内容入口：扁平文本即可，解析规则写在 labelZh 里，省掉再翻一层帮助
      { key: 'cardMetaText', type: 'text', labelZh: '参数表（每行 名称：值）', labelEn: 'Spec rows (name: value)' },
      { key: 'cardTagsText', type: 'text', labelZh: '标签（逗号分隔）', labelEn: 'Tags (comma separated)' },
      { key: 'cardTimelineText', type: 'text', labelZh: '时间轴（每行 年份 说明）', labelEn: 'Timeline rows' },
      { key: 'cardGalleryText', type: 'text', labelZh: '图集 URL（逗号分隔，取前 3）', labelEn: 'Gallery URLs (first 3)' },
      { key: 'cardCompareText', type: 'text', labelZh: '双栏对比（两行，标题｜正文）', labelEn: 'Compare (2 rows: title｜text)' },
      { key: 'cardKpiText', type: 'text', labelZh: '指标卡（每行 名称：数值｜同比）', labelEn: 'KPI rows (name: value｜delta)' },
      { key: 'cardStepsText', type: 'text', labelZh: '步骤（每行 标题｜说明）', labelEn: 'Steps (title｜text)' },
    ],
  },
  {
    id: 'panel3d', icon: '🧭', titleZh: '世界展签（三维呈现）', titleEn: 'World Panel', defaultOpen: false,
    // 这一组是"世界坐标那半边"的个性化入口。以前只能手改 JSON，运营在界面上碰不到
    // 贴墙/朝向/尺寸/回退，等于三维呈现的取舍被藏起来了 —— 主任务要求两边都能随时选。
    fields: [
      {
        key: 'cardPanelMount', type: 'select', labelZh: '安装方式', labelEn: 'Mount',
        options: [
          { value: 'wall', labelZh: '贴墙（朝法线方向）', labelEn: 'Wall' },
          { value: 'billboard', labelZh: '始终朝向相机', labelEn: 'Billboard' },
          { value: 'plinth', labelZh: '基座斜板', labelEn: 'Plinth' },
        ],
      },
      { key: 'cardPanelNormal', type: 'text', labelZh: '贴墙法线（x,y,z）', labelEn: 'Wall normal (x,y,z)' },
      { key: 'cardPanelOffsetM', type: 'number', labelZh: '离墙偏移（米）', labelEn: 'Offset (m)', min: 0, max: 5, step: 0.01, unit: 'm' },
      { key: 'cardPanelW', type: 'number', labelZh: '展板宽（米）', labelEn: 'Panel width (m)', min: 0.1, max: 10, step: 0.05, unit: 'm' },
      { key: 'cardPanelH', type: 'number', labelZh: '展板高（米）', labelEn: 'Panel height (m)', min: 0.1, max: 10, step: 0.05, unit: 'm' },
      {
        key: 'cardPanelFallback', type: 'select', labelZh: '读不了时退回 2D 卡片', labelEn: 'Fallback to 2D',
        options: [
          { value: 'false', labelZh: '不退回（默认：坚持世界坐标）', labelEn: 'Stay in 3D (default)' },
          { value: 'true', labelZh: '退回 2D 固定字号卡片', labelEn: 'Fall back to 2D' },
        ],
      },
    ],
  },
  {
    id: 'proximity', icon: '📡', titleZh: '接近触发与语音', titleEn: 'Proximity & Voice', defaultOpen: false,
    fields: [
      { key: 'cardNearM', type: 'number', labelZh: '近触发（米）弹面板+播报', labelEn: 'Near (m)', min: 0.2, max: 100, step: 0.1, unit: 'm' },
      { key: 'cardFarM', type: 'number', labelZh: '远触发（米）针脚点亮', labelEn: 'Far (m)', min: 0.5, max: 300, step: 0.5, unit: 'm' },
      { key: 'cardNarration', type: 'text', labelZh: '讲解稿（自动播报文本）', labelEn: 'Narration' },
      { key: 'cardAudio', type: 'text', labelZh: '预生成音频 URL', labelEn: 'Narration audio URL' },
    ],
  },
];

/**
 * 触发半径的唯一显示口径。
 * ★ 以前这里写的是 `触发 ${nearM ?? 3}–${farM ?? 10} m`：显示层自己编了一对默认值，
 *   而运行层（worldPanelManager）对没配 cardNearM 的卡片是直接跳过的。
 *   于是 import/预设来的卡片明明永远不会出现，标签却告诉运营"触发 3–10 m"——
 *   两份口径互相抹掉，用户照着标签配却什么都不会发生，而且没有任何报错。
 *   现在标签只说实话：没配就说没配，缺上界就不编上界。
 */
export function triggerLabel(t: { nearM?: number | null; farM?: number | null } | null | undefined, isZh = true): string {
  // Number(null) 是 0（会被当成"配过了"），所以先按"没填"判断，再转数。
  const num = (v: unknown) => (v === null || v === undefined || v === '' ? NaN : Number(v));
  const near = num(t?.nearM);
  const far = num(t?.farM);
  const hasNear = Number.isFinite(near);
  const hasFar = Number.isFinite(far);
  if (!hasNear) return isZh ? '未配置触发半径 · 不会自动出现' : 'No trigger radius · won\'t appear';
  if (!hasFar) return isZh ? `${near} m 起（未设远触发）` : `from ${near} m (no far ring)`;
  return isZh ? `触发 ${near}–${far} m` : `triggers ${near}–${far} m`;
}

const cardRenderer: AnnotationRenderer = {
  kind: 'card' as any,
  render: (ann, ctx) => {
    const data = toCardData(ann as any);
    const spec: any = buildSpec(data as any, {
      template: data.panel?.template || 'doc',
      skin: data.panel?.skin || (ann as any).colorSkin,
      blocks: data.panel?.blocks,
      statusText: ctx.active ? '编辑中预览' : '待触发播报',
      distText: triggerLabel(data.trigger, true),
    });
    return (
      <div style={{ ...cardShellStyle(spec.skin), opacity: ctx.active ? 1 : 0.92 }}>
        {renderCardBlocks(spec)}
      </div>
    );
  },
};

const buildCardSchema = () => ({
  type: 'card' as any,
  tool: { icon: '🎴', labelZh: '讲解卡片', labelEn: 'Card', shortcut: 'c', defaultType: 'card' as any },
  propertyGroups: buildPropertyGroups(),
  defaults: {
    cardTemplate: 'doc',
    cardSkin: 'glass',
    cardNearM: 3,
    cardFarM: 10,
    minDist: 3,
    maxDist: 10,
    title: '新讲解卡片',
    subtitle: '',
  },
  flow: 'pick-two-step' as const,
  renderer: cardRenderer,
});

registerAnnotationType(buildCardSchema() as any);
mergeServerTemplates();

export { cardRenderer, toCardData };
