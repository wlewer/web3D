/**
 * SceneComposerPage —— 3DGS 空间展厅 · 场景编排器
 *
 * 落地规格文档 D1 决策：独立编排器页（不复用单模型标注编辑器的容器），
 * 拾取/渲染内核复用 Base3DViewer + SplatMesh。
 *
 * 三栏布局（与前台展厅同构，便于"所编即所见"）：
 *   左：空间底模 + 商品实例清单  中：3D 编排画布（编号热点/落点）  右：属性编辑 + 场景体检
 *
 * ★ 全格式画布：空间底模与商品实例都支持**高斯族与网格族混用**（sog/splat/spz/ply/glb/gltf/stl/obj），
 *   挂载点按族分流（高斯→SparkRenderer，网格→Scene），详见 format.ts 与 useSceneInstances.ts。
 *
 * ★ 清单单一真源：SceneManifest v3 由**服务端**派生（app/services/scene_manifest.py），
 *   前端不再重复实现坐标链——否则前后端两份派生逻辑必然漂移（项目「同物异名」教训）。
 *   本页「查看 SceneManifest」直接拉 `GET /scenes/{id}/manifest`，所见即前台所消费。
 *
 * @date 2026-09-11
 */
import { useRef, useState } from 'react';
import * as THREE from 'three';
import { Alert, Button, Modal, Spin, Typography, message } from 'antd';
import { SceneComposerProvider, useComposer } from '../store';
import { CanvasToolbar } from '../components/CanvasToolbar';
import { InstanceList } from '../components/InstanceList';
import { SceneCanvas, type CanvasTool, type TransformMode } from '../components/SceneCanvas';
import { InspectorPanel } from '../components/InspectorPanel';
import { ModelPickerDrawer } from '../components/ModelPickerDrawer';
import { createInstance } from '../types';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import type { InstanceTransform, ModelRef } from '../types';
import { sceneApi } from '../api';

/**
 * 新商品「相机感知落位」：落在当前视野正前方的地面上、按序号轻微错开，
 * 避免所有商品叠在世界原点（寺庙基座）而看不见、也互不重叠。
 * y 先置 0，待模型加载后由 useSceneInstances 按包围盒自动贴地（position.y = −bottom·scale）。
 */
function computePlacement(viewer: Base3DViewerRef | null, index: number): InstanceTransform {
  const fallback = (): InstanceTransform => ({
    position: [(index % 3 - 1) * 2.6, 0, 4 + Math.floor(index / 3) * 2.4],
    rotation: [0, 0, 0],
    scale: 1,
  });
  const cam = viewer?.getCamera?.();
  if (!cam) return fallback();
  const fwd = new THREE.Vector3();
  cam.getWorldDirection(fwd);
  if (Math.abs(fwd.y) < 1e-4) fwd.y = -0.35; // 保证有向下分量，能打到地面
  const t = -cam.position.y / fwd.y;
  if (!isFinite(t) || t <= 0.5) return fallback();
  const hit = cam.position.clone().add(fwd.multiplyScalar(t));
  const sx = (index % 3 - 1) * 2.4; // 横向错开，防重叠
  const sz = Math.floor(index / 3) * 2.2;
  return {
    position: [Number(hit.x.toFixed(2)) + sx, 0, Number(hit.z.toFixed(2)) + sz],
    rotation: [0, 0, 0],
    scale: 1,
  };
}
import '../styles.css';

export function SceneComposerPage() {
  return (
    <SceneComposerProvider>
      <ComposerShell />
    </SceneComposerProvider>
  );
}

