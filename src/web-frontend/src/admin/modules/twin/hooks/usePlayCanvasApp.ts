import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Application,
  Color,
  Entity,
  FILLMODE_NONE,
  RESOLUTION_AUTO,
  Vec3,
  StandardMaterial,
  Mouse,
  TouchDevice,
  ElementInput,
} from 'playcanvas';

export interface PlayCanvasState {
  app: Application | null;
  cameraEntity: Entity | null;
  root: Entity | null;
}

export interface PlayCanvasOptions {
  /** 容器尺寸变化回调（用于外部联动，可选） */
  onResize?: () => void;
}

/**
 * 在容器内创建 PlayCanvas Application（进程内渲染，不走 iframe）。
 *
 * 关键修正：
 * 1. Mouse/TouchDevice/ElementInput 必须来自 playcanvas 包导入，
 *    Vite 打包下它们不会挂到 window，用 window.Mouse 会抛
 *    "x is not a constructor" 导致整个页面白屏。
 * 2. 用 FILLMODE_NONE + RESOLUTION_AUTO，配合 ResizeObserver 让画布
 *    跟随容器尺寸，而不是 FILLMODE_FILL_WINDOW 铺满整个浏览器窗口。
 */
export function usePlayCanvasApp(options?: PlayCanvasOptions) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stateRef = useRef<PlayCanvasState>({ app: null, cameraEntity: null, root: null });
  const [state, setState] = useState<PlayCanvasState>(stateRef.current);
  const [error, setError] = useState<string | null>(null);
  const onResizeRef = useRef<PlayCanvasOptions['onResize']>();
  onResizeRef.current = options?.onResize;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let app: Application | null = null;
    let disposed = false;
    let resizeObserver: ResizeObserver | null = null;

    try {
      const canvas = document.createElement('canvas');
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.display = 'block';
      // 安全初始尺寸：避免 app.start() 首帧时画布仍为 0 导致
      // MSAA 渲染目标附件尺寸为 0 -> FRAMEBUFFER_INCOMPLETE_ATTACHMENT
      canvas.width = 800;
      canvas.height = 600;
      container.appendChild(canvas);

      app = new Application(canvas, {
        mouse: new Mouse(canvas),
        touch: new TouchDevice(canvas),
        elementInput: new ElementInput(canvas),
        graphicsDeviceOptions: {
          alpha: false,
          // 关闭 MSAA：PlayCanvas 2.x 在 antialias:true 且分辨率按 dpr 缩放时，
          // 偶发创建出尺寸不全的 MSAA 帧缓冲（FRAMEBUFFER_INCOMPLETE_ATTACHMENT）。
          // 高斯 splat 本身柔和，关闭 MSAA 视觉损失极小，但可彻底规避该崩溃。
          antialias: false,
          preserveDrawingBuffer: true,
        },
      });

      // 必须在 app.start() 之前完成：填充模式 / 分辨率 / 初始尺寸，
      // 否则首帧会以 0 尺寸渲染，触发 framebuffer 不完整断言。
      app.setCanvasFillMode(FILLMODE_NONE);
      app.setCanvasResolution(RESOLUTION_AUTO);

      // 场景根节点：所有模型挂在它下面，统一世界坐标
      const root = new Entity('SceneRoot');
      app.root.addChild(root);

      // 灯光
      const light = new Entity('Light');
      light.addComponent('light', {
        type: 'directional',
        color: new Color(1, 1, 1),
        intensity: 1,
        castShadows: false,
      });
      light.setEulerAngles(45, 30, 0);
      app.root.addChild(light);

      // 相机
      const cameraEntity = new Entity('Camera');
      cameraEntity.addComponent('camera', {
        clearColor: new Color(0.05, 0.07, 0.1),
        fov: 50,
        nearClip: 0.01,
        farClip: 5000,
      });
      cameraEntity.setPosition(0, 1.5, 4);
      cameraEntity.lookAt(0, 0.5, 0);
      app.root.addChild(cameraEntity);

      // 地面参考网格（不可拾取，仅视觉参照）
      const groundMaterial = new StandardMaterial();
      groundMaterial.diffuse = new Color(0.18, 0.2, 0.24);
      groundMaterial.update();
      const ground = new Entity('Ground');
      ground.addComponent('render', { type: 'plane' });
      ground.setLocalScale(20, 1, 20);
      ground.setPosition(0, -0.01, 0);
      (ground as any).render.material = groundMaterial;
      app.root.addChild(ground);

      // 容器自适应：ResizeObserver 驱动 canvas 跟随容器。
      // 关键：布局未就绪（容器尺寸为 0）时不要缩到 0 尺寸，
      // 否则同样会触发 framebuffer 不完整。
      const handleResize = () => {
        if (disposed || !app) return;
        const rect = container.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1) return;
        app.resizeCanvas();
        onResizeRef.current?.();
      };
      handleResize();
      resizeObserver = new ResizeObserver(handleResize);
      resizeObserver.observe(container);

      // 一切就绪后再启动渲染循环
      app.start();

      stateRef.current = { app, cameraEntity, root };
      setState({ app, cameraEntity, root });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      if (app) {
        try {
          app.destroy();
        } catch {
          /* noop */
        }
      }
    }

    return () => {
      disposed = true;
      resizeObserver?.disconnect();
      const s = stateRef.current;
      if (s.app) {
        try {
          s.app.destroy();
        } catch {
          /* noop */
        }
      }
      if (container && container.firstChild) {
        container.removeChild(container.firstChild);
      }
      stateRef.current = { app: null, cameraEntity: null, root: null };
      setState({ app: null, cameraEntity: null, root: null });
    };
  }, []);

  const setCamera = useCallback((position: Vec3, target: Vec3, up?: Vec3) => {
    const s = stateRef.current;
    if (!s.app || !s.cameraEntity) return;
    s.cameraEntity.setPosition(position.x, position.y, position.z);
    s.cameraEntity.lookAt(target.x, target.y, target.z, up ? up.x : 0, up ? up.y : 1, up ? up.z : 0);
  }, []);

  return { containerRef, state, error, setCamera };
}
