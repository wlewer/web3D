/**
 * 顶栏：项目/实例切换 · 新建画布 · 撤销重做 · 保存呼吸点 · 预览 / 发布 / 设置
 * —— 设计依据：OK编辑器核心设计 §3.1
 * —— 状态全部来自 useComposer（单一真源），本组件不持有文档。
 */
import { useEffect, useState } from 'react';
import { Dropdown, Modal, message } from 'antd';
import { useComposer } from '../../scene-composer/store';
import { warmAudioGuide } from '../../scene-composer/api';
import { Ic } from './icons';
import { tf } from '@/i18n/dict';

interface Props {
  onSettings: () => void;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  /** ★ 全面展开（沉浸）：收掉左右栏与时间轴，画面铺满 */
  immersive: boolean;
  onToggleImmersive: () => void;
}

export function TopBar({ onSettings, onToggleLeft, onToggleRight, immersive, onToggleImmersive }: Props) {
  const {
    doc, sceneId, dirty, saveMessage, saveState, reload, loading,
    scenes, switchScene, newScene, renameScene,
    canUndo, canRedo, undo, redo, publish,
  } = useComposer();

  const [name, setName] = useState(doc.name);
  const [busy, setBusy] = useState<'publish' | null>(null);

  // 切画板/重命名后同步输入框（文档是唯一真源）
  useEffect(() => { setName(doc.name); }, [doc.name, doc.id]);

  const commitName = () => {
    const v = name.trim();
    if (!v || v === doc.name) { setName(doc.name); return; }
    renameScene(v);
  };

  /**
   * 前台预览（与「场景编排器」同一条通道，2026-11-10 接通）：
   *   公开清单只服务已发布场景 ⇒ 草稿必须把**当前文档（含未保存编辑）**放进
   *   sessionStorage 交接给 /showroom?preview=1，否则预览与编辑脱节。
   *   旧实现这里只弹一条 message.info（"点预览没反应"）。
   */
  const handlePreview = () => {
    try {
      sessionStorage.setItem('showroom:preview-doc', JSON.stringify({ doc, at: Date.now() }));
    } catch (e) {
      console.warn('[spatial] 预览草稿写入失败（可能超出存储配额）', e);
    }
    const id = sceneId ?? '';
    let pt = '';
    try { pt = id ? sessionStorage.getItem(`showroom:pt:${id}`) ?? '' : ''; } catch { /* ignore */ }
    const url = `/showroom?preview=1${id ? `&scene=${id}` : ''}${pt ? `&pt=${encodeURIComponent(pt)}` : ''}`;
    // ★ 不加 noopener：新标签页需要继承 opener 的 sessionStorage（草稿/令牌都在里面）
    window.open(url, '_blank');
  };

  const handlePublish = async () => {
    if (!sceneId) { message.info(tf('当前是本地草稿（未连接服务端），不能发布')); return; }
    setBusy('publish');
    // ★ 发布前补一次语音预热（不阻塞：发布本身只做缓存命中检查，未命中就无 audioUrl）
    void warmAudioGuide(sceneId);
    try {
      const r = await publish();
      if (r.ok) {
        // ★ 2026-11-12：发布令牌**每次轮换**，必须留在本会话（预览/复查复用），
        //   且分享链接必须带 ?pt= —— 裸链接取不到面板实时数据（实测 403「令牌无效」）。
        const pt = r.publishToken ?? '';
        if (pt && sceneId) {
          try { sessionStorage.setItem(`showroom:pt:${sceneId}`, pt); } catch { /* 配额满不影响发布 */ }
        }
        message.success(`发布成功${r.hotspotCount ? ` · ${r.hotspotCount} 个热点` : ''}`);
        const origin = `${window.location.origin}`;
        const share = `${origin}/showroom?scene=${encodeURIComponent(sceneId ?? '')}${pt ? `&pt=${encodeURIComponent(pt)}` : ''}`;
        // 分享链接弹框：复制即用；明确告知"裸链接看不到实时数据"
        Modal.success({
          title: '发布成功 · 展厅链接',
          width: 560,
          content: (
            <div style={{ display: 'grid', gap: 8 }}>
              <div style={{ display: 'flex', gap: 8 }}>
                <input readOnly value={share} onFocus={(e) => e.currentTarget.select()} style={{ flex: 1, height: 32, padding: '0 8px', border: '1px solid #d9e2ef', borderRadius: 6, fontSize: 12 }} />
                <button
                  type="button"
                  onClick={async () => {
                    try { await navigator.clipboard.writeText(share); message.success('链接已复制'); }
                    catch { message.warning('复制失败，请手动选中复制'); }
                  }}
                  style={{ height: 32, padding: '0 14px', borderRadius: 6, border: '1px solid #3b82f6', background: '#3b82f6', color: '#fff', cursor: 'pointer' }}
                >
                  复制
                </button>
              </div>
              <div style={{ fontSize: 12, color: '#8a94a6' }}>
                该链接含本次发布令牌（每次发布轮换）。不带 <code>pt</code> 的裸链接只能看静态内容，面板实时数据会被拒绝。
              </div>
              <a href={share} target="_blank" rel="noreferrer noopener" style={{ fontSize: 12 }}>在新窗口打开展厅 →</a>
            </div>
          ),
        });
      } else message.warning(`发布被拦截：${r.message}${r.problems?.length ? `（${r.problems.length} 项）` : ''}`);
    } catch (e) {
      message.error(`发布失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <header className="sp-top">
      <div className="sp-proj" title={tf('当前项目 / 实例')}>
        <span className="sp-proj__dot" />
        <input
          className="sp-proj__name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={commitName}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
          aria-label={tf('场景名称')}
        />
        {/* ★ 2026-11-10（用户：顶栏项目名重复两遍）：名字只留可编辑输入框，
            切换画板改成一个下拉小按钮（菜单里才显示各画板名字）。 */}
        {scenes.length > 1 && (
          <Dropdown
            trigger={['click']}
            menu={{
              selectedKeys: sceneId ? [sceneId] : [],
              items: scenes.map((sc) => ({ key: sc.id, label: sc.name })),
              onClick: ({ key }) => { if (key && key !== sceneId) void switchScene(key); },
            }}
          >
            <button className="sp-proj__switch" title={tf('切换实例（画板）')} aria-label={tf('切换实例')}>
              <Ic name="chevD" size={12} />
            </button>
          </Dropdown>
        )}
      </div>

      <button
        className="sp-ibtn"
        title={tf('新建画布')}
        aria-label={tf('新建画布')}
        disabled={loading || busy !== null}
        onClick={async () => {
          const id = await newScene();
          if (id) message.success(tf('已新建画布'));
          else message.warning(tf('工作区已满（最多 3 块画板）或新建失败'));
        }}
      >
        <Ic name="plus" />
      </button>

      <span className="sp-div" />

      <button className="sp-ibtn" title={tf('撤销 (Ctrl+Z)')} aria-label={tf('撤销')} disabled={!canUndo} onClick={undo}>
        <Ic name="undo" />
      </button>
      <button className="sp-ibtn" title={tf('重做 (Ctrl+Shift+Z)')} aria-label={tf('重做')} disabled={!canRedo} onClick={redo}>
        <Ic name="redo" />
      </button>

      <span className="sp-div" />

      <button className="sp-ibtn" title={tf('收起/展开左栏')} aria-label={tf('左栏')} onClick={onToggleLeft}>
        <Ic name="chevL" />
      </button>

      <div className="sp-top__right">
        {/* ★ 2026-11-12：保存冲突/失败此前只写进 title（鼠标悬停才看得到），界面永远显示"编辑中…"。
            现在按真实状态显示，并在冲突时给「重新载入」——否则用户误以为一直在保存、其实服务端没落库。 */}
        <span
          className={`sp-save${dirty ? ' sp-save--dirty' : ''}${saveState === 'conflict' ? ' sp-save--conflict' : saveState === 'error' ? ' sp-save--error' : ''}`}
          title={saveMessage || undefined}
        >
          <span className="sp-save__dot" />
          {saveState === 'conflict' ? '保存冲突' : saveState === 'error' ? '保存失败' : dirty ? '编辑中…' : '已保存'}
        </span>
        {saveState === 'conflict' && (
          <button className="sp-tbtn sp-tbtn--danger" title={saveMessage || tf('场景已被他人更新，重新载入最新版本')} onClick={() => void reload()}>
            {tf('重新载入')}
          </button>
        )}
        <button className="sp-tbtn" onClick={handlePreview} title={tf('以观众视角打开展厅（当前编辑内容，含未保存改动）')}>
          <Ic name="eye" size={15} />预览
        </button>
        <button className="sp-tbtn sp-tbtn--primary" disabled={busy !== null} onClick={() => void handlePublish()}>
          <Ic name="upload" size={15} />{busy ? '发布中…' : '发布'}
        </button>
        <button
          className="sp-tbtn"
          onClick={onToggleImmersive}
          title={immersive ? '退出全面展开（恢复左右栏）' : '全面展开：收起左右栏与时间轴，画面铺满（Esc 退出）'}
        >
          <Ic name={immersive ? 'minimize' : 'maximize'} size={15} />{immersive ? '还原' : '全面展开'}
        </button>
        <button className="sp-tbtn" onClick={onSettings}>
          <Ic name="gear" size={15} />设置
        </button>
        <button className="sp-ibtn" title={tf('收起/展开右栏')} aria-label={tf('右栏')} onClick={onToggleRight}>
          <Ic name="chevR" />
        </button>
      </div>
    </header>
  );
}
