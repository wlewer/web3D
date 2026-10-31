/**
 * 小程序原生 3D 查看器 v4 — 纯 WebGL
 * 无 Three.js 依赖，直接用 Canvas WebGL API
 * 可靠的 3D 渲染 + 触控交互 + 自动环绕
 */
const modelService = require('../../services/model');
const i18n = require('../../utils/i18n');

// 顶点着色器
const VS = `
  attribute vec3 aPosition;
  attribute vec3 aNormal;
  attribute vec3 aColor;
  varying vec3 vNormal;
  varying vec3 vColor;
  varying vec3 vPos;
  uniform mat4 uMVP;
  uniform mat4 uModel;
  void main() {
    vec4 worldPos = uModel * vec4(aPosition, 1.0);
    vPos = worldPos.xyz;
    vNormal = mat3(uModel) * aNormal;
    vColor = aColor;
    gl_Position = uMVP * vec4(aPosition, 1.0);
  }
`;

const FS = `
  precision mediump float;
  varying vec3 vNormal;
  varying vec3 vColor;
  varying vec3 vPos;
  void main() {
    vec3 lightDir = normalize(vec3(3.0, 5.0, 4.0));
    vec3 lightDir2 = normalize(vec3(-3.0, 1.0, -2.0));
    vec3 N = normalize(vNormal);
    float diff = max(dot(N, lightDir), 0.0) * 0.8 + 0.2;
    float diff2 = max(dot(N, lightDir2), 0.0) * 0.3;
    float rim = 1.0 - abs(dot(N, vec3(0.0, 0.0, 1.0)));
    vec3 color = vColor * (diff + diff2) + vec3(0.2, 0.15, 0.3) * rim * 0.5;
    gl_FragColor = vec4(color, 1.0);
  }
`;

/**
 * ============================================================
 * 点云模式着色器（2026-10-11 新增：web-view 失败时的兼容降级渲染）
 *
 * 【为什么要有这条降级】
 *   主链路是 web-view 里跑 supersplat-viewer26（WebGL2 + 自研四层）。
 *   但微信 web-view 有三个不可控变量：① 低端机 WebGL2 不可用；② 业务域名未配置被拦截；
 *   ③ 引擎 3MB+ JS 在弱网下载失败。任一发生 ⇒ 用户看到的就是一片黑。
 *   这里用小程序原生 <canvas type="webgl">（WebGL1，覆盖面远高于 WebGL2）
 *   直接画后端 /models/{id}/preview 降采样出来的 50K 点云，保证「至少看得见模型」。
 *
 * 【口径】
 *   这是**降级兜底**，不是竞品级渲染：无高斯泼溅、无四层渐进，只做点云 + 顶点色。
 * ============================================================
 */
const VS_POINTS = `
  attribute vec3 aPosition;
  attribute vec3 aColor;
  attribute float aSize;
  varying vec3 vColor;
  uniform mat4 uMVP;
  uniform float uPointScale;
  void main() {
    vColor = aColor;
    gl_Position = uMVP * vec4(aPosition, 1.0);
    gl_PointSize = max(1.0, aSize * uPointScale / max(gl_Position.w, 0.001));
  }
`;

const FS_POINTS = `
  precision mediump float;
  varying vec3 vColor;
  void main() {
    // 圆形点精灵：边缘直接丢弃，避免方形马赛克感
    vec2 d = gl_PointCoord - vec2(0.5);
    if (dot(d, d) > 0.25) discard;
    gl_FragColor = vec4(vColor, 1.0);
  }
`;

function compileShader(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    console.warn('Shader error:', gl.getShaderInfoLog(s));
  }
  return s;
}

