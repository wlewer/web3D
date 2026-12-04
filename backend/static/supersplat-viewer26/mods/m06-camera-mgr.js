/* ===== M06 相机管理与镜头捕获 =====
 * 物理拆分模块 (M06)
 * 原始范围: index.js 第 84481~84960 行  (源: index - 副本.js)
 * 加载方式: 经典 <script> 顺序加载，与相邻模块共享全局作用域
 * 改动约定: 可直接编辑本文件；自研改动标 ★ 并同步 CUSTOM_PATCHES.md
 */
class CameraManager {
    update;
    // Re-seed the active controller from the current camera pose and
    // cancel any in-progress transition lerp. Use after externally
    // mutating `camera` and/or `state.cameraMode` to make the change
    // visible instantly.
    snap;
    // holds the camera state
    camera = new Camera();
    constructor(global, bbox, collision = null) {
        const { events, settings, state } = global;
        // ★ 2026-11-05（#97）：walk 入口不能只看"场景够不够大"，还要看**碰撞体自己能不能走**。
        //   父页在 collision.walk_ok===false 时传 nowalk=1（实测刘祠：碰撞 1.7m 净空可站面积仅 ~1m²、
        //   机位在模型外侧 1.3m ⇒ 进 walk 必被重定位 14~43m）。没有该参数时行为不变。
        const walkAllowed = isWalkAllowed(bbox, collision) && !(global.config && global.config.nowalk);
        window.__wbWalkAllowed = walkAllowed;
        if (walkAllowed === false && collision && global.config && global.config.nowalk) {
            console.log('[engine] 🚫 walk 已按父页声明关闭（collision.walk_ok=false）→ 默认 fly');
        }
        const camera0 = settings.cameras[0]?.initial;
        const defaultFov = camera0?.fov ?? 75;
        const frameCamera = createFrameCamera(bbox, defaultFov);
        const resetCamera = camera0 ?
            createCamera(new Vec3(camera0.position), new Vec3(camera0.target), camera0.fov) :
            frameCamera;
        const getAnimTrack = (initial, isObjectExperience) => {
            const { animTracks } = settings;
            // ★ noanim=1（标注编辑器等嵌入场景）：禁用相机动画，直接进入手动 orbit/fly，
            //   否则 cameraMode 默认 'anim'，相机被动画持续接管，用户拖拽旋转完全无效。
            if (global.config && global.config.noanim) {
                return null;
            }
            // extract the camera animation track from settings
            if (animTracks?.length > 0 && settings.startMode === 'animTrack') {
                // use the first animTrack
                return animTracks[0];
            }
            else if (isObjectExperience) {
                // create basic rotation animation if no anim track is specified
                initial.calcFocusPoint(tmpv);
                return createRotateTrack(initial.position, tmpv, initial.fov);
            }
            // non-object experience: gentle figure-8 motion from inside the scene
            initial.calcFocusPoint(tmpv);
            return createFigure8Track(initial.position, tmpv, initial.fov);
        };
        // object experience starts outside the bounding box
        const isObjectExperience = !bbox.containsPoint(resetCamera.position);
        const animTrack = getAnimTrack(resetCamera, isObjectExperience);
        const controllers = {
            orbit: new OrbitController(),
            fly: new FlyController(),
            walk: new WalkController(),
            anim: animTrack ? new AnimController(animTrack) : null
        };
        controllers.orbit.fov = resetCamera.fov;
        controllers.fly.fov = resetCamera.fov;
        controllers.fly.collision = collision;
        controllers.walk.collision = collision;
        // ★ 第 22 轮：从 sseConfig（URL query）应用后台引擎属性页签配置的相机参数
        const _cfg = global.config;
        if (_cfg) {
            // FOV 覆盖（默认来自 settings.cameras[0].fov 或 bbox 自动计算）
            if (_cfg.fov != null && _cfg.fov > 0) {
                const _fov = Math.max(10, Math.min(120, _cfg.fov));
                controllers.orbit.fov = _fov;
                controllers.fly.fov = _fov;
                resetCamera.fov = _fov;
                console.log('[CameraMgr] ✅ FOV 已设为', _fov);
            }
            // 轨道阻尼系数（默认 DEFAULT_CONTROLLER_DAMPING ≈ 0.98 对应 dampingFactor=0.05）
            //   viewer26 内部 damp(damping, dt) = 1 - pow(damping, dt*1000)
            //   映射关系：dampingFactor 0→damping≈0.98, 0.3→damping≈0.70
            if (_cfg.dampingFactor != null) {
                const _df = Math.max(0, Math.min(0.3, _cfg.dampingFactor));
                const _damp = 1 - _df; // 线性近似：dampingFactor 0.05 → damping 0.95
                controllers.orbit.controller.rotateDamping = _damp;
                controllers.orbit.controller.moveDamping = _damp;
                controllers.orbit.controller.zoomDamping = _damp;
                console.log('[CameraMgr] ✅ 阻尼系数已设为', _df, '(内部 damping=', _damp.toFixed(3), ')');
            }
            // 自动旋转速度（注：viewer26 AnimController 不消费此参数，仅 Spark/Base3DViewer 生效；此处仅记录）
            if (_cfg.autoRotateSpeed != null) {
                console.log('[CameraMgr] ℹ️ autoRotateSpeed=', _cfg.autoRotateSpeed, '(viewer26 未实现，仅 Spark 引擎生效)');
            }
        }
        const walkSource = new WalkSource();
        const flySource = new FlySource();
        // ★ 2026-10-31 预判避障：walkSource 也要能查碰撞体（原先只有控制器有），
        //   否则只能"撞上了才知道被挡"，做不到提前偏开。
        walkSource.collision = collision;
        const sourcesByMode = {
            walk: walkSource,
            fly: flySource
        };
        walkSource.onComplete = flySource.onComplete = () => {
            events.fire('navigateComplete');
        };
        // ★ 只读暴露：探针/调试需要观察路点推进（不参与运行逻辑）
        this.walkSource = walkSource;
        const getController = (cameraMode) => {
            return controllers[cameraMode];
        };
        // set the global animation flag
        state.hasAnimation = !!controllers.anim;
        state.animationDuration = controllers.anim ? controllers.anim.animState.cursor.duration : 0;
        // initialize camera mode and initial camera position
        state.cameraMode = state.hasAnimation ? 'anim' : (isObjectExperience ? 'orbit' : (walkAllowed ? 'walk' : 'fly'));
        this.camera.copy(resetCamera);
        const target = new Camera(this.camera); // the active controller updates this
        const from = new Camera(this.camera); // stores the previous camera state during transition
        const defaultMode = isObjectExperience ? 'orbit' : (walkAllowed ? 'walk' : 'fly');
        let fromMode = defaultMode;
        // tracks the mode to restore when exiting walk
        let preWalkMode = isObjectExperience ? 'orbit' : 'fly';
        // enter the initial controller
        getController(state.cameraMode).onEnter(this.camera);
        // transition state
        let transitionSpeed = 1.0;
        let transitionTimer = 1;
        let clearOrbitTargetOnTransitionEnd = false;
        // start a new camera transition from the current pose
        // ★ 2026-11-06：就绪后引擎是"按需渲染"（m10 里 app.autoRender=false），
        //   而过渡（startTransition）只在 update() 里推进 —— 没有帧就没有 update
        //   ⇒ 官方那种"平滑对准/平滑切换"在我们这儿一帧都不动（实测：pick 后相机纹丝不动）。
        //   这里在过渡期间用 rAF 持续请求渲染帧（最多 2s 兜底），过渡结束自动停。
        let _trRaf = 0;
        const startTransition = () => {
            from.copy(this.camera);
            transitionTimer = 0;
            if (_trRaf) return;
            const t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
            const tick = () => {
                try { global.app.renderNextFrame = true; } catch (_e) { /* app 未就绪 */ }
                const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
                if (transitionTimer < 1 && now - t0 < 2000) {
                    _trRaf = requestAnimationFrame(tick);
                }
                else {
                    _trRaf = 0;
                }
            };
            _trRaf = requestAnimationFrame(tick);
        };
        this.snap = () => {
            getController(state.cameraMode).onEnter(this.camera);
            target.copy(this.camera);
            transitionTimer = 1;
            global.app.renderNextFrame = true;
        };
        // ★ 2026-10-31 速度控制（父页滑块，三种模式共用）：
        //   walk/fly 是官方自带的 m/s 字段（walk-source.ts walkSpeed=4 / fly-source.ts flySpeed=4）；
        //   orbit 没有速度字段（旋转/缩放由输入增量驱动）⇒ 在 m05 OrbitController 里缩放增量。
        //   返回值是钳制后的倍率，父页据此回显。
        this.setSpeed = (k) => {
            const v = Math.max(0.25, Math.min(4, Number(k) || 1));
            walkSource.walkSpeed = 4 * v;
            flySource.flySpeed = 4 * v;
            flySource.moveAcceleration = 6 * Math.min(v, 2);
            controllers.orbit.speed = v;
            return v;
        };
        // ★ 2026-10-06 flyTo：程序化「飞向指定机位」，走引擎原生 transition 缓动。
        //   【为什么不用父页 tween+restore-camera 推帧】超大流式场景渲染帧率可能 <3fps，
        //   父页 rAF tween 会饿死（推 27 帧只发出 1~2 帧），且落位兜底也被 rAF 队列吞掉
        //   （实测双击飞行只推进 22% 后被回弹）。引擎 transition 由渲染循环驱动，
        //   不受父页帧率影响、无消息竞态、缓动曲线原生顺滑。
        //   @param durSec 缓动时长（秒），0 = 瞬移（等价 snap）。
        this.flyTo = (pos, tgt, durSec = 0.32) => {
            this.camera.look(pos, tgt);
            if (state.cameraMode !== 'orbit') {
                state.cameraMode = 'orbit';
                controllers.orbit.onEnter(this.camera);
            }
            controllers.orbit.goto(this.camera);
            if (durSec > 0) {
                transitionSpeed = 1 / durSec;   // 一次性速率，本次 transition 完成后自动恢复 1.0（见 update）
                startTransition();
            }
            else {
                this.snap();
            }
            global.app.renderNextFrame = true;
        };
        // application update
        this.update = (deltaTime, frame) => {
            // use dt of 0 if animation is paused
            const dt = state.cameraMode === 'anim' && state.animationPaused ? 0 : deltaTime;
            // update transition timer
            const prevTransitionTimer = transitionTimer;
            transitionTimer = Math.min(1, transitionTimer + deltaTime * transitionSpeed);
            if (transitionTimer >= 1 && transitionSpeed !== 1.0) {
                transitionSpeed = 1.0;   // ★ flyTo 的一次性速率在 transition 结束后恢复默认
            }
            const controller = getController(state.cameraMode);
            sourcesByMode[state.cameraMode]?.update(dt, this.camera, frame);
            controller.update(dt, frame, target);
            if (transitionTimer < 1) {
                // lerp away from previous camera during transition
                this.camera.lerp(from, target, easeOut(transitionTimer));
            }
            else {
                this.camera.copy(target);
            }
            // update animation timeline
            if (state.cameraMode === 'anim') {
                state.animationTime = controllers.anim.animState.cursor.value;
            }
            if (clearOrbitTargetOnTransitionEnd && prevTransitionTimer < 1 && transitionTimer === 1) {
                clearOrbitTargetOnTransitionEnd = false;
                events.fire('orbitTarget:clear');
            }
        };
        // handle input events
        events.on('inputEvent', (eventName) => {
            switch (eventName) {
                case 'frame':
                    events.fire('orbitTarget:clear');
                    state.cameraMode = 'orbit';
                    controllers.orbit.goto(frameCamera);
                    startTransition();
                    break;
                case 'reset':
                    if (state.cameraMode === 'walk') {
                        walkSource.cancel();
                        events.fire('navTarget:clear');
                        startTransition();
                        controllers.walk.resetToSpawn(target);
                    }
                    else if (state.cameraMode === 'fly') {
                        flySource.cancel();
                        startTransition();
                        controllers.fly.resetToSpawn(target);
                    }
                    else {
                        events.fire('orbitTarget:clear');
                        state.cameraMode = 'orbit';
                        controllers.orbit.goto(resetCamera);
                        startTransition();
                    }
                    break;
                case 'playPause':
                    if (state.hasAnimation) {
                        if (state.cameraMode === 'anim') {
                            state.animationPaused = !state.animationPaused;
                        }
                        else {
                            state.cameraMode = 'anim';
                            state.animationPaused = false;
                        }
                    }
                    break;
                case 'requestFirstPerson':
                    // ★ 2026-10-29 对齐官方：碰撞可用且场景够大时优先 walk，否则 fly
                    //   （原先写死 'fly'，与官方 camera-manager 的 walkAllowed ? 'walk' : 'fly' 不一致）
                    state.cameraMode = walkAllowed ? 'walk' : 'fly';
                    break;
                case 'toggleWalk':
                    if (walkAllowed) {
                        if (state.cameraMode === 'walk') {
                            state.cameraMode = preWalkMode;
                        }
                        else {
                            preWalkMode = state.cameraMode;
                            state.cameraMode = 'walk';
                        }
                    }
                    break;
                case 'exitWalk':
                    if (state.cameraMode === 'walk') {
                        state.cameraMode = preWalkMode;
                    }
                    break;
                case 'cancel':
                    if (state.cameraMode === 'anim') {
                        state.cameraMode = fromMode;
                    }
                    break;
                case 'interrupt':
                    if (state.cameraMode === 'anim') {
                        state.cameraMode = fromMode;
                    }
                    break;
            }
        });
        // handle camera mode switching
        events.on('cameraMode:changed', (value, prev) => {
            // ★ 2026-10-29 对齐官方：任何来源进入 walk（键盘 3 / 父页按钮 / 自动）都要记住
            //   回退模式，原先只有 toggleWalk 分支记录 ⇒ 外部切 walk 后 exitWalk 回不到原模式
            if (value === 'walk') {
                preWalkMode = prev;
            }
            sourcesByMode[prev]?.cancel();
            // snapshot the current pose before any controller mutation
            startTransition();
            target.copy(this.camera);
            fromMode = prev;
            // exit the old controller
            const prevController = getController(prev);
            prevController.onExit(this.camera);
            // enter new controller
            const newController = getController(value);
            newController.onEnter(this.camera);
            // ★ 2026-11-06（用户反馈「环绕按钮操控跟飞行一样」的主因）：
            //   切换只做 onEnter，而 orbit 的枢纽 = 相机位置 + 视线 × camera.distance。
            //   fly 期间 distance 从不更新（一直是上一段轨道/载入时的残留值），
            //   从 fly 切回 orbit 时枢纽就落在"旧半径"上（可能贴脸、也可能飞出场景）
            //   ⇒ 一拖就整屏横扫，观感与飞行一模一样。
            //   载入时已有 alignOrbitPivotToScene 对齐，但**切换这一刻没有**——
            //   这里补上，和载入走同一把尺子（枢纽对齐模型中心）。
            // ★★ 2026-11-04 收窄（审查修复）：上面这条只该治**病态**，不能每次都重算。
            //   实测反例（质量回归套件）：飞行拖 6.6° 后切环绕，投影 t 从 209.92 变 188.11
            //   （比值 1.12），旧行为会把 distance 改成 188.11 ⇒ 违反「切模式零跳变」，
            //   且每次飞转都会再偏一点（5 次往返 209.92→310.63）。
            //   故引入 needsOrbitPivotAlign 闸门：只有「视轴严重偏离中心」或「半径与投影
            //   严重不符」这两类退化才对齐；正常构图/正常半径一律不碰。
            // ★★ 2026-11-28（用户实锤：飞行切环绕镜头自动变动）：
            //   这里只允许改「环绕枢轴的深度 distance」，绝不改 position / angles。
            //   旧实现走 alignOrbitPivotToScene：视轴偏离时会 cam.look(中心) + snap，
            //   画面直接换朝向 ⇒ 用户看到“只是切模式，镜头却动了”。
            //   新做法保持当前机位与朝向，沿当前视线把枢轴放到模型中心投影 t 处；
            //   相机位置 = 枢轴 + 视线 × distance，仍等价于原机位。t 不合法就不动。
            if (value === 'orbit' && prev !== 'orbit' && window.__wbSceneBound) {
                try {
                    const ctr = window.__wbSceneBound.center;
                    const cam = this.camera;
                    if (ctr && cam) {
                        const fwd = new Vec3();
                        cam.calcFocusPoint(fwd);
                        fwd.sub(cam.position);
                        if (fwd.lengthSq() > 1e-12) {
                            fwd.normalize();
                            const t = (ctr.x - cam.position.x) * fwd.x
                                + (ctr.y - cam.position.y) * fwd.y
                                + (ctr.z - cam.position.z) * fwd.z;
                            if (Number.isFinite(t) && t > 0.05) {
                                cam.distance = t;
                                controllers.orbit.goto(cam);
                                this.snap();
                                console.log('[engine] 切环绕：仅对齐枢轴深度 distance=', t.toFixed(3),
                                    '；机位/朝向保持不变');
                            }
                        }
                    }
                }
                catch (_e) { /* 对齐失败不影响模式切换本身 */ }
            }
        });
        // handle user scrubbing the animation timeline
        events.on('scrubAnim', (time) => {
            // switch to animation camera if we're not already there
            state.cameraMode = 'anim';
            // set time
            controllers.anim.animState.cursor.value = time;
        });
        // handle user picking in the scene
        events.on('pick', (position) => {
            // ★★ 2026-11-20（用户实锤：进步行后点地面被弹回环绕，走不动 / 光圈乱跑）：
            //   walk 模式下 pick 不得改模式。官方语义：walk 单击 = 走过去（m08 fire navigateTo，
            //   不 fire pick）；只有 fly 双击才需要 pick 把它切回 orbit。
            //   若调用方确实想从 walk 切 orbit，应先显式改 state.cameraMode。
            if (state.cameraMode === 'walk') return;
            // ★ 2026-11-06 自驱动缓动（官方语义：点击⇒把环绕中心平滑落到该点）。
            //   为什么不复用引擎的 startTransition：它就绪后是"按需渲染"（app.autoRender=false），
            //   过渡只在 update() 里推进，而 update 只在出帧时跑 ⇒ 实测 pick 后相机一帧都不动
            //   （日志已证 pick 处理器确实执行、tmpCamera.distance=40.70，但画面/相机不变）。
            //   这里自己用 rAF 逐帧写 angles/distance 并重挂轨道，视觉效果=官方那种平滑对准；
            //   相机**位置不动**，只改朝向与半径，所以枢轴最后正好落在点击点。
            if (!position) return;
            state.cameraMode = 'orbit';
            const cam = this.camera;
            if (!cam || typeof position.x !== 'number') return;
            const dist = cam.position.distance(position);
            if (!Number.isFinite(dist) || dist < 0.05) return;
            const dir = new Vec3().sub2(position, cam.position).normalize();
            const elev = Math.asin(Math.max(-1, Math.min(1, dir.y))) * 180 / Math.PI;
            const azim = Math.atan2(-dir.x, -dir.z) * 180 / Math.PI;
            const a0x = cam.angles.x, a0y = cam.angles.y, d0 = cam.distance;
            // ★★ 2026-11-19 回滚"单击自动推进"（用户实测：点几下载体会被"击穿"，镜头穿到模型外面）：
            //   官方单击语义就是**只对准**——相机位置不动，只把朝向/半径转到点击点。
            //   深入场景请用：滚轮前进（朝枢轴 dolly）、或双击（官方 orbit/walk → 切 fly 飞近，
            //   步行模式自带碰撞与停距，不会穿墙）。自动推进没有碰撞信息，必然存在穿模。
            let dy = azim - a0y;
            while (dy > 180) dy -= 360;
            while (dy < -180) dy += 360;
            const t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
            const DUR = 280;
            const gen = (this._focusGen || 0) + 1;   // ★ 连点/双击：让旧缓动自己退出，避免两段插值打架
            this._focusGen = gen;
            let done = false;
            // ★ 2026-11-19：暴露"对焦动画中"标志——截图（海报+camera_params）必须等它落定，
            //   否则快照与真正渲染的那一帧来自不同姿态（用户实锤"海报好好的、进来却糊成一团"）。
            try { window.__wbFocusAnimating = true; } catch (_e) { /* ignore */ }
            const finish = () => {
                if (done || this._focusGen !== gen) { try { window.__wbFocusAnimating = false; } catch (_e) { } return; }
                done = true;
                try { window.__wbFocusAnimating = false; } catch (_e) { /* ignore */ }
                cam.angles.x = elev;
                cam.angles.y = azim;
                cam.distance = dist;
                controllers.orbit.goto(cam);
                try { global.app.renderNextFrame = true; } catch (_e) { /* app 未就绪 */ }
                clearOrbitTargetOnTransitionEnd = true;
            };
            const step = () => {
                if (done || this._focusGen !== gen) return;
                const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
                const k = Math.min(1, (now - t0) / DUR);
                const e = k < 1 ? 1 - Math.pow(2, -10 * k) : 1;
                cam.angles.x = a0x + (elev - a0x) * e;
                cam.angles.y = a0y + dy * e;
                cam.distance = d0 + (dist - d0) * e;
                controllers.orbit.goto(cam);      // 每帧重挂 ⇒ 枢轴跟随收敛到点击点
                try { global.app.renderNextFrame = true; } catch (_e) { /* app 未就绪 */ }
                if (k < 1) requestAnimationFrame(step);
                else finish();
            };
            requestAnimationFrame(step);
            // ★ 兜底（"点了没反应"防线）：rAF 在隐藏标签/无合成器环境会被节流甚至暂停，
            //   那时缓动一帧都不跑 ⇒ 用户会以为点击无效。到点强制落到终态（幂等，done 去重）。
            setTimeout(finish, DUR + 250);
        });
        events.on('annotation.activate', (annotation) => {
            events.fire('orbitTarget:clear');
            // switch to orbit camera on pick
            state.cameraMode = 'orbit';
            const { initial } = annotation.camera;
            // construct camera
            tmpCamera.fov = initial.fov;
            tmpCamera.look(new Vec3(initial.position), new Vec3(initial.target));
            controllers.orbit.goto(tmpCamera);
            startTransition();
        });
        // tap-to-navigate: start auto-driving the active mode toward a picked position
        events.on('navigateTo', (position, normal, speedMul = 1) => {
            const source = sourcesByMode[state.cameraMode];
            if (source) {
                // ★ 把点选法线一并交给目标源：walk 源据此判墙面并按 0.3m 停距到达
                //   （此前 normal 只用于 navTarget:set 画光标，walk 停距无从判断）。
                source.navigateTo(position, speedMul, normal);
                // ★★ 2026-10-31 路径规划（m28-walk-nav）：直线被挡时，用碰撞体素做 A* 绕行。
                //   规划失败（无路/太远/未加载）就保持直线——局部预判避障仍然生效。
                if (state.cameraMode === 'walk' && typeof window.__wbPlanWalkPath === 'function') {
                    try {
                        const path = window.__wbPlanWalkPath(position);
                        if (path && path.length > 1) {
                            source.setPath(path);
                            events.fire('navPath:set', path);
                        }
                    } catch (e) {
                        console.warn('[nav] 路径规划失败，按直线走', e);
                    }
                }
                events.fire('navTarget:set', position, normal);
            }
        });
        // cancel any active auto-navigation in the current mode
        events.on('navigateCancel', () => {
            sourcesByMode[state.cameraMode]?.cancel();
            events.fire('navTarget:clear');
        });
        events.on('navigateComplete', () => {
            events.fire('navTarget:clear');
        });
    }
}

