/**
 * 模板库 · 成套模板包面板（大屏 / 海报 / 视频 / 展签 各自一套规范）
 * ==========================================================================
 * 用户反馈（2026-11-09）：四类共用一套卡片+一套表单「没有意义，导入编辑器也带不来交互」。
 * 本版按**行业规范分型**：
 *   · 列表：四类各自的卡片比例与规格摘要（海报竖版 3:4 / 视频 16:9 / 展签牌面 / 大屏 16:9）
 *   · 编辑：各自的表单（版式 / 源类型 / 参数行 / 分辨率+承载），见 packForms.tsx
 *   · 预览：真渲染（图片 / poster+ LIVE 角标 / iframe 缩略 / drawSignPanel 同款牌面）
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Button, Drawer, Empty, Popconfirm, Space, Switch, Tooltip, Typography, message,
} from 'antd';
import { DeleteOutlined, EditOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import {
  KIND_LABEL, createPack, deletePack, listPacks, togglePack, updatePack,
  type PackKind, type TemplatePack, type TemplatePackInput,
} from './templatePacksApi';
import { PackForm, PackPreview, packSummary, VARIANTS } from './packForms';
import { tf } from '@/i18n/dict';

const { Text } = Typography;

const EMPTY: TemplatePackInput = {
  kind: 'poster', name: '', desc: '', assetUrl: '', thumbUrl: '',
  size: { w: 2.1, h: 2.8 }, text: '', audioMode: 'near', enabled: true, sort: 100,
  variant: 'portrait', extra: {},
};

interface Props {
  kind: Exclude<PackKind, 'screen'>;
  /** 把当前数量回传父级（顶层页签的计数徽标用） */
  onCountChange?: (n: number) => void;
}

