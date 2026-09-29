/**
 * ★★ shader 补丁「编译产物」守卫 —— 本项目「静默半截注入」类故障的通用断言。
 *
 * ── 为什么要它（2026-09-28 取证）──
 *   m14-wb-reveal 的色调通道（uWbTone）**长达三轮取证都没有生效**，而所有"常规"证据都是绿的：
 *     · 注入日志      "✅ shader 显形闸门已注入"  —— 但日志只说**闸门**，没说色调
 *     · stats.shaderPatched = true
 *     · 探针读回      mat.getParameter('uWbTone').data = 0.454 —— uniform 确实写进 material 了
 *     · 调制点        gaussianColor 赋值后确实没人覆盖它
 *   实情是：文件里 `applyInject` **定义了两次**（函数声明提升 ⇒ 后定义的赢），
 *   后一个只打 `gsplatSourceVS`，`injectMainVS` 是**死代码** ⇒ uWbTone 从未进入任何编译产物。
 *   抓 `shaderSource` 原文才能看见：6 个编译产物里 uRevealK 命中 1、**uWbTone/uWbSkelK 命中 0**。
 *
 * ── 故本模块只认一个真源：──
 *   **真正送进 GL 驱动器的 GLSL 文本**。日志、探针、正则匹配都只是"我们希望它生效"的证据；
 *   只有编译产物能证明"它确实生效"。
 *
 * ── 用法（两拍，勿合并）──
 *   await page.addInitScript(SHADER_GUARD_INIT, TOKENS);   // 必须在任何 shader 编译**之前**
 *   ... 页面加载、渲染若干帧 ...
 *   const g = await page.evaluate(SHADER_GUARD_READ);      // 取结果
 *
 * ★ 为什么用 addInitScript：后装的钩子只能看到"之后"编译的 shader；
 *   material 一旦编译完就缓存 variant，chunk 补丁对它来不及 ⇒ 钩子必须最先装。
 * ★ 为什么只存命中 token 的源码：一页有几十个 shader、gsplat 主 VS 近 10KB，
 *   全量塞进 window 会污染内存；命中判据由调用方以参数给出（addInitScript 支持传参）。
 */

/**
 * 安装钩子。`tokens` 为关心的关键字数组；只有命中任意一个的源码才会被留存。
 * ★ 本函数被 addInitScript 序列化，故**必须自包含**（不得引用模块作用域变量）。
 */
export function SHADER_GUARD_INIT(tokens) {
    window.__wbShaderGuard = { total: 0, shaders: [] };
    const TOK = Array.isArray(tokens) ? tokens : [];
    const hook = (proto) => {
        if (!proto || typeof proto.shaderSource !== 'function') return;
        const orig = proto.shaderSource;
        proto.shaderSource = function (sh, src) {
            try {
                const g = window.__wbShaderGuard;
                if (g) {
                    g.total += 1;
                    if (typeof src === 'string' && src.length < 600000) {
                        const hit = TOK.filter((t) => src.indexOf(t) >= 0);
                        if (hit.length) {
                            g.shaders.push({
                                len: src.length,
                                hit,
                                // 粗略区分 VS / FS：主 VS 有 gl_Position，FS 有 gl_FragColor
                                vs: src.indexOf('gl_Position') >= 0,
                                fs: src.indexOf('gl_FragColor') >= 0,
                            });
                        }
                    }
                }
            } catch (e) { /* 收集失败绝不能影响渲染主流程 */ }
            return orig.call(this, sh, src);
        };
    };
    hook(window.WebGL2RenderingContext && WebGL2RenderingContext.prototype);
    hook(window.WebGLRenderingContext && WebGLRenderingContext.prototype);
}

/** 取回守卫结果（在 page.evaluate 中执行） */
export function SHADER_GUARD_READ() {
    const g = window.__wbShaderGuard || { total: 0, shaders: [] };
    // ★ 必须展开：page.evaluate 的返回值走结构化克隆，Map/Set 会丢或变成 {}。
    const shaders = g.shaders.map((s) => ({ len: s.len, hit: s.hit.slice(), vs: !!s.vs, fs: !!s.fs }));
    const byToken = {};
    shaders.forEach((s) => s.hit.forEach((t) => { byToken[t] = (byToken[t] || 0) + 1; }));
    return { total: g.total, shaders, byToken };
}

/** 断言辅助：某 token 是否至少出现在 N 个编译产物里 */
export const guardHas = (g, token, minCount = 1) =>
    (g.byToken[token] || 0) >= minCount;

/** 断言辅助：某个编译产物是否**同时**命中给定的全部 token（单 shader 内同时命中才叫"补丁完整"） */
export const guardShaderHas = (g, tokens) =>
    g.shaders.some((s) => tokens.every((t) => s.hit.indexOf(t) >= 0));
