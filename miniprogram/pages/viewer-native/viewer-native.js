/**
 * 小程序原生 3D 查看器 v4 — 纯 WebGL
 * 无 Three.js 依赖，直接用 Canvas WebGL API
 * 可靠的 3D 渲染 + 触控交互 + 自动环绕
 */
const modelService = require('../../services/model');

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
    loadingText: '初始化中...',
    fps: '--'
  },
  modelId: '',
  gl: null, canvas: null,
  program: null, geo: null,
  rotY: 0, rotX: 0,
  autoRotate: true, dragging: false,
  lastX: 0, lastY: 0,
  animTimer: null, destroyed: false,

  onLoad(opts) {
    this.modelId = opts.id || '';
    if (!this.modelId) { wx.navigateBack(); return; }
    this._initTimer = setTimeout(() => {
      if (this.destroyed) return;
      this.init();
    }, 200);
  },

  async init() {
    try {
      this.setData({ loadingText: '获取画布...' });
      this.canvas = await this.getCanvas();
      if (!this.canvas) throw new Error('Canvas不可用');

      this.setData({ loadingText: '初始化渲染器...' });
      this.gl = this.canvas.getContext('webgl');
      if (!this.gl) throw new Error('WebGL不可用');

      const gl = this.gl;

      // Shader
      const prog = gl.createProgram();
      gl.attachShader(prog, compileShader(gl, gl.VERTEX_SHADER, VS));
      gl.attachShader(prog, compileShader(gl, gl.FRAGMENT_SHADER, FS));
      gl.linkProgram(prog);
      gl.useProgram(prog);
      this.program = prog;
      this.uMVP = gl.getUniformLocation(prog, 'uMVP');
      this.uModel = gl.getUniformLocation(prog, 'uModel');
      this.aPos = gl.getAttribLocation(prog, 'aPosition');
      this.aNorm = gl.getAttribLocation(prog, 'aNormal');
      this.aColor = gl.getAttribLocation(prog, 'aColor');

      // 模型
      this.setData({ loadingText: '创建模型...' });
      const colorSet = [
        [0.42,0.23,0.90], [0.25,0.55,0.95], [0.60,0.25,0.85],
        [0.30,0.45,0.90], [0.50,0.30,0.85], [0.45,0.20,0.88]
      ];
      this.geo = createIco(gl, colorSet);

      // 模型名
      this.setData({ loadingText: '加载信息...' });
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
        title: '3D渲染初始化失败',
        content: e.message + '\n\n可能是此设备不支持 WebGL',
        confirmText: '返回',
        showCancel: false,
        success: () => wx.navigateBack()
      });
    }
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
      gl.enableVertexAttribArray(this.aNorm);
      gl.vertexAttribPointer(this.aNorm, 3, gl.FLOAT, false, this.geo.stride, 12);
      gl.enableVertexAttribArray(this.aColor);
      gl.vertexAttribPointer(this.aColor, 3, gl.FLOAT, false, this.geo.stride, 24);
      gl.drawArrays(gl.TRIANGLES, 0, this.geo.count);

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
