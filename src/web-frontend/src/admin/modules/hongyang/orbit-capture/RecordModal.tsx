// 录制设置弹框（交互对齐 dx.gl 的参数面板，但语义按用户定调收口）：
// ★ 只负责「调整并保存参数」，绝不触发抽帧。真正开拍只有底栏最左第一个「开始录制」按钮。
//
// 顶部两个页签：
//   3DGS —— 静态环绕抽帧：输出/质量/画幅/格式/帧率/视频/透明背景
//   4DGS —— 多机位阵列 + 时间轴 + 动态来源：4D 的最小素材单元是「一个时刻 × N 台固定相机」，
//            单相机无法重建 4D（4DV.ai 官方已澄清）。时间维度必须来自真实动态：
//            ① 骨骼动画 glTF（AnimationMixer 逐时刻确定性推进）
//            ② 程序化运动（无骨骼动画时的兜底，必须标记 motion_source: procedural）
//            ③ 静态 → 没有时间维度，开拍前拦住。
//
// ★ 布局铁律（v0.2.24）：弹框内**不允许出现任何滚动条**。
//   做法：① 参数一律用两列网格（label 左 / 胶囊右）在一屏内排完；
//         ② 机位清单内嵌但只在清单自身滚动；
//         ③ 兜底仍隐藏滚动条（scrollbar-width:none），极端小屏可滚但视觉上永远干净。
import { useEffect, useMemo, useState } from 'react';
import { Modal, Switch, InputNumber, Select, Tooltip } from 'antd';
import { SaveOutlined, PlusOutlined, DeleteOutlined, DownOutlined, RightOutlined, QuestionCircleOutlined, InfoCircleOutlined } from '@ant-design/icons';
import type { AspectRatio, CaptureOptions, ModelBounds } from './core/types';
import { aspectDims, estimateFrameBytes, humanBytes, MAX_FRAMES } from './core/extractor';
import type { RigCamera, RigLayout, RigSettings } from './core/rig';
import {
  buildRigCameras, defaultRig, nextRigCamera, RIG_COUNT_OPTIONS, RIG_DURATION_OPTIONS,
  RIG_MAX_FRAMES, RIG_TIMELINE_FPS_OPTIONS, RIG_TIER_OPTIONS, RIG_TOP_ELEV_OPTIONS, clampMomentsToFrames,
  domeTierCount, domeTierGap, rigMomentPlan,
} from './core/rig';
import type { MotionClip, MotionSettings, MotionSource } from './core/motion';
import { defaultMotion, MOTION_BOB_OPTIONS, MOTION_SPIN_OPTIONS, motionPeriodSec, preferredMotion } from './core/motion';
import { suggestFraming } from './core/framingPreset';

export type RecOutput = 'frames' | 'dataset';
/** 录制模式：3DGS 静态环绕 / 4DGS 多机位时序 */
export type RecMode = '3dgs' | '4dgs';
/**
 * 4D 导出方式：
 *   merged    —— 整个阵列打进一个数据集包（images/cam_XX/…）
 *   perCamera —— 每台相机各出一个独立数据集包（目录契约相同，方便逐视角训练/校验）
 */
export type RigExportMode = 'merged' | 'perCamera';

export interface RecSettings {
  mode: RecMode;
  output: RecOutput;
  height: number;
  aspect: AspectRatio;
  format: 'png' | 'jpeg';
  fps: number;
  /** 抽帧完成后自动合成视频 */
  video: boolean;
  /** 透明背景（仅 PNG 生效） */
  transparent: boolean;
  /** 4D 采集配置（mode === '4dgs' 时有效，其余情况保留上次编辑结果） */
  rig: RigSettings;
  /** 动态来源：4D 的时间维度由谁提供（骨骼动画 / 程序化 / 静态） */
  motion: MotionSettings;
  /** 4D 导出方式：合并包 / 每机位独立包 */
  exportMode: RigExportMode;
  /** 每机位独立包时，是否同时给每台机位合成一个视频 */
  camVideo: boolean;
}

const QUALITIES: { key: string; tKey: string; height: number }[] = [
  { key: 'sd', tKey: 'rec.qSD', height: 720 },
  { key: 'hd', tKey: 'rec.qHD', height: 1080 },
  { key: 'uhd', tKey: 'rec.q4K', height: 2160 },
];
const ASPECTS: AspectRatio[] = ['16:9', '1:1', '9:16'];
const FPS_OPTIONS = [25, 30, 50, 60];
const ELEV_OPTIONS = [0, 15, 30, 45];
/** dome 顶层俯仰档位（45 行业预设 / 60 采集指南上限 / 75 虚拟资产极点） */
const TOP_ELEV: number[] = [...RIG_TOP_ELEV_OPTIONS];
const TIER_OPTIONS: number[] = [...RIG_TIER_OPTIONS];