// Box-average downsample of a supersampled render. Each output texel averages the
// `uRatio` x `uRatio` block of source texels it covers — true NxN supersampling, which
// keeps thin high-frequency features (splat strings, edges) smooth, unlike a
// bilinear/compositor downscale which aliases them. `uFlipY` flips vertically because
// render targets and readback disagree on row order.
const boxDownsampleGLSL = /* glsl */ `
varying vec2 vUv0;

uniform sampler2D source;
uniform vec2 uSrcSize;
uniform float uRatio;
uniform float uFlipY;

void main(void) {
    int r = int(uRatio);
    vec2 outSize = uSrcSize / uRatio;
    vec2 uv = vUv0;
    if (uFlipY > 0.5) {
        uv.y = 1.0 - uv.y;
    }
    vec2 base = floor(uv * outSize) * uRatio;
    vec4 sum = vec4(0.0);
    for (int y = 0; y < 8; y++) {
        if (y >= r) break;
        for (int x = 0; x < 8; x++) {
            if (x >= r) break;
            vec2 texel = base + vec2(float(x) + 0.5, float(y) + 0.5);
            sum += texture2D(source, texel / uSrcSize);
        }
    }
    gl_FragColor = sum / (uRatio * uRatio);
}
`;
// WGSL twin of the box downsample (WebGPU can't compile GLSL, so a custom fullscreen
// shader must supply WGSL too — the built-in fullscreenQuadVS chunk covers the vertex).
const boxDownsampleWGSL = /* wgsl */ `
varying vUv0: vec2f;
var source: texture_2d<f32>;
var sourceSampler: sampler;
uniform uSrcSize: vec2f;
uniform uRatio: f32;
uniform uFlipY: f32;

@fragment
fn fragmentMain(input: FragmentInput) -> FragmentOutput {
    var output: FragmentOutput;
    let r: i32 = i32(uniform.uRatio);
    let outSize: vec2f = uniform.uSrcSize / uniform.uRatio;
    var uv: vec2f = input.vUv0;
    if (uniform.uFlipY > 0.5) {
        uv.y = 1.0 - uv.y;
    }
    let base: vec2f = floor(uv * outSize) * uniform.uRatio;
    var sum: vec4f = vec4f(0.0);
    for (var y: i32 = 0; y < 8; y = y + 1) {
        if (y >= r) { break; }
        for (var x: i32 = 0; x < 8; x = x + 1) {
            if (x >= r) { break; }
            let texel: vec2f = base + vec2f(f32(x) + 0.5, f32(y) + 0.5);
            sum = sum + textureSample(source, sourceSampler, texel / uniform.uSrcSize);
        }
    }
    output.color = sum / (uniform.uRatio * uniform.uRatio);
    return output;
}
`;
// Grabs downsampled snapshots of the viewer entirely on the GPU. The scene is rendered
// (with post effects) into an app-owned render target at `supersample` x the requested
// output size, box-downsampled to the output size, and only that small buffer is read
// back. Rendering into our own target (rather than the backbuffer) means no
// preserveDrawingBuffer, and it works on both WebGL and WebGPU.
class Capture {
    app;
    device;
    camera;
    getCameraFrame;
    shader;
    srcRT = null;
    dstRT = null;
    constructor(app, camera, getCameraFrame) {
        this.app = app;
        this.device = app.graphicsDevice;
        this.camera = camera;
        this.getCameraFrame = getCameraFrame;
        this.shader = ShaderUtils.createShader(this.device, {
            uniqueName: 'captureBoxDownsample',
            attributes: { vertex_position: SEMANTIC_POSITION },
            vertexChunk: 'fullscreenQuadVS',
            fragmentGLSL: boxDownsampleGLSL,
            fragmentWGSL: boxDownsampleWGSL
        });
    }
    makeRT(name, width, height, depth) {
        // Plain RGBA8 (RGBA channel order, non-sRGB) so the box shader samples raw bytes
        // and the readback returns raw RGBA — no channel swap (WebGPU backbuffers are
        // often BGRA) and no sRGB decode/encode surprises; we average in the same gamma
        // space sharp did. We only mirror the backbuffer's sRGB *flag* (which the viewer
        // sets true only when post effects are active) — that drives the gamma the render
        // pipeline writes with, so our target receives identical bytes to the screen.
        const dev = this.device;
        const srgb = dev.backBuffer?.isColorBufferSrgb?.(0) ?? false;
        const colorBuffer = new Texture(this.device, {
            name,
            width,
            height,
            format: PIXELFORMAT_RGBA8,
            mipmaps: false,
            minFilter: FILTER_LINEAR,
            magFilter: FILTER_LINEAR,
            addressU: ADDRESS_CLAMP_TO_EDGE,
            addressV: ADDRESS_CLAMP_TO_EDGE
        });
        const rt = new RenderTarget({ name, colorBuffer, depth });
        rt.isColorBufferSrgb = () => srgb;
        return rt;
    }
    ensure(target, width, height, depth) {
        const existing = this[target];
        if (existing && existing.width === width && existing.height === height) {
            return existing;
        }
        existing?.colorBuffer.destroy();
        existing?.destroy();
        const rt = this.makeRT(target, width, height, depth);
        this[target] = rt;
        return rt;
    }
    // Point the camera at `renderTarget` and re-target CameraFrame's compose pass. Post
    // effects bind their output inside setupRenderPasses, which only re-runs on a reset,
    // so a plain renderTarget change doesn't take effect — force a reset via layersDirty,
    // otherwise the composited frame keeps going to the old target (reads back black).
    setCameraTarget(renderTarget) {
        this.camera.renderTarget = renderTarget;
        const cameraFrame = this.getCameraFrame();
        if (cameraFrame) {
            const rpc = cameraFrame.renderPassCamera;
            if (rpc) {
                rpc.layersDirty = true;
            }
            cameraFrame.update();
        }
    }
    async grab({ time, width, height, supersample = 2, scrub }) {
        const device = this.device;
        // clamp to the box shaders' 8x8 sample cap: a larger ratio would sum at most 64
        // texels yet still divide by ss*ss, producing an under-exposed (too dark) frame.
        const ss = Math.min(8, Math.max(1, Math.round(supersample)));
        // normalize the output size to positive integers so texture/RT creation and
        // readback don't fail confusingly on 0/negative/non-integer input
        const outW = Math.max(1, Math.round(width));
        const outH = Math.max(1, Math.round(height));
        const srcW = outW * ss;
        const srcH = outH * ss;
        // render the scene (incl. post effects) into our own supersampled target
        const srcRT = this.ensure('srcRT', srcW, srcH, true);
        // Redirect the camera into our offscreen target for the capture, then restore it.
        // window.captureFrame is a global API, so leaving the camera pointed at our target
        // would freeze on-screen rendering after the first call.
        const camera = this.camera;
        const saved = {
            renderTarget: camera.renderTarget,
            aspectRatioMode: camera.aspectRatioMode,
            aspectRatio: camera.aspectRatio,
            horizontalFov: camera.horizontalFov,
            fov: camera.fov
        };
        try {
            // ★ 2026-11-12「海报比预览大一圈/前后端不一致」：
            //   抓拍目标是 1:1 方形 ⇒ horizontalFov=false，此时 fov 被当**纵向**角度用。
            //   但宽屏预览里的 75° 是**横向**角度，直接沿用会让海报比取景框大一截。
            //   这里先把当前画面的纵向 FOV 算出来，方形抓拍就用它 ⇒ 海报纵向构图 == 用户看到的预览。
            let _liveVfov = saved.fov;
            if (camera.horizontalFov) {
                const _aspect = Math.max(1e-6, (device.width || 1) / (device.height || 1));
                _liveVfov = (2 * Math.atan(Math.tan((saved.fov * Math.PI) / 360)) / _aspect) * (180 / Math.PI);
            }
            camera.aspectRatioMode = ASPECT_AUTO; // aspect follows the target dims
            // ★ 一律按**纵向** FOV 抓拍：垂直取景 == 用户预览看到的取景（水平方向随目标宽高自适应）。
            //   旧写法用 srcW>=srcH 判定 ⇒ 1:1 方形（768²）会落到"横向 75°"⇒ 海报比预览小一圈。
            camera.horizontalFov = false;
            camera.fov = _liveVfov;
            // ★ m10 的 applyCamera 每帧都会用相机管理器的 fov 覆盖组件 ⇒ 抓拍期间必须上锁
            window.__wbCaptureFov = { fov: _liveVfov, vertical: true };
            console.log('[wb:fov] 抓拍纵向 FOV=', _liveVfov.toFixed(2));
            this.setCameraTarget(srcRT);
            if (time !== undefined && scrub) {
                scrub(time);
            }
            this.app.renderNextFrame = true;
            await new Promise((resolve) => {
                this.app.once('frameend', () => resolve());
            });
            // ★ 2026-11-06（用户反馈「拍照黑屏闪一下」）：离屏那帧一画完就**立刻把相机指回屏幕
            //   并同步补一帧**。此前要等 GPU 降采样 + readback（真机实测相机被指向离屏 RT
            //   长达 4.4s / 22 帧），整个窗口里 canvas 收不到任何帧 ⇒ 现场就是黑屏闪一下。
            //   这里提前恢复，把「不上屏」的窗口压到离屏那一帧；finally 的恢复保持幂等。
            try {
                camera.aspectRatioMode = saved.aspectRatioMode;
                camera.aspectRatio = saved.aspectRatio;
                camera.horizontalFov = saved.horizontalFov;
                camera.fov = saved.fov;
                this.setCameraTarget(saved.renderTarget);
                this.app.render();      // 同步出帧 ⇒ 合成器拿到的仍是完整场景
            } catch (_repaintErr) {
                this.app.renderNextFrame = true;   // 同步补帧失败就退回按需出帧
            }
            // box-downsample the supersampled render to the output size
            const dstRT = this.ensure('dstRT', outW, outH, false);
            const { scope } = device;
            scope.resolve('source').setValue(srcRT.colorBuffer);
            scope.resolve('uSrcSize').setValue([srcW, srcH]);
            scope.resolve('uRatio').setValue(ss);
            scope.resolve('uFlipY').setValue(srcRT.flipY ? 0 : 1);
            device.setBlendState(BlendState.NOBLEND);
            drawQuadWithShader(device, dstRT, this.shader);
            const pixels = await dstRT.colorBuffer.read(0, 0, outW, outH, { renderTarget: dstRT, immediate: true });
            const u8 = pixels instanceof Uint8Array ? pixels : new Uint8Array(pixels.buffer);
            const chunks = [];
            const chunk = 0x8000;
            for (let i = 0; i < u8.length; i += chunk) {
                chunks.push(String.fromCharCode.apply(null, u8.subarray(i, i + chunk)));
            }
            return { width: outW, height: outH, data: btoa(chunks.join('')) };
        }
        finally {
            window.__wbCaptureFov = null;
            camera.aspectRatioMode = saved.aspectRatioMode;
            camera.aspectRatio = saved.aspectRatio;
            camera.horizontalFov = saved.horizontalFov;
            camera.fov = saved.fov;
            this.setCameraTarget(saved.renderTarget);
            this.app.renderNextFrame = true;
        }
    }
}

