/**
 * 探针技术库 · 真源（probe-tech）
 * ============================================================================
 * 目的：把「让 agent 拿到最真实探针结果」的输入注入技术收敛成一份可查阅、可复制的真源。
 * 背景：探针若用合成事件（page.evaluate → dispatchEvent）驱动，测到的是「页面 JS 层」而非
 *   真实输入管线 —— OrbitControls/TransformControls 这类依赖指针事件的库会测不出真实手感。
 *
 * 调研来源（2026-11-14 开源社区）：
 *   - CDP Input.dispatchMouseEvent 才是浏览器自动化的正路（isTrusted 注入）
 *   - browser-use v0.6.0+ 弃 Playwright、直接 CDP 驱动 Chromium；Browser Harness（~2 万 star）
 *   - agent-browser（Rust ~36k 行）：模拟 mouseMoved→mousePressed→mouseReleased 完整序列
 *   - WebDriver BiDi：浏览器原生事件触发，isTrusted 天然 true、不需调试端口
 */
export type ProbeLevel = 'L3' | 'L2' | 'L1';
export type ProbeStatus = 'proven' | 'reference' | 'caution';

export interface ProbeTechCard {
  title: string;
  level?: ProbeLevel;
  status?: ProbeStatus;
  summary: string;
  points?: string[];
  code?: { lang: string; snippet: string };
  source?: string;
}

export interface ProbeTechSection {
  id: string;
  title: string;
  subtitle: string;
  cards: ProbeTechCard[];
}

