// 环绕采集界面外壳：左栏（图标条）/ 顶胶囊（画幅+网格+全屏）/ 底栏（开始录制+设置+预览+环绕+暂停+列表）。
// 风格对齐官方 dx.gl：深色视口 + 浮动圆角胶囊 + 图标为主 + 悬浮提示。
// ★ 交互定调：底栏最左第一个「开始录制」才是唯一开拍入口；齿轮只开参数弹框（保存，不录制）。
import type { ReactNode } from 'react';
import { Tooltip } from 'antd';
import {
  AimOutlined, BgColorsOutlined, BoxPlotOutlined, DatabaseOutlined, DownloadOutlined,
  FullscreenOutlined, EyeOutlined, EyeInvisibleOutlined, GlobalOutlined,
  Loading3QuartersOutlined,
  PauseCircleOutlined, PlayCircleOutlined, StopFilled,
  RadarChartOutlined, SettingOutlined, UnorderedListOutlined, BorderOutlined, RedoOutlined,
} from '@ant-design/icons';
import type { AspectRatio } from './core/types';

export type TabKey = 'model' | 'trajectory' | 'quality' | 'output' | 'display';

interface IconBtnProps {
  active?: boolean;
  title: string;
  onClick?: () => void;
  children: ReactNode;
}
function IconBtn({ active, title, onClick, children, disabled }: IconBtnProps & { disabled?: boolean }) {
  return (
    <Tooltip title={title} placement="right">
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        className="oc-iconbtn"
        style={{ borderColor: active ? '#e5484d' : 'transparent', color: active ? '#e5484d' : '#c7d0da' }}
      >
        {children}
      </button>
    </Tooltip>
  );
}

export function LeftRail({ active, onChange, t, locked, extra }: { active: TabKey; onChange: (k: TabKey) => void; t: (k: string) => string; locked?: boolean; extra?: ReactNode }) {
  const items: { key: TabKey; icon: ReactNode; label: string }[] = [
    { key: 'model', icon: <BoxPlotOutlined />, label: t('rail.model') },
    { key: 'trajectory', icon: <AimOutlined />, label: t('rail.trajectory') },
    { key: 'quality', icon: <BgColorsOutlined />, label: t('rail.quality') },
    { key: 'output', icon: <DownloadOutlined />, label: t('rail.output') },
    { key: 'display', icon: <EyeOutlined />, label: t('rail.display') },
  ];
  return (
    <div className="oc-leftrail">
      {items.map((it) => (
        <IconBtn key={it.key} active={active === it.key} disabled={locked}
          title={locked ? `${it.label} · ${t('msg.locked')}` : it.label} onClick={() => onChange(it.key)}>
          {it.icon}
        </IconBtn>
      ))}
      {extra}
    </div>
  );
}

