/**
 * CanvasTabs —— 画板标签栏（规格 §14.1 / §14.3 / §14.5）
 *
 * 替换原「场景 Select」下拉，成为工作区主入口：
 *   [画板1 ●] [画板2 ✓] [画板3 ○] [＋]
 *   · 状态点：橙=有未保存改动 / 绿=已发布 / 灰=草稿
 *   · 点击 tab = 切换（切换前由 session 层 flush，防丢）；**双击激活 tab = 就地改名**
 *   · tab ▾ 菜单：关闭（仅移出工作区）/ 删除画板（走「删除决策表」）
 *   · 上限 3：满时「＋」禁用并提示
 *
 * ★ 删除决策表（§14.3，用户规则：只对"有未保存劳动"的删除做提示）：
 *   | 有未落库改动 dirty | 草稿 draft → 强提示 Modal |
 *   | 已发布且干净（!dirty 且 saveState ∈ {idle,saved} 且 status=published）→ 直接删 + 信息 toast |
 *
 * ★ 为什么"可撤销"降级为信息 toast：后端无 restore 端点（仅有软删），
 *   做真实撤销需新增接口 + 回收站（二期）。此处如实告知"前台链接失效、数据软删保留"，
 *   不做假承诺（不折腾原则）。
 *
 * ★ 关闭语义（工作区不变量）：关闭 ≠ 删除，仅移出工作区；但若库中已无其它画板可换入，
 *   则**拒绝关闭**并提示——否则标签栏会空掉而文档仍在编辑（§14 审查修复）。
 *
 * @date 2026-09-13
 */
import { useState } from 'react';
import { Button, Dropdown, Input, Modal, Tag, Tooltip, message } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { useComposer } from '../store';
import { MAX_CANVAS_SLOTS } from '../hooks/useCanvasWorkspace';
import type { SceneSummary } from '../api';

/** 状态点语义（与设计稿一致：橙=待落库、绿=已发布、灰=草稿） */
function dotClass(opts: { isActive: boolean; dirty: boolean; status?: string }): string {
  if (opts.isActive && opts.dirty) return 'is-dirty';
  return opts.status === 'published' ? 'is-published' : 'is-draft';
}

export function CanvasTabs({ onCreateClick }: { onCreateClick: () => void }) {
  const {
    canvasSlots, canvasFull, sceneId, doc,
    openCanvas, closeCanvas, removeCanvas, dirty, saveState, renameScene,
  } = useComposer();

  /** ★ 就地改名的画板 id（仅允许改激活画板：文档只有一份在编辑，改其它画板无数据可写） */
  const [editingId, setEditingId] = useState<string | null>(null);

  /** 提交改名（空值保持原名，防出现无名画板） */
  const commitRename = (value: string) => {
    const v = value.trim();
    if (v && v !== doc.name) renameScene(v);
    setEditingId(null);
  };

  /**
   * 删除画板 —— 决策表（§14.3）。
   * 注：dirty/saveState/status 只有"当前激活画板"是实时可信的（文档只有一份在编辑），
   *     非激活画板一律走强提示（保守：宁可多问一次，不可静默丢数据）。
   */
  const handleDelete = (target: SceneSummary) => {
    const isActive = target.id === sceneId;
    const isDirty = isActive && dirty;
    const isCleanSaved =
      isActive && !dirty && (saveState === 'idle' || saveState === 'saved') && doc.status === 'published';

    if (isCleanSaved) {
      // 已发布 + 无未落库改动 → 无"未保存劳动"可丢，直接删（不打断操作）
      void removeCanvas(target.id).then((ok) => {
        if (ok) message.info('画板已删除：前台链接将失效；数据为软删，可在库中恢复', 4);
      });
      return;
    }

    Modal.confirm({
      title: `删除画板「${isActive ? doc.name : target.name}」？`,
      // 注意：antd Modal 的 content 不渲染 Markdown，粗体必须用 JSX（写 **x** 会原样显示星号）
      content: isDirty ? (
        <span>
          该画板有<b>未保存的改动</b>，删除后这些改动将丢失（数据为软删，可在库中恢复）。
        </span>
      ) : (
        '删除后需在库中恢复；若该画板已发布，前台链接将失效。'
      ),
      okText: '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: () => removeCanvas(target.id),
    });
  };

  return (
    <div className="sc-canvas-tabs">
      {canvasSlots.map((s) => {
        const isActive = s.id === sceneId;
        const status = isActive ? doc.status : s.status;
        const editing = isActive && editingId === s.id;
        return (
          <div key={s.id} className={`sc-canvas-tab${isActive ? ' is-active' : ''}`}>
            {editing ? (
              <Input
                size="small"
                autoFocus
                className="sc-canvas-tab__rename"
                defaultValue={doc.name}
                maxLength={24}
                placeholder="画板名"
                onPressEnter={(e) => e.currentTarget.blur()}
                onBlur={(e) => commitRename(e.currentTarget.value)}
              />
            ) : (
              <button
                type="button"
                className="sc-canvas-tab__main"
                onClick={() => void openCanvas(s.id)}
                onDoubleClick={() => {
                  if (isActive) setEditingId(s.id);
                }}
                title={isActive ? '当前画板（双击改名）' : `切换到「${s.name}」`}
              >
                <span className={`sc-canvas-tab__dot ${dotClass({ isActive, dirty, status })}`} />
                <span className="sc-canvas-tab__name">{isActive ? doc.name : s.name}</span>
                {isActive && <Tag color="blue" className="sc-canvas-tab__badge">实例 {doc.instances.length}</Tag>}
              </button>
            )}
            <Dropdown
              trigger={['click']}
              menu={{
                items: [
                  { key: 'close', label: '关闭（移出工作区，不删数据）' },
                  { type: 'divider' as const },
                  { key: 'delete', label: '删除画板…', danger: true },
                ],
                onClick: ({ key }) => {
                  if (key === 'close') {
                    if (!closeCanvas(s.id)) {
                      message.info('至少保留一个画板：库中已没有其它画板可换入（关闭 ≠ 删除）');
                    } else if (isActive) {
                      message.success('已移出工作区（数据仍在库中，点标签栏 tab 可换回）');
                    }
                  } else if (key === 'delete') {
                    handleDelete(s);
                  }
                },
              }}
            >
              <button type="button" className="sc-canvas-tab__more" title="更多操作">
                ▾
              </button>
            </Dropdown>
          </div>
        );
      })}

      <Tooltip title={canvasFull ? `最多 ${MAX_CANVAS_SLOTS} 个画板，先关闭一个` : '新建画板'}>
        <Button
          size="small"
          icon={<PlusOutlined />}
          disabled={canvasFull}
          onClick={onCreateClick}
          aria-label="新建画板"
        />
      </Tooltip>

    </div>
  );
}
