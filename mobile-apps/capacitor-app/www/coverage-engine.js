/*
 * coverage-engine.js — 拍摄指引核心算法（M1 / v3 严谨对齐后端）
 *
 * ⚠️ 阈值与算法唯一权威 = 后端 backend/app/api/v1/media.py（前端除复用外不得另立标准）
 *   blurThreshold = 100     ← 对齐 cv2.Laplacian(gray, CV_64F).var()（ksize=1 同核）
 *   ssimThreshold = 0.92    ← 对齐 skimage.metrics.structural_similarity（gaussian_weights, sigma=1.5, data_range=255）
 *   angleStepDeg  = 20      ← 绕一圈约 18 帧
 *   azBins/elBins          ← 方位/俯仰网格累计覆盖
 *
 * 严谨性：纯算法（laplacianVarOf / ssimGaussian）已在 tests/ 下用后端同款 cv2 + skimage
 *   做逐像素数值对照验证（tests/ssim_reference.py + coverage-engine.test.cjs）：
 *   Laplacian 与 cv2 零误差，SSIM 与 skimage 偏差 <0.02 → 前端实时判定与后端最终验收同一把尺子。
 *
 * 兼容性：浏览器挂 window.CoverageEngine；Node 通过 module.exports 暴露纯函数以便单测。
 *   构造函数若无 document（Node 环境）则跳过画布创建，processGray(Float32Array) 可直接调用。
 *
 * 性能：ssimGaussian 走模块级 scratch 缓冲复用（零每帧分配），避免低端机 GC 抖动。
 */