export function TopCapsule(props: {
  aspect: AspectRatio;
  onAspect: (a: AspectRatio) => void;
  gridOn: boolean;
  onGrid: (v: boolean) => void;
  onFit: () => void;
  onFullscreen: () => void;
  /** 模型自转（程序化动态来源）：默认关；针对表针这类局部动态资产 */
  spinOn: boolean;
  onSpinToggle: () => void;
  /** ★ 红外感应：点击画布机位查看其拍摄范围（视锥高亮），核对取景覆盖是否全面 */
  irOn: boolean;
  onIrToggle: () => void;
  t: (k: string) => string;
}) {
  const { aspect, onAspect, gridOn, onGrid, onFit, onFullscreen, spinOn, onSpinToggle, irOn, onIrToggle, t } = props;
  return (
    <div className="oc-topcap">
      <div className="oc-cap-group">
        {(['16:9', '1:1', '9:16'] as AspectRatio[]).map((a) => (
          <button
            key={a}
            type="button"
            className="oc-cap-pill"
            style={{ background: aspect === a ? '#2a3340' : 'transparent', color: aspect === a ? '#fff' : '#9fb0c0' }}
            onClick={() => onAspect(a)}
          >
            {a}
          </button>
        ))}
      </div>
      <div className="oc-cap-sep" />
      <Tooltip title={t('top.fit')}>
        <button type="button" className="oc-cap-icon" style={{ color: '#9fb0c0' }} onClick={onFit}>
          <AimOutlined />
        </button>
      </Tooltip>
      <Tooltip title={t('top.grid')}>
        <button
          type="button"
          className="oc-cap-icon"
          style={{ color: gridOn ? '#4da3ff' : '#9fb0c0' }}
          onClick={() => onGrid(!gridOn)}
        >
          <BorderOutlined />
        </button>
      </Tooltip>
      <Tooltip title={t('top.spin')}>
        <button
          type="button"
          className="oc-cap-icon"
          style={{ color: spinOn ? '#4da3ff' : '#9fb0c0' }}
          onClick={onSpinToggle}
        >
          <RedoOutlined />
        </button>
      </Tooltip>
      {/* ★ 红外感应：琥珀橙点亮 = 可点击机位查看拍摄范围；与蓝色预览/红色录制语义区分 */}
      <Tooltip title={t('top.ir')}>
        <button
          type="button"
          className="oc-cap-icon"
          style={{ color: irOn ? '#ff8c1a' : '#9fb0c0' }}
          onClick={onIrToggle}
        >
          <RadarChartOutlined />
        </button>
      </Tooltip>
      <Tooltip title={t('top.fullscreen')}>
        <button type="button" className="oc-cap-icon" style={{ color: '#9fb0c0' }} onClick={onFullscreen}>
          <FullscreenOutlined />
        </button>
      </Tooltip>
    </div>
  );
}

