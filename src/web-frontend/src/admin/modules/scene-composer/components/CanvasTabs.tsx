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
 * ★ 删除一律二次确认（S1-5 / P0-2）：无论画板处于何种状态（含"已发布且干净"），
 *   点「删除画板…」都先弹 Modal.confirm 才执行 removeCanvas——避免误点即永久软删
 *   （后端无 restore 端点，不可一键恢复）且前台链接失效。仅按是否 dirty 调整提示文案。
 *
 * ★ 为什么不做"零确认快速删除"：原 design 对"已发布且干净"画板跳过确认，导致
 *   "越健康（已发布+无未保存）护栏越少"的反直觉风险——误删最干净的画板反而最无提醒。
 *   后端仅有软删、无回收站（二期补），故删除前必须明确询问。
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
import { tf } from '@/i18n/dict';

/** 状态点语义（与设计稿一致：橙=待落库、绿=已发布、灰=草稿） */
function dotClass(opts: { isActive: boolean; dirty: boolean; status?: string }): string {
  if (opts.isActive && opts.dirty) return 'is-dirty';
  return opts.status === 'published' ? 'is-published' : 'is-draft';
}

export function CanvasTabs({ onCreateClick }: { onCreateClick: () => void }) {
  const {
    canvasSlots, canvasFull, sceneId, doc,
    openCanvas, closeCanvas, removeCanvas, dirty, renameScene,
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

    // ★ S1-5（P0-2）：画板删除一律二次确认——含原「已发布且干净」画板。
    //   原 isCleanSaved 快速删除路径零确认，违背"越是干净画板护栏越少"的反直觉风险：
    //   误点「删除画板…」即永久软删（后端无 restore 端点不可一键恢复）、前台链接失效。
    //   现统一走 Modal.confirm，仅按是否 dirty 调整提示文案，绝不跳过确认。
    Modal.confirm({
      title: `删除画板「${isActive ? doc.name : target.name}」？`,
      // 注意：antd Modal 的 content 不渲染 Markdown，粗体必须用 JSX（写 **x** 会原样显示星号）
      content: isDirty ? (
        <span>
          该画板有<b>{tf('未保存的改动')}</b>，删除后这些改动将丢失（数据为软删，可在库中恢复）。
        </span>
      ) : (
        '删除后需在库中恢复；若该画板已发布，前台链接将失效。'
      ),
      okText: tf('删除'),
      okButtonProps: { danger: true },
      cancelText: tf('取消'),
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
                placeholder={tf('画板名')}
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
                title={isActive ? `当前画板（双击改名）${dirty ? '，有未保存修改' : ''}` : `切换到「${s.name}」`}
                aria-label={isActive ? `当前画板 ${doc.name}${dirty ? '，有未保存修改' : ''}` : `切换到画板 ${s.name}`}
              >
                <span className={`sc-canvas-tab__dot ${dotClass({ isActive, dirty, status })}`} aria-hidden="true" />
                <span className="sc-canvas-tab__name">{isActive ? doc.name : s.name}</span>
                {isActive && <Tag color="blue" className="sc-canvas-tab__badge">实例 {doc.instances.length}</Tag>}
              </button>
            )}
            <Dropdown
              trigger={['click']}
              menu={{
                items: [
                  { key: 'close', label: tf('关闭（移出工作区，不删数据）') },
                  { type: 'divider' as const },
                  { key: 'delete', label: tf('删除画板…'), danger: true },
                ],
                onClick: ({ key }) => {
                  if (key === 'close') {
                    if (!closeCanvas(s.id)) {
                      message.info(tf('至少保留一个画板：库中已没有其它画板可换入（关闭 ≠ 删除）'));
                    } else if (isActive) {
                      message.success(tf('已移出工作区（数据仍在库中，点标签栏 tab 可换回）'));
                    }
                  } else if (key === 'delete') {
                    handleDelete(s);
                  }
                },
              }}
            >
              <button type="button" className="sc-canvas-tab__more" title={tf('更多操作')} aria-label={`画板 ${s.name} 的更多操作`}>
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
          aria-label={tf('新建画板')}
        />
      </Tooltip>

    </div>
  );
}