export function TemplatePacksPanel({ kind, onCountChange }: Props) {
  const [rows, setRows] = useState<TemplatePack[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<{ id: string | null; draft: TemplatePackInput } | null>(null);
  const [saving, setSaving] = useState(false);
  /** ★ 2026-11-10（用户：抽屉别老拉到底才能看完）：表单按「基本/内容/版式」页签分组 */
  const [formTab, setFormTab] = useState<'basic' | 'content' | 'layout'>('basic');

  /**
   * ★ 2026-11-09（用户：抽屉内容要拉到底、常要拉宽看清预览）：抽屉宽度可**拖左边缘**调整，
   *   默认 760，范围 520~1200；表单本身两列（宽字段跨列），不用滚很久。
   */
  const [drawerW, setDrawerW] = useState(760);
  const dragRef = useRef<{ x: number; w: number } | null>(null);
  const startResize = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    dragRef.current = { x: e.clientX, w: drawerW };
    document.body.style.cursor = 'col-resize';
  }, [drawerW]);
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current) return;
      setDrawerW(Math.max(520, Math.min(1200, Math.round(dragRef.current.w + (dragRef.current.x - e.clientX)))));
    };
    const onUp = () => { dragRef.current = null; document.body.style.cursor = ''; };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await listPacks(kind);
      setRows(list);
      onCountChange?.(list.length);
    } catch { message.error(tf('加载模板包失败（后端未启动？）')); }
    finally { setLoading(false); }
  }, [kind, onCountChange]);
  useEffect(() => { void load(); }, [load]);

  const count = useMemo(() => ({ total: rows.length, on: rows.filter((r) => r.enabled).length }), [rows]);

  const openNew = () => { setFormTab('basic'); setEditing({
    id: null,
    draft: {
      ...EMPTY, kind, variant: VARIANTS[kind][0].value, sort: (rows.at(-1)?.sort ?? 0) + 10,
      // ★ 标签卡：像素尺寸在 extra.sizePx（屏幕空间口径），与标签卡组件一致
      ...(kind === 'card' ? { extra: { cardKind: VARIANTS.card[0].value, sizePx: { w: 240, h: 104 }, rows: [] } } : {}),
    },
  }); };
  const openEdit = (p: TemplatePack) => { setFormTab('basic'); setEditing({
    id: p.id,
    draft: {
      kind: p.kind, name: p.name, desc: p.desc, assetUrl: p.assetUrl, thumbUrl: p.thumbUrl,
      size: { ...p.size }, text: p.text, audioMode: p.audioMode, enabled: p.enabled, sort: p.sort,
      variant: p.variant || VARIANTS[kind][0].value, extra: p.extra ?? {},
    },
  }); };
  const patch = (p: Partial<TemplatePackInput>) =>
    setEditing((cur) => (cur ? { ...cur, draft: { ...cur.draft, ...p } } : cur));

  const save = async () => {
    if (!editing) return;
    const d = editing.draft;
    if (!d.name.trim()) { message.warning(tf('请填写名称')); return; }
    if (kind === 'poster' && !d.assetUrl.trim()) { message.warning(tf('请填写主视觉图地址')); return; }
    if (kind === 'video' && !d.assetUrl.trim()) { message.warning(tf('请填写视频地址')); return; }
    setSaving(true);
    try {
      if (editing.id) await updatePack(editing.id, d); else await createPack(d);
      message.success(editing.id ? '已保存' : '已新增');
      setEditing(null); await load();
    } catch (e) {
      message.error(`保存失败：${e instanceof Error ? e.message : String(e)}`);
    } finally { setSaving(false); }
  };

  const remove = async (p: TemplatePack) => {
    try { await deletePack(p.id); message.success(tf('已删除')); await load(); }
    catch (e) { message.error(`删除失败：${e instanceof Error ? e.message : String(e)}`); }
  };
  const toggle = async (p: TemplatePack) => {
    try { await togglePack(p.id, !p.enabled); await load(); }
    catch (e) { message.error(`操作失败：${e instanceof Error ? e.message : String(e)}`); }
  };

  const d = editing?.draft;

  return (
    <div className="tpl-packs" data-kind={kind}>
      <div className="tpl-packs__bar">
        <Text type="secondary">
          {KIND_LABEL[kind]}模板 <b>{count.total}</b> {tf('套 · 启用')} <b>{count.on}</b> 套
        </Text>
        <span style={{ flex: 1 }} />
        <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>{tf('刷新')}</Button>
        <Button type="primary" icon={<PlusOutlined />} onClick={openNew}>新增{KIND_LABEL[kind]}模板</Button>
      </div>

      {!loading && rows.length === 0 ? (
        <Empty description={`还没有${KIND_LABEL[kind]}模板`} style={{ marginTop: 64 }} />
      ) : (
        <div className="tpl-grid">
          {rows.map((p) => {
            const draftLike: TemplatePackInput = {
              kind: p.kind, name: p.name, desc: p.desc, assetUrl: p.assetUrl, thumbUrl: p.thumbUrl,
              size: p.size, text: p.text, audioMode: p.audioMode, enabled: p.enabled, sort: p.sort,
              variant: p.variant, extra: p.extra ?? {},
            };
            return (
              <div key={p.id} className={`tpl-card${p.enabled ? '' : ' is-off'}`} data-kind={kind}>
                {/* ★ 2026-11-09 统一规范：媒体满铺整卡（视频用真实帧/封面、海报用主视觉、展签用同源牌面），
                    标题/标签/说明叠在图上（底部半透明渐变），不再"上图下白块"浪费空间。 */}
                <div className="tpl-card__cover">
                  <PackPreview kind={kind} draft={draftLike} fill />
                </div>
                <div className="tpl-card__veil" />
                {!p.enabled && <span className="tpl-card__off">{tf('已停用')}</span>}
                <div className="tpl-card__meta">
                  <div className="tpl-card__name" title={p.name}>{p.name || '未命名'}</div>
                  <Space size={4} wrap className="tpl-card__tags">{packSummary(kind, draftLike)}</Space>
                  <div className="tpl-card__desc" title={p.desc}>{p.desc || '—'}</div>
                </div>
                <div className="tpl-card__acts">
                  <Tooltip title={tf('编辑')}><Button size="small" className="tpl-card__btn" icon={<EditOutlined />} onClick={() => openEdit(p)} /></Tooltip>
                  <Tooltip title={p.enabled ? '停用' : '启用'}><Switch size="small" checked={p.enabled} onChange={() => void toggle(p)} /></Tooltip>
                  <Popconfirm title={tf('删除这个模板？')} okText="删除" cancelText="取消" onConfirm={() => void remove(p)}>
                    <Button size="small" className="tpl-card__btn" danger icon={<DeleteOutlined />} />
                  </Popconfirm>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Drawer
        title={editing?.id ? `编辑${KIND_LABEL[kind]}模板` : `新增${KIND_LABEL[kind]}模板`}
        width={drawerW}
        open={!!editing}
        onClose={() => setEditing(null)}
        destroyOnHidden
        styles={{ body: { padding: 0 }, header: { padding: '14px 20px', borderBottom: '1px solid #eef2f7' } }}
        footer={
          <div className="tpl-drawer__ft">
            <span className="tpl-drawer__ft-hint">← 拖左边缘调宽（{drawerW}px）</span>
            <span style={{ flex: 1 }} />
            <Button onClick={() => setEditing(null)}>{tf('取消')}</Button>
            <Button type="primary" loading={saving} onClick={() => void save()}>{tf('保存')}</Button>
          </div>
        }
      >
        <div className="tpl-drawer">
          <div className="tpl-drawer__resizer" onMouseDown={startResize} title={tf('拖动调整抽屉宽度')} />
          {d && (
            <>
              {/* ★ 2026-11-10（用户：改成"上面左右 flex，图左内容右"）：
                  预览与信息在同一行（图左 / 文案右），下面整宽页签表单；不再留一列空白。 */}
              <div className="tpl-drawer__hd">
                <div className="tpl-drawer__side-box">
                  <PackPreview kind={kind} draft={d} fill />
                </div>
                <div className="tpl-drawer__facts">
                  <div className="tpl-drawer__k">{KIND_LABEL[kind]} · 与 3D 上屏同一渲染器</div>
                  <div className="tpl-drawer__v">{d.name || '未命名模板'}</div>
                  <div className="tpl-drawer__tags"><Space size={4} wrap>{packSummary(kind, d)}</Space></div>
                  <div className="tpl-drawer__tip">{tf('左侧为真实上屏效果（改版式/内容即时变化）；下方按页签填写，无需拉到底。')}</div>
                </div>
              </div>
              <div className="tpl-drawer__tabs" role="tablist" aria-label={tf('模板编辑页签')}>
                {([
                  ['basic', '基本'],
                  ['content', kind === 'video' ? '视频与声音' : kind === 'sign' ? '牌面内容' : kind === 'card' ? '卡片内容' : kind === 'poster' ? '视觉与内容' : '入口与承载'],
                  ...((kind === 'poster' || kind === 'sign' || kind === 'card') ? [['layout', '版式'] as const] : []),
                ] as Array<readonly [typeof formTab, string]>).map(([id, label]) => (
                  <button key={id} type="button" role="tab" aria-selected={formTab === id} className="tpl-drawer__tab" onClick={() => setFormTab(id)}>
                    {label}
                  </button>
                ))}
              </div>
              <div className="tpl-drawer__bd">
                <PackForm kind={kind} draft={d} patch={patch} formTab={formTab} />
              </div>
            </>
          )}
        </div>
      </Drawer>

    </div>
  );
}