export function BottomBar(props: {
  /**
   * ★ 环绕方式三态快捷切换（§35：平面/多层/全包裹三个图标直接点，不用跑去右侧面板）：
   *   与右侧「轨迹」面板读写同一个真源 —— 3DGS=wayOfTraj(traj) / 4DGS=wayFromLayout(阵列形状)，
   *   切换走同一 applyWay，不存在"两处改、枚举不一致"。
   */
  capMode: 'plane' | 'layered' | 'full';
  onWayChange: (w: 'plane' | 'layered' | 'full') => void;
  /** 4D 模式只有 平面/全包裹 两种阵列形状，隐藏「多层环绕」 */
  showLayered: boolean;
  previewing: boolean;
  onPreviewToggle: () => void;
  recording: boolean;
  /** ★ 唯一开拍入口：底栏最左第一个按钮 */
  onRecordToggle: () => void;
  /** 仅打开录制参数弹框（保存，不录制） */
  onOpenSettings: () => void;
  paused: boolean;
  onPauseToggle: () => void;
  done: number;
  total: number;
  etaSec: number;
  el: number;
  az: number;
  /** 4D 录制中的「时刻 m/n」：让主画布上模型姿态的逐时刻变化有明确解释 */
  momentText?: string;
  /** 自动取景预检等前置阶段提示，避免 0/total 被误判为卡死 */
  statusText?: string;
  onOpenFrames: () => void;
  t: (k: string) => string;
}) {
  const {
    capMode, onWayChange, showLayered, previewing, onPreviewToggle, recording, onRecordToggle, onOpenSettings,
    paused, onPauseToggle, done, total, etaSec, el, az, momentText, statusText, onOpenFrames, t,
  } = props;
  const pct = total > 0 ? Math.min(100, (done / total) * 100) : 0;
  const etaText = etaSec >= 60 ? `${Math.floor(etaSec / 60)}m${etaSec % 60}s` : `${etaSec}s`;
  // Tooltip 与原生 title 共用同一文案（title 兼作探针可读属性，勿删）
  const recordTip = recording ? t('bar.stop') : t('bar.record');
  // 三态方式图标文案（与轨迹面板三按钮逐字同源）
  const wayTips: Record<string, string> = {
    plane: t('traj.wayPlane'),
    layered: t('traj.wayLayered'),
    full: t('traj.wayFull'),
  };
  return (
    <div className="oc-bottombar">
      {/* 抽帧执行进度条：蓝色 = 已执行的抽帧，贴在底栏顶边 */}
      {recording && <div className="oc-bb-progress" style={{ width: `${pct}%` }} />}

      {/* ① 最左第一个：开始录制 / 停止（唯一触发抽帧的按钮）。
          ★ 图标化（用户定调）：红色实心带圈圆点 / 红色实心停止，名称悬停显示 —— 与底栏其他图标统一 */}
      <Tooltip title={recordTip}>
        <button
          type="button"
          className={'oc-bb-start' + (recording ? ' is-recording' : '')}
          title={recordTip}
          onClick={onRecordToggle}
        >
          {recording ? <StopFilled /> : <span className="oc-bb-dot" />}
        </button>
      </Tooltip>

      {/* ② 录制设置：只保存参数，绝不自动开拍 */}
      <Tooltip title={t('bar.settings')}>
        <button type="button" className="oc-bb-btn" onClick={onOpenSettings} style={{ color: '#c7d0da' }}>
          <SettingOutlined />
        </button>
      </Tooltip>
      <div className="oc-bb-sep" />

      {/* ③ 预览轨迹：第三人称观察不动，蓝色采集相机绕行 */}
      <Tooltip title={previewing ? t('bar.previewStop') : t('bar.preview')}>
        <button type="button" className="oc-bb-btn" onClick={onPreviewToggle} style={{ color: previewing ? '#4da3ff' : '#c7d0da' }}>
          {previewing ? <EyeInvisibleOutlined /> : <EyeOutlined />}
        </button>
      </Tooltip>
      <div className="oc-cap-group">
        {([
          { key: 'plane', icon: <Loading3QuartersOutlined /> },
          { key: 'layered', icon: <DatabaseOutlined /> },
          { key: 'full', icon: <GlobalOutlined /> },
        ] as { key: 'plane' | 'layered' | 'full'; icon: ReactNode }[])
          .filter((w) => w.key !== 'layered' || showLayered)
          .map((w) => (
            <Tooltip key={w.key} title={wayTips[w.key]}>
              <button
                type="button"
                className={'oc-cap-icon' + (capMode === w.key ? ' is-active' : '')}
                title={wayTips[w.key]}
                disabled={recording}
                style={{ color: capMode === w.key ? '#4da3ff' : '#c7d0da', fontSize: 15 }}
                onClick={() => onWayChange(w.key)}
              >
                {w.icon}
              </button>
            </Tooltip>
          ))}
      </div>
      <div className="oc-bb-sep" />

      {/* ④ 暂停 / 继续：带圈图标，语义明确不与预览/开始混淆 */}
      {recording && (
        <Tooltip title={paused ? t('bar.resume') : t('bar.pause')}>
          <button type="button" className="oc-bb-btn oc-bb-pause" onClick={onPauseToggle} style={{ color: paused ? '#4da3ff' : '#c7d0da' }}>
            {paused ? <PlayCircleOutlined /> : <PauseCircleOutlined />}
          </button>
        </Tooltip>
      )}
      <span className="oc-bb-count">{done}/{total}</span>
      {recording && (
        <span className="oc-bb-meta">
          {statusText ? `${statusText} · ` : ''}{momentText ? `${momentText} · ` : ''}{t('bar.eta')} {etaText} · EL {el.toFixed(0)}° · AZ {az.toFixed(0)}°{paused ? ` · ${t('bar.paused')}` : ''}
        </span>
      )}
      {/* ⑤ 抽帧列表：列表图标（不用 ExpandOutlined 那种放大窗口的观感） */}
      <Tooltip title={t('bar.frames')}>
        <button type="button" className="oc-bb-btn" onClick={onOpenFrames} style={{ color: '#c7d0da' }}>
          <UnorderedListOutlined />
        </button>
      </Tooltip>
    </div>
  );
}
