/**
 * HealthIssues —— 场景体检结果呈现（阻断项 + 内容完整度建议）
 *
 * 设计意图（2026-09-13 用户反馈："这个是什么优化是否达到要求？"）：
 *   体检结论本身是**前台内容缺口清单**，每条都对应一个前台呈现位置。
 *   但直接平铺 7 条会重复（同一商品 3~4 条）、且看完还得自己回左栏找商品、猜去哪个页签填。
 *
 * 本次改进：
 *   ① 阻断项（error）逐条列出——必须修
 *   ② 内容缺口（warn）**按商品聚合**，去掉消息里重复的商品名前缀
 *   ③ 每条带「去填写 / 去录入」按钮 → 选中该商品 + 切到对应页签（直达，不用自己找）
 *
 * @date 2026-09-13
 */
import { Alert, Button, Empty, Tag } from 'antd';
import { AimOutlined, EditOutlined } from '@ant-design/icons';
import type { HealthIssue } from '../types';
import { tf } from '@/i18n/dict';

/** 修复去向：真实高度在「实例属性→真实尺寸」，其余内容都在「运营信息」页签 */
export type FixTarget = 'fit' | 'info';

export function fixTargetOf(issue: HealthIssue): FixTarget {
  return /真实高度/.test(issue.message) ? 'fit' : 'info';
}

/** 去掉消息里「别名」前缀（分组后标题已显示别名，避免重复） */
function stripAlias(message: string): string {
  return message.replace(/^「[^」]+」/, '').trim();
}

interface Props {
  issues: HealthIssue[];
  /** 别名查询（分组标题用） */
  aliasOf: (instanceId: string) => string;
  /** 点击「去填写」：选中该商品并切到对应页签 */
  onFix?: (instanceId: string, target: FixTarget) => void;
  /** 点击「定位面板」：选中面板并平滑聚焦（面板错误没有 instanceId） */
  onLocatePanel?: (panelId: string) => void;
}

export function HealthIssues({ issues, aliasOf, onFix, onLocatePanel }: Props) {
  const errors = issues.filter((it) => it.level === 'error');
  const blockingErrors = errors.filter((it) => it.publishBlocking);
  const warns = issues.filter((it) => it.level !== 'error');

  // 按商品聚合内容缺口
  const groups = new Map<string, HealthIssue[]>();
  for (const w of warns) {
    const key = w.instanceId ?? '__scene__';
    const arr = groups.get(key) ?? [];
    arr.push(w);
    groups.set(key, arr);
  }

  return (
    <>
      {blockingErrors.length === 0 && (
        <Alert
          type={errors.length ? 'warning' : 'success'}
          showIcon
          message={errors.length ? '阻断项检查通过，可发布；以下风险建议先处理' : '阻断项检查通过，可发布到前台'}
        />
      )}
      {errors.map((it, i) => (
        <Alert
          key={i}
          // 只有服务端同口径阻断才是红色 error；前端独有风险用橙 warning，
          // 与发布弹窗“仍要发布”及状态胶囊“风险”保持同一种语义。
          type={it.publishBlocking ? 'error' : 'warning'}
          showIcon
          message={
            <span className="sc-health__row">
              <span>{it.message}</span>
              {onFix && it.instanceId && (
                <Button
                  type="link"
                  size="small"
                  icon={<EditOutlined />}
                  onClick={() => onFix(it.instanceId!, fixTargetOf(it))}
                >
                  去修复
                </Button>
              )}
              {!it.instanceId && it.panelId && onLocatePanel && (
                <Button
                  type="link"
                  size="small"
                  icon={<AimOutlined />}
                  onClick={() => onLocatePanel(it.panelId!)}
                >
                  定位面板
                </Button>
              )}
            </span>
          }
          style={{ marginBottom: 8 }}
        />
      ))}

      {warns.length > 0 && (
        <div className="sc-health">
          <div className="sc-health__title">
            内容完整度 <Tag>{warns.length} 处待补</Tag>
            <span className="sc-health__sub">{tf('只影响前台呈现是否饱满，不阻断发布')}</span>
          </div>
          {[...groups.entries()].map(([instId, list]) => (
            <div className="sc-health__group" key={instId}>
              <div className="sc-health__group-head">
                <span className="sc-health__alias">{instId === '__scene__' ? '整个场景' : aliasOf(instId)}</span>
                <span className="sc-health__count">{list.length} 项</span>
              </div>
              {list.map((it, i) => (
                <div className="sc-health__item" key={i}>
                  <span className="sc-health__text">{stripAlias(it.message)}</span>
                  {onFix && it.instanceId && (
                    <Button
                      type="link"
                      size="small"
                      onClick={() => onFix(it.instanceId!, fixTargetOf(it))}
                    >
                      去填写
                    </Button>
                  )}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}

      {errors.length === 0 && warns.length === 0 && (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tf('全部就绪')} />
      )}
    </>
  );
}
