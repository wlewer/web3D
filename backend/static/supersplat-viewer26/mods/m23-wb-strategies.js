/**
 * m23-wb-strategies.js —— P3：策略扩容（可插拔底座的第 3 阶段）
 *
 * ── 它做什么（方案 docs/04-开发文档/…架构设计方案-v1.0.md §3.3 / §3.4 / §3.5 / §9.4）──
 * 把「显形序」从「一种固定随机置换」扩成**策略表**：每个策略是**纯函数**
 * `(i, ctx) => number`（逐点 0~1 键），m23 负责把键**排序成严格双射的 rank** 再交给
 * m22 上传成 uWbOrder 纹理。m22 的纹理通道、m14 的闸门、shader 注入点**一个字都不改**
 * （本次 P3 只改了 m14 闸门①的**索引空间** —— 见该文件同处注释，那是 P2 的实现误判，
 *   不换到 splatId 空间，radial/noise/heart 在结构上就实现不了）。
 *
 * ── 内置策略（§3.3）──────────────────────────────────────────────────────
 *   random     键 = 索引哈希           均匀散布（等价 P2 默认序，可回退）
 *   sequential 键 = i/count            文件序（旧行为）
 *   radial     键 = |p-center|/radius  中心先实、向外扩散（§3.3「已用于引擎径向闸门」）
 *   noise      键 = 3D 平滑值噪声      柔和随机、无硬边（tile 的软化版）
 *   shape:heart键 = |心形 SDF|         爱心里轮廓先被「画」出来，再向外填充
 * 任选：`registerStrategy('名字', fn)` 即可扩展（§3.4 路径 1 解析 SDF / 路径 2 极坐标 /
 * 路径 3 图像点集投影），核心不动。
 *
 * ── 双层配置（§3.5「解决均匀 vs 成片之争」）───────────────────────────────
 *   ?wbfx=radial                主策略
 *   ?wbfx=noise&wbfx2=tile       两层：键按 `mix(key主, key副, w)` 合成（§3.5 末句
 *                                「均匀幽灵 + 柔和随机点亮」= 两种键叠加后单一闸门）
 *   ?wbfxw=0.7                   合成权重（默认 0.5）
 *   ?wbfxc=0,0.0,0.4             中心（radial / shape 用；默认取**密集盒**中心）
 *   ?wbfxr=1.4                   半径倍率（默认 1.0，取密集盒内最远点距离）
 *   ?wbfxn=12                    noise 的频率（每盒半径跨几格，默认 12；<6 会退化成空间渐变）
 *   ?wbfxp=block=64,freq=3       通用数值参数 ⇒ ctx.params（§3.2；桌面栈 `tile` 的 block 同义）
 *
 * ── 策略上下文 ctx（§3.2 契约，与桌面栈 fxStrategies.FxContext 逐字段对齐）─────
 *   count / positions / center / radius / bbox / time / progress / params
 *   `center`/`radius`/`bbox` 全部来自**同一个密集盒**（逐轴 2%/98% 分位），任一策略拿到的
 *   归一化基准都是同一套；`time`/`progress` 在本栈恒 0（rank 一次算定，回放交给 uRevealK）。
 * 说明：`wbfx2` 实现为「第二把键按权重合成」而非「第二条时间轴」——**这是有意与文档 §3.5
 * 主体不同的语义**（桌面栈 resolveFxName(1|2) 才是真·两层），2026-10-02 评审裁决为
 * 「保持现状 + 归档差异」，理由：本引擎栈四层共用**一个**显形闸门 `uRevealK`，且引擎里
 * **没有 per-splat 层标签**（层由 uWbSkelK 这类全局 uniform 在时间轴上切分）⇒ 要真·双时间轴，
 * 先得给每点打层标签（可塞进 uWbOrder 纹理第二通道），再改 m14 闸门 / m22 上传 / m15 参数
 * 并引入 uRevealK2，会动已标定的 L1→L4 观感链 ⇒ 留到 P4 立项，本文件不擅自改口径。
 * 键合成已覆盖 §3.5 **末句**点名的「均匀幽灵 + 柔和随机点亮」组合场景。
 *
 * ── 红线（继承：终态必须全量原画质）───────────────────────────────────────
 *   · 任何策略产出的 rank 都必须是 **[0,count) 上的严格双射**；非双射 ⇒ 这不是
 *     「特效不好看」，而是「永远有个点不显示」＝项目红线（方案 §七 5、§9.5 停止条件）。
 *     m23 用**计数排序构造**（同桶内游标递增 ⇒ 构造性互异）**再**跑一遍 O(n) 双射校验，
 *     失败直接抛错让 m22 降级回随机置换。
 *   · 策略只影响「何时出现」，不影响「最终是什么」—— 终态 uRevealK = count ⇒ 全量。
 *
 * ── 位置从哪来 ────────────────────────────────────────────────────────────
 *   radial / noise / shape:* 需要逐点坐标。唯一干净来源：`resource.centers`
 *   （vendor:34649 `this._centers = gsplatData.getCenters()`；
 *     :68808 `gsplatCentersEnabled !== false` ⇒ **默认就准备**）。
 *   实测可取（butterfly.spz）：Float32Array(177132*3)。
 *   ★ 它是 **logit 空间**（引擎算 AABB 时自己做反变换 `map(v)=sign(v)*(e^|v|-1)`，
 *     vendor:35988），m23 用同一个 map 还原到世界尺度，否则形状类 SDF 会被压扁。
 *   ★ 拿不到 ⇒ `acquirePositions()` 返回 null ⇒ **降级**：策略表只保留不依赖位置的
 *     random/sequential，等价于 P2 默认行为（零回归，绝不硬猜）。
 */
