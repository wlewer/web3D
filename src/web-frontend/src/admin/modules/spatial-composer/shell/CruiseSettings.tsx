/**
 * 场景级「巡航」设置（右栏第三个页签）
 * —— 类型里已有的 speed / loop / intervalMs / orbitAfterPath / orbitDistance 全部给到入口；
 *    航点本身仍在底部时间轴打点/拖序/改机位。
 */
import { useComposer } from '../../scene-composer/store';
import type { CruiseConfig } from '../../scene-composer/types';
import { tf } from '@/i18n/dict';

const DEFAULT_CRUISE: CruiseConfig = { enabled: false, intervalMs: 4000, loop: true, mode: 'path', waypoints: [], speed: 1.5 };

export function CruiseSettings() {
  const { doc, commit } = useComposer();
  const cruise = doc.cruise ?? DEFAULT_CRUISE;
  const patch = (p: Partial<CruiseConfig>) =>
    commit((d) => ({ ...d, cruise: { ...(d.cruise ?? DEFAULT_CRUISE), ...p } }));
  const waypoints = cruise.waypoints ?? [];

  return (
    <>
      <div className="sp-prop">
        <div className="sp-prop__t">{tf('巡航')}</div>
        <div className="sp-field sp-field--inline">
          <label style={{ marginBottom: 0 }}>{tf('启用巡航')}</label>
          <button
            type="button" className="sp-toggle" role="switch"
            aria-checked={cruise.enabled} aria-pressed={cruise.enabled} aria-label={tf('启用巡航')}
            onClick={() => patch({ enabled: !cruise.enabled })}
          />
        </div>

        <div className="sp-field">
          <label>{tf('漫游方式')}</label>
          <div className="sp-seg">
            {([['path', tf('航点路径')], ['orbit', tf('商品环绕')]] as const).map(([v, l]) => (
              <button
                key={v} type="button" className={`sp-chipbtn${cruise.mode === v ? ' is-on' : ''}`}
                aria-pressed={cruise.mode === v} onClick={() => patch({ mode: v })}
              >{l}</button>
            ))}
          </div>
        </div>

        <div className="sp-field">
          <label>{tf('漫游速度（米/秒）')}</label>
          <input
            className="sp-input" type="number" min={0.2} max={5} step={0.1}
            key={`spd-${cruise.speed ?? 1.5}`}
            defaultValue={cruise.speed ?? 1.5}
            onBlur={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v)) patch({ speed: Math.min(5, Math.max(0.2, +v.toFixed(2))) });
            }}
            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
          />
        </div>

        <div className="sp-field">
          <label>{tf('航点停留（秒）')}</label>
          <input
            className="sp-input" type="number" min={0} max={600} step={0.5}
            key={`dwell-${cruise.intervalMs}`}
            defaultValue={Math.round((cruise.intervalMs ?? 4000) / 1000)}
            onBlur={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v)) patch({ intervalMs: Math.round(Math.min(600, Math.max(0, v)) * 1000) });
            }}
            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
          />
        </div>

        <div className="sp-field sp-field--inline">
          <label style={{ marginBottom: 0 }}>{tf('循环播放')}</label>
          <button
            type="button" className="sp-toggle" role="switch"
            aria-checked={cruise.loop !== false} aria-pressed={cruise.loop !== false} aria-label={tf('循环播放')}
            onClick={() => patch({ loop: cruise.loop === false })}
          />
        </div>

        {cruise.mode === 'path' && (
          <div className="sp-field sp-field--inline">
            <label style={{ marginBottom: 0 }}>{tf('走完进入商品环绕')}</label>
            <button
              type="button" className="sp-toggle" role="switch"
              aria-checked={cruise.orbitAfterPath !== false} aria-pressed={cruise.orbitAfterPath !== false} aria-label={tf('走完进入商品环绕')}
              onClick={() => patch({ orbitAfterPath: cruise.orbitAfterPath === false })}
            />
          </div>
        )}

        <div className="sp-field">
          <label>{tf('商品环绕半径（米，0=自动）')}</label>
          <input
            className="sp-input" type="number" min={0} max={100} step={0.1}
            key={`orb-${cruise.orbitDistance ?? 0}`}
            defaultValue={cruise.orbitDistance ?? 0}
            onBlur={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v)) patch({ orbitDistance: v > 0 ? Math.min(100, +v.toFixed(2)) : undefined });
            }}
            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
          />
        </div>

        <div className="sp-kv" style={{ marginTop: 8 }}>
          <span>{tf('航点')}</span>
          <b>{waypoints.length} 个</b>
        </div>
        <p className="sp-coord__hint">
          {cruise.mode === 'orbit'
            ? tf('商品环绕按模型实例顺序播放；要自定义路线请切「航点路径」并在底部时间轴打点。')
            : waypoints.length < 2
              ? tf('至少 2 个航点才能播放：在底部时间轴点「打点」记录当前机位。')
              : tf('底部时间轴可打点、拖序、改机位；每个航点的停留/FOV 在选中它后于右栏调整。')}
        </p>
      </div>
    </>
  );
}