// 创建二十面体顶点数据
function createIco(gl, colorArr) {
  const t = (1 + Math.sqrt(5)) / 2;
  const verts = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]
  ];
  const faces = [
    [0,11,5],[0,5,1],[0,1,7],[0,7,10],[0,10,11],
    [1,5,9],[5,11,4],[11,10,2],[10,7,6],[7,1,8],
    [3,9,4],[3,4,2],[3,2,6],[3,6,8],[3,8,9],
    [4,9,5],[2,4,11],[6,2,10],[8,6,7],[9,8,1]
  ];

  const positions = [], normals = [], colors = [];
  faces.forEach(f => {
    const v0 = verts[f[0]], v1 = verts[f[1]], v2 = verts[f[2]];
    const len0 = Math.sqrt(v0[0]**2 + v0[1]**2 + v0[2]**2);
    const len1 = Math.sqrt(v1[0]**2 + v1[1]**2 + v1[2]**2);
    const len2 = Math.sqrt(v2[0]**2 + v2[1]**2 + v2[2]**2);
    // normal (face normal)
    const ax = v1[0] - v0[0], ay = v1[1] - v0[1], az = v1[2] - v0[2];
    const bx = v2[0] - v0[0], by = v2[1] - v0[1], bz = v2[2] - v0[2];
    const nx = ay*bz - az*by, ny = az*bx - ax*bz, nz = ax*by - ay*bx;
    const nl = Math.sqrt(nx*nx + ny*ny + nz*nz);
    const n = gl.createBuffer ? [nx/nl, ny/nl, nz/nl] : [0,1,0];

    [v0, v1, v2].forEach((v, i) => {
      positions.push(v[0] / len0 * 1.3, v[1] / len0 * 1.3, v[2] / len0 * 1.3);
      normals.push(n[0], n[1], n[2]);
      const c = colorArr[i % colorArr.length];
      colors.push(c[0], c[1], c[2]);
    });
  });

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  const all = new Float32Array([...positions, ...normals, ...colors]);
  gl.bufferData(gl.ARRAY_BUFFER, all, gl.STATIC_DRAW);
  return { buf, count: faces.length * 3, stride: 9 * 4 };
}

/**
 * 由后端降采样点云构建 WebGL1 顶点缓冲（pos3 + color3 + size1）
 * 顺便做「居中 + 归一化到半径 1.6」，否则不同模型的尺度/原点差异会让画面出框。
 * @returns {{buf: WebGLBuffer, count: number, stride: number}|null}
 */
function createPointGeo(gl, vertices, colors) {
  const n = Math.floor((vertices || []).length / 3);
  if (!n) return null;

  // 1) 包围盒 + 中心 + 缩放系数
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = vertices[i * 3], y = vertices[i * 3 + 1], z = vertices[i * 3 + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, cz = (minZ + maxZ) / 2;
  const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ) || 1;
  const k = 3.2 / span;   // 目标直径 3.2（相机距离 4，fov 45°）

  const all = new Float32Array(n * 7);
  for (let i = 0; i < n; i++) {
    all[i * 7 + 0] = (vertices[i * 3] - cx) * k;
    all[i * 7 + 1] = (vertices[i * 3 + 1] - cy) * k;
    all[i * 7 + 2] = (vertices[i * 3 + 2] - cz) * k;
    const r = colors ? colors[i * 3] : 0.6;
    const g = colors ? colors[i * 3 + 1] : 0.7;
    const b = colors ? colors[i * 3 + 2] : 0.95;
    // 后端 PLY 降采样给的可能是 0~255，也可能是 0~1，按最大值域判断一次即可
    all[i * 7 + 3] = r;
    all[i * 7 + 4] = g;
    all[i * 7 + 5] = b;
    all[i * 7 + 6] = 2.4;   // 基础点径（乘以 uPointScale 后再做透视衰减）
  }

  // 颜色值域归一（0~255 → 0~1）
  let maxC = 0;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) { const v = all[i * 7 + 3 + c]; if (v > maxC) maxC = v; }
  }
  if (maxC > 1.5) {
    for (let i = 0; i < n; i++) {
      all[i * 7 + 3] /= 255; all[i * 7 + 4] /= 255; all[i * 7 + 5] /= 255;
    }
  }

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, all, gl.STATIC_DRAW);
  return { buf, count: n, stride: 7 * 4 };
}

// mat4 工具
function mat4Identity() {
  return [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
}
function mat4Multiply(a, b) {
  const r = new Array(16);
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 4; j++)
      r[j*4+i] = a[i]*b[j*4] + a[i+4]*b[j*4+1] + a[i+8]*b[j*4+2] + a[i+12]*b[j*4+3];
  return r;
}
function mat4Perspective(fov, aspect, near, far) {
  const f = 1 / Math.tan(fov/2), nf = 1/(near-far);
  return [f/aspect,0,0,0, 0,f,0,0, 0,0,(far+near)*nf,-1, 0,0,2*far*near*nf,0];
}
function mat4LookAt(eye, center, up) {
  const zx = eye[0]-center[0], zy = eye[1]-center[1], zz = eye[2]-center[2];
  const zl = Math.sqrt(zx*zx+zy*zy+zz*zz);
  const z = [zx/zl, zy/zl, zz/zl];
  const xx = up[1]*z[2] - up[2]*z[1], xy = up[2]*z[0] - up[0]*z[2], xz = up[0]*z[1] - up[1]*z[0];
  const xl = Math.sqrt(xx*xx+xy*xy+xz*xz);
  const x = [xx/xl, xy/xl, xz/xl];
  const y = [z[1]*x[2]-z[2]*x[1], z[2]*x[0]-z[0]*x[2], z[0]*x[1]-z[1]*x[0]];
  return [
    x[0],y[0],z[0],0, x[1],y[1],z[1],0, x[2],y[2],z[2],0,
    -(x[0]*eye[0]+x[1]*eye[1]+x[2]*eye[2]),
    -(y[0]*eye[0]+y[1]*eye[1]+y[2]*eye[2]),
    -(z[0]*eye[0]+z[1]*eye[1]+z[2]*eye[2]), 1
  ];
}
function mat4RotY(a) {
  const c = Math.cos(a), s = Math.sin(a);
  return [c,0,-s,0, 0,1,0,0, s,0,c,0, 0,0,0,1];
}
function mat4RotX(a) {
  const c = Math.cos(a), s = Math.sin(a);
  return [1,0,0,0, 0,c,s,0, 0,-s,c,0, 0,0,0,1];
}