const captureCameraState = (cm, state) => ({
    position: [cm.camera.position.x, cm.camera.position.y, cm.camera.position.z],
    angles: [cm.camera.angles.x, cm.camera.angles.y, cm.camera.angles.z],
    distance: cm.camera.distance,
    fov: cm.camera.fov,
    mode: state.cameraMode
});
// ★ 2026-11-12：保存镜头的 FOV 语义（纵向）。挂在模块级 + window 句柄，
//   不写进 global.state（该对象运行时被包装，自定义键写入不生效，实测直接读回 undefined）。
let _wbVerticalFov = false;
try {
    window.__wbVerticalFov = () => _wbVerticalFov;
} catch (_e) { /* 非浏览器环境忽略 */ }
const restoreCameraState = (cm, state, snapshot) => {
    cm.camera.position.set(snapshot.position[0], snapshot.position[1], snapshot.position[2]);
    cm.camera.angles.set(snapshot.angles[0], snapshot.angles[1], snapshot.angles[2]);
    cm.camera.distance = snapshot.distance;
    // ★ 2026-11-12：镜头 FOV 一律按**纵向**消费（vfov 优先；旧库没有 vfov ⇒ fov 就是海报的纵向值），
    //   并置位 state.wbVerticalFov 让 m10 的 applyCamera 不再按宽高切横向 FOV。
    const _vfov = Number.isFinite(snapshot.vfov) ? snapshot.vfov : snapshot.fov;
    cm.camera.fov = _vfov;
    _wbVerticalFov = true;
    console.log('[wb:fov] 保存镜头按纵向 FOV 还原：vfov=', _vfov);
    // Mode change (if any) fires cameraMode:changed which runs the new
    // controller's onEnter against our just-set pose; snap() then cancels
    // the resulting transition lerp. Same-mode case: snap() re-seeds the
    // active controller in place.
    if (state.cameraMode !== snapshot.mode) {
        state.cameraMode = snapshot.mode;
    }
    cm.snap();
};
// ★ 2026-10-29 环绕枢纽对齐模型中心（showcase「环绕不稳定/像飞行」根因）：
//   保存机位的 distance 是「相机 → 当时的轨道枢纽」距离，枢纽可能落在模型前方半空
//   （宁夏大学实测枢纽距模型中心 1.62，模型半长 3.09）⇒ 绕它旋转时模型大幅扫屏。
//   这里只把 distance 改成「模型中心在视轴上的投影」，position/angles/fov 一律不动
//   ⇒ 画面构图零变化，仅旋转中心落到模型上（即官方 frameScene 的轨道语义）。
//   中心在相机背后（内景/朝外取景）时投影 ≤ 0 ⇒ 保持原值，不强行翻转轨道。
/**
 * 判断「切入 orbit 这一刻」是否真的需要重对齐枢纽（2026-11-04，配合上方收窄）。
 *
 * 只在**退化**时返回 need=true，正常构图/正常半径一律不动 —— 这是保住
 * 「切模式零跳变 / 多次往返 distance 不漂移」不变量的关键：
 *   ① 视轴严重偏离模型中心：t < 0.35·|camera→center| ⇒ 枢纽会贴到相机嘴边
 *      （实测千年处州 distance 11.700 但投影 t=2.925）
 *   ② 半径与中心投影严重不符：d/t 出 [0.4, 2.5] ⇒ 半径是上一段轨道/载入残留
 *      （实测 209.92/188.11=1.12 属正常波动，**不**该改）
 * 边界：中心在相机背后（t ≤ 0）维持原 distance；无 center / NaN / d ≤ 0 一律不动。
 */