export const PROBE_TECH_SECTIONS: ProbeTechSection[] = [
  {
    id: 'realism',
    title: '事件真实性分级',
    subtitle: '同一「点击」，isTrusted 决定探针测到的是真实输入管线还是页面 JS 层',
    cards: [
      {
        title: 'L3 · CDP 真实输入注入',
        level: 'L3',
        status: 'proven',
        summary: 'Input.dispatchMouseEvent 由浏览器底层生成事件，isTrusted=true，与硬件输入同等对待。这是 agent 拿真实结果的正路。',
        points: [
          '浏览器底层生成，非页面 JS，能驱动 OrbitControls / TransformControls 的指针拾取',
          '事件序列：mouseMoved → mousePressed → mouseMoved×n → mouseReleased',
          '跨 CDP 浏览器通用（Chrome / Edge / Firefox 部分实现）',
        ],
        code: {
          lang: 'js',
          snippet: `// Playwright CDPSession 注入真实鼠标按下（isTrusted=true）
const cdp = await page.context().newCDPSession(page);
await cdp.send('Input.dispatchMouseEvent', {
  type: 'mousePressed', x: 456.9, y: 621,
  button: 'left', buttons: 1, clickCount: 1, pointerType: 'mouse',
});`,
        },
      },
      {
        title: 'L2 · Playwright mouse/keyboard',
        level: 'L2',
        status: 'proven',
        summary: 'page.mouse / page.keyboard 在 Chromium 上底层走 CDP Input.dispatchMouseEvent，是「封装过的真实输入」。',
        points: [
          'page.mouse.move(x, y, { steps: 10 }) → 底层 10 条 Input.dispatchMouseEvent',
          '对功能验证足够真实（本项目 gizmo 拖拽探针即用此层，锚点真实移动 2.44m）',
          '跨 Chromium/Firefox/WebKit 三引擎统一 API',
        ],
        code: {
          lang: 'js',
          snippet: `// 真实拖拽 gizmo 手柄（本仓已验证）：先投影 3D 手柄到屏幕，再真实鼠标序列
await page.mouse.move(hx, hy);
await page.mouse.down();
await page.mouse.move(hx + 70, hy, { steps: 8 });
await page.mouse.up();`,
        },
      },
      {
        title: 'L1 · 页面 JS 合成事件',
        level: 'L1',
        status: 'caution',
        summary: 'page.evaluate → element.click() / dispatchEvent 是页面 JS 层合成，isTrusted=false。测的是「脚本调用了 handler」，不是「用户真的操作了」。',
        points: [
          'element.click() 只触发 click handler，不经过指针拾取/命中测试',
          'dispatchEvent(new MouseEvent(...)) isTrusted 恒 false',
          '对 three OrbitControls/TransformControls 的 raycast 拾取无效 → 测不出真实手感',
        ],
        code: {
          lang: 'js',
          snippet: `// ❌ 合成事件：isTrusted=false，驱动不了 TransformControls 的轴拾取
await page.evaluate(() => {
  el.dispatchEvent(new MouseEvent('pointerdown', { clientX: 100, clientY: 100 }));
});`,
        },
      },
      {
        title: 'isTrusted 的边界',
        status: 'caution',
        summary: 'isTrusted=true 只证明「浏览器底层生成」，不足以区分驱动层（driver vs 引擎）——反检测要看更深。',
        points: [
          'CDP / BiDi / 真实硬件三种注入都报 isTrusted=true，isTrusted 分不开它们',
          '反检测进一步查 event.path、sourceCapabilities、事件时序侧信道',
          '功能验证场景（测产品行为）用 L2/L3 足够，反检测场景才需要拟人化层',
        ],
      },
    ],
  },
  {
    id: 'frameworks',
    title: '开源框架对比',
    subtitle: '顶尖 agent 浏览器操作框架的底层都是 CDP，区别在抽象层',
    cards: [
      {
        title: 'browser-use（+ Browser Harness）',
        status: 'reference',
        summary: 'v0.6.0（2025-08）起弃 Playwright，用自有 typed bindings 直接 CDP 驱动 Chromium。Browser Harness 是其新项目（~2 万 star，MIT）。',
        points: [
          'Agent 根据任务目标自选动作，而非固定脚本',
          '直接 CDP 直连，无 Playwright 中间层',
          '适用：目标明确但操作路径不固定、需读页面判断的任务',
        ],
        source: 'github.com/browser-use/browser-harness',
      },
      {
        title: 'agent-browser（Rust）',
        status: 'reference',
        summary: 'Rust 原生 ~36k 行，CDP 直连。点击不是 element.click()，而是模拟 mouseMoved→mousePressed→mouseReleased 完整序列。',
        points: [
          '模拟真实鼠标事件序列，非 JS click()',
          '解析 ref/selector → 取元素中心坐标（含 iframe 偏移）→ 发送完整 CDP 输入序列',
          'ref 式 agent 工作流',
        ],
      },
      {
        title: 'Playwright / Puppeteer',
        status: 'proven',
        summary: 'Playwright 是 CDP 的高层封装（本仓探针主力）。Puppeteer 直接 CDP。',
        points: [
          'page.mouse/keyboard 走真实 Chromium 输入管线（CDP 底层）',
          'connect_over_cdp 可附加已登录的日常浏览器（复用登录态）',
          '确定性脚本 + 显式断言，最适合回归探针',
        ],
      },
      {
        title: 'WebDriver BiDi',
        status: 'reference',
        summary: '浏览器原生事件触发，isTrusted 天然 true（非伪造），且不需开放 9222 调试端口。',
        points: [
          '原生事件系统触发，isTrusted 天然 true',
          '无调试端口特征，反检测更隐蔽',
          'Firefox 友好（CDP 对 Firefox 支持较弱）',
        ],
      },
    ],
  },
  {
    id: 'cdp-input',
    title: '真实输入注入 · CDP 命令族',
    subtitle: '要最真实，直接打 CDP Input 命令',
    cards: [
      {
        title: '鼠标：dispatchMouseEvent',
        status: 'proven',
        summary: 'mousePressed / mouseMoved / mouseReleased / mouseWheel，带 button/buttons/clickCount/pointerType。',
        code: {
          lang: 'js',
          snippet: `const cdp = await page.context().newCDPSession(page);
const seq = [
  ['mouseMoved',    { x: 456.9, y: 621, buttons: 0, pointerType: 'mouse' }],
  ['mousePressed',  { x: 456.9, y: 621, button: 'left', buttons: 1, clickCount: 1, pointerType: 'mouse' }],
  ['mouseMoved',    { x: 520,   y: 621, buttons: 1, pointerType: 'mouse' }],
  ['mouseReleased', { x: 520,   y: 621, button: 'left', buttons: 0, clickCount: 1, pointerType: 'mouse' }],
];
for (const [type, params] of seq) await cdp.send('Input.dispatchMouseEvent', { type, ...params });`,
        },
      },
      {
        title: '键盘：dispatchKeyEvent',
        status: 'proven',
        summary: 'keyDown / keyUp / rawKeyDown / char。方向键微调、快捷键这类要真实键事件的，用它而非 page.evaluate 派 keydown。',
        code: {
          lang: 'js',
          snippet: `await cdp.send('Input.dispatchKeyEvent', {
  type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight',
  windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39,
});
await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight' });`,
        },
      },
      {
        title: '触屏：dispatchTouchEvent',
        status: 'reference',
        summary: '移动端手势（双指缩放/长按）需要 touchStart/touchMove/touchEnd 序列，pointer 事件无法覆盖。',
      },
    ],
  },
  {
    id: 'gizmo-drag',
    title: 'gizmo 手柄拖拽真实验证法',
    subtitle: '本仓已落地：真实鼠标拖 3D 手柄 → 读文档锚点变化',
    cards: [
      {
        title: '四步法（已落地）',
        status: 'proven',
        summary: '3D 手柄 → 屏幕投影 → 真实鼠标序列 → 读文档锚点。探针实测 X 轴拖拽锚点位移 2.44m。',
        points: [
          '① 投影：cam.project 把 gizmo 中心/轴方向投到屏幕像素（用 .ov 容器 rect）',
          '② 读轴：helper.traverse 找 name=X/Y/Z 的 Mesh，setFromMatrixPosition 取世界位置',
          '③ 拖拽：page.mouse down → 沿轴屏幕方向 move（steps 分段）→ up',
          '④ 断言：读 doc.cards[].anchor 增量，验证沿对应世界轴移动',
        ],
        code: {
          lang: 'js',
          snippet: `// 投影 gizmo 中心到屏幕（.ov 容器坐标 → 视口坐标）
const proj = (wx, wy, wz) => {
  const v3 = cam.position.clone();
  v3.set(wx, wy, wz).project(cam);
  const r = ov.getBoundingClientRect();
  return [(v3.x * 0.5 + 0.5) * r.width + r.left, (-v3.y * 0.5 + 0.5) * r.height + r.top];
};
const c = proj(anchor.x, anchor.y, anchor.z);       // 手柄中心
const x1 = proj(anchor.x + 1, anchor.y, anchor.z);  // 世界 X 轴 +1 单位 → 屏幕方向`,
        },
      },
      {
        title: '三个坑',
        status: 'caution',
        summary: '探针实测踩过的坑，每条对应一处真实缺陷。',
        points: [
          '相机动画未 settle：loadCameraConfig 是 1.5~2.5s Tween，拖拽前必须轮询等位置连续两次相同',
          '视深换算：像素↔米用视线深度 viewDepth，欧氏 distM 会让偏离画面中心的点 ppm 偏小',
          '数据还原：探针改真实场景数据后必须还原（记录-测试-还原，或用临时场景软删）',
        ],
      },
      {
        title: '轴/平面拾取与相机角度',
        status: 'reference',
        summary: '默认视角下世界 X 轴与 XZ 平面在屏幕上方向接近，拖 X 轴会带轻微 y/z 分量 —— 官方 TransformControls 拾取行为，非 bug。',
        points: [
          '换顶视/侧视能看到三轴分开、干净锁轴',
          '判断锁轴：|dy|+|dz| < |dx| × 0.3',
        ],
      },
    ],
  },
  {
    id: 'humanize',
    title: '拟人化进阶（反检测场景）',
    subtitle: '功能验证不需要，反检测/指纹识别才需要',
    cards: [
      {
        title: '轨迹与加速度',
        status: 'reference',
        summary: '真实人鼠标是贝塞尔曲线 + 变速，非线性 steps。',
        points: [
          'page.mouse.move(x, y, { steps: 10 }) 是线性插值，风控可识别',
          '贝塞尔曲线控制点 + 缓入缓出加速度（invisible_playwright 的 human mouse movement）',
        ],
        source: 'github.com/feder-cr/invisible_playwright',
      },
      {
        title: '时序侧信道',
        status: 'caution',
        summary: '即使 isTrusted 伪造为 true，事件间隔、event.path、sourceCapabilities 仍暴露脚本化。',
        points: [
          '按键间隔随机化（真实人 80~200ms 抖动）',
          'event.path / sourceCapabilities 缺失 → 判定伪造',
        ],
      },
      {
        title: 'humanize 层',
        status: 'reference',
        summary: '不用 page.keyboard.type（isTrusted=false 合成），而直接 CDP dispatchKeyEvent 逐键注入，附带正确硬件参数。',
        points: [
          'CDP dispatchKeyEvent = 真实键盘输入（isTrusted=true）',
          '适合验证码/登录态敏感场景',
        ],
      },
    ],
  },
];

export const PROBE_TECH_LEVEL_LABEL: Record<ProbeLevel, string> = {
  L3: '真实输入（CDP）',
  L2: '封装输入（Playwright）',
  L1: '合成事件（JS）',
};

export const PROBE_TECH_STATUS_LABEL: Record<ProbeStatus, string> = {
  proven: '已落地',
  reference: '开源参考',
  caution: '注意',
};