interface Props {
  open: boolean;
  estFrames: number;
  options: CaptureOptions;
  /** 上次保存的录制参数（再次打开弹框时回填，避免「保存后重开全变默认值」） */
  initial?: RecSettings;
  /** 当前浏览器视频编码能力 */
  videoSupport: { supported: boolean; label: string };
  /** 当前模型解析出的 glTF 动画片段（4D 骨骼动画来源） */
  motions: MotionClip[];
  /** 当前模型包围盒（4D 弹框内一键智能参数用；缺失则不显示智能条） */
  bounds?: ModelBounds | null;
  onClose: () => void;
  /** ★ 仅保存参数：保存后回到主界面，由底栏「开始录制」按这套参数开拍 */
  onSave: (s: RecSettings) => void;
  t: (k: string, vars?: Record<string, string | number>) => string;
}

function Pill({ active, children, onClick, title }: { active: boolean; children: React.ReactNode; onClick: () => void; title?: string }) {
  return (
    <button type="button" className={'oc-rec-pill' + (active ? ' is-active' : '')} onClick={onClick} title={title}>
      {children}
    </button>
  );
}

/**
 * 一行参数格：label 在左（定宽，保证两列纵向对齐），控件在右。
 * ★ 全宽格（is-wide）用于提示条/估算条这类不需要 label 的整行内容。
 */
function Cell({ label, wide, children }: { label?: string; wide?: boolean; children: React.ReactNode }) {
  return (
    <div className={'oc-rec-cell' + (wide ? ' is-wide' : '')}>
      {label && <span className="oc-rec-label">{label}</span>}
      <div className="oc-rec-ctl">{children}</div>
    </div>
  );
}

