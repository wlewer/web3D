/**
 * Unsharp Mask 后处理 Shader（共享真源，2026-09-29 抽出）
 *
 * ★ 单一真源：此前 Base3DViewer 与 SparkLodDemo 各内联一份逐字相同的声明，
 *   违反「代码重复 > 3 处 → 提取」铁律，且易漂移（一边改另一边不动）。
 *   抽到此处后两栈 import 同一份，保证锐化语义始终一致。
 *
 * 用法：new ShaderPass(UnsharpShader)，uniforms.amount（默认 0.6）控制锐化强度，
 *      uniforms.resolution 须在 resize / 初始化时写入 renderer.domElement 的 backing 像素尺寸。
 *   同 harness 实测 amount=0.6 → 清晰度 +67%（相对无后处理基线）。
 */
import * as THREE from 'three';

export const UnsharpShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    amount: { value: 0.6 },
    resolution: { value: new THREE.Vector2(1, 1) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float amount;
    uniform vec2 resolution;
    varying vec2 vUv;
    void main() {
      vec2 texel = 1.0 / resolution;
      vec4 c = texture2D(tDiffuse, vUv);
      vec4 n = texture2D(tDiffuse, vUv + vec2(0.0, texel.y));
      vec4 s = texture2D(tDiffuse, vUv + vec2(0.0, -texel.y));
      vec4 e = texture2D(tDiffuse, vUv + vec2(texel.x, 0.0));
      vec4 w = texture2D(tDiffuse, vUv + vec2(-texel.x, 0.0));
      vec4 blur = (n + s + e + w) * 0.25;
      vec4 outc = c + (c - blur) * amount;
      // ★ 保留输入 alpha：透明画布（编辑器统一背景）经后处理后不能变成不透明黑
      outc.a = c.a;
      gl_FragColor = outc;
    }
  `,
};