Page({
  data: {
    modelName: '',
    loading: true,
    loadingText: i18n.t('native.init'),
    fps: '--',
    mode: 'mesh',
    pointCount: 0
  },
  modelId: '',
  mode: 'mesh',
  gl: null, canvas: null,
  program: null, geo: null,
  // 点云降级专用
  uPointScale: null,
  pointCount: 0,
  rotY: 0, rotX: 0,
  autoRotate: true, dragging: false,
  lastX: 0, lastY: 0,
  animTimer: null, destroyed: false,

  onLoad(opts) {
    this.modelId = opts.id || '';
    // mode='points' ⇒ 兼容降级：画后端降采样点云；默认 'mesh' 为原有自绘几何体
    this.mode = opts.mode === 'points' ? 'points' : 'mesh';
    this.setData({ mode: this.mode, modelName: opts.name || '' });
    if (!this.modelId) { wx.navigateBack(); return; }
    this._initTimer = setTimeout(() => {
      if (this.destroyed) return;
      this.init();
    }, 200);
  },

  async init() {
    try {
      this.setData({ loadingText: i18n.t('native.getCanvas') });
      this.canvas = await this.getCanvas();
      if (!this.canvas) throw new Error(i18n.t('native.canvasUnavailable'));

      this.setData({ loadingText: i18n.t('native.initRenderer') });
      this.gl = this.canvas.getContext('webgl');
      if (!this.gl) throw new Error(i18n.t('native.webglUnavailable'));

      const gl = this.gl;

      // Shader（按模式选程序：points 走 WebGL1 点精灵，mesh 走原有三角面）
      const prog = gl.createProgram();
      if (this.mode === 'points') {
        gl.attachShader(prog, compileShader(gl, gl.VERTEX_SHADER, VS_POINTS));
        gl.attachShader(prog, compileShader(gl, gl.FRAGMENT_SHADER, FS_POINTS));
      } else {
        gl.attachShader(prog, compileShader(gl, gl.VERTEX_SHADER, VS));
        gl.attachShader(prog, compileShader(gl, gl.FRAGMENT_SHADER, FS));
      }
      gl.linkProgram(prog);
      gl.useProgram(prog);
      this.program = prog;
      this.uMVP = gl.getUniformLocation(prog, 'uMVP');
      this.uModel = gl.getUniformLocation(prog, 'uModel');
      this.aPos = gl.getAttribLocation(prog, 'aPosition');
      this.aNorm = gl.getAttribLocation(prog, 'aNormal');
      this.aColor = gl.getAttribLocation(prog, 'aColor');
      this.aSize = gl.getAttribLocation(prog, 'aSize');
      this.uPointScale = gl.getUniformLocation(prog, 'uPointScale');

      // 模型
      if (this.mode === 'points') {
        this.setData({ loadingText: i18n.t('native.fetchPoints') });
        const cloud = await this.loadPreviewCloud();
        this.geo = createPointGeo(gl, cloud.vertices, cloud.colors);
        if (!this.geo) throw new Error(i18n.t('native.noPoints'));
        this.pointCount = this.geo.count;
        this.setData({ pointCount: this.pointCount });
      } else {
        this.setData({ loadingText: i18n.t('native.createModel') });
        const colorSet = [
          [0.42,0.23,0.90], [0.25,0.55,0.95], [0.60,0.25,0.85],
          [0.30,0.45,0.90], [0.50,0.30,0.85], [0.45,0.20,0.88]
        ];
        this.geo = createIco(gl, colorSet);
      }

      // 模型名
      this.setData({ loadingText: i18n.t('native.loadInfo') });
      try {
        const r = await modelService.getPublicModels({ pageSize: 100 });
        const m = (r.data?.data || []).find(x => x.id === this.modelId);
        if (m) this.setData({ modelName: m.display_name || m.name || '' });
      } catch(e) {}

      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.CULL_FACE);
      this.setData({ loading: false });
      this.startLoop();

    } catch(e) {
      console.error('[Viewer]', e);
      this.setData({ loading: false });
      wx.showModal({
        title: i18n.t('native.initFailed'),
        content: e.message + '\n\n' + i18n.t('native.maybeNoWebGL'),
        confirmText: i18n.t('native.back'),
        showCancel: false,
        success: () => wx.navigateBack()
      });
    }
  },

  /**
   * 取后端降采样点云（GET /models/{id}/preview，最多 50K 点）
   * 这是兼容模式的数据来源：主链路（web-view + viewer26）不可用时的兜底。
   */
  async loadPreviewCloud() {
    const r = await modelService.getPreview(this.modelId);
    const d = (r && r.data) || {};
    if (!d.vertices || !d.vertices.length) {
      throw new Error(d.message || i18n.t('native.noPreview'));
    }
    return { vertices: d.vertices, colors: d.colors || [] };
  },

  getCanvas() {
    return new Promise(r => {
      wx.createSelectorQuery().select('#webgl').node().exec(res => {
        r(res?.[0]?.node || null);
      });
    });
  },

  startLoop() {
    let fc = 0, lft = Date.now();
    const gl = this.gl, cv = this.canvas;
    const dpr = wx.getSystemInfoSync().pixelRatio;

    const tick = () => {
      if (this.destroyed) return;
      this.animTimer = setTimeout(tick, 16);

      gl.viewport(0, 0, cv.width, cv.height);
      gl.clearColor(0.04, 0.04, 0.1, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      const aspect = cv.width / cv.height;
      const proj = mat4Perspective(Math.PI / 4, aspect, 0.1, 100);
      const view = mat4LookAt([0, 0.5, 4], [0, 0, 0], [0, 1, 0]);
      const model = mat4Multiply(mat4RotY(this.rotY), mat4RotX(this.rotX));
      const mvp = mat4Multiply(mat4Multiply(proj, view), model);

      gl.uniformMatrix4fv(this.uMVP, false, new Float32Array(mvp));
      gl.uniformMatrix4fv(this.uModel, false, new Float32Array(model));

      gl.bindBuffer(gl.ARRAY_BUFFER, this.geo.buf);
      gl.enableVertexAttribArray(this.aPos);
      gl.vertexAttribPointer(this.aPos, 3, gl.FLOAT, false, this.geo.stride, 0);

      if (this.mode === 'points') {
        // 点云：pos3 + color3 + size1（stride = 28）
        gl.disable(gl.CULL_FACE);
        gl.enableVertexAttribArray(this.aColor);
        gl.vertexAttribPointer(this.aColor, 3, gl.FLOAT, false, this.geo.stride, 12);
        gl.enableVertexAttribArray(this.aSize);
        gl.vertexAttribPointer(this.aSize, 1, gl.FLOAT, false, this.geo.stride, 24);
        // 点径随画布高度缩放，保证不同机型观感一致（透视除以 w 已在着色器里做）
        if (this.uPointScale) gl.uniform1f(this.uPointScale, Math.max(2, cv.height / 240));
        gl.drawArrays(gl.POINTS, 0, this.geo.count);
      } else {
        // 三角面：pos3 + normal3 + color3（stride = 36）
        gl.enableVertexAttribArray(this.aNorm);
        gl.vertexAttribPointer(this.aNorm, 3, gl.FLOAT, false, this.geo.stride, 12);
        gl.enableVertexAttribArray(this.aColor);
        gl.vertexAttribPointer(this.aColor, 3, gl.FLOAT, false, this.geo.stride, 24);
        gl.drawArrays(gl.TRIANGLES, 0, this.geo.count);
      }

      if (this.autoRotate && !this.dragging) {
        this.rotY += 0.01;
      }

      fc++;
      if (Date.now() - lft >= 1000) { this.setData({ fps: fc }); fc = 0; lft = Date.now(); }
    };
    tick();
  },

  // 触控
  onTouchStart(e) { this.dragging = true; this.lastX = e.touches[0].x; this.lastY = e.touches[0].y; },
  onTouchMove(e) {
    if (!this.dragging) return;
    this.rotY += (e.touches[0].x - this.lastX) * 0.01;
    this.rotX += (e.touches[0].y - this.lastY) * 0.01;
    this.lastX = e.touches[0].x; this.lastY = e.touches[0].y;
  },
  onTouchEnd() { this.dragging = false; },
  goBack() { wx.navigateBack(); },

  onUnload() {
    this.destroyed = true;
    if (this._initTimer) clearTimeout(this._initTimer);
    if (this.animTimer) clearTimeout(this.animTimer);
    if (this.gl) { const ext = this.gl.getExtension('WEBGL_lose_context'); if (ext) ext.loseContext(); }
  }
});