function ComposerShell() {
  const { doc, addInstance, setRoom, loading, notice, setNotice, sceneId } = useComposer();
  const viewerRef = useRef<Base3DViewerRef>(null);
  const [tool, setTool] = useState<CanvasTool>('select');
  const [transformMode, setTransformMode] = useState<TransformMode>('translate');
  const [picker, setPicker] = useState<{ open: boolean; kind: 'room' | 'model' }>({
    open: false,
    kind: 'model',
  });
  const [manifestOpen, setManifestOpen] = useState(false);
  const [manifestLoading, setManifestLoading] = useState(false);
  const [serverManifest, setServerManifest] = useState<Record<string, unknown> | null>(null);

  const handlePick = (model: ModelRef) => {
    if (picker.kind === 'room') {
      setRoom({
        model,
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: null,
      });
      message.success(`空间底模已设为「${model.name}」`);
    } else {
      // ★ 相机感知落位：新商品直接落在视野前方地面、错开不重叠，所见即所得
      const transform = computePlacement(viewerRef.current, doc.instances.length);
      const inst = createInstance(model, model.name, transform);
      addInstance(inst);
      message.success(`已添加实例「${model.name}」并落在视野前方；右侧调摆放、中栏落编号`);
      setTool('select');
    }
  };

  /** 拉服务端权威清单（含预计算的 worldAnchor 与 stats） */
  const openManifest = async () => {
    setManifestOpen(true);
    if (!sceneId) {
      setServerManifest(null);
      return;
    }
    setManifestLoading(true);
    try {
      setServerManifest(await sceneApi.fetchLiveManifest(sceneId));
    } catch (err: any) {
      message.error(`清单拉取失败：${err?.message || '未知错误'}`);
    } finally {
      setManifestLoading(false);
    }
  };

  const manifestData = (serverManifest?.data ?? null) as Record<string, any> | null;

  return (
    <div className="sc-root">
      {/* ★ 单行紧凑工具栏（场景信息 + 编辑工具 + 操作按钮合为一行） */}
      <CanvasToolbar
        tool={tool}
        onToolChange={setTool}
        viewerRef={viewerRef}
        sceneName={doc.name}
        instanceCount={doc.instances.length}
        transformMode={transformMode}
        onTransformModeChange={setTransformMode}
        onOpenManifest={() => void openManifest()}
        onPreview={() => {
          const id = sceneId;
          if (!id) { message.info('本地草稿暂无预览链接'); return; }
          window.open(`/showroom?scene=${id}`, '_blank');
        }}
        onPublish={() => message.info('发布功能开发中')}
      />

      {notice && (
        <Alert
          type="warning"
          showIcon
          banner
          closable
          style={{ borderRadius: 0, fontSize: 12 }}
          message={notice}
          onClose={() => setNotice(null)}
        />
      )}

      <Spin spinning={loading} tip="正在载入场景…" wrapperClassName="sc-spinwrap">
        <div className="sc-body">
          <aside className="sc-col sc-col--left">
            <InstanceList
              onOpenRoomPicker={() => setPicker({ open: true, kind: 'room' })}
              onOpenModelPicker={() => setPicker({ open: true, kind: 'model' })}
            />
          </aside>

          <main className="sc-col sc-col--center">
            <SceneCanvas
              tool={tool}
              onToolChange={setTool}
              viewerRef={viewerRef}
              transformMode={transformMode}
              onTransformModeChange={setTransformMode}
            />
          </main>

          <aside className="sc-col sc-col--right">
            <InspectorPanel onToolChange={setTool} />
          </aside>
        </div>
      </Spin>

      <ModelPickerDrawer
        open={picker.open}
        title={picker.kind === 'room' ? '选择空间底模' : '选择商品模型'}
        onClose={() => setPicker({ open: false, kind: picker.kind })}
        onPick={handlePick}
      />

      <Modal
        title="SceneManifest v3（服务端派生 · 前台三栏界面读它渲染）"
        open={manifestOpen}
        onCancel={() => setManifestOpen(false)}
        footer={[
          <Button
            key="copy"
            disabled={!manifestData}
            onClick={() => {
              navigator.clipboard?.writeText(JSON.stringify(manifestData, null, 2));
              message.success('已复制到剪贴板');
            }}
          >
            复制 JSON
          </Button>,
          <Button key="close" type="primary" onClick={() => setManifestOpen(false)}>
            关闭
          </Button>,
        ]}
        width={780}
      >
        <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
          这份 JSON 就是前台展厅渲染所需的全部输入（空间底模、实例摆放、编号热点、子标注、运营信息）。
          热点同时给出 <Typography.Text code>anchor</Typography.Text>（实例局部坐标·仲裁真源）与{' '}
          <Typography.Text code>worldAnchor</Typography.Text>（服务端预计算的世界坐标·便捷值）。
        </Typography.Paragraph>
        {!sceneId ? (
          <Alert
            type="info"
            showIcon
            message="当前为本地草稿模式（未连接服务端）"
            description="SceneManifest 由服务端派生以保持单一真源，本地草稿暂无清单。后端恢复后重新载入即可查看。"
          />
        ) : (
          <Spin spinning={manifestLoading}>
            <pre className="sc-manifest">
              {manifestData ? JSON.stringify(manifestData, null, 2) : '加载中…'}
            </pre>
          </Spin>
        )}
      </Modal>
    </div>
  );
}
