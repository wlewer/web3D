/**
 * m28-walk-nav.js —— 行走 A* 路径规划（2026-10-31）
 *
 * 为什么要有这个模块：官方行走导航只有"直线 + 胶囊推出"，两点之间只要有树干/灌木/箱子/
 * 围墙/台阶挡住就只剩"撞上→停/小偏转"。用户要求：只要能算出绕法就必须绕过去。
 * 我们已经有碰撞体素（scene.voxel.bin，引擎 VoxelCollision 直接可查），所以走**行业通用做法**：
 *
 *   ① 局部导航栅格：以「起点—终点」包围盒外扩 6m 建格子（cell≈0.3m，超限自动放粗），
 *      每格用向下射线找地面 + 胶囊净空判定（1.7m 高、半径 0.2m，5 点采样）⇒ 可走/不可走；
 *   ② A*：8 邻接，代价=距离 + 贴边惩罚，边上限制台阶高差（上 ≤0.45m、下 ≤1.2m）⇒ 能上楼梯；
 *   ③ 拉直：网格视线（LOS）双侧贪心，去掉冗余拐点；
 *   ④ 直线已经通就不规划（返回 null），保持原来的手感与开销；
 *   ⑤ 规划失败（全封死/超时/未加载）返回 null，退回直线 + 局部预判避障。
 *
 * 只在"点击出发"时算一次（毫秒级），行走过程不重算；路点由 m05 WalkSource.setPath 消费。
 */
