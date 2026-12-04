/**
 * 场景级「发布体检」页签
 * —— 复用 checkSceneHealth（与发布闸门同一真源），只列**本编辑器能处理**或**会阻断发布**的项；
 *    旧编排器的文案/规格类建议不在这里铺开（空间编辑器没有对应字段），只给数量提示。
 */
import { useComposer } from '../../scene-composer/store';
import { checkSceneHealth, type HealthIssue } from '../../scene-composer/types';
import { tf } from '@/i18n/dict';

interface Props {
  onLocatePanel: (panelId: string) => void;
  onGoBase: () => void;
}

const isContentWarn = (m: string) =>
  /真实高度|副标题|介绍正文|规格未填写|标注 .*为空|标注 .*过多/.test(m);

export function HealthPanel({ onLocatePanel, onGoBase }: Props) {
  const { doc, libraryModelIds, select, setHotspot } = useComposer();
  const issues = checkSceneHealth(doc, libraryModelIds ?? undefined);

  const blocking = issues.filter((i) => i.publishBlocking);
  const otherErrors = issues.filter((i) => i.level === 'error' && !i.publishBlocking);
  const contentWarns = issues.filter((i) => i.level === 'warn' && isContentWarn(i.message));
  const sceneWarns = issues.filter((i) => i.level === 'warn' && !isContentWarn(i.message));
  const shown = [...blocking, ...otherErrors, ...sceneWarns];

  const actionOf = (it: HealthIssue) => {
    if (it.panelId) return { label: tf('选中面板'), run: () => onLocatePanel(it.panelId!) };
    if (it.instanceId && /未落热点/.test(it.message)) {
      return { label: tf('补默认热点'), run: () => setHotspot(it.instanceId!, [0, 0, 0]) };
    }
    if (it.instanceId) return { label: tf('选中实例'), run: () => select(it.instanceId!, 'list') };
    if (/默认机位/.test(it.message)) return { label: tf('去底模页'), run: onGoBase };
    return null;
  };

  return (
    <div className="sp-prop">
      <div className="sp-prop__t">{tf('发布体检')}</div>
      <div className="sp-kv"><span>{tf('阻断项')}</span><b style={{ color: blocking.length ? 'var(--sp-err)' : 'var(--sp-ok)' }}>{blocking.length}</b></div>
      <div className="sp-kv"><span>{tf('其他风险')}</span><b>{otherErrors.length + sceneWarns.length}</b></div>
      <div className="sp-kv"><span>{tf('内容建议')}</span><b>{contentWarns.length}</b></div>

      {shown.length === 0 ? (
        <p className="sp-coord__hint" style={{ color: 'var(--sp-ok)' }}>{tf('阻断项检查通过，可发布到前台。')}</p>
      ) : (
        <div style={{ display: 'grid', gap: 6, marginTop: 8 }}>
          {shown.map((it, i) => {
            const act = actionOf(it);
            return (
              <div className="sp-health" data-level={it.publishBlocking ? 'block' : it.level} key={`${it.message}-${i}`}>
                <span className="sp-health__dot" />
                <span className="sp-health__msg">{it.message}</span>
                {act && (
                  <button type="button" className="sp-chipbtn" onClick={act.run}>{act.label}</button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {contentWarns.length > 0 && (
        <p className="sp-coord__hint" style={{ marginTop: 8 }}>
          {tf('另有内容文案/规格建议由旧编排器或模型管理维护；它们不阻断发布。')}
        </p>
      )}
    </div>
  );
}
