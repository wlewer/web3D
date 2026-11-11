/**
 * 顶栏：项目/实例切换 · 新建画布 · 撤销重做 · 保存呼吸点 · 预览 / 发布 / 设置
 * —— 设计依据：OK编辑器核心设计 §3.1
 * —— 状态全部来自 useComposer（单一真源），本组件不持有文档。
 */
import { useEffect, useState } from 'react';
import { Dropdown, message } from 'antd';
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
    doc, sceneId, dirty, saveMessage, loading,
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

  const handlePublish = async () => {
    if (!sceneId) { message.info(tf('当前是本地草稿（未连接服务端），不能发布')); return; }
    setBusy('publish');
    // ★ 发布前补一次语音预热（不阻塞：发布本身只做缓存命中检查，未命中就无 audioUrl）
    void warmAudioGuide(sceneId);
    try {
      const r = await publish();
      if (r.ok) message.success(`发布成功${r.hotspotCount ? ` · ${r.hotspotCount} 个热点` : ''}`);
      else message.warning(`发布被拦截：${r.message}${r.problems?.length ? `（${r.problems.length} 项）` : ''}`);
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
        <span className={`sp-save${dirty ? ' sp-save--dirty' : ''}`} title={saveMessage || undefined}>
          <span className="sp-save__dot" />
          {dirty ? '编辑中…' : '已保存'}
        </span>
        <button className="sp-tbtn" onClick={() => message.info(tf('预览：以观众视角打开展厅（与原编排器同一份清单）'))}>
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
