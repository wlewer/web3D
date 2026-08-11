import React, { useMemo } from 'react';
import { Tag, Tooltip } from 'antd';

// ─── 类型 ─────────────────────────────────────────────
interface TrainingPhaseBarProps {
  phase?: string;
  status?: string;
  stepInfo?: string; // "3915/7000"
  totalIters?: number;
}

type PhaseKey = 'colmap_feature' | 'colmap_matcher' | 'colmap_mapper' | 'training' | 'done' | 'failed';

// ─── 阶段定义（与参考 HTML stepsData 完全一致）─────
const PHASES = [
  { key: 'colmap_feature' as PhaseKey, label: '特征', full: 'COLMAP 特征点提取', desc: '对输入图像提取 SIFT 特征点并生成描述子。' },
  { key: 'colmap_matcher' as PhaseKey, label: '匹配', full: 'COLMAP 特征匹配', desc: '基于特征描述子，对多帧图像进行全局匹配。' },
  { key: 'colmap_mapper' as PhaseKey,   label: '稀疏', full: 'COLMAP 稀疏重建', desc: '计算相机位姿，生成初步的三维稀疏点云。' },
  { key: 'training' as PhaseKey,        label: '训练', full: 'OpenSplat 模型训练', desc: '基于 3D Gaussian Splatting 算法进行神经网络训练。' },
  { key: 'done' as PhaseKey,            label: '完成', full: '训练已完成',       desc: '所有阶段执行完毕，模型成果已就绪。' },
] as const;

// ─── 阶段解析（优先级：status > opensplat phase > stepInfo 兜底 > phase 子串 > 默认）──
function resolveCurrentPhase(phase?: string, status?: string, stepInfo?: string): PhaseKey {
  if (status === 'completed') return 'done';
  if (status === 'failed' || status === 'error' || status === 'cancelled') return 'failed' as PhaseKey;
  // P1: 后端 phase 字段以 opensplat 开头 → 训练阶段
  if (phase && phase.startsWith('opensplat')) return 'training';
  // P2: ★ 兜底：step_info 含 X/Y 格式 → 训练阶段（允许前后有空格/其他字符）
  if (stepInfo) {
    const trimmed = stepInfo.trim();
    if (/^\d+\/\d+$/.test(trimmed)) return 'training';
    // 更宽松：只要包含 X/Y 格式就判定为训练
    if (/\b(\d+)\/(\d+)\b/.test(stepInfo)) return 'training';
  }
  // P3: 后端返回了 phase 字段，按 COLMAP 子阶段匹配
  if (!phase) return 'colmap_feature';
  if (phase.startsWith('colmap:feature')) return 'colmap_feature';
  if (phase.startsWith('colmap:exhaustive') || phase.startsWith('colmap:match')) return 'colmap_matcher';
  if (phase.startsWith('colmap:mapper') || phase.startsWith('colmap:sparse')) return 'colmap_mapper';
  if (phase.startsWith('opensplat')) return 'training';
  return 'colmap_feature';
}

// ─── 解析步数 ───────────────────────────────────────
function parseStepInfo(stepInfo?: string): { current: number; total: number } {
  if (!stepInfo) return { current: 0, total: 0 };
  const m = stepInfo.match(/^(\d+)\/(\d+)$/);
  if (!m) return { current: 0, total: 0 };
  return { current: parseInt(m[1], 10), total: parseInt(m[2], 10) };
}