const needsOrbitPivotAlign = (cm, sceneBound) => {
    const ctr = sceneBound && sceneBound.center;
    const cam = cm && cm.camera;
    if (!ctr || !cam) return { need: false, reason: 'no-center' };
    const px = cam.position.x, py = cam.position.y, pz = cam.position.z;
    const dx = ctr.x - px, dy = ctr.y - py, dz = ctr.z - pz;
    const ctrDist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (!(ctrDist > 1e-3)) return { need: false, reason: 'center-at-camera' };
    const fwd = new Vec3();
    cam.calcFocusPoint(fwd);
    fwd.sub(cam.position);
    if (fwd.lengthSq() < 1e-12) return { need: false, reason: 'no-forward' };
    fwd.normalize();
    const t = dx * fwd.x + dy * fwd.y + dz * fwd.z;
    const d = cam.distance;
    if (!Number.isFinite(t) || !Number.isFinite(d)) return { need: false, reason: 'nan' };
    const offAxis = t > 0 && t < 0.35 * ctrDist;
    const badRadius = t > 0 && d > 0 && (d / t < 0.4 || d / t > 2.5);
    return {
        need: offAxis || badRadius,
        t: +t.toFixed(3),
        d: +d.toFixed(3),
        ratio: t > 0 ? +(d / t).toFixed(3) : null,
        ctrDist: +ctrDist.toFixed(3),
        offAxis,
        badRadius,
    };
};


