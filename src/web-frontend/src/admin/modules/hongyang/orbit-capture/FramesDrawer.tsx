// 抽帧列表抽屉：缩略图网格 + 右侧固定悬浮导出条（ZIP 帧包 / MP4 视频）。
// ★ 导出条放 Drawer 的 footer（在滚动容器之外），再用 CSS 绝对定位到抽屉右侧边，
//   因此列表再长也不需要滚到底部才能下载。
import { useMemo } from 'react';
import { Button, Drawer, Empty, Tooltip } from 'antd';
import { FileZipOutlined, VideoCameraOutlined, SafetyCertificateOutlined } from '@ant-design/icons';
import type { CapturedFrame } from './core/types';
import { buildQualityReport, frameVerdict, reportSummary } from './core/quality';

interface Props {
  open: boolean;
  onClose: () => void;
  frames: CapturedFrame[];
  packaging: boolean;
  videoing: boolean;
  videoSupport: { supported: boolean; label: string };
  onDownloadZip: () => void;
  onDownloadVideo: () => void;
  /** 4D：按机位导出单台数据集包（每台相机一个独立素材） */
  onExportCamZip?: (camId: string) => void;
  /** 4D：按机位导出单台视频 */
  onExportCamVideo?: (camId: string) => void;
  t: (k: string, vars?: Record<string, string | number>) => string;
}

export function FramesDrawer({
  open, onClose, frames, packaging, videoing, videoSupport,
  onDownloadZip, onDownloadVideo, onExportCamZip, onExportCamVideo, t,
}: Props) {
  // ★ 同录制弹框：持续 WebGL 渲染下 antd 退场动画可能卡住、遮罩残留 → 直接卸载瞬时关闭
  if (!open) return null;

  const hasFrames = frames.length > 0;
  // ★ 取景质检：每帧的覆盖/触边/清晰度在出帧时已算好，这里只做汇总展示（不再重算像素）
  const report = hasFrames ? buildQualityReport(frames) : null;
  const qs = report && report.analyzed > 0 ? reportSummary(report) : null;
  // ★ 4D 帧带 camId → 按机位分组，每台相机可以单独导出成自己的素材包/视频
  const camGroups = useMemo(() => {
    const map = new Map<string, CapturedFrame[]>();
    for (const f of frames) {
      if (!f.camId) continue;
      const arr = map.get(f.camId) ?? [];
      arr.push(f);
      map.set(f.camId, arr);
    }
    return [...map.entries()].map(([camId, own]) => ({
      camId,
      count: own.length,
      firstMoment: Math.min(...own.map((x) => x.moment ?? 0)),
    }));
  }, [frames]);
  const multiCam = camGroups.length > 1;
  const zipTip = hasFrames ? t('output.zip') : t('drawer.noFrames');
  const videoTip = !videoSupport.supported
    ? t('msg.videoUnsupported')
    : hasFrames ? `${t('output.videoBtn')} · ${videoSupport.label}` : t('drawer.noFrames');

  const rail = (
    <div className="oc-frames-rail">
      <div className="oc-frames-rail-title">{t('drawer.export')}</div>
      <Tooltip title={zipTip} placement="left">
        <div className="oc-frames-rail-item">
          <Button className="oc-frames-rail-btn" type="primary" block icon={<FileZipOutlined />}
            loading={packaging} disabled={!hasFrames} onClick={onDownloadZip}>
            {t('drawer.zipBtn')}
          </Button>
        </div>
      </Tooltip>
      <Tooltip title={videoTip} placement="left">
        <div className="oc-frames-rail-item">
          <Button className="oc-frames-rail-btn is-video" block icon={<VideoCameraOutlined />}
            loading={videoing} disabled={!hasFrames || !videoSupport.supported} onClick={onDownloadVideo}>
            {t('drawer.mp4Btn')}
          </Button>
        </div>
      </Tooltip>
      <div className="oc-frames-rail-meta">{t('drawer.count', { n: frames.length })}</div>
      <div className="oc-frames-rail-hint">{t('drawer.pinnedHint')}</div>
    </div>
  );

  return (
    <Drawer
      title={`${t('drawer.title')}（${t('drawer.count', { n: frames.length })})`}
      placement="right"
      width={420}
      open
      onClose={onClose}
      rootClassName="oc-frames-drawer"
      className="oc-frames-drawer"
      footer={rail}
    >
      {hasFrames ? (
        <>
          {/* ★ 取景质检条：直接把「够不够训练」摊开说，不用去翻 ZIP */}
          {qs && report && (
            <div className={'oc-qa-bar' + (report.passRate >= 0.98 ? ' is-ok' : ' is-warn')}>
              <span className="oc-qa-title"><SafetyCertificateOutlined /> {t('qa.title')}</span>
              <span>{t('qa.cover')} {qs.cover}</span>
              <span>{t('qa.edge')} {qs.edge}</span>
              <span>{t('qa.blur')} {qs.blur}</span>
              {/* 4D 专用：同机位各时刻是否真的有变化（假 4D 必须显式标红） */}
              {report.temporal && (
                <span className={report.temporal.staticScene ? 'oc-qa-bad' : 'oc-qa-ok'}>
                  {t('qa.temporal')} {report.temporal.staticScene ? t('qa.temporalBad') : t('qa.temporalOk')}
                  {report.temporal.staticScene ? '' : ` (${report.temporal.camsMoving}/${report.temporal.camsChecked})`}
                </span>
              )}
              <span className="oc-qa-pass">{t('qa.pass', { v: Math.round(qs.pass * 100) })}</span>
            </div>
          )}
          {/* ★ 4D 按机位导出：每台相机 = 一个独立素材（ZIP 数据集包 / MP4 时序视频） */}
          {multiCam && (onExportCamZip || onExportCamVideo) && (
            <div className="oc-cam-export">
              <div className="oc-cam-export-head">
                <span className="oc-cam-export-title">{t('drawer.byCam')}</span>
                <span className="oc-cam-export-count">{t('drawer.count', { n: camGroups.length })}</span>
              </div>
              <div className="oc-cam-export-hint">{t('drawer.byCamHint')}</div>
              <div className="oc-cam-export-list">
                {camGroups.map((c) => (
                  <div className="oc-cam-export-row" key={c.camId}>
                    <span className="oc-cam-export-id">{c.camId}</span>
                    <span className="oc-cam-export-n">{c.count} 帧</span>
                    <div className="oc-cam-export-btns">
                      {onExportCamZip && (
                        <button type="button" className="oc-cam-export-btn" disabled={packaging}
                          onClick={() => onExportCamZip(c.camId)}>
                          {t('drawer.camZip')}
                        </button>
                      )}
                      {onExportCamVideo && (
                        <button type="button" className="oc-cam-export-btn is-video"
                          disabled={videoing || !videoSupport.supported}
                          title={videoSupport.supported ? videoSupport.label : t('msg.videoUnsupported')}
                          onClick={() => onExportCamVideo(c.camId)}>
                          {t('drawer.camVideo')}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
          <div className="oc-frames-grid">
            {frames.map((f) => {
              const v = f.quality ? frameVerdict(f.quality) : { ok: true, reasons: [] as string[] };
              return (
                <div key={f.name} className={'oc-frame-cell' + (v.ok ? '' : ' is-bad')}
                  title={v.ok ? '' : `${t('qa.reasons')}: ${v.reasons.join(', ')}`}>
                  <img src={f.thumb} alt={f.name} />
                  <span>{f.name}</span>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <Empty description={t('drawer.empty')} />
      )}
    </Drawer>
  );
}