(function () {
    'use strict';

    var TAG = '[wb:strategies]';
    if (!window.__wbStrategiesProbe) window.__wbStrategiesProbe = true;

    /**
     * ★ 路线判定（#50，2026-11-03）：本模块的 CPU 排名只服务 **quad(WebGL)** 路线。
     *   LOD/octree 路线整份逐点坐标不在内存（分片流式）⇒ "取不到位置"是路线属性，
     *   不是故障；该路线的图案真源是 m27 的位置键。判定与 m19 同源，避免两处口径漂移。
     */
    function isLodRoute() {
        try {
            if (window.__wbOctreeRouteActive || window.__wbOctreeInst) return true;
            // ★ 早期兜底（boot 阶段 m27 还没置上面两个标志）：m27 的 state() 已能报出
            //   有没有 octree 资产/是否已 patch。缺这一步时，首次 generate 仍会打 ⚠
            //   （实测每轮还残留 ~21 条假警报）。
            var fx = window.__wbOctreeFx;
            if (fx && typeof fx.state === 'function') {
                var s = fx.state();
                // ★ 只能用**路线专属**字段：count(coarse/全量点数) 与 coarseReady 只在 octree 资产上成立。
                //   别用 s.patched —— m27 在 quad 上也会 patch（patch 不是路线专属），
                //   用它判会把 quad 误标成 LOD（实测：quad 模型上冒出 5 条 LOD ⓘ）。
                if (s && (s.count > 0 || s.coarseReady === true)) return true;
            }
        } catch (e) { /* 判定失败按非 LOD 处理（保守：宁可多报一条，也不吞真故障） */ }
        return false;
    }

    // ── 策略注册表（§3.4 registerStrategy 的落点，纯净无副作用）──────────────
    var registry = window.__wbStrategies = window.__wbStrategies || {};

    /**
     * ★ 与桌面栈 `fxStrategies.registerStrategy` **同签名同语义**（方案 §9.1「一份策略、
     * 两栈通用」）：**首次注册 ⇒ true，同名覆盖 ⇒ false**（并打 warn）。
     *   2026-10-02 P1-3 对齐前，本函数恒返回 true —— 两栈语义相反，调用方拿到 true 既不能
     *   代表「装上了」也不能代表「没覆盖」，重复注册（比如 mod 被注入两次）会被静默吞掉。
     *   覆盖这一状态本来无人依赖（本文件内置策略全部在模块作用域注册一次），但语义错位
     *   是定时炸弹：桌面栈的 `?` 调试面板正是靠 `false` 诊断重复注册。
     */
    /**
     * 旋钮规格表：{策略名: {键: {dflt, lo, hi, dfltUnknown}}}，由注册时自动填充。
     * ★ 2026-10-05：**必须声明在 registerStrategy 之前**。
     *   首版把它写在 registerStrategy 下方，而 registerStrategy 在文件更早的位置
     *   同步执行 `knobSpecs[name] = …` ⇒ 那一刻 knobSpecs 仍是 undefined ⇒ 抛 TypeError
     *   ⇒ 被 try/catch 静默吞掉 ⇒ 面板 `resolveKnobs()` 全空 ⇒ **旋钮条完全不显形**
     *   （实测 K1「滑杆数 0 vs 1」）。查这个 bug 的过程值得记：
     *   静态判据全绿（提取器存在、只读入口存在），**只有真机判据能抓到它**
     *   ⇒ "代码路径存在"与"运行时真的执行了"必须分开验。
     */
    var knobSpecs = {};

    /**
     * 命名常量表：`{常量名: 数值}`，供 extractKnobs 解析 `pnum(..., BLOCK_N, ...)` 这类默认值。
     *
     * ★★ 这里**必须自动从本模块源码收集**，不能手抄：
     *   手抄就是"第二份事实源"，而这正是本轮要消灭的东西（第一版面板手抄 23 个旋钮
     *   抄错 6 处）。而 `String(pnum)` 也不行（只能看到 pnum 自己的函数体）。
     *   唯一可靠来源是**本模块自身的源码文本**。
     *
     * 实现：`callee.toString()` 取到本 IIFE 的源码（引擎本身用
     *   `Function.prototype.toString` 从函数体反推源码是标准行为），再扫
     *   `var NAME = <数字>` 收集。扫不到就退化为空表（⇒ dfltUnknown ⇒ 面板不显形，
     *   **宁缺勿猜**），不会给出错值。
     */
    /**
     * 命名常量解析：把 `pnum(..., BLOCK_N, ...)` 里的**标识符**换成数值。
     *
     * ★★ 为什么必须"惰性 + 作用域求值"，而不是从源码文本里正则捞：
     //   · 源码文本方案不可行：`String(anyFunction)` 只给出**那一个函数**的源码，
     //     看不到同作用域的 `var BLOCK_N = 12;`（它在文件另一处）。
     //   · 注册时直接读变量也不可行：`registerStrategy('block', …)` 虽在 554 行之后跑，
     //     但 `var` 提升 + 提取逻辑若在**模块初始化早期**执行，值尚未赋值。
     //   ⇒ 唯一可靠做法：**在真正被查询时**（`__wbStrategiesKnobs()` 调用时，
     //     整个模块已初始化完毕）用作用域求值把标识符解析成数值。
     *
     * 安全降级：解析不到就保留 `dfltUnknown` ⇒ 面板**不显形**该滑杆（宁缺勿猜）。
     * ★★ 必须用**直接 eval**（不是 `(0,eval)` 间接形式）：
     *   `BLOCK_N` 等常量是**本 IIFE 闭包内**的局部变量，间接 eval 走全局作用域根本看不到它
     *   （实测恒 undefined）。直接 eval 在本函数所在作用域求值 ⇒ 能取到闭包变量。
     *   风险控制：先白名单校验标识符形状（`/^[A-Za-z_$][\w$.]*$/`），杜绝注入；
     *   且整段包在 try/catch 里，失败只降级不改行为。
     */
    function resolveKnobConst(name) {
        if (!name || !/^[A-Za-z_$][\w$.]*$/.test(name)) return undefined;   // 只认标识符，防注入
        try {
            // eslint-disable-next-line no-eval
            var v = eval(name);          // 直接 eval：求值于本闭包 ⇒ 能看到 BLOCK_N
            return typeof v === 'number' && isFinite(v) ? v : undefined;
        } catch (e) {
            return undefined;
        }
    }

    /** 惰性求值版（模块初始化完成后调用）；解析不到的 dfltUnknown 保持 true。 */
    function materializeKnobs() {
        for (var name in knobSpecs) {
            if (!Object.prototype.hasOwnProperty.call(knobSpecs, name)) continue;
            var spec = knobSpecs[name];
            for (var k in spec) {
                if (!Object.prototype.hasOwnProperty.call(spec, k)) continue;
                if (!spec[k].dfltUnknown) continue;
                var v = resolveKnobConst(spec[k].dfltName);
                if (v !== undefined) {
                    spec[k].dflt = v;
                    spec[k].dfltUnknown = false;
                    delete spec[k].dfltName;
                }
            }
        }
        return knobSpecs;
    }


    function registerStrategy(name, fn) {
        if (typeof fn !== 'function') return false;
        var had = !!registry[name];
        if (had) {
            console.warn(TAG + ' ⚠️ 策略「' + name + '」被**重复注册**（覆盖旧实现）' +
                ' ⇒ 本次 registerStrategy 返回 false');
        }
        registry[name] = fn;
        // ★★ 2026-10-05：注册时**自动提取该策略的旋钮规格**并公示为 `__wbStrategiesKnobs`。
        //   【为什么必须有】此前面板（m24）把旋钮的 默认值/上下限 **手抄**了一份 KNOBS 表，
        //   于是同一份旋钮定义存在**两处事实源** —— 实测手工抄错了 6 处
        //   （wr/ws/wf、wd、ww/wl、ar/sw、bc/br/bs，还漏了 wedge.wr0），
        //   表现是"滑杆拖到端点也没反应"的**静默失真**，两端都不报错。
        //   ⇒ 旋钮规格的**唯一真源必须是策略函数体**（pnum 调用处），
        //   面板改为运行时反查（本函数提供），从此不存在手抄副本。
        try { knobSpecs[name] = extractKnobs(fn); } catch (e) { /* 提取失败 ⇒ 视为无旋钮（面板不显形，绝不猜） */ }
        return !had;
    }

    /**
     * 从策略函数体里提取 `pnum(<params>, 'key', dflt, lo, hi)` 的调用规格。
     * ★ 之所以能提取：`pnum` 是**本模块内唯一的旋钮入口**（文件头已写明
     *   「契约内 params 是唯一合法旋钮入口」），任何旋钮都必须经它取值，
     *   所以"源码里出现过哪些 pnum 调用"就是"该策略有哪些旋钮"的**完备**定义。
     *   · dflt 允许是命名常量（如 BLOCK_N）：解析不到就标 dfltUnknown，由面板决定是否显形，
     *     **宁可不显形也不显示错值**（错默认值会让"参数没生效"变成常态且无从排查）。
     *   · 重复 key 保留首次出现（与实际求值顺序一致）。
     */
    function extractKnobs(fn) {
        var src = String(fn);
        var out = {};
        var re = /pnum\(\s*[\w.\[\]|\s{}()]*?,\s*'([A-Za-z_]\w*)'\s*,\s*([A-Za-z_][\w.]*|-?[\d.]+)\s*,\s*(-?[\d.]+|NaN)\s*,\s*(-?[\d.]+|NaN)\s*\)/g;
        var m;
        while ((m = re.exec(src)) !== null) {
            var key = m[1];
            if (Object.prototype.hasOwnProperty.call(out, key)) continue;
            var dRaw = m[2], d = Number(dRaw);
            var dfltUnknown = !isFinite(d);
            // 默认值是标识符（如 BLOCK_N）时**记下名字**，稍后由 materializeKnobs 求值。
            // 不在这里就地求值：注册时机可能早于该常量的赋值（var 提升但值未到）。
            if (dfltUnknown) d = 0;
            var lo = Number(m[3]), hi = Number(m[4]);
            out[key] = {
                dflt: d,
                lo: isFinite(lo) ? lo : undefined,
                hi: isFinite(hi) ? hi : undefined,
                dfltUnknown: dfltUnknown
            };
            if (dfltUnknown) out[key].dfltName = dRaw;
        }
        return out;
    }

    //   ★ 声明顺序：NOISE_FREQ 必须在 stats 之前（stats 字面量就把默认值写死了）。
    //   原先 `noiseFreq: NOISE_FREQ` 落在 `var NOISE_FREQ` 之前 ⇒ 种子值是 undefined
    //   （var 提升但赋值在后），只有 generate() 跑过才被覆盖 —— 口径上「未生成时的状态
    //   是 undefined」而不是「是默认频率」，调试面板读一次就可能误判。
    var NOISE_FREQ = 12;

    var stats = {
        installed: false, strategy: '', secondary: '', weight: 0.5,
        positions: 0, center: null, radius: 0, inside: 0, noiseFreq: NOISE_FREQ, reason: '',
        params: {}, bbox: null, frame: false, frameDist: 0, frameErr: ''
    };
    window.__wbStrategiesState = function () {
        return {
            installed: stats.installed, strategy: stats.strategy, secondary: stats.secondary,
            weight: stats.weight, positions: stats.positions, center: stats.center,
            radius: stats.radius, inside: stats.inside, noiseFreq: stats.noiseFreq,
            reason: stats.reason, box: stats.box || null,
            params: stats.params, bbox: stats.bbox,
            // ★ 2026-10-05：镜头平面（屏幕系）是否生效 —— 验收/排障一眼可判
            frame: !!stats.frame, frameDist: stats.frameDist || 0, frameErr: stats.frameErr || '',
            names: Object.keys(registry),
            /** ★ 旋钮规格（自动提取自策略函数体）—— 面板据此渲染滑杆，消除手抄副本 */
            knobs: materializeKnobs()
        };
    };
    /** ★ 旋钮规格只读入口（m24 面板消费）。唯一真源 = 各策略的 pnum 调用处。 */
    window.__wbStrategiesKnobs = function () { return materializeKnobs(); };
    /** ★ 2026-11-22 图案目录单一真源：注册表里的全部策略 + 自动提取的旋钮规格。
     *  面板/后台从这里取目录，新增图案只需 registerStrategy。 */
    /** ★ 2026-11-22 公开注册入口：新增图案只调这里（自动提取旋钮规格并进目录） */
    window.__wbStrategiesRegister = registerStrategy;

    window.__wbStrategiesList = function () {
        return Object.keys(registry).map(function (k) {
            return { key: k, knobs: knobSpecs[k] || [] };
        });
    };
    // ★ 唯一目录名（捕获本次对象版；m23 末尾会把 __wbStrategiesList 重定义为字符串数组）
    window.__wbStrategiesCatalog = window.__wbStrategiesList;

    // ── 工具 ────────────────────────────────────────────────────────────────
    /** ★ 2026-10-04 实测纠正：引擎侧 gsplat resource.centers 是**真实坐标**（西红柿首富
     *  中位 y=-15.8 / z=31、飞点 z≈±28 万）——旧的「logit→世界」映射（|v|>30 归零）会把
     *  真实坐标 >30 的点**大量塌缩到原点**，空间策略（radial/ring/block）在该类模型上
     *  全部失真。改为恒等+钳制（NaN/Inf 归零，极大飞点钳 ±1e9 不污染但保持有序）。 */
    function deLogit(v) {
        if (!isFinite(v)) return 0;
        return Math.max(-1e9, Math.min(1e9, v));
    }

    /** 32 位整数哈希 → [0,1)（random 策略用；纯函数、同种子同序） */
    function hash01(i, salt) {
        var h = (i * 0x27d4eb2d) ^ (salt >>> 0 || 0x9e3779b9);
        h ^= h >>> 15; h = (h * 0x2c1b3c6d) >>> 0;
        h ^= h >>> 13; h = (h * 0x297a2d39) >>> 0;
        h ^= h >>> 16; h >>>= 0;
        return h / 4294967296;
    }

    // ── 噪声场频率（§3.3「3D 平滑噪声场 ⇒ 柔和随机、无硬边」）───────────────────
    //   `noise` 键 = vnoise(p * NOISE_FREQ / radius)。频率是「每密集盒半径跨几格」：
    //   · < 6 格：整个模型只跨几个噪声胞 ⇒ 退化成**空间渐变**（观众看到的是「一半先亮
    //     一半后亮」的斜面），不是文档承诺的柔和随机（2026-10-02 实测 3 格 ⇒ 八段键均值
    //     内部极值仅 1 个，探针已证伪）。
    //   · 12 格：够多胞 ⇒ 段均值内部极值 ≥3、相邻差分频繁变号 ⇒ 观感是真随机团块。
    //   可用 `?wbfxn=<n>` 覆盖（0.5~200）。
    //   ★ 声明已上移到 stats 之前（见上方「声明顺序」注释）。

    // ── 位置获取（§3.2 契约：`center` = **密集盒**中心，`radius` = 密集盒对角半径）──
    //   ★ 密集盒 = 逐轴 2%/98% 分位盒（离群点已剔），与项目铁律 §2「离群点/取景/点径定标
    //     一律用 getDenseBBox（逐轴 2%/98% 分位）」是同一条纪律在策略层的落地。
    //     用**全量 min/max** 会一两颗飞点撑大 center/radius，radial / shape:* 的归一化
    //     整个被带偏（形状被拉扁、扩散节奏失真）。
    //   ★★ 2026-10-02 实测纠错：最初用「每轴 2048 桶直方图」求分位（自以为 O(n) 免排序），
    //   **这是个真 bug**：极端离群点会把定义域从 [-1,1] 拉成 [-1,239]，2000 个正常点被压进
    //   18 个桶 ⇒ 分辨率崩掉，2%/98% 分位算歪 ⇒ 密集盒一个内点都圈不进 ⇒ 整条策略降级
    //   （画面「正常但特效没了」，最难查）。「免排序」是过早优化，换来的是正确性漏洞。
    //   现改为**精确排序分位**：每轴把值拷进复用的 scratch 排一遍再线性插值。
    //   代价 3 趟 n log n，n=177k 实测十几毫秒，换来的是**数学上精确、无分位偏移**，
    //   且 scratch 只分配一次后复用（峰值内存 = count×4B，我们不额外存 positions 以外的东西）。
    var posCache = null;   // { ok, positions, center, radius, reason, box, inside }
    var _lastPosWarnAt = 0;   // ★ 2026-10-13：位置告警节流（自愈轮询会反复触发 acquirePositions）
    var _degrade = null;      // ★ 2026-10-13：位置类策略被降级 random 时记录原诉求（自愈用）

    /**
     * denseBox —— §3.2 契约的**纯函数实现**（★ 抽出来是为了能被静态门户单独验证：
     *   引擎取不到 centers 也能在 Node 里拿合成点集跑，不必等真机）。
     *   输入 src（Float32Array(count*3)，世界尺度）⇒ 输出
     *     { lo, hi, center, radius, inside, fullMin, fullMax }
     *   · lo/hi   = 逐轴 **2% / 98% 分位**（密集盒；离群点已剔）
     *   · center  = **(lo+hi)/2**（密集盒中心，不是全量 AABB 中心）
     *   · radius  = **盒内点**到 center 的最远距离（离群点不撑半径）
     *   · fullMin/fullMax = 全量 min/max（只作对照/诊断用，**不参与** center/radius）
     *   返回 null 表示点集退化（盒内点 <2 或半径非正）⇒ 调用方降级。
     */
    function denseBox(src, count) {
        if (!(count > 0) || !src || src.length < count * 3) return null;
        var k, i;
        var mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
        for (k = 0; k < 3; k += 1) {
            for (i = k; i < count * 3; i += 3) {
                if (src[i] < mn[k]) mn[k] = src[i];
                if (src[i] > mx[k]) mx[k] = src[i];
            }
        }
        var lo = [0, 0, 0], hi = [0, 0, 0];
        for (k = 0; k < 3; k += 1) {
            var q = axisQuantilePair(src, count, k, mn[k], mx[k]);
            lo[k] = q.lo;
            hi[k] = q.hi;
        }
        var center = [(lo[0] + hi[0]) * 0.5, (lo[1] + hi[1]) * 0.5, (lo[2] + hi[2]) * 0.5];
        // 半径只对**盒内点**求到 center 的最远距离（离群点既不进盒也不撑半径）
        var rmax = 0, inside = 0;
        for (i = 0; i < count; i += 1) {
            var inBox = true;
            for (k = 0; k < 3; k += 1) {
                var v = src[3 * i + k];
                if (v < lo[k] || v > hi[k]) { inBox = false; break; }
            }
            if (!inBox) continue;
            inside += 1;
            var dx = src[3 * i] - center[0], dy = src[3 * i + 1] - center[1], dz = src[3 * i + 2] - center[2];
            var d = Math.sqrt(dx * dx + dy * dy + dz * dz);
            if (d > rmax) rmax = d;
        }
        if (inside < 2 || !(rmax > 0) || !isFinite(rmax)) return null;
        return {
            lo: lo, hi: hi, center: center, radius: rmax, inside: inside,
            fullMin: mn, fullMax: mx
        };
    }
    window.__wbStrategiesDenseBox = denseBox;   // 供 _check-inject.mjs 单独验证（纯函数，无引擎依赖）

    /**
     * ★★ 2026-11-22 大模型冷启动：分位从「全量排序」改为「两级直方图」，O(n) 无长任务。
     *   病根（车八岭 15M 点实测）：denseBox 在序纹理启动时对每轴 `Float32Array.sort()` 全量排序，
     *   3 轴各排 1500 万 ⇒ 主线程独占 ~10s；它发生在「海报已揭」之后，把父页 300ms 的
     *   摘海报计时器一起饿死（揭幕信号 22.5s → 海报纸实际 33.4s 才移除）。
     *   算法：先在 [min,max] 上做 4096 桶（离群点只影响桶宽，不影响定位），
     *   再在 2%~98% 区间内二次 4096 桶细化 ⇒ 分辨率 = 中央跨度/4096（大场景 ≈ 厘米级）。
     *   ★ 语义仍是「逐轴 2%/98% 分位密集盒」，与旧排序版观感一致；只是不再精确到浮点最后一位。
     */
    function axisQuantilePair(src, count, k, mnIn, mxIn) {
        if (!(count > 0)) return { lo: 0, hi: 0 };
        var i, v;
        var mn = (typeof mnIn === 'number') ? mnIn : Infinity;
        var mx = (typeof mxIn === 'number') ? mxIn : -Infinity;
        if (!isFinite(mn) || !isFinite(mx)) {
            for (i = k; i < count * 3; i += 3) {
                v = src[i];
                if (v < mn) mn = v;
                if (v > mx) mx = v;
            }
        }
        var span = mx - mn;
        if (!(span > 1e-9)) return { lo: mn, hi: mx };
        var B1 = 4096, B2 = 16384;
        var h = new Uint32Array(B1);
        var step1 = span / B1;
        for (i = k; i < count * 3; i += 3) {
            var b = ((src[i] - mn) / step1) | 0;
            if (b < 0) b = 0; else if (b >= B1) b = B1 - 1;
            h[b] += 1;
        }
        var tLo = Math.max(0, Math.min(count - 1, Math.round(count * 0.02)));
        var tHi = Math.max(0, Math.min(count - 1, Math.round(count * 0.98)));
        var qLo = _quantFromHist(h, B1, mn, step1, tLo);
        var qHi = _quantFromHist(h, B1, mn, step1, tHi);
        // ★ 二次窗口必须**外扩 2 个粗桶**：离群点会把粗桶撑到百米级，若窗口恰好从
        //   “近似 qLo” 起，真分位可能落在窗口外（实测 x 轴带 0.1% 1e6 离群点时误差 0.12%）。
        var lo2 = Math.max(mn, qLo - 2 * step1);
        var hi2 = Math.min(mx, qHi + 2 * step1);
        var span2 = hi2 - lo2;
        if (span2 > 0) {
            var h2 = new Uint32Array(B2);
            var step2 = span2 / B2;
            var below = 0;
            for (i = k; i < count * 3; i += 3) {
                v = src[i];
                if (v < lo2) { below += 1; continue; }
                if (v > hi2) continue;
                var bb = ((v - lo2) / step2) | 0;
                if (bb >= B2) bb = B2 - 1;
                h2[bb] += 1;
            }
            var tLo2 = tLo - below, tHi2 = tHi - below;
            if (tLo2 >= 0) qLo = _quantFromHist(h2, B2, lo2, step2, tLo2);
            if (tHi2 >= 0) qHi = _quantFromHist(h2, B2, lo2, step2, tHi2);
        }
        return { lo: qLo, hi: qHi };
    }
    window.__wbStrategiesQuantile = axisQuantilePair;   // 供探针做「直方图 vs 排序」误差对照

    /** 直方图累计定位 target（0-based）⇒ 桶内线性插值；精度 = 1 桶宽 */
    function _quantFromHist(h, B, base, step, target) {
        var acc = 0;
        for (var b = 0; b < B; b += 1) {
            var n = h[b];
            if (acc + n > target) {
                var frac = n ? (target - acc) / n : 0;
                return base + (b + frac) * step;
            }
            acc += n;
        }
        return base + B * step;
    }

    function acquirePositions(count) {
        // ★ 2026-10-04：失败不再永久缓存——首次尝试可能在 gsplat 组件/resource 就绪前
        //   （加载早期 m22 update 即触发 generate）⇒ 旧写法一次失败终身 random。
        //   改为失败记 2s 冷却后可重试；成功结果照旧永久缓存（数据不变）。
        if (posCache) {
            if (posCache.ok) return posCache;
            if (performance.now() < (posCache.retryAt || 0)) return null;
        }
        var failure = null;
        try {
            var gaf = (typeof getApplication === 'function') ? getApplication
                : (typeof window.getApplication === 'function' ? window.getApplication : null);
            if (!gaf) throw new Error('getApplication 不可用');
            var app = gaf();
            if (!app || !app.root) throw new Error('app.root 不可用');
            var comps = app.root.findComponents('gsplat') || [];
            var comp = comps && comps[0];
            if (!comp) throw new Error('找不到 gsplat 组件');
            var c = comp.gsplat || comp;
            var res = c.resource || c.gsplatData || null;
            var raw = res && res.centers;
            if (!raw || raw.length < count * 3) throw new Error('centers 长度不足');

            var src = new Float32Array(count * 3);
            for (var i = 0; i < count * 3; i += 1) src[i] = deLogit(raw[i]);

            // 密集盒（逐轴 2%/98% 分位）：离群点不进 center / radius
            var box = denseBox(src, count);
            if (!box) throw new Error('退化点集（密集盒内点不足或半径 0）');

            posCache = {
                ok: true, positions: src, center: box.center, radius: box.radius,
                // ★ §3.2 契约：`bbox` = 与 center/radius **同源**的密集盒（lo/hi），
                //   策略拿 center/bbox/radius 三件套时不会自相矛盾（bbox 若是全量 AABB
                //   而 center 是密集盒中心，形状类 SDF 的归一化基准就打架）。
                bbox: { min: box.lo, max: box.hi },
                reason: '', box: { lo: box.lo, hi: box.hi }, inside: box.inside
            };
            return posCache;
        } catch (e) {
            failure = String(e && e.message || e).slice(0, 120);
            posCache = { ok: false, positions: null, center: [0, 0, 0], radius: 1,
                bbox: null, reason: failure, retryAt: performance.now() + 2000 };
            // ★ 2026-10-13：自愈轮询会每 2.5s 重试一次 ⇒ 同一条告警别刷屏（10s 一条足够定位）
            if (performance.now() - (_lastPosWarnAt || 0) > 10000) {
                _lastPosWarnAt = performance.now();
                // ★★ #50（2026-11-03）：先分路线再定级别。LOD 路线的数据是**分片流式**的，
                //   逐点坐标整份不在内存 ⇒ 位置拿不到是**路线属性**，不是故障。
                //   实测累积：这条 WARN 在时间线里刷了 377 次、"退回 random" 再 114 次，
                //   是"看起来到处出错"的最大噪声源；而 LOD 的图案真源是 m27 的位置键，
                //   根本不经过这里的 CPU 排名 ⇒ 降为 ⓘ。
                if (isLodRoute()) {
                    console.log(TAG + ' ⓘ LOD 路线无逐点坐标（' + failure
                        + '）⇒ 位置类策略不参与本路线排名（图案由 m27 位置键负责），属路线属性而非故障');
                } else {
                    console.warn(TAG + ' ⚠️ 取不到逐点位置（' + failure +
                        '）⇒ 位置类策略暂不可用，本轮回退 random（就绪后自动重试原策略）');
                }
            }
            return null;
        }
    }

    /**
     * 组装策略上下文（方案 §3.2 `FxContext` 契约的**引擎栈实现**）
     *   `count / positions / center / radius / params` 必填语义见文档；此处的口径是
     *   **与桌面栈 fxStrategies.FxContext 逐字段对齐**（2026-10-02 P1-3），新增字段：
     *   · `bbox`  = { min, max }，**密集盒**（lo/hi），与 center/radius 同源 —— 现只提供
     *              这一个盒，刻意不提供全量 AABB：全量盒会被飞点撑爆（见 denseBox 注释），
     *               而它与 center 不同源会让形状类策略的归一化基准自相矛盾。
     *               （全量 min/max 只作诊断用，挂在 `__wbStrategiesState().box.fullMin/fullMax`。）
     *   · `params`= `?wbfxp=block=64,freq=3` 解析出的数值字典（桌面栈同名同义）
     *   · `time` / `progress` 恒为 0：本栈的 rank **一次算定**（generate 只在首帧跑一次，
     *     之后由 m14 用 `uRevealK` 水位回放），没有「时间推进」这回事。给出这两个字段是
     *     契约对齐（未来若要「随时间变化」的策略，替换成实时 ctx 即可，签名不动）。
     *   · `noiseFreq` / `hasPositions` 是引擎栈特有的附加项（桌面栈没有等价物）。
     */
    /**
     * ★★ 视线中心（2026-10-04，用户实测定案的核心语义）：「核心」= **镜头正注视的位置**，
     *   不是点云质心。做法：相机位姿取世界前向，把点云投影到视线上，
     *   取「垂距 < 0.5×密集半径」的点集的**视线参数中位** ⇒ 视线上的点密处 = 注视点。
     *   缓存 1.5s（防每帧重算 596 万点投影）；相机不可用/样本不足 ⇒ null（回落密集盒中心）。
     */
    // ★ 2026-11-23：相机基（右/上/前）缓存 1.5s —— radialcam 用（与 computeViewCenter 同源取相机）
    var camBasisCache = { at: 0, b: null };
    function computeCamBasis() {
        if (camBasisCache.b && performance.now() - camBasisCache.at < 1500) return camBasisCache.b;
        try {
            var gaf = (typeof getApplication === 'function') ? getApplication
                : (typeof window.getApplication === 'function' ? window.getApplication : null);
            if (!gaf) return null;
            var app = gaf();
            if (!app || !app.root) return null;
            var cams = app.root.findComponents('camera') || [];
            var cam = null;
            for (var ci = 0; ci < cams.length; ci += 1) {
                if (cams[ci].enabled !== false && cams[ci].entity && cams[ci].entity.enabled !== false) { cam = cams[ci]; break; }
            }
            if (!cam || !cam.entity) return null;
            var wtm = cam.entity.getWorldTransform ? cam.entity.getWorldTransform() : null;
            if (!wtm || !wtm.data) return null;
            var dta = wtm.data;
            var r = [dta[0], dta[1], dta[2]], u = [dta[4], dta[5], dta[6]], f = [-dta[8], -dta[9], -dta[10]];
            var p0 = cam.entity.getPosition();
            var b = { p: [p0.x, p0.y, p0.z], f: f, r: r, u: u };
            camBasisCache = { at: performance.now(), b: b };
            return b;
        } catch (e) { return null; }
    }
    var viewCenterCache = { at: 0, center: null };
    function computeViewCenter(pos, count, force) {
        if (!force && viewCenterCache.center && performance.now() - viewCenterCache.at < 1500) {
            return viewCenterCache.center;
        }
        try {
            var gaf = (typeof getApplication === 'function') ? getApplication
                : (typeof window.getApplication === 'function' ? window.getApplication : null);
            if (!gaf) return null;
            var app = gaf();
            if (!app || !app.root) return null;
            var cams = app.root.findComponents('camera') || [];
            var cam = null;
            for (var ci = 0; ci < cams.length; ci += 1) {
                if (cams[ci].enabled !== false && cams[ci].entity && cams[ci].entity.enabled !== false) { cam = cams[ci]; break; }
            }
            if (!cam || !cam.entity) return null;
            var p = cam.entity.getPosition();
            var wtm = cam.entity.getWorldTransform ? cam.entity.getWorldTransform() : null;
            if (!wtm || !wtm.data) return null;
            // PlayCanvas Mat4 列主序：Z 轴基 = data[8..10]，前向 = -Z
            var fx = -wtm.data[8], fy = -wtm.data[9], fz = -wtm.data[10];
            var fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
            if (!(fl > 1e-9)) return null;
            fx /= fl; fy /= fl; fz /= fl;
            var R = pos.radius > 0 ? pos.radius : 1;
            // ★ 2026-10-16 修「watchdogTick 每 2.5s 阻塞主线程 125-246ms ⇒ 闪烁/掉帧」：
            //   watchdogTick 用 force=true 绕过缓存、每 tick 遍历全点云算视图中心。
            //   把采样上限从 40 万降到 8 万（stride 更稀）——moved 判定阈值 0.35R 很宽松，
            //   8 万样本足够稳定估计注视簇；单次遍历降至 ~30ms，不再掉帧。
            var stride = Math.max(1, Math.floor(count / 80000));
            var ts = [];
            var pp = pos.positions;
            for (var i = 0; i < count; i += stride) {
                var vx = pp[3 * i] - p.x, vy = pp[3 * i + 1] - p.y, vz = pp[3 * i + 2] - p.z;
                var t = vx * fx + vy * fy + vz * fz;
                if (t < 0.05 * R || t > 8 * R) continue;         // 视线前方合理距离带
                var perp2 = vx * vx + vy * vy + vz * vz - t * t;
                if (perp2 > (0.5 * R) * (0.5 * R)) continue;     // 只统计视线走廊内的点
                ts.push(t);
            }
            if (ts.length < 50) return null;                     // 样本不足 ⇒ 视线没对着模型
            // ★ 第一显著簇（2026-10-04 定稿）：视线会穿过目标继续打到背后地形，
            //   纯中位/最密簇都会被背后主体拉偏（实测两次：中位只跟进 1/3、峰值簇反向）。
            //   「注视点」的正确语义 = **视线上最近的显著表面**：从最近 t 起扫，
            //   取第一个点数 ≥ 25% 峰值的簇的中位。
            ts.sort(function (a, b) { return a - b; });
            var binW = 0.08 * R;
            var lo0 = ts[0], hi0 = ts[ts.length - 1];
            var nBins = Math.max(4, Math.min(200, Math.ceil((hi0 - lo0) / binW)));
            var hist = new Array(nBins).fill(0);
            for (var ti = 0; ti < ts.length; ti += 1) {
                var b = Math.floor((ts[ti] - lo0) / binW);
                if (b < 0) b = 0; else if (b >= nBins) b = nBins - 1;
                hist[b] += 1;
            }
            var peakN = 0;
            for (var pi = 0; pi < nBins; pi += 1) if (hist[pi] > peakN) peakN = hist[pi];
            var firstBin = 0;
            for (var fb = 0; fb < nBins; fb += 1) {
                if (hist[fb] >= Math.max(30, peakN * 0.25)) { firstBin = fb; break; }
            }
            var winLo = lo0 + firstBin * binW, winHi = lo0 + (firstBin + 2) * binW;
            var sel = [];
            for (var tj = 0; tj < ts.length; tj += 1) if (ts[tj] >= winLo && ts[tj] <= winHi) sel.push(ts[tj]);
            if (!sel.length) sel = [ts[Math.floor(ts.length / 2)]];
            var mid = sel[Math.floor(sel.length / 2)];
            var center = [p.x + fx * mid, p.y + fy * mid, p.z + fz * mid];
            viewCenterCache = { at: performance.now(), center: center };
            return center;
        } catch (e) {
            return null;
        }
    }

    /**
     * ★★★★★ 2026-10-05：**镜头平面（屏幕系）** —— `shape:star` / `shape:heart` 的正确基准面
     *
     * ── 用户实测之问 ─────────────────────────────────────────────────────────
     *   点右侧面板的五角星图标，模型里**看不出五角星**。「是假图标？还是算法错？」
     *
     * ── 取证（`scripts/_probe-star-planes.mjs`；真实点云 + 真实相机基向量）────────
     *   指标 = 选中点集（显形序前 12%）到**理想星形曲线**的平均相对偏差
     *          `fit = mean |ρ − r(θ)| / r(θ)`（与策略同式，m=5），gain = 全体基线 / fit。
     *   | 口径 | fit@世界XY | gain | fit@屏幕 | gain | 结论 |
     *   | 线上 shape:star | 0.0442 | **13.9** | 0.5294 | **1.17** | 策略数学没错，屏幕上≈随机 |
     *   | random（阴性对照） | 0.6172 | 0.99 | 0.6195 | 1.00 | 判据可信（两平面都必须≈1）|
     *   | 屏幕系（本次修复） | 0.5462 | 1.12 | 0.0535 | **11.6** | 屏幕上确实是五角星 |
     *   · 相机与世界 XY 平面**离轴 48°**（|fwd·Z| = 0.673）⇒ XY 平面在其上被压扁 + 斜切。
     *   · 尺寸也有第二重问题：星半径按「密集盒半径」归一化 ⇒ 实测半径 3.80 vs 镜头注视
     *     距离 2.32（≈2.1× 半屏高）⇒ **5 个角全在视野外**，只看得见星心一小块。
     *
     * ── 结论（这才是根因，不是「假图标」也不是「算法错」）─────────────────────
     *   策略只吃 `p[3i] / p[3i+1]`（**世界 X/Y**），**从未投影到镜头平面**；而观众看得见的是
     *   屏幕。任何「图标 ⇄ 模型里的形状」的对应，都必须在**屏幕系**里成立。
     *
     * ── 做法 ─────────────────────────────────────────────────────────────────
     *   ctx.frame 存在时改用镜头基向量：`u = d·right`、`v = d·up`（d 相对**镜头注视点**）
     *   ⇒ 图案永远正对镜头、以注视点为中心；尺度取 `ss × 注视距离`（ss 是旋钮，
     *   默认 SHAPE_SIZE）⇒ 整颗星落在视野内。
     *
     * ── 为什么安全（零回归）──────────────────────────────────────────────────
     *   `ctx.frame` 缺失（无相机 / 桌面栈 / `?wbfxscreen=0`）⇒ **逐字回退**旧的世界 XY 口径
     *   ⇒ 既有验收、桌面栈、以及别的位置类策略行为**一个字都不变**。
     *   · 平面在**重建时刻冻结**（与 radial/ring 等中心类策略同机制：`__wbOrderTexRebuild`
     *     才重算），**不逐帧重算**（1.37M 点两趟 ≈ 秒级主线程 ⇒ 会卡）。
     *   · 看门狗把 shape:* 也纳管 ⇒ 用户把视线移到别处时会按新注视点 + 新朝向重建。
     */
    var SHAPE_SIZE = 0.55;          // 星/心轮廓半径 = ss × 镜头注视距离（旋钮 `?wbfxp=ss=`）
    var lastFrameErr = '';

    /**
     * ★★ 这里**故意不做缓存**（2026-10-05）：
     *   首版照 viewCenter 的口径做了「1.5s 时间缓存」，但那是个**真 bug**：本函数的调用点
     *   只有 `generate()` 一处（加载 / 面板切图案 / 看门狗重建，频率 ≤ 每 10s 一次），缓存
     *   省不下任何可观开销，却会返回**旧 center / 旧朝向的 frame** ⇒ 星画在旧位置、不正对
     *   当前镜头 —— 恰好就是用户抱怨的「图标与镜头中心不对应」。
     *   ⇒ 每次现算（代价 = 一次 findComponents + getWorldTransform，**不碰点云**，O(1)）。
     */
    function computeViewFrame(pos, center) {
        if (cfg.frame === false) return null;
        try {
            var gaf = (typeof getApplication === 'function') ? getApplication
                : (typeof window.getApplication === 'function' ? window.getApplication : null);
            if (!gaf) return null;
            var app = gaf();
            if (!app || !app.root) return null;
            var cams = app.root.findComponents('camera') || [];
            var cam = null;
            for (var ci = 0; ci < cams.length; ci += 1) {
                if (cams[ci].enabled !== false && cams[ci].entity && cams[ci].entity.enabled !== false) { cam = cams[ci]; break; }
            }
            if (!cam || !cam.entity) return null;
            var wtm = cam.entity.getWorldTransform ? cam.entity.getWorldTransform() : null;
            if (!wtm || !wtm.data) return null;
            var d = wtm.data;
            function unit(x, y, z) {
                var L = Math.sqrt(x * x + y * y + z * z);
                return (L > 1e-9) ? [x / L, y / L, z / L] : null;
            }
            // PlayCanvas Mat4 列主序：X 基 = data[0..2]（右）、Y 基 = data[4..6]（上）、前向 = -Z
            var right = unit(d[0], d[1], d[2]);
            var up = unit(d[4], d[5], d[6]);
            var fwd = unit(-d[8], -d[9], -d[10]);
            if (!right || !up || !fwd) return null;
            var cp = cam.entity.getPosition();
            var c = (center && center.length === 3 && isFinite(center[0])) ? center
                : (pos ? pos.center : [0, 0, 0]);
            var dist = Math.sqrt((c[0] - cp.x) * (c[0] - cp.x) + (c[1] - cp.y) * (c[1] - cp.y) + (c[2] - cp.z) * (c[2] - cp.z));
            if (!(dist > 1e-6)) dist = (pos && pos.radius > 0) ? pos.radius : 1;
            var fr = {
                right: right, up: up, fwd: fwd,
                center: [c[0], c[1], c[2]], dist: dist,
                camPos: [cp.x, cp.y, cp.z]
            };
            lastFrameErr = '';
            return fr;
        } catch (e) {
            lastFrameErr = String(e && e.message).slice(0, 120);
            return null;
        }
    }

    // ── 视角跟随看门狗：中心类策略 + 自动中心模式（无 ?wbfxc=）下，镜头注视点显著
    //    移动（>0.35×密集半径）时自动按新注视点重建 rank（不打断当前水位，无重播闪烁）。
    //    ★ 抽成具名函数挂 window（可测性：验收探针可手动触发并捕获异常）。
    var CENTER_BASED = { radial: 1, disc: 1, ring: 1, wedge: 1, 'shape:star': 1, 'shape:heart': 1 };
    // ★★ 2026-10-05：`shape:star` / `shape:heart` 纳入视角跟随。理由：二者现在是**屏幕系**
    //   图案（见 computeViewFrame）——中心与朝向都锚在「重建时刻的镜头」上；用户把视线移到
    //   别处时不重建，星就飘在旧位置/旧平面上。纳入后由看门狗在「注视点移动 > 0.35R」时重建
    //   （10s 冷却 + 只在重建时刻重算，不逐帧 ⇒ 不会有主线程开销）。
    var lastAutoFitAt = 0;
    // ★★ 2026-10-13 修复「无限重建死循环」：旧版拿注视点跟 stats.center（密集盒中心，
    //    **永不更新**）比较——当相机注视点与密集盒中心天然存在稳定偏移（实测 0.97R）时，
    //    每次 tick 都判定「移动了 0.97R」⇒ 每 12.7s 重建一次 rank（每次阻塞主线程数秒）
    //    ⇒ m15 卡顿补偿把这些间隙全退款 ⇒ 四层时间轴永远冻在 L2（模型永远半透明尘状、
    //    图案切换重播后立刻再冻结 ⇒ 用户看到「切换没效果」）。
    //    ⇒ 改为与「上次重建所用的注视点」(_lastGaze) 比较：镜头真的动了才重建，
    //      静态镜头全生命周期只建一次。策略切换/手动重建时同步刷新 _lastGaze=null
    //      （下次 tick 重新基准化，不误判）。
    var _lastGaze = null;   // 上次重建基准注视点 [x,y,z]；null=尚未基准化
    function watchdogTick() {
        try {
            if (!posCache || !posCache.ok) return 'no-pos';
            var st = window.__wbStrategiesState ? window.__wbStrategiesState() : null;
            if (!st || !CENTER_BASED[st.strategy]) return 'not-center-based:' + (st && st.strategy);
            if (cfg.center && cfg.center.length === 3 && isFinite(cfg.center[0])) return 'explicit-center';  // 显式中心不跟
            if (performance.now() - lastAutoFitAt < 10000) return 'cooldown';
            var vc = computeViewCenter(posCache, posCache.positions.length / 3, true);
            if (!vc) return 'no-vc';
            var R = posCache.radius > 0 ? posCache.radius : 1;
            var base = _lastGaze || stats.center;
            if (!base) return 'no-base';
            var dx = vc[0] - base[0], dy = vc[1] - base[1], dz = vc[2] - base[2];
            var moved = Math.sqrt(dx * dx + dy * dy + dz * dz);
            if (moved > 0.35 * R) {
                lastAutoFitAt = performance.now();
                if (typeof window.__wbOrderTexRebuild === 'function') {
                    _lastGaze = [vc[0], vc[1], vc[2]];   // ★ 先基准化再重建（rebuild 内部会重算中心，与新注视点一致）
                    window.__wbOrderTexRebuild();
                    console.log(TAG + ' 👁 镜头注视点移动 ' + (moved / R).toFixed(2) + 'R ⇒ 显形中心已跟随重建');
                    return 'rebuilt:' + (moved / R).toFixed(2) + 'R';
                }
            }
            return 'moved-too-little:' + (moved / R).toFixed(3) + 'R';
        } catch (e) {
            return 'error:' + (e && e.message);
        }
    }
    window.__wbStrategiesWatchdogTick = watchdogTick;
    setInterval(watchdogTick, 2500);

    // ── 降级自愈（2026-10-13）───────────────────────────────────────────────
    //   流式模型加载早期 centers 未就绪 ⇒ 位置类策略被降级 random（见 generate 内
    //   _degrade 记录）。这里每 2.5s 探一次 positions；一旦就绪就按**原诉求**重建一次
    //   纹理（__wbOrderTexRebuild 会重跑 generate，此时 posCache.ok ⇒ 原策略真正生效）。
    //   用户手动切到别的策略后 cfg.primary 已变 ⇒ generate 正常生效并清 _degrade，
    //   本轮询自动闲置，绝不跟用户抢方向盘。
    setInterval(function () {
        try {
            if (!_degrade) return;
            if (!posCache || !posCache.ok) {
                var n = lastCtx && lastCtx.count;
                if (!n) return;
                if (!acquirePositions(n)) return;   // 仍未就绪（内部自带 2s 冷却 + 告警节流）
            }
            var healed = _degrade.key;
            _degrade = null;
            _lastGaze = null;   // 重建会换中心 ⇒ 看门狗重新基准化，防误判再建
            if (typeof window.__wbOrderTexRebuild === 'function') {
                window.__wbOrderTexRebuild();
                console.log(TAG + ' ♻ 位置已就绪 ⇒ 降级策略「' + healed + '」已自动恢复重建');
            }
        } catch (e) { /* 自愈失败静默，下轮再试 */ }
    }, 2500);

    function makeCtx(pos, opts) {
        var c = pos ? pos.center : [0, 0, 0];
        var r = pos ? pos.radius : 1;
        var cx = opts.center, cr = opts.radiusScale;
        if (cx && cx.length === 3 && isFinite(cx[0])) { c = [Number(cx[0]), Number(cx[1]), Number(cx[2])]; }
        if (isFinite(cr) && cr > 0) r = r * cr;
        return {
            positions: pos ? pos.positions : null,
            center: c, radius: r, count: opts.count, time: 0,
            bbox: (pos && pos.bbox) ? { min: pos.bbox.min, max: pos.bbox.max } : null,
            progress: (opts.progress > 0 ? opts.progress : 0),
            params: (opts.params && typeof opts.params === 'object') ? opts.params : {},
            hasPositions: !!(pos && pos.positions),
            noiseFreq: (opts.noiseFreq > 0 ? opts.noiseFreq : NOISE_FREQ),
            // ★★ 2026-10-05：镜头平面（屏幕系）。**引擎栈扩展字段**：桌面栈 FxContext 有同名可选
            //   字段但没有相机可填（showcase 桌面播放器不接管引擎相机）⇒ 恒 null ⇒ 策略走世界 XY
            //   回退分支。**同一份策略函数两栈通用**的性质因此不破（详见 computeViewFrame 注释）。
            frame: opts.frame || null
        };
    }

    // ── 策略：纯函数 (i, ctx) => number（越大越晚显形，越小越早）─────────────
    registerStrategy('random', function (i, ctx) { return hash01(i, 0x9e3779b9); });

    registerStrategy('sequential', function (i, ctx) {
        return ctx.count > 0 ? i / ctx.count : 0;
    });

    /**
     * radial：到 center 的归一化距离；中心 0（最先），最远 1（最后）
     *
     * ★★ 2026-11-02 红线（别在这里加 pow/面积加权，会白改）：本策略的返回值经
     *   `buildRankFromKeys` 先 min/max 归一化、再**计数排序**，最终只取**序位**。
     *   任何**单调变换**（pow/exp/log/乘常数）经排序后得到**完全相同的 rank 数组**
     *   ⇒ 在 quad 路线上写 `pow(d/R, p)` 是**空操作**，测出来必然 Δ=0，
     *   极易被误读成"已经对齐"。LOD 侧之所以能用 pow 生效，是因为它把 key 与水位
     *   **直接比值**（不走排序）。两条路线的显形语义因此不同：quad=按序位精确份数，
     *   LOD=按键值近似份数（#51 用 p 把后者校准成前者）。要对齐只能在"语义层"对齐，
     *   不能靠搬公式 —— 见任务 #52 的说明。
     */
    registerStrategy('radial', function (i, ctx) {
        var p = ctx.positions;
        if (!p) return hash01(i, 0x9e3779b9);
        var dx = p[3 * i] - ctx.center[0];
        var dy = p[3 * i + 1] - ctx.center[1];
        var dz = p[3 * i + 2] - ctx.center[2];
        var d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        return ctx.radius > 0 ? d / ctx.radius : 0;
    });
    /**
     * radialcam（2026-11-23 用户核心口径）：**相机中心/屏幕系径向** —— 从视点出发，
     * 按『屏幕半径角』sqrt((v·right)²+(v·up)²)/depth 排序：中心先实、向四周扩散。
     * 与 `radial`（到密集盒中心的三维距离）的区别：圆心永远是**用户正在看的视点**，
     * 因此镜头对着哪，哪块就先成形（观众角度优先）。相机取不到时自动退回 radial。
     */
    registerStrategy('radialcam', function (i, ctx) {
        var p = ctx.positions;
        if (!p) return hash01(i, 0x517cc1b7);
        var b = computeCamBasis();
        if (!b) {
            if (!ctx.center) return hash01(i, 0x517cc1b7);
            var dx = p[3 * i] - ctx.center[0], dy = p[3 * i + 1] - ctx.center[1], dz = p[3 * i + 2] - ctx.center[2];
            return Math.sqrt(dx * dx + dy * dy + dz * dz) / (ctx.radius > 0 ? ctx.radius : 1);
        }
        var vx = p[3 * i] - b.p[0], vy = p[3 * i + 1] - b.p[1], vz = p[3 * i + 2] - b.p[2];
        var t = vx * b.f[0] + vy * b.f[1] + vz * b.f[2];
        if (!(t > 1e-4)) return 1e9;              // 相机背后/过近 ⇒ 最后显形
        var sx = vx * b.r[0] + vy * b.r[1] + vz * b.r[2];
        var sy = vx * b.u[0] + vy * b.u[1] + vz * b.u[2];
        return Math.sqrt(sx * sx + sy * sy) / t;  // 屏幕系径向（角半径的正切）
    });

    /**
     * depthfirst（2026-11-24 用户口径）：**从前往后**——按视线方向上的深度 t 排序，
     * 离镜头最近的先显形（镜头前最前面的物体最先出来），越远越晚。
     * 与 radialcam（屏幕角半径：中心先）的区别：看哪儿不重要，**近处先**；
     * 相机取不到时退回 radial（模型中心距离）。
     */
    registerStrategy('depthfirst', function (i, ctx) {
        var p = ctx.positions;
        if (!p) return hash01(i, 0x517cc1b7);
        var b = computeCamBasis();
        if (!b) {
            if (!ctx.center) return hash01(i, 0x517cc1b7);
            var dx = p[3 * i] - ctx.center[0], dy = p[3 * i + 1] - ctx.center[1], dz = p[3 * i + 2] - ctx.center[2];
            return Math.sqrt(dx * dx + dy * dy + dz * dz) / (ctx.radius > 0 ? ctx.radius : 1);
        }
        var vx = p[3 * i] - b.p[0], vy = p[3 * i + 1] - b.p[1], vz = p[3 * i + 2] - b.p[2];
        var t = vx * b.f[0] + vy * b.f[1] + vz * b.f[2];
        if (!(t > 1e-4)) return 1e9;   // 相机背后 ⇒ 最后
        return t;
    });

    /**
     * block —— 世界坐标**矩形块 + 栅格序**整块点亮（2026-10-02 新增）
     *
     * ── 它是什么观感 ────────────────────────────────────────────────────────
     *   把点云按**世界坐标**切成 nx × nz 个矩形块，按「先行后列」的栅格序**整块**推进：
     *   显形边界在画面里始终是**规整的阶梯状矩形**（即使模型在旋转也不会变形），
     *   观感上像「瓦片一块块被加载 / 城市街区逐排亮起」。
     *
     * ── ★★ 绝不能复用桌面栈 fxStrategies 的 `tile`（2026-10-02 实测确认是两种东西）──
     *   桌面栈 `tile` = `Math.floor(slot / block)`，切的是**数据顺序（slot）**。
     *   它在 SOG 上看着像块，纯粹因为 SOG 行主序带来了空间局部性（**巧合，不是设计**）。
     *   本引擎栈的 SPZ/PLY 是文件序 ⇒ 同一段代码会退化成**随机噪点**，一点块感都没有。
     *   ⇒ 本策略必须按**世界坐标**分块，这是它存在的唯一理由。
     *
     * ── 公式（键 = 显形序，越小越早）─────────────────────────────────────────
     *   axis  = 按 bbox 跨度自动选主平面（取跨度**最小**的轴作法向 ⇒ 剩下两轴当栅格面）
     *   cell  = floor((p[axisU] - lo[axisU]) / cellSize)   → 列号 i
     *          floor((p[axisV] - lo[axisV]) / cellSize)   → 行号 j
     *   raster= j * nx + i                                  （先行后列）
     *   key   = (raster + hash01(i, salt) * SOFT) / (nx * nz)
     *   `SOFT` = 块内柔化系数（默认 0.9）：块内给一点随机次序 ⇒ 边界硬、内部柔。
     *   设 SOFT = 0（`?wbfxbs=0`）⇒ 整块同帧跳变，块边界极锐利。
     *
     * ── 为什么主平面要**自动**选而不是写死 XY ────────────────────────────────
     *   `shape:heart` 固定用 XY 立面 ⇒ 对俯视大场景（地面在 XZ 平面）完全是错的轴。
     *   本策略取「跨度最小的轴」作法向：地面大场景 ⇒ Y 跨度最小 ⇒ 法向 Y ⇒ 栅格面 XZ ✔；
     *   立面雕塑 ⇒ 深度跨度最小 ⇒ 自动退到合适的平面。**同一条策略通吃两类模型。**
     *
     * ── 参数（★ 全部走 ctx.params，即 `?wbfxp=`，**不新增 ctx 字段**）──────────
     *   ctx 是 §3.2 冻结的 8 字段契约，新增字段会让「一份策略两栈通用」退化成两份策略。
     *   `?wbfxp=bc=12`   沿**长边**方向的块数（默认 12；另一轴按 bbox 长宽比推算 ⇒ 近似正方块）
     *   `?wbfxp=bs=0.9`  块内柔化系数 0~1（默认 0.9；设 0 ⇒ 整块同帧跳、边界极锐）
     *   `?wbfxp=br=1`    栅格方向：1=先行后列（默认）、0=先列后行
     */
    var BLOCK_N = 12;      // 长边块数（默认）
    var BLOCK_SOFT = 0.9;  // 块内柔化系数（默认）

    /** 选主平面：返回 { u, v } —— bbox 里**跨度最小**的轴作法向，其余两轴当栅格面 */
    function blockAxes(box) {
        var ex = box.max[0] - box.min[0];
        var ey = box.max[1] - box.min[1];
        var ez = box.max[2] - box.min[2];
        // 法向 = 跨度最小的轴；剩下两轴当栅格面（跨度大的当列 u，小的当行 v）
        if (ex <= ey && ex <= ez) return { u: 2, v: 1, n: 0 };
        if (ey <= ex && ey <= ez) return { u: 0, v: 2, n: 1 };
        return { u: 0, v: 1, n: 2 };
    }
    window.__wbStrategiesBlockAxes = blockAxes;   // 供静态守卫单测（纯函数，无引擎依赖）

    /** 从 ctx.params 取有限数值（缺失/非法 ⇒ dflt）；契约内 params 是唯一合法旋钮入口 */
    function pnum(params, key, dflt, lo, hi) {
        var v = params ? params[key] : undefined;
        if (typeof v !== 'number' || !isFinite(v)) return dflt;
        if (lo !== undefined && v < lo) return lo;
        if (hi !== undefined && v > hi) return hi;
        return v;
    }

    registerStrategy('block', function (i, ctx) {
        var p = ctx.positions;
        if (!p || !ctx.bbox || !ctx.bbox.min || !ctx.bbox.max) return hash01(i, 0x9e3779b9);
        var box = ctx.bbox;
        var ax = blockAxes(box);
        var loU = box.min[ax.u], loV = box.min[ax.v];
        var spanU = box.max[ax.u] - loU, spanV = box.max[ax.v] - loV;
        if (!(spanU > 0) || !(spanV > 0)) return hash01(i, 0x9e3779b9);

        // 块数：长边按 bc，另一轴按长宽比缩放 ⇒ 单元格近似正方形（不写死正方网格）
        var pr = ctx.params || {};
        var nLong = Math.max(1, Math.round(pnum(pr, 'bc', BLOCK_N, 1, 512)));
        var ratio = spanV / spanU;                       // v 跨度 / u 跨度
        var nU = nLong, nV = Math.max(1, Math.round(nLong * ratio));
        if (ratio <= 0 || !isFinite(ratio) || nV < 1) nV = nLong;
        var cellU = spanU / nU, cellV = spanV / nV;
        if (!(cellU > 0) || !(cellV > 0)) return hash01(i, 0x9e3779b9);

        var cu = Math.floor((p[3 * i + ax.u] - loU) / cellU);
        var cv = Math.floor((p[3 * i + ax.v] - loV) / cellV);
        if (!(cu >= 0)) cu = 0; else if (cu >= nU) cu = nU - 1;      // 越界钳制（浮点边界）
        if (!(cv >= 0)) cv = 0; else if (cv >= nV) cv = nV - 1;

        var rowMajor = pnum(pr, 'br', 1, 0, 1) >= 0.5;
        var raster = rowMajor ? (cv * nU + cu) : (cu * nV + cv);
        var total = nU * nV;
        // 块内柔化：hash ∈ [0,1) × soft ⇒ 键落在 [raster, raster+soft] ⇒ 永不跨到下一块
        var soft = pnum(pr, 'bs', BLOCK_SOFT, 0, 1);
        return (raster + hash01(i, 0x85ebca6b) * soft) / total;
    });

    // ── 极坐标族：ring / disc / wedge（2026-10-02 新增）────────────────────
    //   三者共用一套「主平面内的极坐标」基础设施：先算到中心的**平面内**距离与角度，
    //   再按各自的「环/扇区」量化规则出键。共用基础设施是为了让三者的**几何口径**严格同源
    //   （同一个 axesOf / 同一个 center / 同一个归一化半径），
    //   否则「切到 wedge 画面就抖一下」这种分不清是 bug 还是预期的现象会反复出现。
    //
    //   · ring  ：环内再分扇区 ⇒ 甜甜圈块状往外推（块感强）
    //   · disc  ：整环同时亮 ⇒ 雷达波纹一圈圈扫出（边界是同心圆弧，无块感）
    //   · wedge  ：按角度分扇区逐个推进 ⇒ 像风扇/扫描线转一圈

    /** 主平面内的极坐标（r 归一化到 [0,1]、angle 归一化到 [0,1)）。无有效 bbox ⇒ 返回 null */
    function polarOf(i, ctx, ax) {
        var p = ctx.positions;
        // ★★ 必须按**轴号**取中心分量（`center[ax.u]`），**不能**写死 `center[0]/center[1]`。
        //   2026-10-02 实锤：主平面为 XZ 时（俯视地面场景，`ax={u:0,v:2,n:1}` —— 正是港大那类
        //   大场景），V 轴是 z 却减了 center[1]（y）⇒ 圆心整体偏移 → 同心环/扇形的中心不在
        //   模型上，观感是「环从画面外某点扩进来」。蝴蝶恰好 ax={u:0,v:1}，写死下标也能对，
        //   所以这个 bug 只在**平面法向不是 Z** 的模型上暴露 —— 属最难查的一类。
        var du = p[3 * i + ax.u] - ctx.center[ax.u];
        var dv = p[3 * i + ax.v] - ctx.center[ax.v];
        var dn = p[3 * i + ax.n] - ctx.center[ax.n];      // 法向偏移（薄片模型≈0）
        // ★ 半径用**平面内**距离作主项，法向只做轻微修正：贴地大场景若把法向算进去，
        //   整幅模型的 r 会被地面起伏的微小抖动污染 ⇒ 环边界在画面上呈锯齿。
        var r2 = du * du + dv * dv;
        var rad = Math.sqrt(r2) / (ctx.radius > 0 ? ctx.radius : 1);
        var ang = Math.atan2(dv, du) / (Math.PI * 2);    // [-0.5, 0.5) → 归一化到 [0,1)
        if (ang < 0) ang += 1;
        return { r: rad, a: ang, dn: dn };
    }
    /** 主平面（含法向轴）的统一入口 */
    function polarCtx(i, ctx) {
        if (!ctx.positions || !ctx.bbox || !ctx.bbox.min || !ctx.bbox.max) return null;
        var ax = blockAxes(ctx.bbox);
        if (!(ctx.radius > 0)) return null;
        return { ax: ax, pol: polarOf(i, ctx, ax) };
    }
    /** 环号（按归一化半径分 nr 环，中心为第 0 环） */
    function ringOf(pol, nr) {
        var k = Math.floor(pol.r * nr);
        if (!(k >= 0)) k = 0; else if (k >= nr) k = nr - 1;
        return k;
    }
    /** 扇区号（按角度分 na 扇区；起点角可由 wa 旋转，默认 0） */
    function wedgeOf(pol, na, rot) {
        var a = pol.a - (rot || 0);
        a = a - Math.floor(a);
        var k = Math.floor(a * na);
        if (!(k >= 0)) k = 0; else if (k >= na) k = na - 1;
        return k;
    }

    /**
     * ring —— 同心环（环内分扇区，块状往外推）
     * 参数：`?wbfxp=wr=6` 环数 / `ws=12` 每环扇区数 / `wf=0.9` 环内柔化
     */
    registerStrategy('ring', function (i, ctx) {
        var c = polarCtx(i, ctx);
        if (!c) return hash01(i, 0x9e3779b9);
        var pr = ctx.params || {};
        var nr = Math.max(1, Math.round(pnum(pr, 'wr', 6, 1, 256)));
        var na = Math.max(1, Math.round(pnum(pr, 'ws', 12, 1, 256)));
        var soft = pnum(pr, 'wf', 0.9, 0, 1);
        var kr = ringOf(c.pol, nr), ka = wedgeOf(c.pol, na, 0);
        // 行主序：先逐环推进，环内逐扇区 ⇒ 同心环由内向外，环内块状
        var idx = kr * na + ka;
        return (idx + hash01(i, 0x27d4eb2f) * soft) / (nr * na);
    });

    /**
     * disc —— 磁盘（整环同时亮 ⇒ 雷达波纹一圈圈往外扫）
     * 参数：`?wbfxp=wd=8` 环数 / `wf=0.9` 环间柔化
     */
    registerStrategy('disc', function (i, ctx) {
        var c = polarCtx(i, ctx);
        if (!c) return hash01(i, 0x9e3779b9);
        var pr = ctx.params || {};
        var nd = Math.max(1, Math.round(pnum(pr, 'wd', 8, 1, 256)));
        var soft = pnum(pr, 'wf', 0.9, 0, 1);
        var kr = ringOf(c.pol, nd);
        // 环内**不分扇区** ⇒ 同环所有点键值仅差 hash ⇒ 整环几乎同帧亮
        return (kr + hash01(i, 0x165667b1) * soft) / nd;
    });

    /**
     * wedge —— 扇形扫描（绕中心转一圈，扇区逐个推进）
     * 参数：`?wbfxp=ww=8` 扇区数 / `wl=2` 每个扇区内的径向分层数 / `wf=0.9` 扇区内柔化
     */
    registerStrategy('wedge', function (i, ctx) {
        var c = polarCtx(i, ctx);
        if (!c) return hash01(i, 0x9e3779b9);
        var pr = ctx.params || {};
        var nw = Math.max(1, Math.round(pnum(pr, 'ww', 8, 1, 256)));
        var nl = Math.max(1, Math.round(pnum(pr, 'wl', 2, 1, 64)));
        var rot = pnum(pr, 'wr0', 0, 0, 1);                 // 起始角旋转
        var soft = pnum(pr, 'wf', 0.9, 0, 1);
        var kw = wedgeOf(c.pol, nw, rot);
        var kl = ringOf(c.pol, nl);
        // 列主序：先逐扇区推进，扇区内由内向外分层 ⇒ 转动感最强
        var idx = kw * nl + kl;
        return (idx + hash01(i, 0xc2b2ae35) * soft) / (nw * nl);
    });

    /** 3D 值噪声（trilinear 插值）→ 柔和随机：空间上连续无硬边，值上无规律 ⇒ 不是纯随机 */
    function vnoise(x, y, z) {
        var xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
        var xf = x - xi, yf = y - yi, zf = z - zi;
        function h(px, py, pz) {
            return hash01((px * 73856093) ^ (py * 19349663) ^ (pz * 83492791), 0x5bf03635);
        }
        function lerp(a, b, t) { return a + (b - a) * t; }
        function sm(t) { return t * t * (3 - 2 * t); }
        function c(px, py, pz) { return h(px & 255, py & 255, pz & 255); }
        var u = sm(xf), v = sm(yf), w = sm(zf);
        var x00 = lerp(c(xi, yi, zi), c(xi + 1, yi, zi), u);
        var x10 = lerp(c(xi, yi + 1, zi), c(xi + 1, yi + 1, zi), u);
        var x01 = lerp(c(xi, yi, zi + 1), c(xi + 1, yi, zi + 1), u);
        var x11 = lerp(c(xi, yi + 1, zi + 1), c(xi + 1, yi + 1, zi + 1), u);
        return lerp(lerp(x00, x10, v), lerp(x01, x11, v), w);   // [0,1)
    }
    registerStrategy('noise', function (i, ctx) {
        var p = ctx.positions;
        if (!p) return hash01(i, 0x9e3779b9);
        // ★ 频率：每密集盒半径跨 NOISE_FREQ（默认 12）个噪声胞；`?wbfxn=` 可覆盖。
        //   ctx.noiseFreq 缺省（调用方手搓 ctx 时）⇒ 回落到 NOISE_FREQ。
        var nq = ctx.noiseFreq > 0 ? ctx.noiseFreq : NOISE_FREQ;
        var s = nq / (ctx.radius > 0 ? ctx.radius : 1);
        return vnoise(p[3 * i] * s, p[3 * i + 1] * s, p[3 * i + 2] * s);
    });

    /**
     * shape:heart —— 解析 SDF（§3.4 路径 1）
     *   心形隐式曲线 `(x²+y²-1)³ - x²y³ = 0`（内部 < 0）。
     *   键取 **|SDF|**：轮廓处 = 0 ⇒ 爱心里轮廓最先被「画」出来；离轮廓越远（内外都是）
     *   键越大 ⇒ 之后由轮廓向内填、向外扩，最后才是远角。
     *   ★ 用 (x, y) 平面（模型正面朝 XY 时的默认取景）， XY 相对 center、按 radius 归一化。
     */
    function sdfHeart2D(px, py) {
        var a = px * px + py * py - 1;
        return a * a * a - px * px * py * py * py;
    }
    /** 星/心在**屏幕系**下的两轴归一化坐标（u = d·right / scale、v = d·up / scale）。
     *  ctx.frame 缺失 ⇒ 返回 false，调用方逐字回退旧的世界 XY 口径。 */
    function shapeUV(i, ctx, pr, scaleRef) {
        var fr = ctx.frame;
        var p = ctx.positions;
        if (!fr || !fr.right || !fr.up) return false;
        var sc = pnum(pr, 'ss', SHAPE_SIZE, 0.1, 1.4) * (fr.dist > 1e-6 ? fr.dist : 1);
        if (!(sc > 1e-9)) return false;
        var dx = p[3 * i] - fr.center[0], dy = p[3 * i + 1] - fr.center[1], dz = p[3 * i + 2] - fr.center[2];
        scaleRef.u = (dx * fr.right[0] + dy * fr.right[1] + dz * fr.right[2]) / sc;
        scaleRef.v = (dx * fr.up[0] + dy * fr.up[1] + dz * fr.up[2]) / sc;
        return true;
    }
    registerStrategy('shape:heart', function (i, ctx) {
        var p = ctx.positions;
        if (!p) return hash01(i, 0x9e3779b9);
        var uv = { u: 0, v: 0 };
        if (shapeUV(i, ctx, ctx.params || {}, uv)) return Math.abs(sdfHeart2D(uv.u, uv.v));
        // ── 回退：世界 XY 立面（无相机 / ?wbfxscreen=0 / 桌面栈）⇒ 与旧版逐字一致
        var r = ctx.radius > 0 ? ctx.radius : 1;
        var nx = (p[3 * i] - ctx.center[0]) / r;
        var ny = (p[3 * i + 1] - ctx.center[1]) / r;
        return Math.abs(sdfHeart2D(nx, ny));
    });

    // ── 数学曲线族（2026-10-04，用户建议「开源数学逻辑提供模板」）────────────
    //   共用极坐标基础设施（polarCtx：主平面 r/a 归一化），键是经典曲线的解析式。
    /**
     * spiral —— 阿基米德螺线：`r + k·θ`。从中心起一条螺旋臂往外扫，
     *   每转一圈半径推进 k（`?wbfxp=sk=0.35`，0.02~1.5）。k 越小臂越密、扫得越细。
     */
    registerStrategy('spiral', function (i, ctx) {
        var pc = polarCtx(i, ctx);
        if (!pc) return hash01(i, 0x9e3779b9);
        var k = pnum(ctx.params || {}, 'sk', 0.35, 0.02, 1.5);
        var v = pc.pol.r + k * pc.pol.a;
        return v > 1 ? 1 : v;               // 螺线超出密集盒的部分并入最外圈同时到齐
    });
    /**
     * pinwheel —— 旋臂（风车）：`frac(a·ar + r·sw)` 为主键、r 为次级。
     *   ar 条旋臂从中心旋转着向外展开（`?wbfxp=ar=3` 臂数 1~24，`sw=0.5` 臂的旋转缠绕量）。
     */
    registerStrategy('pinwheel', function (i, ctx) {
        var pc = polarCtx(i, ctx);
        if (!pc) return hash01(i, 0x9e3779b9);
        var pr = ctx.params || {};
        var arms = Math.max(1, Math.round(pnum(pr, 'ar', 3, 1, 24)));
        var sw = pnum(pr, 'sw', 0.5, 0, 2);
        var arm = pc.pol.a * arms + pc.pol.r * sw;      // 旋臂随半径缠绕
        arm -= Math.floor(arm);
        return arm * 0.7 + pc.pol.r * 0.3;              // 臂内先后 + 整体向外
    });

    // ── 3D 数学模板族（2026-10-04 晚，开源数学模板库移植）────────────────────
    //   来源：①three.js GeometryUtils.hilbert3D（MIT；github.com/mrdoob/three.js，
    //   gitee.com/mirrors/mirrors_three.js 有镜像）；②Inigo Quilez 3D SDF 目录
    //   （iquilezles.org/articles/distfunctions，环面等）；③Schwarz Gyroid 标准式（TPMS）。
    /**
     * hilbert —— 三维希尔伯特曲线扫描：16³ 网格 LUT（4096 格，一次性生成 + 无跳变校验），
     *   点按所在格的曲线遍历序显形 ⇒ 一条一维曲线「扫满」整个三维空间（自相似回旋推进）。
     */
    var hilbertLUT = null;
    function hilbert3DGen(cx, cy, cz, size, it, v0, v1, v2, v3, v4, v5, v6, v7) {
        v0 = v0 || 0; v1 = (v1 === undefined) ? 1 : v1; v2 = (v2 === undefined) ? 2 : v2;
        v3 = (v3 === undefined) ? 3 : v3; v4 = (v4 === undefined) ? 4 : v4;
        v5 = (v5 === undefined) ? 5 : v5; v6 = (v6 === undefined) ? 6 : v6;
        v7 = (v7 === undefined) ? 7 : v7;
        var half = size / 2;
        var s = [
            [cx - half, cy + half, cz - half], [cx - half, cy + half, cz + half],
            [cx - half, cy - half, cz + half], [cx - half, cy - half, cz - half],
            [cx + half, cy - half, cz - half], [cx + half, cy - half, cz + half],
            [cx + half, cy + half, cz + half], [cx + half, cy + half, cz - half]
        ];
        var vec = [s[v0], s[v1], s[v2], s[v3], s[v4], s[v5], s[v6], s[v7]];
        it -= 1;
        if (it >= 0) {
            return [].concat(
                hilbert3DGen(vec[0][0], vec[0][1], vec[0][2], half, it, v0, v3, v4, v7, v6, v5, v2, v1),
                hilbert3DGen(vec[1][0], vec[1][1], vec[1][2], half, it, v0, v7, v6, v1, v2, v5, v4, v3),
                hilbert3DGen(vec[2][0], vec[2][1], vec[2][2], half, it, v0, v7, v6, v1, v2, v5, v4, v3),
                hilbert3DGen(vec[3][0], vec[3][1], vec[3][2], half, it, v2, v3, v0, v1, v6, v7, v4, v5),
                hilbert3DGen(vec[4][0], vec[4][1], vec[4][2], half, it, v2, v3, v0, v1, v6, v7, v4, v5),
                hilbert3DGen(vec[5][0], vec[5][1], vec[5][2], half, it, v4, v3, v2, v5, v6, v1, v0, v7),
                hilbert3DGen(vec[6][0], vec[6][1], vec[6][2], half, it, v4, v3, v2, v5, v6, v1, v0, v7),
                hilbert3DGen(vec[7][0], vec[7][1], vec[7][2], half, it, v6, v5, v2, v1, v0, v3, v4, v7)
            );
        }
        return vec;
    }
    function getHilbertLUT() {
        if (hilbertLUT) return hilbertLUT;
        var pts = hilbert3DGen(8, 8, 8, 16, 3);        // 4096 点，坐标 ∈ {-7,…,23} 奇数
        var lut = new Int32Array(4096);
        for (var i = 0; i < pts.length; i += 1) {
            var cx = (pts[i][0] + 7) >> 1, cy = (pts[i][1] + 7) >> 1, cz = (pts[i][2] + 7) >> 1;
            lut[(cx << 8) | (cy << 4) | cz] = i;
        }
        hilbertLUT = lut;
        return lut;
    }
    registerStrategy('hilbert', function (i, ctx) {
        var p = ctx.positions, bb = ctx.bbox;
        if (!p || !bb || !bb.min || !bb.max) return hash01(i, 0x9e3779b9);
        var sx = bb.max[0] - bb.min[0], sy = bb.max[1] - bb.min[1], sz = bb.max[2] - bb.min[2];
        if (!(sx > 0) || !(sy > 0) || !(sz > 0)) return hash01(i, 0x9e3779b9);
        var lut = getHilbertLUT();
        var cx = Math.min(15, Math.max(0, Math.floor((p[3 * i] - bb.min[0]) / sx * 16)));
        var cy = Math.min(15, Math.max(0, Math.floor((p[3 * i + 1] - bb.min[1]) / sy * 16)));
        var cz = Math.min(15, Math.max(0, Math.floor((p[3 * i + 2] - bb.min[2]) / sz * 16)));
        return lut[(cx << 8) | (cy << 4) | cz] + hash01(i, 0x9e3779b9);   // 格内柔化
    });

    /**
     * gyroid —— 施瓦茨 Gyroid 极小曲面（TPMS 标准式）：
     *   `sin x·cos y + sin y·cos z + sin z·cos x = 0`。|值| 最小的点先亮 ⇒
     *   一张三维「迷宫曲面」从点云里先结晶出来，再向两侧长满（`?wbfxp=gk=` 周期数）。
     */
    registerStrategy('gyroid', function (i, ctx) {
        var p = ctx.positions, bb = ctx.bbox;
        if (!p || !bb || !bb.min || !bb.max) return hash01(i, 0x9e3779b9);
        var sx = bb.max[0] - bb.min[0], sy = bb.max[1] - bb.min[1], sz = bb.max[2] - bb.min[2];
        if (!(sx > 0) || !(sy > 0) || !(sz > 0)) return hash01(i, 0x9e3779b9);
        var gk = pnum(ctx.params || {}, 'gk', 2.5, 0.5, 8);
        var TAU = Math.PI * 2;
        var x = TAU * gk * (p[3 * i] - bb.min[0]) / sx;
        var y = TAU * gk * (p[3 * i + 1] - bb.min[1]) / sy;
        var z = TAU * gk * (p[3 * i + 2] - bb.min[2]) / sz;
        return Math.abs(Math.sin(x) * Math.cos(y) + Math.sin(y) * Math.cos(z) + Math.sin(z) * Math.cos(x));
    });

    /**
     * helix —— 双螺旋（DNA）：两条相位差半圈的螺旋带先显形（`?wbfxp=ht=` 圈数）。
     *   展开法：高度 h 上螺旋角 φ = turns·h；点角 θ 与 φ 的**圆周差**即近似垂距。
     */
    registerStrategy('helix', function (i, ctx) {
        var c = polarCtx(i, ctx);
        if (!c) return hash01(i, 0x9e3779b9);
        var p = ctx.positions;
        var ht = pnum(ctx.params || {}, 'ht', 5, 1, 20);
        var r = ctx.radius > 0 ? ctx.radius : 1;
        var h = (p[3 * i + c.ax.n] - ctx.center[c.ax.n]) / r;   // 法向归一化高度
        // 双链：θ - turns·h 与 θ - turns·h - 0.5（相位差半圈）的圆周距离取 min
        var best = 1;
        for (var s = 0; s < 2; s += 1) {
            var ph = c.pol.a - h * ht - s * 0.5;
            var d = ph - Math.floor(ph);
            if (d > 0.5) d = 1 - d;
            if (d < best) best = d;
        }
        var rhoDev = Math.abs(c.pol.r - 0.4);
        return best * 1.0 + rhoDev * 0.45 + c.pol.r * 0.05;      // ★ 链相位主导（首版 ρdev 权重过高，35% 可见集退化成圆柱壳，与 disc/radial 撞型——逐像素比对抓出后定稿）
    });

    /**
     * torus —— 环面（Inigo Quilez sdTorus 骨架）：到主环（半径 0.4·R）的脊线距离先显形，
     *   光圈先在「甜甜圈脊线」上成形再向内长满（`?wbfxp=tr=` 主环半径 0.1~0.8）。
     */
    registerStrategy('torus', function (i, ctx) {
        var c = polarCtx(i, ctx);
        if (!c) return hash01(i, 0x9e3779b9);
        var p = ctx.positions;
        var tr = pnum(ctx.params || {}, 'tr', 0.4, 0.1, 0.8);
        var r = ctx.radius > 0 ? ctx.radius : 1;
        var hn = (p[3 * i + c.ax.n] - ctx.center[c.ax.n]) / r;
        var dr = c.pol.r - tr;
        return Math.sqrt(dr * dr + hn * hn);
    });

    // ── 2026-10-04 新增 4 个「正交族」模板（取证结论驱动）────────────────────
    //   撞型矩阵（scripts/_verify-fx-shapes.mjs D 段）实测：
    //     ring≈spiral 0.80 / ring≈disc 0.75 / disc≈spiral 0.68 / radial≈disc 0.64 / radial≈ring 0.63
    //   根因（E2 段「径向单调度」给出机制）：radial/rind/disc/spiral 的键**都由
    //   「到中心距离」主导**，本质是一个「由内向外」的单调族 ⇒ 看着雷同不是错觉。
    //   ⇒ 新增模板必须在这个维度上**正交**：键不由 r 主导（ρ(策略,radial) 应明显 <0.6），
    //     否则只是把 radial 再换皮。
    //   四个新模板分别落在：三维壳层 / 解析星形轮廓 / 干涉节线 / 半扭结带。

    /**
     * shell —— 球面壳层（**空腔球壳**先现，再向内外长满）
     *   键 = |r₃/R − 0.55|：与 radial 的「中心最亮、越远越晚」**正相反**，
     *   这里是**一圈壳先结出来**、再由壳面向内收拢 + 向外铺开。
     *   观感：像是模型外面先罩了一层"蛋壳/星球外壳"，再被填满 ⇒ 与 radial 一眼可分。
     *   参数：`?wbfxp=sr=0.55` 壳半径 0.05~0.95（R 的倍率）
     */
    registerStrategy('shell', function (i, ctx) {
        var p = ctx.positions;
        if (!p) return hash01(i, 0x9e3779b9);
        var r = ctx.radius > 0 ? ctx.radius : 1;
        var sr = pnum(ctx.params || {}, 'sr', 0.55, 0.05, 0.95);
        var dx = p[3 * i] - ctx.center[0];
        var dy = p[3 * i + 1] - ctx.center[1];
        var dz = p[3 * i + 2] - ctx.center[2];
        var d = Math.sqrt(dx * dx + dy * dy + dz * dz) / r - sr;
        return d < 0 ? -d : d;                 // 恒非负（|d|）
    });

    /**
     * shape:star —— Gielis 超公式星形轮廓（**五芒星轮廓**先被"画"出来）
     *   超公式 r(θ) = (|cos(mθ/4)/a|^n2 + |sin(mθ/4)/b|^n3)^(−1/n1)，m=5 ⇒ 五角星。
     *   键取**相对径向偏差** |ρ − r(θ)| / r(θ) ⇒ 轮廓处≈0 最先，往外/内才后 ⇒
     *   先"描"出一颗星，再由星形轮廓向内外填（与 shape:heart 同为 SDF 描边族，
     *   但轮廓形状/角数是完全不同的另一条曲线）。
     *   参数：`?wbfxp=st=5` 角数 3~12
     */
    function superStar(px, py, m) {
        var th = Math.atan2(py, px);
        var t = m * th * 0.25;
        var c = Math.cos(t), s = Math.sin(t);
        var a = c < 0 ? -c : c, b = s < 0 ? -s : s;
        var ss = Math.pow(a, 0.9) + Math.pow(b, 0.9);        // a=b=1（默认 n2=n3=0.9）
        var rr = Math.pow(ss < 1e-12 ? 1e-12 : ss, -1 / 0.45);   // n1=0.45 ⇒ 尖角星
        if (!(rr > 1e-6)) return Math.abs(Math.sqrt(px * px + py * py));
        var d = Math.sqrt(px * px + py * py);
        var e = (d - rr) / rr;
        return e < 0 ? -e : e;                               // 恒非负（|e|）
    }
    registerStrategy('shape:star', function (i, ctx) {
        var p = ctx.positions;
        if (!p) return hash01(i, 0x9e3779b9);
        var m = Math.max(3, Math.round(pnum(ctx.params || {}, 'st', 5, 3, 12)));
        var uv = { u: 0, v: 0 };
        if (shapeUV(i, ctx, ctx.params || {}, uv)) return superStar(uv.u, uv.v, m);
        // ── 回退：世界 XY 立面（无相机 / ?wbfxscreen=0 / 桌面栈）⇒ 与旧版逐字一致
        var r = ctx.radius > 0 ? ctx.radius : 1;
        var nx = (p[3 * i] - ctx.center[0]) / r;
        var ny = (p[3 * i + 1] - ctx.center[1]) / r;
        return superStar(nx, ny, m);
    });

    /**
     * wave —— 平面干涉节线（**驻波节线网**先出现）
     *   键 = |cos(2πk·u) + cos(2πk·v)| / 2 ⇒ 两正交行波叠加的**零等值线**（双曲面族）
     *   最先亮起：主平面上先浮出一张规则的**交错节线网格**（像水波干涉条纹），
     *   再由节线向波腹（|和|≈1 的区域）填满。与 gyroid（弯曲极小曲面）同属"场"族，
     *   但一个是三维周期曲面、一个是主平面内的 2D 节线 ⇒ 观感不同（棋盘状 vs 迷宫状）。
     *   参数：`?wbfxp=wk=3` 周期数 0.5~16
     */
    registerStrategy('wave', function (i, ctx) {
        var p = ctx.positions, bb = ctx.bbox;
        if (!p || !bb || !bb.min || !bb.max) return hash01(i, 0x9e3779b9);
        var ax = blockAxes(bb);
        var su = bb.max[ax.u] - bb.min[ax.u], sv = bb.max[ax.v] - bb.min[ax.v];
        if (!(su > 0) || !(sv > 0)) return hash01(i, 0x9e3779b9);
        var W = Math.PI * 2;
        var kw = pnum(ctx.params || {}, 'wk', 3, 0.5, 16);
        var uu = (p[3 * i + ax.u] - bb.min[ax.u]) / su;
        var vv = (p[3 * i + ax.v] - bb.min[ax.v]) / sv;
        var v = (Math.cos(W * kw * uu) + Math.cos(W * kw * vv)) * 0.5;
        return v < 0 ? -v : v;                               // 恒非负（|v|）
    });

    /**
     * mobius —— 莫比乌斯半扭结带（**扭曲的窄带**先显形，再向两侧长满）
     *   带面定义：主平面内半径 ≈ mr 的一圈，且法向高度随相位做 sin 摆动（绕一圈翻转
     *   tw 个半周）⇒ 一条**自交叉一次**的窄带。键 = 到带面的两项偏差加权和。
     *   与 helix（双螺旋链）的区别：helix 是沿**高度**走的相位差闭链、rho≈0.4 恒定；
     *   mobius 是沿**主平面一圈**的高度摆动、且带在半径方向有宽度 ⇒ 观感是"缠绕的丝带"。
     *   参数：`?wbfxp=mr=0.5` 主环半径 0.1~0.9 / `mt=2` 半扭结圈数 1~6
     */
    registerStrategy('mobius', function (i, ctx) {
        var c = polarCtx(i, ctx);
        if (!c) return hash01(i, 0x9e3779b9);
        var p = ctx.positions;
        var mr = pnum(ctx.params || {}, 'mr', 0.5, 0.1, 0.9);
        var tw = Math.max(1, Math.round(pnum(ctx.params || {}, 'mt', 2, 1, 6)));
        var r = ctx.radius > 0 ? ctx.radius : 1;
        var hn = (p[3 * i + c.ax.n] - ctx.center[c.ax.n]) / r;
        var dr = c.pol.r - mr;
        var band = hn - 0.35 * Math.sin(Math.PI * tw * c.pol.a);
        return Math.abs(dr) * 0.85 + (band < 0 ? -band : band) * 0.6;
    });

    // ── 键 → 秩：计数排序（构造性双射 + O(n) 双射校验）──────────────────────
    var BUCKETS = 65536;

    // ★★ 2026-11-21 分帧切片底座（7M 点实测 gen=4.3s 会整体阻塞首帧）：
    //    同一套算法写成 generator，同步/异步两种驱动 —— 禁止再写第二份算法。
    //    SLICE_POINTS=128K ⇒ 每片约 70~120ms；7M 点约 55 次让出（64K 实测让出过密，墙钟翻倍）。
    var SLICE_POINTS = 131072;
    function driveSync(gen) {
        var r;
        for (;;) { r = gen.next(); if (r.done) return r.value; }
    }
    async function driveAsync(gen, yieldFn) {
        var r = gen.next();
        while (!r.done) { await yieldFn(); r = gen.next(); }
        return r.value;
    }

    /**
     * ★ 红线实现：返回 `rankBySplat`（长度 count），`rankBySplat[splatId]` =
     *   该点的显形序 ∈ [0,count)。必须是严格双射。
     *   ★ 与 m22.buildRankById（**降级**随机置换，2026-10-02 P1-2 已从按 slot shuffle 改为
     *     **按 splatId shuffle**）**同口径同形**：都是 `Uint32Array(count)`、`out[splatId]=显形序`，
     *     上传成同一张 R32U 纹理、由 m14 按 splatId 解读（P2 定案 + 静态闸门锁死）。
     *     两条路径口径一致 ⇒ 任何一条被改回「draw slot 索引」时，另一条仍能立刻暴露问题；
     *     这条因果也写在 m22.buildFromStrategy 注释里，避免后人无意识回退。
     *   · 先线性归一化键到 [0,1)（策略可返回任意可比数值，含负数/ >1）
     *   · 再按桶计数排序：同桶内按下标递增分配游标 ⇒ **构造上互异**
     *   · 最后 O(n) 全量双射校验（seen 表），任一丝毫异常 ⇒ return null 让调用方降级
     */
    function* buildRankFromKeysSteps(keys, count) {
        if (!keys || count <= 0 || keys.length < count) return null;
        var i, q;
        // ① 归一化：min/max 两遍
        var mn = Infinity, mx = -Infinity;
        for (i = 0; i < count; i += 1) {
            var v = keys[i];
            if (!isFinite(v)) { v = 0; keys[i] = 0; }
            if (v < mn) mn = v;
            if (v > mx) mx = v;
            if ((i & (SLICE_POINTS - 1)) === (SLICE_POINTS - 1)) yield 0;
        }
        var span = mx - mn;
        var norm = (span > 1e-9) ? new Float32Array(count) : null;
        if (norm) {
            for (i = 0; i < count; i += 1) {
                norm[i] = (keys[i] - mn) / span;
                if ((i & (SLICE_POINTS - 1)) === (SLICE_POINTS - 1)) yield 0;
            }
        }
        var src = norm || keys;
        // ② 计数排序
        var counts = new Uint32Array(BUCKETS + 1);
        for (i = 0; i < count; i += 1) {
            q = (src[i] * BUCKETS) | 0;
            if (q < 0) q = 0; else if (q >= BUCKETS) q = BUCKETS - 1;
            counts[q + 1] += 1;
            if ((i & (SLICE_POINTS - 1)) === (SLICE_POINTS - 1)) yield 0;
        }
        for (q = 0; q < BUCKETS; q += 1) counts[q + 1] += counts[q];
        var cursor = new Uint32Array(BUCKETS);
        for (q = 0; q < BUCKETS; q += 1) cursor[q] = counts[q];
        var rank = new Uint32Array(count);
        for (i = 0; i < count; i += 1) {
            q = (src[i] * BUCKETS) | 0;
            if (q < 0) q = 0; else if (q >= BUCKETS) q = BUCKETS - 1;
            rank[i] = cursor[q]++;
            if ((i & (SLICE_POINTS - 1)) === (SLICE_POINTS - 1)) yield 0;
        }
        // ③ 双射校验（红线：非双射 = 永远有点不显示 ⇒ 宁可降级）
        var seen = new Uint32Array(count);
        for (i = 0; i < count; i += 1) {
            var r = rank[i];
            if (r >= count || seen[r] !== 0) return null;
            seen[r] = 1;
            if ((i & (SLICE_POINTS - 1)) === (SLICE_POINTS - 1)) yield 0;
        }
        return rank;
    }
    function buildRankFromKeys(keys, count) { return driveSync(buildRankFromKeysSteps(keys, count)); }

    // ── URL 配置 ────────────────────────────────────────────────────────────
    function q(name, dflt) {
        var m = new RegExp('[?&]' + name + '=([^&]*)').exec(location.search);
        return m ? decodeURIComponent(m[1]) : dflt;
    }

    /**
     * `?wbfxp=block=64,freq=3` ⇒ { block: 64, freq: 3 }
     *   §3.2 契约里的 ctx.params：策略的**通用数值旋钮**（桌面栈 fxStrategies 的
     *   `tile` 靠 `ctx.params.block` 取块大小，本栈自定义策略同理）。
     *   解析口径刻意「只收有限数值 + 忽略不了解析的片段」：写错一个字符 ⇒ 该键不出现，
     *   策略按缺省走，**绝不抛错**（特效层没有资格让整页渲染挂掉）。
     */
    function parseParams(s) {
        var out = {};
        if (!s) return out;
        var parts = String(s).split(',');
        for (var i = 0; i < parts.length; i += 1) {
            var kv = parts[i].split('=');
            if (kv.length !== 2) continue;
            var k = kv[0].trim();
            if (!k) continue;
            var v = Number(kv[1]);
            if (isFinite(v)) out[k] = v;
        }
        return out;
    }

    var cfg = {
        primary: q('wbfx', '') || '',
        secondary: q('wbfx2', '') || '',
        weight: Number(q('wbfxw', '0.5')),
        center: (function () {
            // ★ 空参归一：`?wbfxc=` 缺省时旧写法 split 得 [''] ⇒ [0]（truthy 假中心污染 stats.center）
            var a = (q('wbfxc', '') || '').split(',').map(Number);
            return (a.length === 3 && a.every(isFinite)) ? a : null;
        })(),
        radiusScale: Number(q('wbfxr', '1')),
        noiseFreq: Number(q('wbfxn', String(NOISE_FREQ))),
        params: parseParams(q('wbfxp', '')),
        // ★ 2026-10-05：镜头平面（屏幕系）总开关。默认**开**（shape:* 必须在屏幕系里才像图标）；
        //   `?wbfxscreen=0` ⇒ 逐字退回旧的世界 XY 口径（排障/对照 A/B 用）。
        frame: !/[?&]wbfxscreen=0\b/.test(location.search)
    };
    if (!(cfg.weight >= 0 && cfg.weight <= 1)) cfg.weight = 0.5;
    if (!(cfg.radiusScale > 0)) cfg.radiusScale = 1;
    if (!(cfg.noiseFreq > 0.5 && cfg.noiseFreq <= 200)) cfg.noiseFreq = NOISE_FREQ;

    // ── 供静态守卫/单测直接调用（不依赖浏览器运行时）──────────────────────────
    window.__wbStrategiesBuildRank = buildRankFromKeys;

    // ── 主入口：m22 的 `__wbOrderTexGen` 契约 ────────────────────────────────
    /**
     * ★★ 2026-10-05 新增：**真身 ctx 只读入口**（可测性）。
     *   为什么需要它：形状类策略现在是**屏幕系**的，判「图案与镜头对不对应」必须用
     *   **模块自己算出来的 ctx**（center/radius/frame 三者必须同源），验收脚本自己另拼一份
     *   ⇒ 那就是"第二份事实源"，测的是探针而不是产品（本项目已多次踩过）。
     *   该入口只返回引用、不做任何计算 ⇒ 无副作用、不影响生产路径。
     */
    var lastCtx = null;
    window.__wbStrategiesProbeCtx = function () { return lastCtx; };

    function* generateSteps(count) {
        if (!(count > 0)) return null;
        var names = Object.keys(registry);
        function pick(name) {
            if (!name) return null;
            var key = String(name).trim();
            if (registry[key]) return key;
            // 容错：`?wbfx=heart` → `shape:heart`
            var alt = 'shape:' + key;
            if (registry[alt]) return alt;
            console.warn(TAG + ' ⚠️ 未知策略「' + name + '」（可选：' + names.join('/') + '）⇒ 走 random');
            return null;
        }
        var pName = pick(cfg.primary);
        var sName = pick(cfg.secondary);
        // ★★ 2026-10-04 默认策略 random→block→**radial**（用户两轮裁决演进）：
        //   random=均匀散布无结构（否决）；block=栅格扫描有观赏性但**从场景一角推进，
        //   中心核心可能最后才亮**（镜头永远对着中心，用户实测后否决）；
        //   radial=**核心中心向外连续波**——与镜头注视点一致，首屏即见核心成形。
        //   面板仍可随时切 block/其它。位置取不到时 generate 自动降级 random（安全网不变）。
        // ★ 2026-11-24 默认排序仍为 depthfirst，但**不再冲当「用户选择」**写进 stats.strategy：
        //   m14 根据「是否有显式策略」决定走屏幕中心擦拭还是排序显形；
        //   默认值写成 'depthfirst' 会把中心擦拭永远旁路（实测认证会退）。
        var _explicitStrategy = !!pName;
        if (!pName) pName = sName || 'depthfirst';
        if (!sName) sName = '';

        stats.strategy = _explicitStrategy ? pName : '';
        stats.secondary = sName;
        stats.reason = '';

        var fn = registry[pName];
        var fn2 = sName ? registry[sName] : null;
        if (!fn) return null;

        var pos = acquirePositions(count);
        stats.positions = pos ? count : 0;
        stats.radius = pos ? pos.radius : 0;
        stats.inside = pos ? pos.inside : 0;
        stats.box = pos ? pos.box : null;
        stats.bbox = pos ? pos.bbox : null;
        stats.noiseFreq = cfg.noiseFreq;
        stats.params = cfg.params;   // 诊断用：让浏览器侧一眼看出 ?wbfxp= 被怎么解析了
        if (!pos) {
            // 位置拿不到 ⇒ 位置类策略一律不可用，退回不依赖位置的策略
            if (pName !== 'random' && pName !== 'sequential') {
                // ★ #50：同上，LOD 路线不经过本模块排名 ⇒ 只报一次 ⓘ，不刷 WARN（实测曾刷 114 次）
                if (isLodRoute()) {
                    if (!window.__wbStrategiesLodNoPosLogged) {
                        window.__wbStrategiesLodNoPosLogged = true;
                        console.log(TAG + ' ⓘ 「' + pName + '」在 LOD 路线不走本模块 CPU 排名（图案由 m27 位置键负责）'
                            + '，此处退回 random 不影响画面，属路线属性');
                    }
                } else {
                    console.warn(TAG + ' ⚠️ 「' + pName + '」需要逐点位置但取不到 ⇒ 退回 random');
                }
                // ★★ 2026-10-13 自愈钩子：记录原诉求。流式模型（SOG 分片渐进解码）加载早期
                //   centers 长度不足是常态 ⇒ 首次 generate 必然降级 random；看门狗修复后
                //   不再有高频重建兜底 ⇒ 若不自愈，用户看到的永远是 random（=「没有图案效果」）。
                _degrade = { key: pName, at: performance.now() };
                pName = 'random'; fn = registry.random;
            }
        } else {
            _degrade = null;   // 位置就绪且策略按原诉求生效 ⇒ 清除降级记录
        }
        // ★★ 中心解析顺序（2026-10-04 升级）：URL 显式 `?wbfxc=` > **镜头注视点**（视线×
        //    点云密度中位）> 密集盒中心。用户实测定案：山坡场景的密集盒质心与镜头注视的
        //    纪念碑广场差半个画面 ⇒ radial 波从质心扩散、广场最后亮（核心一直缺失）。
        //    注视点才是「核心」的正确语义。视线取不到（无相机）自动回落密集盒中心。
        var centerOpt = cfg.center;
        var centerIsAuto = !(centerOpt && centerOpt.length === 3 && isFinite(centerOpt[0]));
        if (centerIsAuto && pos) {
            var vc = computeViewCenter(pos, count);
            if (vc) centerOpt = vc;
        }
        stats.center = centerOpt || (pos ? pos.center : null);
        // ★★ 2026-10-05：镜头平面（屏幕系）。**总是在能取到相机时算**（即便用户显式给了
        //   `?wbfxc=` 中心）—— shape:* 的基准面与中心是两件事。取不到 ⇒ null（策略回退世界 XY）。
        var frameOpt = pos ? computeViewFrame(pos, stats.center) : null;
        stats.frame = !!frameOpt;
        stats.frameDist = frameOpt ? +frameOpt.dist.toFixed(3) : 0;
        stats.frameErr = lastFrameErr || '';
        var keys = new Float32Array(count);
        var ctx = makeCtx(pos, {
            count: count, center: centerOpt, radiusScale: cfg.radiusScale,
            noiseFreq: cfg.noiseFreq, params: cfg.params, frame: frameOpt
        });
        lastCtx = ctx;   // ★ 可测性：验收脚本用**真身 ctx** 跑真身策略函数（见 __wbStrategiesProbeCtx）
        var i;
        try {
            for (i = 0; i < count; i += 1) {
                keys[i] = fn(i, ctx);
                if ((i & (SLICE_POINTS - 1)) === (SLICE_POINTS - 1)) yield 0;
            }
            if (fn2) {
                for (i = 0; i < count; i += 1) {
                    var k2 = fn2(i, ctx);
                    if (!isFinite(k2)) k2 = 0;
                    keys[i] = keys[i] * (1 - cfg.weight) + k2 * cfg.weight;
                    if ((i & (SLICE_POINTS - 1)) === (SLICE_POINTS - 1)) yield 0;
                }
            }
        } catch (e) {
            console.warn(TAG + ' ⚠️ 策略「' + pName + '」抛错：' + (e && e.message) + ' ⇒ 降级 random');
            keys = null;
            pName = 'random';
        }
        var rank = keys ? yield* buildRankFromKeysSteps(keys, count) : null;
        if (!rank) {
            stats.reason = 'rank-not-bijective';
            console.warn(TAG + ' ⛔ 策略「' + pName + '」产出的置换非双射（红线）⇒ 降级 m22 随机置换');
            return null;
        }
        stats.strategy = _explicitStrategy ? pName : '';   // 默认排序不冒充用户选择（m14 据此选擦拭/排序显形）
        console.log(TAG + ' ✅ 策略「' + pName + (sName ? ' + ' + sName + '（w=' + cfg.weight + '）' : '') +
            '」已生效 count=' + count +
            (pos ? ' 密集盒内=' + pos.inside + '/' + count + ' 盒半径=' + stats.radius.toFixed(3) : ' 位置不可用') +
            '（终态仍为全量，置换已过双射校验）');
        return rank;
    }

    function generate(count) { return driveSync(generateSteps(count)); }

    /** ★ 单例注册：m22 每次都调 `__wbOrderTexGen(count)`，不能让策略被跑了第二次 */
    window.__wbOrderTexGen = function (count) {
        if (generate.__ran) return generate.__last || null;
        generate.__ran = true;
        generate.__last = generate(count);
        return generate.__last;
    };
    /**
     * ★★ 2026-11-21 异步版（大模型冷启动专用）：同一 generateSteps，分片让出主线程。
     *   契约与同步版完全一致：Promise<Uint32Array|null>，rank[splatId] = 显形序。
     *   ★ 单例语义共享 generate.__ran：异步跑过之后，同步调用直接拿结果（反之亦然），
     *     避免同一策略被跑第二次（7M 点一次 4s+）。
     */
    window.__wbOrderTexGenAsync = function (count, yieldFn) {
        if (generate.__ran) return Promise.resolve(generate.__last || null);
        generate.__ran = true;
        var y = (typeof yieldFn === 'function') ? yieldFn : function () {
            return new Promise(function (res) { setTimeout(res, 0); });
        };
        var g = generateSteps(count);
        return driveAsync(g, y).then(function (rank) {
            generate.__last = rank;
            return rank;
        }, function (e) {
            generate.__ran = false;
            console.warn(TAG + ' ⚠️ 异步序生成失败（下次重试）: ' + (e && e.message));
            return null;
        });
    };

    // ── 运行时切换（2026-10-02 新增，供引擎页特效面板用）───────────────────
    //   背景：`cfg` 是**模块加载时**从 URL 解析并冻结的，`__wbOrderTexGen` 又是单例
    //   ⇒ 不加这个 API，UI 切策略就**不可能**在运行中生效（改 URL 参数要重载页面）。
    //   ★ 关键点：切策略必须**清掉单例标记**，否则 m22 拿到的还是上一次的 rank；
    //     也必须**清掉位置缓存**？—— 不需要：positions/center/radius 与策略无关，
    //     缓存它们正是这个模块的性能设计（3 趟 n log n 只付一次）。
    //   ★ 必须重跑双射校验：任何新策略产出的 rank 都要过 `buildRankFromKeys` 的
    //     构造性互异 + O(n) 校验，不合格 ⇒ 返回 null 让 m22 保持旧纹理（**不**降级随机，
    //     否则「切了个非法策略」会静默变成随机，观感上像"特效坏了"）。
    window.__wbStrategiesSetStrategy = function (name, opts) {
        opts = opts || {};
        var key = String(name || '').trim();
        // 容错：`heart` → `shape:heart`（与 generate 的 pick 同规则）
        if (key && !registry[key] && registry['shape:' + key]) key = 'shape:' + key;
        if (!key || !registry[key]) {
            return { ok: false, reason: 'unknown-strategy', available: Object.keys(registry) };
        }
        cfg.primary = key;
        if (typeof opts.secondary === 'string') cfg.secondary = opts.secondary;
        if (typeof opts.weight === 'number' && opts.weight >= 0 && opts.weight <= 1) cfg.weight = opts.weight;
        if (opts.params && typeof opts.params === 'object') {
            var np = {};
            for (var kk in opts.params) {
                if (Object.prototype.hasOwnProperty.call(opts.params, kk) && isFinite(opts.params[kk])) {
                    np[kk] = Number(opts.params[kk]);
                }
            }
            cfg.params = np;
        }
        if (typeof opts.noiseFreq === 'number' && opts.noiseFreq > 0.5 && opts.noiseFreq <= 200) {
            cfg.noiseFreq = opts.noiseFreq;
        }
        // ★ 清单例 ⇒ 下次 m22 调 __wbOrderTexGen 会重跑 generate
        generate.__ran = false;
        generate.__last = null;
        stats.strategy = cfg.primary;
        stats.secondary = cfg.secondary || '';
        stats.params = cfg.params;
        stats.noiseFreq = cfg.noiseFreq;
        stats.reason = '';
        return {
            ok: true, strategy: cfg.primary, secondary: cfg.secondary || '',
            params: cfg.params, noiseFreq: cfg.noiseFreq,
            /** 附上已注册的策略名，供 UI 渲染图标网格（零中文 ⇒ 面板只显示英文名） */
            available: Object.keys(registry),
        };
    };
    // ── 2026-11-25 社区常用补位：Morton(Z-order) / 屏幕幕帘 ───────────────
    /** 3D 位交错（10 bits/轴 ⇒ 30-bit Morton 码）。点云/高斯流社区最常用的空间连贯序。 */
    function spread3(n) {
        n = (n | (n << 16)) & 0x030000FF;
        n = (n | (n << 8)) & 0x0300F00F;
        n = (n | (n << 4)) & 0x030C30C3;
        n = (n | (n << 2)) & 0x09249249;
        return n >>> 0;
    }
    registerStrategy('morton', function (i, ctx) {
        var p = ctx.positions, bb = ctx.bbox;
        if (!p || !bb || !bb.min || !bb.max) return hash01(i, 0x9e3779b9);
        var sx = bb.max[0] - bb.min[0], sy = bb.max[1] - bb.min[1], sz = bb.max[2] - bb.min[2];
        if (!(sx > 0) || !(sy > 0) || !(sz > 0)) return hash01(i, 0x9e3779b9);
        var qx = Math.min(1023, Math.max(0, Math.floor((p[3 * i] - bb.min[0]) / sx * 1024)));
        var qy = Math.min(1023, Math.max(0, Math.floor((p[3 * i + 1] - bb.min[1]) / sy * 1024)));
        var qz = Math.min(1023, Math.max(0, Math.floor((p[3 * i + 2] - bb.min[2]) / sz * 1024)));
        var code = (spread3(qx) | (spread3(qy) << 1) | (spread3(qz) << 2)) >>> 0;
        return code / 1073741824 + hash01(i, 0x27d4eb2f) / 1073741824;   // 格内柔化
    });
    /** curtain：屏幕系单轴幕帘（左→右 / 上→下），像拉开幕布一样整幅显形 */
    registerStrategy('curtain', function (i, ctx) {
        var p = ctx.positions;
        if (!p) return hash01(i, 0x51ed270b);
        var pr = ctx.params || {};
        var down = pnum(pr, 'cd', 0, 0, 1) >= 0.5;
        var u = 0.5;
        var fr = ctx.frame;
        if (fr && fr.right && fr.up && fr.center && ctx.radius > 0) {
            var dx = p[3 * i] - fr.center[0], dy = p[3 * i + 1] - fr.center[1], dz = p[3 * i + 2] - fr.center[2];
            var ax = down ? fr.up : fr.right;
            u = 0.5 + 0.5 * ((dx * ax[0] + dy * ax[1] + dz * ax[2]) / ctx.radius);
        } else if (ctx.bbox && ctx.bbox.min && ctx.bbox.max) {
            var kk = down ? 1 : 0, lo = ctx.bbox.min[kk], sp = ctx.bbox.max[kk] - lo;
            u = sp > 0 ? (p[3 * i + kk] - lo) / sp : 0.5;
        } else return hash01(i, 0x51ed270b);
        if (!(u >= 0)) u = 0; else if (u > 1) u = 1;
        return u + hash01(i, 0x51ed270b) * 1e-6;
    });

    /** 只读列举（UI 初始化用，不改任何状态） */
    window.__wbStrategiesList = function () { return Object.keys(registry); };

    stats.installed = true;
    console.log(TAG + ' ✅ 策略表就绪：' + Object.keys(registry).join(' / ') +
        '（?wbfx=<策略> 切换；默认不指定 ⇒ m22 用自带随机置换）');
})();