// ★ 诊断口（零开销，探针/回归用）：暴露闸门判定，便于验证"该对齐的仍对齐、不该动的不动"
try {
    window.__wbNeedsPivotAlign = (cm) => needsOrbitPivotAlign(
        cm || (typeof window.__wbCamMgr === 'function' ? window.__wbCamMgr() : null),
        window.__wbSceneBound);
} catch (_e) { /* 非浏览器环境忽略 */ }

const alignOrbitPivotToScene = (cm, sceneBound) => {
    const ctr = sceneBound && sceneBound.center;
    const cam = cm.camera;
    if (!ctr || !cam) return false;
    const fwd = new Vec3();
    cam.calcFocusPoint(fwd);
    fwd.sub(cam.position);
    if (fwd.lengthSq() < 1e-12) return false;
    fwd.normalize();
    const t = (ctr.x - cam.position.x) * fwd.x
        + (ctr.y - cam.position.y) * fwd.y
        + (ctr.z - cam.position.z) * fwd.z;
    if (!Number.isFinite(t)) return false;
    // ★ 2026-11-06（用户反馈「环绕按钮操控像飞行」的第二个根因）：
    //   t 只是"模型中心在视轴上的投影"。当中心严重偏离视轴时 t 会很小（实测千年处州
    //   distance 11.700 → 2.925），此时把 distance 设成 t ⇒ 轨道枢纽落在相机嘴边，
    //   拖动一下整屏横扫 = 用户说的"左右镜头摆动"，和飞行模式手感一模一样。
    //   只有这种退化情形才改朝向：视线对准模型中心（相机位置不动）⇒ 枢纽正好落在中心上。
    //   正常构图（中心基本在视轴上）仍然只改 distance，画面构图零变化（原设计不变）。
    const dx = ctr.x - cam.position.x;
    const dy = ctr.y - cam.position.y;
    const dz = ctr.z - cam.position.z;
    const ctrDist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (ctrDist < 1e-3) return false;
    // ★ 2026-11-06 `t > 0` 是必要的：中心在相机**背后**时投影为负，若也走"对准中心"，
    //   视觉上等于把镜头猛地翻转 180°（用户没要求换朝向）。背后就维持原 distance 不动作。
    if (t > 0 && t < 0.35 * ctrDist) {
        console.log('[engine] 🎯 环绕枢纽改对准模型中心（视轴偏离过大）：dist',
            cam.distance.toFixed(3), '→', ctrDist.toFixed(3));
        cam.look(cam.position.clone(), ctr);
        cm.snap();
        return true;
    }
    if (t <= 1e-3 || Math.abs(t - cam.distance) < 1e-3) return false;
    console.log('[engine] 🎯 环绕枢纽对齐模型中心：distance', cam.distance.toFixed(3), '→', t.toFixed(3));
    cam.distance = t;
    cm.snap();
    return true;
};

// Developer / debug panel. Hidden by default; surfaced via `?debug` URL
// param or Ctrl+Shift+D keyboard shortcut. DOM and styles are injected
// lazily on first show so there's no footprint on production URLs.