/** 4D 页签：动态来源 + 阵列 + 时间轴 + 机位清单（清单默认可点、内部滚动，弹框本身不出现滚动条） */
function RigPanel({
  rig, setRig, motion, setMotion, motions, height, exportMode, setExportMode,
  camVideo, setCamVideo, videoSupport, t, bounds, aspect, fovDeg,
}: {
  rig: RigSettings;
  setRig: (fn: (prev: RigSettings) => RigSettings) => void;
  motion: MotionSettings;
  setMotion: (fn: (prev: MotionSettings) => MotionSettings) => void;
  /** 当前模型解析出的 glTF 动画片段（0 段 → 骨骼动画不可用） */
  motions: MotionClip[];
  height: number;
  bounds?: ModelBounds | null;
  aspect: AspectRatio;
  fovDeg: number;
  /** 导出方式：合并数据集 / 每机位独立 */
  exportMode: RigExportMode;
  setExportMode: (m: RigExportMode) => void;
  /** 每机位独立包时是否同时出每机位视频 */
  camVideo: boolean;
  setCamVideo: (v: boolean) => void;
  videoSupport: { supported: boolean; label: string };
  t: Props['t'];
}) {
  // ★ 默认展开：用户要「一眼看到机位列表」；折叠只用于把空间让给参数区。
  // ★ 机位清单默认折叠（>8 台时占高且属高级编辑）；摘要行仍显示台数/层数/层距
  const [expanded, setExpanded] = useState(rig.cameraCount <= 8);
  const plan = rigMomentPlan(rig);
  const memText = useMemo(
    // 4D 估算必须跟随弹框内画幅：9:16 的像素量只有 16:9 的 56%，写死 16:9 会虚高
    () => humanBytes(estimateFrameBytes(aspectDims(aspect, height).w, height, plan.frames)),
    [aspect, height, plan.frames],
  );
  const heavy = plan.frames > 320;
  const noClip = motions.length === 0;
  // ★ 胶囊已覆盖常用档；只有点「自定义」或当前值不在档位里才显示输入框，避免重复控件
  const isCountPreset = (RIG_COUNT_OPTIONS as readonly number[]).includes(rig.cameraCount);
  const isDurationPreset = (RIG_DURATION_OPTIONS as readonly number[]).includes(rig.durationSec);
  const [customCount, setCustomCount] = useState(false);
  const [customDuration, setCustomDuration] = useState(false);

  // ★ 4D 一键智能：按弹框内「当前动态来源 + 画幅」即时计算，点一下把几何/时间轴全部填好
  const localSuggestion = useMemo(
    () => (bounds ? suggestFraming(bounds, fovDeg, aspect, motionPeriodSec(motion, motions)) : null),
    [bounds, aspect, motion, motions, fovDeg],
  );
  const rec = localSuggestion?.rig;
  // 当前配置是否已经等于推荐（自动填过/手动调到同一值）→ 只显示「已是推荐参数」，不再给无意义按钮
  const sameAsRecommended = !!rec
    && rig.layout === 'dome'
    && rig.cameraCount === rec.cameraCount
    && (rig.tierCount ?? 0) === rec.tierCount
    && rig.elevationDeg === rec.elevationDeg
    && (rig.elevationMaxDeg ?? 45) === rec.elevationMaxDeg
    && rig.timelineFps === rec.timelineFps
    && (!rec.moments || plan.moments === rec.moments);
  const applySmart = () => {
    const s = localSuggestion;
    if (!s) return;
    const r = s.rig;
    // 推荐时刻数受 480 帧硬上限约束（机位×时刻）；避免保存后才被静默截断
    const moments = r.moments ? clampMomentsToFrames(r.moments, r.cameraCount, RIG_MAX_FRAMES) : 0;
    const next: RigSettings = {
      ...rig,
      layout: 'dome',
      cameraCount: r.cameraCount,
      elevationDeg: r.elevationDeg,
      elevationMaxDeg: r.elevationMaxDeg,
      tierCount: r.tierCount,
      // 舞台手动半径优先保留
      radiusOverride: rig.radiusOverride && rig.radiusOverride > 0 ? rig.radiusOverride : r.radiusOverride,
      timelineFps: r.timelineFps,
      durationSec: moments
        ? Math.max(1, Math.round((moments / r.timelineFps) * 100) / 100)
        : rig.durationSec,
    };
    next.cameras = buildRigCameras('dome', next.cameraCount, next.elevationDeg, next.bandGapDeg, next.tierCount, next.elevationMaxDeg);
    setRig(() => next);
    setCustomCount(false);
    setCustomDuration(false);
  };

  /** 改布局/机位数都要重建阵列（自定义机位会被覆盖，故仅在改这两项时重建） */
  const rebuild = (layout: RigLayout, count: number) => {
    setRig((prev) => ({
      ...prev, layout, cameraCount: count,
      cameras: buildRigCameras(
        layout, count, prev.elevationDeg, prev.bandGapDeg,
        prev.tierCount, prev.elevationMaxDeg,
      ),
    }));
  };
  const patchCam = (id: string, patch: Partial<RigCamera>) => {
    setRig((prev) => ({ ...prev, cameras: prev.cameras.map((c) => (c.id === id ? { ...c, ...patch } : c)) }));
  };
  const removeCam = (id: string) => {
    setRig((prev) => ({ ...prev, cameras: prev.cameras.filter((c) => c.id !== id) }));
  };
  const addCam = () => {
    setRig((prev) => ({ ...prev, cameras: [...prev.cameras, nextRigCamera(prev.cameras, prev.elevationDeg)] }));
  };
  /** 切来源：骨骼动画但模型没 clip 时自动落到程序化，避免「选了却拍不出变化」 */
  const pickSource = (s: MotionSource) => setMotion((prev) => ({
    ...prev,
    source: s === 'skeletal' && noClip ? 'procedural' : s,
  }));

  return (
    <>
      {localSuggestion && (
        sameAsRecommended ? (
          <div className="oc-rec-smart is-ok">
            <span className="oc-rec-smart-ok">✓ {t('framing.rigIsRecommended')}</span>
          </div>
        ) : (
          <div className="oc-rec-smart">
            <div className="oc-rec-smart-txt">
              <span className="oc-rec-smart-title">{t('framing.rigTitle')}</span>
              <span className="oc-rec-smart-sum">
                {t('framing.rigLine', {
                  cams: localSuggestion.rig.cameraCount,
                  moments: localSuggestion.rig.moments ?? '—',
                  tiers: localSuggestion.rig.tierCount
                    ? t('framing.rigTiers', { v: localSuggestion.rig.tierCount })
                    : t('framing.tiersAuto'),
                  top: localSuggestion.rig.elevationMaxDeg,
                })}
              </span>
              <span className="oc-rec-smart-cur">
                {t('framing.rigCurrent', { cams: rig.cameraCount, moments: plan.moments })}
              </span>
            </div>
            <button type="button" className="oc-rec-smart-btn" onClick={applySmart}>{t('framing.rigAdopt')}</button>
          </div>
        )
      )}
      <div className="oc-rec-section">
        {/* 事实约束收进 "?" 图标（悬停显示全文）——大段文字占一整行太浪费（用户实测反馈） */}
        <div className="oc-rec-section-title">
          {t('rig.sectionMotion')}
          <Tooltip title={t('rig.facts')} placement="right">
            <QuestionCircleOutlined className="oc-rec-facts-q" />
          </Tooltip>
        </div>
        <div className="oc-rec-grid">
          {/* ① 动态来源：4D 的时间维度由谁提供 */}
          <Cell label={t('rig.motion')}>
            <div className="oc-rec-pills">
              <Pill active={motion.source === 'static'} onClick={() => pickSource('static')}>{t('rig.motionStatic')}</Pill>
              <Pill active={motion.source === 'skeletal'} onClick={() => pickSource('skeletal')}>{t('rig.motionSkeletal')}</Pill>
              <Pill active={motion.source === 'procedural'} onClick={() => pickSource('procedural')}>{t('rig.motionProc')}</Pill>
            </div>
          </Cell>

          {/* ② 骨骼动画：选 clip；无 clip 时给出去处（动态模型页签） */}
          {motion.source === 'skeletal' && (
            <Cell label={t('rig.clip')}>
              <Select
                size="small"
                style={{ width: '100%' }}
                value={Math.min(motion.clipIndex, motions.length - 1)}
                onChange={(v) => setMotion((p) => ({ ...p, clipIndex: Number(v) }))}
                options={motions.map((c) => ({
                  value: c.index,
                  label: `${c.name} · ${c.durationSec.toFixed(2)}s`,
                }))}
                placeholder={t('rig.noClip')}
                disabled={noClip}
              />
            </Cell>
          )}

          {/* ③ 程序化：自转速度 + 浮动幅度（离散档，避免调到训练侧不可用的程度） */}
          {motion.source === 'procedural' && (
            <>
              <Cell label={t('rig.spin')}>
                <div className="oc-rec-pills">
                  {MOTION_SPIN_OPTIONS.map((v) => (
                    <Pill key={v} active={motion.spinTurnsPerSec === v}
                      onClick={() => setMotion((p) => ({ ...p, spinTurnsPerSec: v }))}>
                      {/* ★ 文案不带 "/s"（label 已标注单位）——否则 4 档在半列宽里放不下会跨行（用户实测） */}
                      {v === 0 ? t('rig.off') : `${v}`}
                    </Pill>
                  ))}
                </div>
              </Cell>
              <Cell label={t('rig.bob')}>
                <div className="oc-rec-pills">
                  {MOTION_BOB_OPTIONS.map((v) => (
                    <Pill key={v} active={motion.bobAmpRatio === v}
                      onClick={() => setMotion((p) => ({ ...p, bobAmpRatio: v }))}>
                      {v === 0 ? t('rig.off') : `${(v * 100).toFixed(0)}%`}
                    </Pill>
                  ))}
                </div>
              </Cell>
            </>
          )}

          {/* 静态：明确告知 4D 不可执行，不做假入口 */}
          {motion.source === 'static' && (
            <Cell wide>
              <span className="oc-rec-warn">{t('rig.staticWarn')}</span>
            </Cell>
          )}
        </div>
      </div>

      {/* ② 阵列几何 + 时间轴：与动态来源分组，避免一屏参数混在一起 */}
      <div className="oc-rec-section">
        <div className="oc-rec-section-title">{t('rig.sectionArray')}</div>
        <div className="oc-rec-grid">
          <Cell label={t('rig.layout')}>
            <div className="oc-rec-pills">
              <Pill active={rig.layout === 'ring'} onClick={() => rebuild('ring', rig.cameraCount)}>{t('rig.layoutRing')}</Pill>
              <Pill active={rig.layout === 'dome'} onClick={() => rebuild('dome', rig.cameraCount)}>{t('rig.layoutDome')}</Pill>
            </div>
          </Cell>
          <Cell label={t('rig.count')}>
            {/* ★ 两行三列数字网格（用户定调：输入框一列、数字一列上下两行）：
                4/8/12 上行、16/24 + 自由输入下行；球体最低建议 8 台（写在 facts 提示里） */}
            <div className="oc-count-grid">
              {RIG_COUNT_OPTIONS.map((n) => (
                <Pill key={n} active={rig.cameraCount === n && !customCount}
                  onClick={() => { setCustomCount(false); rebuild(rig.layout, n); }}>{n}</Pill>
              ))}
              {/* ★ 自定义与输入框共用一个槽位：非预设值（如 10）直接显示输入框，不再额外占一行 */}
              {customCount || !isCountPreset ? (
                <InputNumber
                  size="small"
                  min={2}
                  max={128}
                  value={rig.cameraCount}
                  onChange={(v) => {
                    const n = Number(v ?? 0);
                    if (Number.isFinite(n) && n >= 2 && n <= 128) rebuild(rig.layout, n);
                  }}
                  className="oc-count-custom"
                  placeholder={t('rig.custom')}
                />
              ) : (
                <Pill active={false} onClick={() => setCustomCount(true)}>{t('rig.custom')}</Pill>
              )}
            </div>
          </Cell>
          {/* ★ 球体层数：显式一等参数（自动 / 2 / 3 / 4 / 5），与 3DGS 轨迹 tierCount 同一口径 */}
          {rig.layout === 'dome' && (
            <Cell label={t('rig.tierCount')}>
              <div className="oc-rec-pills">
                {TIER_OPTIONS.map((v) => (
                  <Pill key={v} active={(rig.tierCount ?? 0) === v}
                    onClick={() => setRig((p) => ({
                      ...p, tierCount: v,
                      cameras: buildRigCameras(
                        'dome', p.cameraCount, p.elevationDeg, p.bandGapDeg, v, p.elevationMaxDeg,
                      ),
                    }))}>
                    {v === 0 ? t('rig.tierAuto') : v}
                  </Pill>
                ))}
              </div>
            </Cell>
          )}
          {/* ★ 顶层俯仰：45=行业预设 / 60=采集指南上限 / 75=虚拟资产极点；旧实现会算到 85° 导致顶层圈塌缩 */}
          <Cell label={rig.layout === 'ring' ? t('rig.elev') : t('rig.topElev')}>
            <div className="oc-rec-pills">
              {(rig.layout === 'ring' ? ELEV_OPTIONS : TOP_ELEV).map((v) => (
                <Pill
                  key={v}
                  active={(rig.layout === 'ring' ? rig.elevationDeg : (rig.elevationMaxDeg ?? 45)) === v}
                  onClick={() => setRig((p) => (p.layout === 'ring'
                    ? { ...p, elevationDeg: v, cameras: buildRigCameras('ring', p.cameraCount, v, p.bandGapDeg) }
                    : { ...p, elevationMaxDeg: v, cameras: buildRigCameras('dome', p.cameraCount, p.elevationDeg, p.bandGapDeg, p.tierCount, v) }))}
                >
                  {v}°
                </Pill>
              ))}
            </div>
          </Cell>
          <Cell label={t('rig.duration')}>
            <div className="oc-rec-pills">
              {RIG_DURATION_OPTIONS.map((s) => (
                <Pill key={s} active={rig.durationSec === s && !customDuration}
                  onClick={() => { setCustomDuration(false); setRig((p) => ({ ...p, durationSec: s })); }}>{s}s</Pill>
              ))}
              {/* ★ 同一槽位二选一：自定义输入框替代「自定义」胶囊，避免多占一行 */}
              {customDuration || !isDurationPreset ? (
                <InputNumber
                  size="small"
                  min={1}
                  max={600}
                  value={rig.durationSec}
                  onChange={(v) => {
                    const n = Number(v ?? 0);
                    if (Number.isFinite(n) && n >= 1 && n <= 600) setRig((p) => ({ ...p, durationSec: n }));
                  }}
                  title={t('rig.durationHint')}
                  style={{ width: 58 }}
                  placeholder={t('rig.custom')}
                />
              ) : (
                <Pill active={false} onClick={() => setCustomDuration(true)}>{t('rig.custom')}</Pill>
              )}
            </div>
          </Cell>
          <Cell label={t('rig.timeline')}>
            <div className="oc-rec-pills">
              {RIG_TIMELINE_FPS_OPTIONS.map((f) => (
                <Pill key={f} active={rig.timelineFps === f} onClick={() => setRig((p) => ({ ...p, timelineFps: f }))}>{f}</Pill>
              ))}
            </div>
          </Cell>
          {/* ★ 阵列半径手动设定（舞台模式）：填米数则机位固定在该半径球面（忽略包围球推导） */}
          <Cell label={t('rig.radiusOv')}>
            <div className="oc-rec-pills">
              <Pill active={!(rig.radiusOverride && rig.radiusOverride > 0)}
                onClick={() => setRig((p) => ({ ...p, radiusOverride: 0 }))}>{t('rig.radiusAuto')}</Pill>
              <InputNumber
                size="small"
                min={3}
                max={80}
                value={rig.radiusOverride && rig.radiusOverride > 0 ? rig.radiusOverride : undefined}
                placeholder={t('rig.radiusUnit')}
                onChange={(v) => setRig((p) => ({ ...p, radiusOverride: Number(v ?? 0) }))}
                className="oc-count-custom"
              />
            </div>
          </Cell>
        </div>
      </div>

      {/* 机位清单：默认展开、内部滚动（弹框主体不滚动，只在清单里滚） */}
      <div className="oc-rec-section">
        <div className="oc-rig-list-head">
          <button type="button" className="oc-rig-toggle" onClick={() => setExpanded((v) => !v)}>
            {expanded ? <DownOutlined /> : <RightOutlined />}
            {t('rig.camList', { n: plan.cams, total: rig.cameras.length })}
          </button>
          {/* ★ 层数 / 层距只读一览：层距是层数与俯仰范围的派生量，不开放编辑（避免双真源） */}
          {rig.layout === 'dome' && (
            <Tooltip title={t('rig.tierGapHint')} placement="top">
              <span className="oc-rig-tier-badge">
                {t('rig.tierInfo', {
                  n: domeTierCount(rig.cameraCount, rig.tierCount),
                  g: domeTierGap(
                    rig.cameraCount, rig.elevationDeg, rig.bandGapDeg,
                    rig.tierCount, rig.elevationMaxDeg,
                  ).toFixed(0),
                })}
              </span>
            </Tooltip>
          )}
          <button type="button" className="oc-rig-add" onClick={addCam}>
            <PlusOutlined /> {t('rig.addCam')}
          </button>
        </div>
        {expanded && (
          <div className="oc-rig-list">
            <div className="oc-rig-row oc-rig-row--head">
              <span>{t('rig.camId')}</span>
              <span>{t('rig.az')}</span>
              <span>{t('rig.el')}</span>
              <span>{t('rig.dist')}</span>
              <span />
            </div>
            {rig.cameras.map((c) => (
              <div className={'oc-rig-row' + (c.enabled ? '' : ' is-off')} key={c.id}>
                <button
                  type="button"
                  className="oc-rig-id"
                  title={t('rig.toggleCam')}
                  onClick={() => patchCam(c.id, { enabled: !c.enabled })}
                >
                  {c.id}
                </button>
                <InputNumber size="small" min={0} max={359} step={5} value={c.azimuthDeg}
                  onChange={(v) => patchCam(c.id, { azimuthDeg: Number(v ?? 0) })} />
                <InputNumber size="small" min={-89} max={89} step={5} value={c.elevationDeg}
                  onChange={(v) => patchCam(c.id, { elevationDeg: Number(v ?? 0) })} />
                <InputNumber size="small" min={0.5} max={3} step={0.1} value={c.distanceScale}
                  onChange={(v) => patchCam(c.id, { distanceScale: Number(v ?? 1) })} />
                <button type="button" className="oc-rig-del" title={t('rig.removeCam')} onClick={() => removeCam(c.id)}>
                  <DeleteOutlined />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 估算条里顺带放「导出方式」+ ⓘ 提示：单行排完，ⓘ 绝不跨行（用户实测反馈） */}
      <div className={'oc-rec-est' + (heavy ? ' is-heavy' : '')}>
        <span className="oc-est-pills">
          <Pill active={exportMode === 'merged'} onClick={() => setExportMode('merged')}>{t('rig.exportMerged')}</Pill>
          <Pill active={exportMode === 'perCamera'} onClick={() => setExportMode('perCamera')}>{t('rig.exportPerCam')}</Pill>
          {exportMode === 'perCamera' && (
            <button
              type="button"
              className={'oc-rec-pill' + (camVideo ? ' is-active' : '')}
              disabled={!videoSupport.supported}
              title={videoSupport.supported ? t('rig.camVideoHint') : t('msg.videoUnsupported')}
              onClick={() => setCamVideo(!camVideo)}
            >
              {t('rig.camVideo')}
            </button>
          )}
        </span>
        <span className="oc-est-text">
          <span className="oc-est-msg">
            {exportMode === 'perCamera'
              ? t('rig.perCamEst', { cams: plan.cams, moments: plan.moments })
              : t('rig.total', { cams: plan.cams, moments: plan.moments, frames: plan.frames })}
            {' · '}{t('rec.memory', { v: memText })}
          </span>
          {/* 边界提示收进 ⓘ（悬停显示全文）：与估算文字绑死在一个 nowrap 组里，永不单独跨行 */}
          <Tooltip
            title={plan.truncated
              ? t('rig.truncated', { n: RIG_MAX_FRAMES })
              : exportMode === 'perCamera'
                ? t('rig.perCamHint')
                : motion.source === 'procedural'
                  ? t('rig.procHint')
                  : motion.source === 'skeletal'
                    ? t('rig.skeletalHint')
                    : t('rig.staticWarn')}
            placement="topRight"
          >
            <InfoCircleOutlined className={'oc-rec-hint-q' + (plan.truncated ? ' is-warn' : '')} />
          </Tooltip>
        </span>
      </div>
    </>
  );
}

export function RecordModal({ open, estFrames, options, initial, videoSupport, motions, bounds, onClose, onSave, t }: Props) {
  const [mode, setMode] = useState<RecMode>(initial?.mode ?? '3dgs');
  const [output, setOutput] = useState<RecOutput>(initial?.output ?? 'frames');
  const [height, setHeight] = useState(initial?.height ?? options.captureHeight);
  const [aspect, setAspect] = useState<AspectRatio>(initial?.aspect ?? options.aspect);
  const [format, setFormat] = useState<'png' | 'jpeg'>(initial?.format ?? options.format ?? 'png');
  const [fps, setFps] = useState(initial?.fps ?? options.fps ?? 30);
  const [video, setVideo] = useState(initial?.video ?? false);
  const [transparent, setTransparent] = useState(initial?.transparent ?? options.transparent ?? false);
  const [rig, setRigState] = useState<RigSettings>(initial?.rig ?? defaultRig());
  const [motion, setMotionState] = useState<MotionSettings>(initial?.motion ?? defaultMotion());
  // 4D 导出方式：默认「每机位独立」——用户要的就是「每台相机一个素材包」，
  // 合并包仍保留（试训/归档时一个文件更省事）
  const [exportMode, setExportMode] = useState<RigExportMode>(initial?.exportMode ?? 'perCamera');
  const [camVideo, setCamVideo] = useState(initial?.camVideo ?? false);

  // 每次打开时回填「上次保存的参数」（视频/数据集开关不在全局 options 里，必须单独回填）
  useEffect(() => {
    if (!open) return;
    setMode(initial?.mode ?? '3dgs');
    setOutput(initial?.output ?? 'frames');
    setHeight(initial?.height ?? options.captureHeight);
    setAspect(initial?.aspect ?? options.aspect);
    setFormat(initial?.format ?? options.format ?? 'png');
    setFps(initial?.fps ?? options.fps ?? 30);
    setVideo(initial?.video ?? false);
    setTransparent(initial?.transparent ?? options.transparent ?? false);
    setRigState(initial?.rig ?? defaultRig());
    setMotionState(initial?.motion ?? defaultMotion());
    setExportMode(initial?.exportMode ?? 'perCamera');
    setCamVideo(initial?.camVideo ?? false);
  }, [open, initial, options]);

  const setRig = (fn: (prev: RigSettings) => RigSettings) => setRigState((prev) => fn(prev));
  const setMotion = (fn: (prev: MotionSettings) => MotionSettings) => setMotionState((prev) => fn(prev));

  const dims = aspectDims(aspect, height);
  // ★ 内存估算跟随弹框内所选分辨率（切 4K 立刻变大），而非页面全局的旧值
  const memText = useMemo(() => {
    const d = aspectDims(aspect, height);
    return humanBytes(estimateFrameBytes(d.w, d.h, Math.min(estFrames, MAX_FRAMES)));
  }, [aspect, height, estFrames]);

  // 环绕时长估算：单帧 ≈ (0.12s 固定开销 + 分辨率缩放的渲染/编码开销)，另加缩略图/转 Blob
  const perFrameSec = 0.14 + (height / 720) * 0.12;
  const totalSec = Math.max(1, Math.round(estFrames * perFrameSec));
  const estTimeText = totalSec >= 60 ? `${Math.floor(totalSec / 60)}m${totalSec % 60}s` : `${totalSec}s`;

  // ★ 条件渲染而非只切 open：视口持续 WebGL 渲染时 antd 的关闭动画（依赖 rAF/transitionend）
  //   可能长时间卡住，遮罩不撤 → 挡住底栏、吞掉后续下载事件。卸载组件可让关闭瞬时生效。
  if (!open) return null;

  const submit = () => {
    onSave({
      mode, output, height, aspect, format, fps, video,
      transparent: transparent && format === 'png',
      rig,
      motion,
      // 3DGS 页签保存时也把 4D 导出方式带上（保留上次选择），切回 4D 不用重设
      exportMode,
      camVideo: exportMode === 'perCamera' ? camVideo : false,
    });
  };

  return (
    <>
      <Modal
        open
        onCancel={onClose}
        footer={null}
        // ★ 宽度固定：切 3DGS/4DGS 页签时弹框不跳宽（跳宽本身就是"乱"的一大来源）
        width={560}
        wrapClassName="oc-rec-wrap"
        // ★ §41：居中显示（原 top:5vh 偏上，遮挡顶部画幅胶囊面板 —— 用户实测反馈）
        centered
        maskClosable
        // ★ 顶部「录制设置」标题栏去掉（用户实测：浪费一整行）——页签直接顶到最上面，
        //   关闭 X 仍保留；各页签/按钮的语义已自解释
        title={undefined}
        // ★ 关闭过渡动画：视口持续 WebGL 渲染时，antd 的 zoom/淡入动画依赖 rAF 推进，
        //   会卡在中间帧 —— 表现为弹框一直"抖"、按钮位置不稳定（真人也会点飘）。
        //   工具型面板不需要动效，直接瞬时出现最稳。
        transitionName=""
        maskTransitionName=""
      >
        <div className="oc-rec-body">
          {/* 顶部页签：3DGS / 4DGS */}
          <div className="oc-rec-tabs" role="tablist">
            <button
              type="button" role="tab" aria-selected={mode === '3dgs'}
              className={'oc-rec-tab' + (mode === '3dgs' ? ' is-active' : '')}
              onClick={() => setMode('3dgs')}
            >
              {t('rec.tab3d')}
              <span className="oc-rec-tab-sub">{t('rec.tab3dSub')}</span>
            </button>
            <button
              type="button" role="tab" aria-selected={mode === '4dgs'}
              className={'oc-rec-tab' + (mode === '4dgs' ? ' is-active' : '')}
              onClick={() => {
                setMode('4dgs');
                // 首次进 4D 页签：自动选一个能真正产出时间变化的来源（有 clip 用骨骼动画，否则程序化）
                setMotionState((prev) => (prev.source === 'static' ? preferredMotion(motions) : prev));
              }}
            >
              {t('rec.tab4d')}
              <span className="oc-rec-tab-sub">{t('rec.tab4dSub')}</span>
            </button>
          </div>

          {/* 画质与输出：两个页签共用（4D 也是同一套出帧参数）。
              ★ 一行三组内联（去独立 label 列，用户实测"质量/格式那栏浪费"）：
                质量 | 画幅 | 格式 各带一个 10px 小标题与 pills 同行，挤不进自动换行 */}
          <div className="oc-rec-section">
            <div className="oc-rec-section-title">
              {t('rec.sectionQuality')}
              {/* ★ §38 画质护栏：训练素材只往上不往下——PNG 无损/HD 起步/自动取景不降分辨率 */}
              <Tooltip title={t('rec.qualityGuard')} placement="top">
                <InfoCircleOutlined className="oc-rec-hint-q" />
              </Tooltip>
            </div>
            <div className="oc-quality-inline">
              <div className="oc-q-group">
                <span className="oc-q-label">{t('rec.quality')}</span>
                <div className="oc-rec-pills">
                  {QUALITIES.map((q) => (
                    <Pill key={q.key} active={height === q.height} onClick={() => setHeight(q.height)}
                      title={q.height >= 2160 ? t('rec.q4KHint') : undefined}>{t(q.tKey)}</Pill>
                  ))}
                </div>
              </div>
              <div className="oc-q-group">
                <span className="oc-q-label">{t('rec.aspect')}</span>
                <div className="oc-rec-pills">
                  {ASPECTS.map((a) => (
                    <Pill key={a} active={aspect === a} onClick={() => setAspect(a)}>{a}</Pill>
                  ))}
                </div>
              </div>
              <div className="oc-q-group">
                <span className="oc-q-label">{t('rec.format')}</span>
                <div className="oc-rec-pills">
                  <Pill active={format === 'png'} onClick={() => setFormat('png')}>PNG</Pill>
                  <Pill active={format === 'jpeg'} onClick={() => setFormat('jpeg')} title={t('rec.jpegHint')}>JPEG</Pill>
                </div>
              </div>
            </div>
            {(format === 'jpeg' || height >= 2160) && (
              <div className="oc-rec-warn">
                {format === 'jpeg' ? t('rec.jpegHint') : t('rec.q4KHint')}
              </div>
            )}
            {/* 输出只在 3DGS 有意义；4D 的产出由「N 台 × 时刻」决定 */}
            {mode === '3dgs' && (
              <div className="oc-quality-inline">
                <div className="oc-q-group">
                  <span className="oc-q-label">{t('rec.output')}</span>
                  <div className="oc-rec-pills">
                    <Pill active={output === 'frames'} onClick={() => setOutput('frames')}>{t('rec.frames')}</Pill>
                    <Pill active={output === 'dataset'} onClick={() => setOutput('dataset')}>{t('rec.dataset')}</Pill>
                  </div>
                </div>
              </div>
            )}
          </div>

          {mode === '3dgs' ? (
            <>
              <div className="oc-rec-section">
                <div className="oc-rec-section-title">{t('rec.sectionCapture')}</div>
                <div className="oc-rec-grid">
                  <Cell label={t('rec.fps')}>
                    <div className="oc-rec-pills">
                      {FPS_OPTIONS.map((f) => (
                        <Pill key={f} active={fps === f} onClick={() => setFps(f)}>{f}</Pill>
                      ))}
                    </div>
                  </Cell>
                  <Cell label={t('rec.video')}>
                    <div className="oc-rec-switch">
                      <Switch size="small" checked={video} disabled={!videoSupport.supported} onChange={setVideo} />
                      <span className="oc-rec-sub">{videoSupport.supported ? videoSupport.label : t('msg.videoUnsupported')}</span>
                    </div>
                  </Cell>
                  <Cell label={t('rec.alpha')}>
                    <div className="oc-rec-switch">
                      <Switch size="small" checked={transparent && format === 'png'} disabled={format !== 'png'} onChange={setTransparent} />
                      <span className="oc-rec-sub">{t('rec.alphaHint')}</span>
                    </div>
                  </Cell>
                </div>
              </div>

              <div className={'oc-rec-est' + (height >= 2160 ? ' is-heavy' : '')}>
                <span className="oc-est-text">
                  <span className="oc-est-msg">
                    {t('rec.est', { n: estFrames, w: dims.w, h: dims.h })} · ≈{estTimeText} · {t('rec.memory', { v: memText })}
                  </span>
                  <Tooltip title={height >= 2160 ? t('rec.heavyHint') : (output === 'dataset' ? t('rec.datasetHint') : t('rec.fpsHint'))} placement="topRight">
                    <InfoCircleOutlined className="oc-rec-hint-q" />
                  </Tooltip>
                </span>
              </div>
            </>
          ) : (
            <RigPanel rig={rig} setRig={setRig} motion={motion} setMotion={setMotion}
              motions={motions} height={height} bounds={bounds} aspect={aspect} fovDeg={options.fovDeg ?? 50}
              exportMode={exportMode} setExportMode={setExportMode}
              camVideo={camVideo} setCamVideo={setCamVideo}
              videoSupport={videoSupport} t={t} />
          )}

          <div className="oc-rec-actions">
            <button type="button" className="oc-rec-cancel" onClick={onClose}>{t('common.cancel')}</button>
            <button type="button" className="oc-rec-start" onClick={submit}>
              {/* ★ 两个页签统一「保存设置」（用户定调：底部保存按钮统一） */}
              <SaveOutlined /> {t('rec.save')}
            </button>
          </div>
        </div>
      </Modal>
    </>
  );
}