(() => {
    'use strict';

    const CELL = 0.3;              // 导航格边长（米）
    const CELL_MAX = 0.6;          // 格子过多时放粗的上限
    const CELL_BUDGET = 90000;     // 单次规划最多格子数（超出就放粗）
    const MARGIN = 6;              // 包围盒外扩（米）
    const BAND_UP = 2.6;           // 地面搜索带：起点地面以上（米）
    const BAND_DOWN = 3.0;         // 起点地面以下（米）
    const CAP_H = 1.7;             // 胶囊净空（hover 0.2 + 1.5）
    const CAP_R = 0.2;             // 胶囊半径
    // 胶囊净空采样高度（与 standable / 引擎 VoxelCollision 口径一致，只留一份真源）
    const CAP_HEIGHTS = [0.15, 0.5, 0.85, 1.2, 1.55];
    const STEP_UP = 0.45;          // 一格允许的上台阶
    const STEP_DOWN = 1.2;         // 一格允许的下落
    const CLEAR_PENALTY = 0.6;     // 贴边惩罚（每侧）：让路径尽量走中间
    const MAX_PLAN_MS = 120;       // 规划耗时上限，超时退回直线

    const state = { last: null };

    const coll = () => (window.__wbCollision ? window.__wbCollision() : null);
    const camPos = () => {
        const c = window.__wbCam ? window.__wbCam() : null;
        return c && c.p ? c.p : null;
    };

    /**
     * 立面上 fy 为脚底时能否站人。
     * ★★ 2026-11-05 同源修正（第二次，这次修到根子上）：
     *   旧写法自己按"中心 + 轴向 ±0.2"采样 15 个点，而身体在引擎里是
     *   `WalkController._checkCollision → collision.queryCapsule(半径0.2, 半高0.55)` 的
     *   **扫掠胶囊（含四角）**。两把尺子不同 ⇒ 格子判"可站"、身体却顶住：
     *   冰河期实测前方 0.6~1.0m 处 `isFreeAt` 九个高度全通，`queryCapsule` 却命中
     *   push=[-0.12,0,0] ⇒ 走 1.6m 后 stall 归零、导航取消（用户观感＝点了不走）。
     *   现在规划器直接问**同一个** queryCapsule：几何口径与物理完全一致
     *   （eye=fy+1.5 ⇒ center=fy+0.95，half=0.55，r=0.2，同 m05 WalkController 常量）。
     */
    const columnClear = (C, x, fy, z) => {
        const push = { x: 0, y: 0, z: 0 };
        try {
            if (C.queryCapsule(x, fy + 0.95, z, 0.55, CAP_R, push)) return false;
        } catch (e) {
            // 老式 MeshCollision 没有 queryCapsule ⇒ 退回原来的 5 高度轴向采样
            const heights = CAP_HEIGHTS;
            for (let i = 0; i < heights.length; i++) {
                const y = fy + heights[i];
                if (!C.isFreeAt(x, y, z)) return false;
                if (!C.isFreeAt(x + CAP_R, y, z) || !C.isFreeAt(x - CAP_R, y, z)) return false;
                if (!C.isFreeAt(x, y, z + CAP_R) || !C.isFreeAt(x, y, z - CAP_R)) return false;
            }
        }
        return true;
    };

    /**
     * 该格能否站人：找地面 + 胶囊净空。
     * ★★ 2026-11-05 同源修正（与 m05 findSpawnAlongView 用同一套"分层续探"）：
     *   旧写法只取射线**最先命中的面**，于是展品顶、悬挂装饰、抽稀尘埃壳都被当成"地面"。
     *   冰河期实测后果：相邻格因此出现 1.2~1.6m 的假高差，超过 A* 的台阶约束
     *   （STEP_UP=0.45），连通分量碎到 8 格 ⇒ 规划器只能给 partial 路径，走 0.3m 就停。
     *   现在向下逐层续探（最多 4 层），取**能放下胶囊的最低那一层**作为地面 ——
     *   台面只有在脚下真实地面确实放不下时才作数。
     */
    const standable = (C, x, z, yFrom, yTo) => {
        let from = yFrom;
        let best = null;
        for (let layer = 0; layer < 4; layer++) {
            const hit = C.queryRay(x, from, z, 0, -1, 0, from - yTo);
            if (!hit) break;
            const fy = hit.y;
            if (columnClear(C, x, fy, z)) best = fy;
            from = fy - 0.25;                 // 从命中面下方续探下一层
        }
        return best;
    };

    /** 建立局部导航栅格 */
    const buildGrid = (C, sx, sz, gx, gz, floorY, margin = MARGIN, cell0 = CELL) => {
        let minX = Math.min(sx, gx) - margin;
        let maxX = Math.max(sx, gx) + margin;
        let minZ = Math.min(sz, gz) - margin;
        let maxZ = Math.max(sz, gz) + margin;
        let cell = cell0;
        let nx = Math.ceil((maxX - minX) / cell);
        let nz = Math.ceil((maxZ - minZ) / cell);
        if (nx * nz > CELL_BUDGET) {
            cell = Math.min(CELL_MAX, cell * Math.sqrt((nx * nz) / CELL_BUDGET));
            nx = Math.ceil((maxX - minX) / cell);
            nz = Math.ceil((maxZ - minZ) / cell);
        }
        const yFrom = floorY + BAND_UP;
        const yTo = floorY - BAND_DOWN;
        const floor = new Float32Array(nx * nz).fill(NaN);
        const walk = new Uint8Array(nx * nz);
        let walkable = 0;
        for (let j = 0; j < nz; j++) {
            const z = minZ + (j + 0.5) * cell;
            for (let i = 0; i < nx; i++) {
                const x = minX + (i + 0.5) * cell;
                const fy = standable(C, x, z, yFrom, yTo);
                const k = j * nx + i;
                if (fy !== null) {
                    floor[k] = fy;
                    walk[k] = 1;
                    walkable++;
                }
            }
        }
        return { cell, nx, nz, minX, minZ, floor, walk, walkable, floorY };
    };

    const nearestCell = (grid, x, z, maxR = 10) => {
        const ci = Math.floor((x - grid.minX) / grid.cell);
        const cj = Math.floor((z - grid.minZ) / grid.cell);
        let best = null;
        for (let r = 0; r <= maxR; r++) {
            for (let dj = -r; dj <= r; dj++) {
                for (let di = -r; di <= r; di++) {
                    if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
                    const i = ci + di;
                    const j = cj + dj;
                    if (i < 0 || j < 0 || i >= grid.nx || j >= grid.nz) continue;
                    if (!grid.walk[j * grid.nx + i]) continue;
                    const d = Math.hypot(grid.minX + (i + 0.5) * grid.cell - x,
                        grid.minZ + (j + 0.5) * grid.cell - z);
                    if (!best || d < best.d) best = { i, j, d };
                }
            }
            if (best) return best;
        }
        return null;
    };

    /** 网格视线：两点连线经过的格子是否都可走 */
    const lineOfSight = (grid, i0, j0, i1, j1) => {
        const dx = i1 - i0;
        const dz = j1 - j0;
        const steps = Math.max(Math.abs(dx), Math.abs(dz));
        if (steps === 0) return true;
        let lastFloor = grid.floor[j0 * grid.nx + i0];
        for (let s = 1; s <= steps; s++) {
            const i = Math.round(i0 + (dx * s) / steps);
            const j = Math.round(j0 + (dz * s) / steps);
            if (i < 0 || j < 0 || i >= grid.nx || j >= grid.nz) return false;
            const k = j * grid.nx + i;
            if (!grid.walk[k]) return false;
            const fy = grid.floor[k];
            if (Math.abs(fy - lastFloor) > STEP_UP) return false;
            lastFloor = fy;
        }
        return true;
    };

    /** A*（8 邻接 + 台阶约束 + 贴边惩罚） */
    const astar = (grid, s, g) => {
        const { nx, nz, walk, floor } = grid;
        const N = nx * nz;
        const gScore = new Float32Array(N).fill(Infinity);
        const came = new Int32Array(N).fill(-1);
        const closed = new Uint8Array(N);
        const heap = [];
        const push = (k, f) => {
            heap.push([f, k]);
            let c = heap.length - 1;
            while (c > 0) {
                const p = (c - 1) >> 1;
                if (heap[p][0] <= heap[c][0]) break;
                [heap[p], heap[c]] = [heap[c], heap[p]];
                c = p;
            }
        };
        const pop = () => {
            const top = heap[0];
            const last = heap.pop();
            if (heap.length) {
                heap[0] = last;
                let c = 0;
                for (;;) {
                    const l = c * 2 + 1;
                    const r = l + 1;
                    let m = c;
                    if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
                    if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
                    if (m === c) break;
                    [heap[m], heap[c]] = [heap[c], heap[m]];
                    c = m;
                }
            }
            return top;
        };
        const h = (i, j) => {
            const dx = Math.abs(i - g.i);
            const dz = Math.abs(j - g.j);
            return (dx + dz) + (Math.SQRT2 - 2) * Math.min(dx, dz);
        };
        const sIdx = s.j * nx + s.i;
        gScore[sIdx] = 0;
        push(sIdx, h(s.i, s.j));
        const gIdx = g.j * nx + g.i;
        let guard = 0;
        // ★ 目标不可达时退化为"部分路径"：记住走过的最接近目标的格子（行业常见做法）
        let bestK = sIdx;
        let bestH = h(s.i, s.j);
        while (heap.length && guard++ < N * 2) {
            const [, k] = pop();
            if (closed[k]) continue;
            closed[k] = 1;
            if (k === gIdx) break;
            const i = k % nx;
            const j = (k / nx) | 0;
            const hk = h(i, j);
            if (hk < bestH) { bestH = hk; bestK = k; }
            for (let dj = -1; dj <= 1; dj++) {
                for (let di = -1; di <= 1; di++) {
                    if (!di && !dj) continue;
                    const ni = i + di;
                    const nj = j + dj;
                    if (ni < 0 || nj < 0 || ni >= nx || nj >= nz) continue;
                    const nk = nj * nx + ni;
                    if (!walk[nk] || closed[nk]) continue;
                    const dh = floor[nk] - floor[k];
                    if (dh > STEP_UP || dh < -STEP_DOWN) continue;
                    const diag = di && dj;
                    if (diag) {                     // 斜走不能擦角
                        if (!walk[j * nx + ni] || !walk[nj * nx + i]) continue;
                    }
                    let cost = diag ? Math.SQRT2 : 1;
                    cost += 0.08 * Math.abs(dh) / Math.max(0.1, STEP_UP);   // 高差略贵
                    // 贴边：8 邻里有不可走的就加惩罚（走中间更稳）
                    let blockedN = 0;
                    for (let bj = -1; bj <= 1; bj++) {
                        for (let bi = -1; bi <= 1; bi++) {
                            const bi2 = ni + bi;
                            const bj2 = nj + bj;
                            if (bi2 < 0 || bj2 < 0 || bi2 >= nx || bj2 >= nz) continue;
                            if (!walk[bj2 * nx + bi2]) blockedN++;
                        }
                    }
                    cost += CLEAR_PENALTY * (blockedN / 8);
                    const ng = gScore[k] + cost;
                    if (ng < gScore[nk]) {
                        gScore[nk] = ng;
                        came[nk] = k;
                        push(nk, ng + h(ni, nj));
                    }
                }
            }
        }
        const reachedGoal = (gIdx === sIdx) || came[gIdx] !== -1;
        const goalK = reachedGoal ? gIdx : bestK;
        if (goalK === sIdx && !reachedGoal) return null;
        const cells = [];
        let cur = goalK;
        for (let guard2 = 0; guard2 < N && cur !== -1; guard2++) {
            cells.push(cur);
            if (cur === sIdx) break;
            cur = came[cur];
        }
        if (cells[cells.length - 1] !== sIdx) return null;
        cells.reverse();
        cells.partial = !reachedGoal;
        return cells;
    };

    /** 拉直：先贪心往后连 LOS，把格子路径压成拐点 */
    let _planDeadline = Infinity;

    /**
     * 世界系连续走廊：沿 a→b 每 ~0.15m 跑一次与引擎同口径的胶囊净空（半径 CAP_R、5 个高度，
     * 侧向按垂线偏移）。lineOfSight 只看 0.3m 格子的中心，"中心通"不等于"身体沿直线通"
     * （贴角会蹭），拉直结果因此可能引入蹭墙段或回头腿。
     * 超时返回 false ⇒ 该拉直作废、保守沿用格子路径（宁可多一个拐点，不可给一条过不去的直线）。
     */
    const worldCorridorClear = (C, grid, ka, kb, deadline) => {
        if (!C) return true;
        const wx = (k) => [grid.minX + ((k % grid.nx) + 0.5) * grid.cell,
            grid.minZ + (((k / grid.nx) | 0) + 0.5) * grid.cell];
        const [ax, az] = wx(ka);
        const [bx, bz] = wx(kb);
        const dx = bx - ax;
        const dz = bz - az;
        const L = Math.hypot(dx, dz);
        if (L < 1e-3) return true;
        const px = -dz / L;
        const pz = dx / L;
        const steps = Math.max(2, Math.ceil(L / 0.15));
        const push = { x: 0, y: 0, z: 0 };
        const useCapsule = typeof C.queryCapsule === 'function';
        for (let s = 1; s < steps; s++) {
            if (performance.now() > deadline) return false;
            const t = s / steps;
            const x = ax + dx * t;
            const z = az + dz * t;
            const ci = Math.floor((x - grid.minX) / grid.cell);
            const cj = Math.floor((z - grid.minZ) / grid.cell);
            if (ci < 0 || cj < 0 || ci >= grid.nx || cj >= grid.nz) return false;
            const fy = grid.floor[cj * grid.nx + ci];
            if (!isFinite(fy)) return false;
            if (useCapsule) {
                // 与身体同一个判据（扫掠胶囊），不再用轴向采样近似
                if (C.queryCapsule(x, fy + 0.95, z, 0.55, CAP_R, push)) return false;
                continue;
            }
            for (let h = 0; h < CAP_HEIGHTS.length; h++) {
                const y = fy + CAP_HEIGHTS[h];
                if (!C.isFreeAt(x, y, z)) return false;
                if (!C.isFreeAt(x + px * CAP_R, y, z + pz * CAP_R)) return false;
                if (!C.isFreeAt(x - px * CAP_R, y, z - pz * CAP_R)) return false;
            }
        }
        return true;
    };

    /**
     * 便宜版连续走廊：沿 a→b 每 1 个格子（0.3m）用与身体同口径的 5 高度 × ±radius
     * 体素净空复核。比 queryCapsule 版快一个量级，且不会因规划预算(120ms)超时而把
     * 整条路退回"每格一个点"——那正是走起来左右摆的根因。
     */
    const cheapCorridorClear = (C, grid, ka, kb) => {
        if (!C) return true;
        const wx = (k) => [grid.minX + ((k % grid.nx) + 0.5) * grid.cell,
            grid.minZ + (((k / grid.nx) | 0) + 0.5) * grid.cell];
        const [ax, az] = wx(ka);
        const [bx, bz] = wx(kb);
        const L = Math.hypot(bx - ax, bz - az);
        const steps = Math.max(2, Math.ceil(L / Math.max(0.2, grid.cell)));
        for (let s = 1; s < steps; s++) {
            const t = s / steps;
            const x = ax + (bx - ax) * t;
            const z = az + (bz - az) * t;
            const ci = Math.floor((x - grid.minX) / grid.cell);
            const cj = Math.floor((z - grid.minZ) / grid.cell);
            if (ci < 0 || cj < 0 || ci >= grid.nx || cj >= grid.nz) return false;
            const fy = grid.floor[cj * grid.nx + ci];
            if (!isFinite(fy)) return false;
            if (!columnClear(C, x, fy, z)) return false;
        }
        return true;
    };

    const smooth = (grid, cells) => {
        const C = coll();
        const toIJ = (k) => [k % grid.nx, (k / grid.nx) | 0];
        const out = [];
        let a = 0;
        while (a < cells.length - 1) {
            let b = cells.length - 1;
            for (; b > a + 1; b--) {
                const [ai, aj] = toIJ(cells[a]);
                const [bi, bj] = toIJ(cells[b]);
                // ★ 2026-11-20（行走左右摆根因）：原世界系胶囊走廊在 120ms 预算内跑不完
                //   ⇒ 拉直全部超时 ⇒ 路径退化成 0.3m/点、朝向逐格跳。换成便宜版同口径复核。
                if (lineOfSight(grid, ai, aj, bi, bj)
                    && cheapCorridorClear(C, grid, cells[a], cells[b])) break;
            }
            out.push(cells[b]);
            a = b;
        }
        // 安全网：即便仍偏密，也保证路点间距 ≥0.9m（WalkSource 按路点转向，稠密点会抖）
        const minGap = Math.max(1, Math.round(0.9 / Math.max(0.05, grid.cell)));
        if (minGap > 1 && out.length > 2) {
            const keep = [out[0]];
            for (let k = 1; k < out.length - 1; k++) {
                const [li, lj] = toIJ(keep[keep.length - 1]);
                const [ci, cj] = toIJ(out[k]);
                if (Math.hypot(ci - li, cj - lj) >= minGap) keep.push(out[k]);
            }
            keep.push(out[out.length - 1]);
            keep.partial = !!cells.partial;
            return keep;
        }
        out.partial = !!cells.partial;
        return out;
    };

    const planOnce = (target, margin, cell0) => {
        const t0 = performance.now();
        _planDeadline = t0 + MAX_PLAN_MS;          // 拉直阶段的预算：超时只放弃"拉直"，不丢路径
        const C = coll();
        const cp = camPos();
        if (!C || !cp || !target) return null;
        const sx = cp[0];
        const sz = cp[2];
        const gx = target.x;
        const gz = target.z;
        const floorY = cp[1] - 1.5;                    // 当前眼高 − 眼高 = 脚下地面
        if (Math.hypot(gx - sx, gz - sz) < 1.5) return null;

        const grid = buildGrid(C, sx, sz, gx, gz, floorY, margin, cell0);
        const s = nearestCell(grid, sx, sz, 6);
        const g = nearestCell(grid, gx, gz, 8);
        state.last = { cell: grid.cell, nx: grid.nx, nz: grid.nz, walkable: grid.walkable,
            buildMs: Math.round(performance.now() - t0), start: !!s, goal: !!g };
        if (!s || !g) { state.last.reason = 'no-start-or-goal'; return null; }
        // 直线已经通 ⇒ 不规划（保持原手感，也省开销）
        // ★★ 2026-11-05 同源修正：`lineOfSight` 只看 0.3m 格子的**中心**，而身体是半径 0.2m
        //   的胶囊 —— 不同源就会出现"规划说不用绕，走两步就顶死"（冰河期把碰撞体修准之后实测：
        //   15s 只走 1.2m，pathLen=0，stall 触发后 cancel）。改用与拉直阶段同一把尺子
        //   `worldCorridorClear`（世界系连续走廊 + 胶囊半径 + 5 个高度）复核一次，
        //   不通就照常进 A*。超时同样进 A*（宁可多算一次，不给一条走不通的"直线"）。
        // ★ 2026-11-20：直线复核同样改用便宜版——原胶囊走廊在 120ms 内跑不完，
        //   空地直走也会被判"不通"进 A*，再因拉直超时得到稠密路径 ⇒ 行走左右摆。
        if (lineOfSight(grid, s.i, s.j, g.i, g.j)
            && cheapCorridorClear(C, grid, s.j * grid.nx + s.i, g.j * grid.nx + g.i)) {
            state.last.reason = 'straight-ok';
            return null;
        }
        // 起点离得太远（>=4 格）说明相机不在可走面上，别硬规划
        if (s.d > grid.cell * 4) { state.last.reason = 'start-off-grid'; return null; }

        const cells = astar(grid, s, g);
        if (!cells) { state.last.reason = 'no-path'; return null; }
        const pts = smooth(grid, cells);
        const partial = !!pts.partial;
        const path = pts.map((k) => {
            const i = k % grid.nx;
            const j = (k / grid.nx) | 0;
            return [
                +(grid.minX + (i + 0.5) * grid.cell).toFixed(3),
                +grid.floor[k].toFixed(3),
                +(grid.minZ + (j + 0.5) * grid.cell).toFixed(3),
            ];
        });
        // 终点用点击点收尾（保证停距/朝向按用户点的那处算）
        // 部分路径：终点不是用户点的那处，就不要再追加"目标点"（否则会继续撞墙）
        if (!partial) {
            path.push([+gx.toFixed(3), +(target.y || grid.floor[g.j * grid.nx + g.i]).toFixed(3), +gz.toFixed(3)]);
        }
        path.partial = partial;
        state.last = {
            ...state.last,
            reason: 'ok',
            cells: cells.length,
            waypoints: path.length,
            partial,
            planMs: Math.round(performance.now() - t0),
        };
        if (performance.now() - t0 > MAX_PLAN_MS) {
            // 太慢也不丢：路径已经算出来了，先用着（只记录）
            state.last.slow = true;
        }
        return path;
    };

    const plan = (target) => {
        // 第一轮：小窗口（快、手感即时）；无路时放大到 12m/0.45m 再试一次
        //   —— 建筑体量常常大于 6m，小窗口会把"需要绕远一点"的路判成"全封死"。
        let p = planOnce(target, MARGIN, CELL);
        if (p === null && state.last && state.last.reason === 'no-path') {
            const wide = planOnce(target, MARGIN * 2, Math.max(0.45, CELL));
            if (wide !== null) { state.last.retried = true; return wide; }
        }
        // ★ 用户规则：完全遮挡时"后退一米再算周围网格"——起终点都在死角/贴墙时，
        //   小窗口的起点格经常被判不可站，退一步重新建格往往就能接到主通道。
        if (p === null && state.last && (state.last.reason === 'no-path'
            || state.last.reason === 'no-start-or-goal' || state.last.reason === 'start-off-grid')) {
            const cp2 = camPos();
            if (cp2) {
                const dx = target.x - cp2[0];
                const dz = target.z - cp2[2];
                const L = Math.hypot(dx, dz) || 1;
                const bx = cp2[0] - (dx / L) * 1.0;
                const bz = cp2[2] - (dz / L) * 1.0;
                const back = planOnce({ x: bx, y: target.y, z: bz }, MARGIN * 1.5, CELL);
                if (back !== null) {
                    back.unshift([+bx.toFixed(3), +(cp2[1] - 1.5).toFixed(3), +bz.toFixed(3)]);
                    back.partial = back.partial || false;
                    state.last.backedUp = true;
                    return back;
                }
            }
        }
        return p;
    };

    window.__wbPlanWalkPath = plan;
    window.__wbPlanWalkPath.debug = () => state.last;
})();
