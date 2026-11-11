/**
 * directIntents —— 判断"这个问题能不能用知识卡直答（0 token）"
 * ------------------------------------------------------------------
 * 纯函数、零依赖（不引 axios / DOM），方便单测把边界钉死。
 * 规则（宁可不答，也不要答错）：
 *  - 动作类（帮我改/删除/生成/静默…）必须交给模型去真调工具；
 *  - 实时类（巡检/报错/最近/多少…）必须走工具取数，静态卡不能冒充实时；
 *  - 只有"知识点提问"才允许直答。
 */

/** 动作类：需要真正执行（工具调用），不能靠知识卡作答 */
const ACTION_RE = /(帮我|请把|把.{0,8}(改|换|删|关|开|设置|切换)|切换|删除|生成|导出|重启|静默|保存|上传|创建|新建|执行|批量)/;
/** 实时类：必须读取当前数据（tools），静态知识卡一律不接 */
const LIVE_RE = /(巡检|报错|异常|错误|白屏|崩|最近|现在|今天|实时|多少|几个|几条|状态如何|有没有问题)/;

export function shouldTryDirect(q: string): boolean {
  const t = (q || '').trim();
  if (t.length < 3 || t.length > 60) return false;
  if (ACTION_RE.test(t)) return false;
  if (LIVE_RE.test(t)) return false;
  return true;
}