// ─── 组件 ───────────────────────────────────────────
const TrainingPhaseBar: React.FC<TrainingPhaseBarProps> = ({ phase, status, stepInfo, totalIters }) => {
  const currentKey = resolveCurrentPhase(phase, status, stepInfo);
  const isFinished = currentKey === 'done' || currentKey === 'failed';
  const activeIdx = isFinished ? -1 : PHASES.findIndex(p => p.key === currentKey);

  // 步数解析
  const { current: stepCount, total: stepTotal } = parseStepInfo(stepInfo);
  const effectiveTotal = stepTotal > 0 ? stepTotal : (totalIters || 0);

  // 整体百分比计算（与参考 HTML updateStatus 逻辑完全一致）
  const globalPercent = useMemo(() => {
    if (isFinished) return 100;
    if (activeIdx < 0) return 0;

    let localPct = 0;
    if (currentKey === 'training' && effectiveTotal > 0) {
      localPct = (stepCount / effectiveTotal) * 100;
    } else if (activeIdx < 3) {
      // COLMAP 三阶段各占约 20%（共 60%），训练占 40%
      localPct = ((activeIdx + 1) / 3) * 60;
    } else {
      localPct = 100;
    }
    // 每阶段基础权重 20%，训练阶段额外叠加内部进度
    const base = (Math.min(activeIdx, 4)) * (100 / PHASES.length);
    const intra = (localPct / 100) * (100 / PHASES.length);
    return Math.min(base + intra, 100);
  }, [isFinished, activeIdx, currentKey, stepCount, effectiveTotal]);

  // 训练进度条百分比
  const trainingPct = effectiveTotal > 0 ? (stepCount / effectiveTotal) * 100 : 0;
  const isTrainingComplete = currentKey === 'training' && trainingPct >= 100;

  return (
    <div className="os-phase-bar">
      {/* 头部：标题 + 整体进度 Tag */}
      <div className="os-phase-head">
        <h3 className="os-phase-title">
          <span className="os-phase-title-bar" />
          训练阶段
        </h3>
        <Tag className="os-phase-global-tag" color="processing">
          整体进度: {globalPercent.toFixed(2)}%
        </Tag>
      </div>

      {/* 核心步骤条 */}
      <div className="os-stepper-core">
        <div className="os-dots-row">
          {PHASES.map((step, i) => {
            const isCompleted = isFinished || i < activeIdx;
            const isActive = !isFinished && i === activeIdx;
            const isLast = i === PHASES.length - 1;

            return (
              <React.Fragment key={step.key}>
                {/* 节点 */}
                <Tooltip
                  title={
                    <div style={{ textAlign: 'center' }}>
                      <b>{step.full}</b><br />
                      {step.desc}
                    </div>
                  }
                  placement="bottom"
                >
                  <div
                    className={[
                      'os-dot-item',
                      isCompleted ? 'os-completed' : '',
                      isActive ? 'os-active' : '',
                    ].filter(Boolean).join(' ')}
                  >
                    <div className="os-dot-icon">
                      <span className="os-step-text">{step.label}</span>
                      {isCompleted && <span className="os-step-check">✓</span>}
                    </div>
                  </div>
                </Tooltip>

                {/* 连线（最后一个节点后无连线） */}
                {!isLast && (
                  i === 3 /* 训练和完成之间 */ ? (
                    // 特殊连线：训练进度条容器
                    <div className="os-progress-line-container">
                      {currentKey === 'training' && effectiveTotal > 0 ? (
                        <>
                          <span
                            className="os-progress-number"
                            style={{ color: isTrainingComplete ? '#22c55e' : '#f59e0b' }}
                          >
                            {stepCount} / {effectiveTotal}
                          </span>
                          <div className="os-progress-line-track">
                            <div
                              className="os-progress-line-fill"
                              style={{ width: `${Math.min(trainingPct, 100)}%` }}
                            />
                          </div>
                        </>
                      ) : currentKey === 'done' || currentKey === 'failed' || activeIdx > 3 ? (
                        // 已过训练阶段 → 绿色满线
                        <div className="os-dot-line os-active" style={{ width: '100%' }} />
                      ) : (
                        // 未到训练阶段 → 灰线（与普通连线一致）
                        <div className="os-dot-line" style={{ width: '100%' }} />
                      )}
                    </div>
                  ) : (
                    // 普通连线
                    <div className={`os-dot-line ${isCompleted || (isActive && i < activeIdx) ? 'os-active' : ''}`} />
                  )
                )}
              </React.Fragment>
            );
          })}
        </div>
      </div>

      {/* CSS — 与参考 HTML 完全一致的样式 */}
      <style>{`
        .os-phase-bar { padding: 4px 0; }

        /* 头部 */
        .os-phase-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 28px; }
        .os-phase-title { font-size: 16px; color: #1e293b; display: flex; align-items: center; gap: 8px; margin: 0 !important; font-weight: 600; }
        .os-phase-title-bar { width: 4px; height: 18px; background: #f59e0b; border-radius: 2px; display: inline-block; flex-shrink: 0; }
        .os-phase-global-tag {
          background: #e0f2fe !important;
          color: #0284c7 !important;
          border: none !important;
          border-radius: 20px !important;
          font-size: 13px !important;
          font-weight: 500 !important;
          padding: 4px 14px !important;
          line-height: 1.6 !important;
        }

        /* 核心步骤容器 */
        .os-stepper-core { display: flex; flex-direction: column; align-items: center; position: relative; }
        .os-dots-row { display: flex; width: 100%; align-items: center; position: relative; }

        /* 节点 */
        .os-dot-item {
          display: flex; flex-direction: column; align-items: center;
          position: relative; flex: 1; cursor: default;
        }

        /* 圆圈（参考 HTML .dot-icon） */
        .os-dot-icon {
          width: 40px; height: 40px; border-radius: 50%;
          background: #f1f5f9; border: 2px solid #e2e8f0;
          display: flex; flex-direction: column;
          justify-content: center; align-items: center;
          transition: all 0.3s ease; flex-shrink: 0;
        }

        /* 阶段文字（永远居中） */
        .os-step-text { font-size: 14px; font-weight: 600; color: #94a3b8; line-height: 1.2; }

        /* 底部勾号标识（默认隐藏） */
        .os-step-check { font-size: 11px; font-weight: 700; display: none; line-height: 1; margin-top: 1px; }

        /* ═══ 完成状态：纯绿色实心圆 + 白字 + 勾 ═══ */
        .os-dot-item.os-completed .os-dot-icon { background: #22c55e; border-color: #22c55e; }
        .os-dot-item.os-completed .os-step-text,
        .os-dot-item.os-completed .os-step-check { color: #ffffff; }
        .os-dot-item.os-completed .os-step-check { display: block; }

        /* ═══ 活跃状态：纯橙色实心圆 + 白字 + pulse 动画（无勾）═══ */
        .os-dot-item.os-active .os-dot-icon { background: #f59e0b; border-color: #f59e0b; animation: os-pulse 1.5s infinite; }
        .os-dot-item.os-active .os-step-text { color: #ffffff; }

        /* 普通连接线 */
        .os-dot-line { flex: 1; height: 2px; background: #e2e8f0; transition: background 0.5s; min-width: 16px; }
        .os-dot-line.os-active { background: #22c55e; }

        /* 训练-完成之间特殊连线容器 */
        .os-progress-line-container {
          flex: 1; display: flex; flex-direction: column;
          align-items: center; justify-content: center; min-width: 60px;
        }
        .os-progress-line-track {
          width: 100%; max-width: 200px; height: 5px;
          background: #e2e8f0; border-radius: 4px; overflow: hidden;
        }
        .os-progress-line-fill {
          height: 100%; background: #f59e0b;
          transition: width 0.3s ease; border-radius: 4px;
        }
        .os-progress-number {
          font-size: 15px; font-weight: 700; color: #f59e0b;
          margin-bottom: 6px; font-family: monospace; white-space: nowrap;
        }

        @keyframes os-pulse {
          0%, 100% { opacity: 1; box-shadow: 0 0 0 0 rgba(245, 158, 11, 0.3); }
          50% { opacity: 0.75; box-shadow: 0 0 0 6px rgba(245, 158, 11, 0); }
        }
      `}</style>
    </div>
  );
};

export default React.memo(TrainingPhaseBar);