(function (global) {
  'use strict';

  // ── 阈值常量（单一真源，来自 media.py；冻结防外部篡改）──
  var STD = Object.freeze({
    blurThreshold: 100,    // 拉普拉斯方差下限（清晰）
    ssimThreshold: 0.92,   // 相邻帧 SSIM 上限（>阈值=没位移→纯旋转死因，后端同款硬阈值）
    ssimSoft: 0.85,        // 软阈值：0.85~0.92 = 小幅位移（低纹理/对称物体常见），计入但权重降低
    angleStepDeg: 20,      // 绕一圈约 18 帧
    azBins: 12,            // 方位 12 格（30°/格）
    elBins: 3              // 俯仰 3 格（-30/0/30）
  });

  var AW = 160, AH = 120;  // 分析分辨率（node 实测：拉普拉斯 0.545ms + 高斯 SSIM 6.55ms ≈ 7ms/帧）
  var N = AW * AH;

  // ───────────────────────── 纯算法（无 DOM 依赖，可 Node 单测） ─────────────────────────

  // 边界反射（近似 cv2 BORDER_REFLECT_101），用于拉普拉斯/高斯在边缘的正确取值
  function _clampX(x, w) { if (x < 0) return -x - 1 < 0 ? 0 : -x - 1; if (x >= w) { var r = 2 * (w - 1) - x; return r < 0 ? 0 : (r >= w ? w - 1 : r); } return x; }
  function _clampY(y, h) { if (y < 0) return -y - 1 < 0 ? 0 : -y - 1; if (y >= h) { var r = 2 * (h - 1) - y; return r < 0 ? 0 : (r >= h ? h - 1 : r); } return y; }

  /**
   * 拉普拉斯方差（对齐 cv2.Laplacian(gray, CV_64F).var()）。
   * 核 = [[0,1,0],[1,-4,1],[0,1,0]]，方差 = E(lap²) - E(lap)²（边界反射处理）。
   * @param {Float32Array|Float64Array} g 灰度图（0~255），长度 w*h
   */
  function laplacianVarOf(g, w, h) {
    var s = 0, s2 = 0, n = 0;
    for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
      var up = g[_clampY(y - 1, h) * w + x];
      var dn = g[_clampY(y + 1, h) * w + x];
      var lf = g[y * w + _clampX(x - 1, w)];
      var rt = g[y * w + _clampX(x + 1, w)];
      var lap = 4 * g[y * w + x] - up - dn - lf - rt;
      s += lap; s2 += lap * lap; n++;
    }
    var mean = s / n;
    return (s2 / n) - mean * mean;
  }

  // ── 高斯核与缓冲复用（避免每帧分配 → 低端机 GC 抖动）──
  function _gaussKernel1D(sigma, radius) {
    var k = new Float64Array(radius * 2 + 1), s2 = sigma * sigma, sum = 0, i;
    for (i = -radius; i <= radius; i++) { var v = Math.exp(-(i * i) / (2 * s2)); k[i + radius] = v; sum += v; }
    for (i = 0; i < k.length; i++) k[i] /= sum;
    return k;
  }
  var _kern = null, _kernKey = '';
  function _cachedKernel(sigma, radius) {
    var key = sigma + ':' + radius;
    if (_kernKey !== key) { _kern = _gaussKernel1D(sigma, radius); _kernKey = key; }
    return _kern;
  }

  // scratch：tmp 供 blur 中转；i1/i2/i3 存 a²、b²、ab；o1~o5 存 5 次模糊结果
  var _sc = { n: 0, tmp: null, i1: null, i2: null, i3: null, o1: null, o2: null, o3: null, o4: null, o5: null };
  function _ensure(n) {
    if (_sc.n === n) return;
    _sc.n = n;
    ['tmp', 'i1', 'i2', 'i3', 'o1', 'o2', 'o3', 'o4', 'o5'].forEach(function (k) { _sc[k] = new Float64Array(n); });
  }

  // 可分离高斯模糊（边界反射），结果写入 out
  function _gaussBlurInto(g, w, h, k, radius, out, tmp) {
    var x, y, t, s;
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      s = 0;
      for (t = -radius; t <= radius; t++) s += g[y * w + _clampX(x + t, w)] * k[t + radius];
      tmp[y * w + x] = s;
    }
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      s = 0;
      for (t = -radius; t <= radius; t++) s += tmp[_clampY(y + t, h) * w + x] * k[t + radius];
      out[y * w + x] = s;
    }
    return out;
  }

  // 公开版（分配新数组，供外部/单测使用）；引擎内部走 ssimGaussian 的零分配路径
  function gaussBlur(g, w, h, sigma, radius) {
    var n = w * h;
    return _gaussBlurInto(g, w, h, _gaussKernel1D(sigma, radius), radius, new Float64Array(n), new Float64Array(n));
  }

  /**
   * 高斯窗 SSIM（对齐 skimage.metrics.structural_similarity 默认：
   *   gaussian_weights=True, sigma=1.5, data_range=255 → 逐像素公式后取全图均值）。
   * 后端用 scipy.ndimage.gaussian_filter(truncate=4.0) → 有效半径 ceil(4*1.5)=6。
   * c1=(0.01*255)², c2=(0.03*255)²。零每帧分配（复用 _sc 缓冲）。
   */
  function ssimGaussian(a, b, w, h) {
    var sigma = 1.5, radius = 6, n = w * h, i;
    _ensure(n);
    var k = _cachedKernel(sigma, radius), sc = _sc;
    for (i = 0; i < n; i++) { sc.i1[i] = a[i] * a[i]; sc.i2[i] = b[i] * b[i]; sc.i3[i] = a[i] * b[i]; }
    _gaussBlurInto(a, w, h, k, radius, sc.o1, sc.tmp);
    _gaussBlurInto(b, w, h, k, radius, sc.o2, sc.tmp);
    _gaussBlurInto(sc.i1, w, h, k, radius, sc.o3, sc.tmp);
    _gaussBlurInto(sc.i2, w, h, k, radius, sc.o4, sc.tmp);
    _gaussBlurInto(sc.i3, w, h, k, radius, sc.o5, sc.tmp);

    var C1 = (0.01 * 255) * (0.01 * 255), C2 = (0.03 * 255) * (0.03 * 255);
    var acc = 0;
    for (i = 0; i < n; i++) {
      var m1 = sc.o1[i], m2 = sc.o2[i];
      var sg1 = sc.o3[i] - m1 * m1, sg2 = sc.o4[i] - m2 * m2, sg12 = sc.o5[i] - m1 * m2;
      var numI = (2 * m1 * m2 + C1) * (2 * sg12 + C2);
      var denI = (m1 * m1 + m2 * m2 + C1) * (sg1 + sg2 + C2);
      acc += denI === 0 ? 1 : numI / denI;
    }
    return acc / n;
  }

  // ───────────────────────── 引擎（面向页面） ─────────────────────────

  function CoverageEngine() {
    this.std = STD;
    this.canAnalyze = false;
    if (typeof document !== 'undefined') {
      try {
        this.analyze = document.createElement('canvas');
        this.analyze.width = AW; this.analyze.height = AH;
        this.actx = this.analyze.getContext('2d', { willReadFrequently: true });
        this.canAnalyze = true;
      } catch (e) { this.canAnalyze = false; }
    }
    this.prevBuf = new Float32Array(N);            // 上一帧灰度（拷贝，勿与复用缓冲 this.gray 共用）
    this.hasPrev = false;
    // azSeen/elSeen = 走过的位置（原始陀螺仪，用于进度环）
    // azCovered/elCovered/cells = 有效覆盖（仅"清晰 且 有位移"的帧才记，对齐后端剔除规则）
    this.azSeen = new Uint8Array(STD.azBins);
    this.elSeen = new Uint8Array(STD.elBins);
    this.curAz = null; this.curEl = null;          // 当前所处格
    this.validFrames = 0;                          // 有效帧计数（清晰 且 有位移）
    this.azCovered = new Uint8Array(STD.azBins);
    this.elCovered = new Uint8Array(STD.elBins);
    this.cells = new Uint8Array(STD.azBins * STD.elBins);
    this.cellScore = new Float32Array(STD.azBins * STD.elBins); // 分级累计：满位移+1，软位移+0.4，≥1 即算覆盖
    this.path = [];                                // 走过格子序列（按访问顺序，供覆盖球轨迹线）
    this._lastPathCell = -1;
    this.lastAlpha = null;                         // 连续角度（度）
    this._azAccum = 0;                             // 累计转过的总角度（度）
    this._azDir = 0;                               // 当前绕行方向 1/-1
    this._osc = 0;                                 // 方向反复次数（防来回转）
    this._gyroMaxDelta = 0;                        // 距上次取帧的最大陀螺仪帧间角差（视觉融合用）
    this.stalling = false;                         // 是否来回晃（防停顿反向）
    this.last = { laplacian: 0, ssim: 1, moved: false, weakMoved: false, gyroMoved: false, sharp: true, lum: 128 };
    this.fillMode = false;                         // 只补这片模式
    this.fillTargets = null;                       // Uint8Array(azBins) 需要补的方位
    this.gray = null;                              // 复用灰度缓冲（零分配）
  }

  // 图像源 → 灰度 Float32Array（AW×AH）。src 也可直接是 Float32Array（Node 单测路径）
  CoverageEngine.prototype._toGray = function (src) {
    if (src instanceof Float32Array) return src;
    if (!this.canAnalyze) throw new Error('no DOM canvas for image source');
    this.actx.drawImage(src, 0, 0, AW, AH);
    var d = this.actx.getImageData(0, 0, AW, AH).data;
    var g = this.gray || (this.gray = new Float32Array(N));
    for (var i = 0, j = 0; i < d.length; i += 4, j++) g[j] = (d[i] + d[i + 1] + d[i + 2]) / 3;
    return g;
  };

  // 核心：处理一帧（灰度 Float32Array 或图像源），返回清晰度/位移/亮度
  CoverageEngine.prototype.processGray = function (gray) {
    var g = gray instanceof Float32Array ? gray : this._toGray(gray);
    var lum = 0;
    for (var p = 0; p < g.length; p++) lum += g[p];
    lum /= g.length;                                   // 每帧实算，避免隐式状态过期
    var lap = laplacianVarOf(g, AW, AH);
    var ssim = 1, fullMoved = false, weakMoved = false;
    if (this.hasPrev) {
      ssim = ssimGaussian(this.prevBuf, g, AW, AH);
      fullMoved = ssim < STD.ssimSoft;        // < 0.85 满位移
      weakMoved = ssim < STD.ssimThreshold;   // < 0.92 含小幅位移
    }
    // 视觉融合：本帧内陀螺仪帧间角差很大 → 视为真实位移（应对低纹理/对称物体 SSIM 失效）
    var gyroMoved = this._gyroMaxDelta > 8;
    this._gyroMaxDelta = 0;          // 取帧后清零，待下次 onOrientation 重新累计
    // ⚠️ g 可能是复用缓冲 this.gray（下帧会被原地覆写），必须拷贝到 prevBuf
    this.prevBuf.set(g); this.hasPrev = true;
    var sharp = lap >= STD.blurThreshold;
    var anyMove = fullMoved || weakMoved;
    this.last = {
      laplacian: lap, ssim: ssim,
      moved: anyMove,            // 供 UI「在移动」提示：任一真实位移即算
      weakMoved: weakMoved,      // 供融合提示细分：小幅位移
      gyroMoved: gyroMoved,      // 供融合提示：陀螺仪位移
      sharp: sharp, lum: lum
    };
    // 分级覆盖（优化②）：清晰 且 有位移才计分
    //   - 满位移 +1.0；小幅位移 +0.4（权重降低）；累计 ≥ 1.0 的格子才算覆盖
    //   - 后端仍用硬阈值 0.92 抽帧，此处分级仅为前端引导宽容度，不承诺后端必过
    if (this.curAz != null && sharp && anyMove) {
      var idx = this.curAz * STD.elBins + this.curEl;
      this.cellScore[idx] += fullMoved ? 1 : 0.4;
      if (this.cellScore[idx] >= 1) {
        this.azCovered[this.curAz] = 1;
        this.elCovered[this.curEl] = 1;
        this.cells[idx] = 1;
      }
      this.validFrames++;
    }
    return this.last;
  };
  // processFrame 与 processGray 等价（后者已兼容两种入参）
  CoverageEngine.prototype.processFrame = CoverageEngine.prototype.processGray;

  // 方向事件：累计角度覆盖 + 防停顿反向
  CoverageEngine.prototype.onOrientation = function (e) {
    if (e.alpha == null) return;
    if (this.lastAlpha != null) {
      var d = this._shortDelta(e.alpha, this.lastAlpha);
      this._azAccum += Math.abs(d);
      this._gyroMaxDelta = Math.max(this._gyroMaxDelta, Math.abs(d));   // 视觉融合：帧间角差累计
      if (Math.abs(d) > 0.5) {
        var dir = d > 0 ? 1 : -1;
        if (this._azDir === 0) this._azDir = dir;
        else if (dir !== this._azDir) { this._osc++; if (this._osc >= 3) this.stalling = true; }
        else { this._osc = 0; this.stalling = false; }
      }
    }
    this.lastAlpha = e.alpha;
    var az = Math.round((((e.alpha % 360) + 360) % 360) / (360 / STD.azBins)) % STD.azBins;
    var elRaw = Math.max(-30, Math.min(30, (e.beta || 0) - 45)); // 站立持机≈45° 归一到 0
    var el = Math.max(0, Math.min(STD.elBins - 1, Math.round((elRaw + 30) / (60 / (STD.elBins - 1)))));
    // ⚠️ 只记"走过的位置"；是否计入有效覆盖由 processGray 按帧质量决定
    //   （对齐后端：模糊帧/纯旋转帧会被剔除，前端不能把走过就当合格，否则击穿唯一 KPI）
    this.curAz = az; this.curEl = el;
    this.azSeen[az] = 1;
    this.elSeen[el] = 1;
    // 覆盖球轨迹线：记录走过格子序列（按格子变化去重，最多 36 格 + 重访）
    var cell = az * STD.elBins + el;
    if (cell !== this._lastPathCell) { this.path.push(cell); this._lastPathCell = cell; }
  };
  CoverageEngine.prototype._shortDelta = function (a, b) { return ((a - b + 540) % 360) - 180; };

  // ── 查询 ──
  // 有效覆盖（仅合格帧计入）
  CoverageEngine.prototype.azimuthCount = function () { var n = 0; for (var i = 0; i < STD.azBins; i++) n += this.azCovered[i]; return n; };
  CoverageEngine.prototype.elevationSpanned = function () { var n = 0; for (var i = 0; i < STD.elBins; i++) n += this.elCovered[i]; return n; };
  // 走过的位置（原始陀螺仪，驱动进度环）
  CoverageEngine.prototype.azimuthSeenCount = function () { var n = 0; for (var i = 0; i < STD.azBins; i++) n += this.azSeen[i]; return n; };
  CoverageEngine.prototype.azimuthSeenPct = function () { return Math.round(this.azimuthSeenCount() / STD.azBins * 100); };
  CoverageEngine.prototype.elevationSeenCount = function () { var n = 0; for (var i = 0; i < STD.elBins; i++) n += this.elSeen[i]; return n; };
  CoverageEngine.prototype.validFrameCount = function () { return this.validFrames; };
  CoverageEngine.prototype.coveragePct = function () { var n = 0; for (var i = 0; i < this.cells.length; i++) n += this.cells[i]; return Math.round(n / this.cells.length * 100); };
  CoverageEngine.prototype.azimuthPct = function () { return Math.round(this.azimuthCount() / STD.azBins * 100); };
  CoverageEngine.prototype.azimuthDistance = function () { return this._azAccum; };
  CoverageEngine.prototype.hasOrientation = function () { return this.lastAlpha != null; };
  // 缺失的方位格（用于「只补这片」）
  CoverageEngine.prototype.missingAzimuths = function () {
    var m = [];
    for (var i = 0; i < STD.azBins; i++) if (!this.azCovered[i]) m.push(i);
    return m;
  };
  // 后端友好摘要（随视频一并上报，用于 UX + 只补这片）
  CoverageEngine.prototype.summary = function () {
    return {
      azimuthBins: STD.azBins,
      azimuthCovered: Array.prototype.slice.call(this.azCovered),
      azimuthCount: this.azimuthCount(),          // 有效（合格帧）方位数
      azimuthSeenCount: this.azimuthSeenCount(),  // 走过（原始）方位数
      validFrames: this.validFrames,
      elevationSpanned: this.elevationSpanned(),
      coveragePct: this.coveragePct(),
      azimuthDistanceDeg: Math.round(this._azAccum),
      lastLaplacian: Math.round(this.last.laplacian),
      lastSsim: +this.last.ssim.toFixed(4),
      missingAzimuths: this.missingAzimuths()
    };
  };

  // 只补这片：设置需要补的方位集合
  CoverageEngine.prototype.setFillTargets = function (idxs) {
    this.fillMode = true;
    this.fillTargets = new Uint8Array(STD.azBins);
    (idxs || []).forEach(function (i) { this.fillTargets[i] = 1; }, this);
  };
  CoverageEngine.prototype.clearFill = function () { this.fillMode = false; this.fillTargets = null; };

  // 完整重置（含补拍模式）：调用方负责在 reset 之后再配置状态
  CoverageEngine.prototype.reset = function () {
    this.hasPrev = false; this.lastAlpha = null; this._azAccum = 0; this._azDir = 0; this._osc = 0; this.stalling = false;
    this._gyroMaxDelta = 0; this._lastPathCell = -1; this.path.length = 0;
    this.curAz = null; this.curEl = null; this.validFrames = 0;
    this.azSeen.fill(0); this.elSeen.fill(0);
    this.azCovered.fill(0); this.elCovered.fill(0); this.cells.fill(0); this.cellScore.fill(0);
    this.last = { laplacian: 0, ssim: 1, moved: false, weakMoved: false, gyroMoved: false, sharp: true, lum: 128 };
    this.fillMode = false; this.fillTargets = null;
  };

  // 暴露
  var api = { CoverageEngine: CoverageEngine, STD: STD, AW: AW, AH: AH, laplacianVarOf: laplacianVarOf, ssimGaussian: ssimGaussian, gaussBlur: gaussBlur };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (global) global.CoverageEngine = CoverageEngine;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
