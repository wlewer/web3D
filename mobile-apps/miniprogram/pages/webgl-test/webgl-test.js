/**
 * WebGL 原生测试 — 验证小程序 Canvas WebGL 可用性
 * 画一个旋转的彩色三角形
 */
const i18n = require('../../utils/i18n');

Page({
  data: {
    webglStatus: i18n.t('webglTest.init'),
    fps: '--'
  },

  onReady() {
    this.initWebGL();
  },

  initWebGL() {
    const query = wx.createSelectorQuery();
    query.select('#webgl')
      .node()
      .exec((res) => {
        if (!res || !res[0] || !res[0].node) {
          this.setData({ webglStatus: i18n.t('webglTest.canvasFailed') });
          return;
        }

        const canvas = res[0].node;
        const gl = canvas.getContext('webgl');

        if (!gl) {
          this.setData({ webglStatus: i18n.t('webglTest.ctxFailed') });
          return;
        }

        this.setData({ webglStatus: i18n.t('webglTest.ok') });
        this.gl = gl;
        this.canvas = canvas;

        // 初始化渲染
        this.setupShaders();
        this.setupGeometry();
        this.startRender();
      });
  },

  setupShaders() {
    const gl = this.gl;

    const vs = gl.createShader(gl.VERTEX_SHADER);
    gl.shaderSource(vs, `
      attribute vec2 aPosition;
      attribute vec3 aColor;
      varying vec3 vColor;
      uniform float uTime;
      void main() {
        float s = sin(uTime), c = cos(uTime);
        vec2 rotated = vec2(aPosition.x * c - aPosition.y * s,
                            aPosition.x * s + aPosition.y * c);
        gl_Position = vec4(rotated * 0.8, 0.0, 1.0);
        vColor = aColor;
      }
    `);
    gl.compileShader(vs);

    const fs = gl.createShader(gl.FRAGMENT_SHADER);
    gl.shaderSource(fs, `
      precision mediump float;
      varying vec3 vColor;
      void main() {
        gl_FragColor = vec4(vColor, 1.0);
      }
    `);
    gl.compileShader(fs);

    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.useProgram(program);

    this.program = program;
    this.uTime = gl.getUniformLocation(program, 'uTime');
    this.aPos = gl.getAttribLocation(program, 'aPosition');
    this.aColor = gl.getAttribLocation(program, 'aColor');
  },

  setupGeometry() {
    const gl = this.gl;

    // 三角形顶点 + 颜色
    const vertices = new Float32Array([
       0.0,  0.6,  1.0, 0.2, 0.8,  // 顶 (紫)
      -0.6, -0.4,  0.2, 1.0, 0.5,  // 左下 (绿)
       0.6, -0.4,  0.2, 0.5, 1.0,  // 右下 (蓝)
    ]);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);

    gl.enableVertexAttribArray(this.aPos);
    gl.vertexAttribPointer(this.aPos, 2, gl.FLOAT, false, 20, 0);

    gl.enableVertexAttribArray(this.aColor);
    gl.vertexAttribPointer(this.aColor, 3, gl.FLOAT, false, 20, 8);
  },

  startRender() {
    const gl = this.gl;
    const canvas = this.canvas;
    let frameCount = 0;
    let lastFpsTime = Date.now();
    this._stopRender = false;

    const render = () => {
      if (this._stopRender) return;
      const width = canvas.width;
      const height = canvas.height;
      gl.viewport(0, 0, width, height);
      gl.clearColor(0.05, 0.05, 0.1, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT);

      gl.uniform1f(this.uTime, Date.now() * 0.001);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      frameCount++;
      const now = Date.now();
      if (now - lastFpsTime >= 1000) {
        this.setData({ fps: frameCount });
        frameCount = 0;
        lastFpsTime = now;
      }

      if (canvas.requestAnimationFrame) {
        canvas.requestAnimationFrame(render);
      } else {
        setTimeout(render, 16);
      }
    };

    render();
  },

  onUnload() {
    this._stopRender = true;
    if (this._animTimer) clearTimeout(this._animTimer);
    if (this.gl) {
      this.gl = null;
    }
  }
});
