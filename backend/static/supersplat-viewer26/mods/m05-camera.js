/* ===== M05 相机控制器与动画 =====
 * 物理拆分模块 (M05)
 * 原始范围: index.js 第 82872~84480 行  (源: index - 副本.js)
 * 加载方式: 经典 <script> 顺序加载，与相邻模块共享全局作用域
 * 改动约定: 可直接编辑本文件；自研改动标 ★ 并同步 CUSTOM_PATCHES.md
 */
const damp = (damping, dt) => 1 - Math.pow(damping, dt * 1000);
/**
 * Easing function for smooth transitions.
 *
 * @param x - Input value in the range [0, 1].
 * @returns - Output value in the range [0, 1].
 */
const easeOut = (x) => (1 - (2 ** (-10 * x))) / (1 - (2 ** -10));
/**
 * Modulus function that handles negative values correctly.
 *
 * @param n - The number to be modulated.
 * @param m - The modulus value.
 * @returns - The result of n mod m, adjusted to be non-negative.
 */
const mod = (n, m) => ((n % m) + m) % m;
const nearlyEquals = (a, b, epsilon = 1e-4) => {
    return !a.some((v, i) => Math.abs(v - b[i]) >= epsilon);
};
const vecToAngles = (result, vec) => {
    const radToDeg = 180 / Math.PI;
    const horizLenSq = vec.x * vec.x + vec.z * vec.z;
    result.x = Math.asin(Math.max(-1, Math.min(1, vec.y))) * radToDeg;
    result.y = horizLenSq > 1e-8 ? Math.atan2(-vec.x, -vec.z) * radToDeg : 0;
    result.z = 0;
    return result;
};

/**
 * Shared damping factor for controller smoothing (rotate / move / zoom) so
 * orbit, fly, and walk feel the same. Used as `damp(damping, dt)` →
 * `1 - damping^(dt*1000)`. Higher means smoother / more lag. Not used for
 * physics-style velocity decay (e.g. walk's grounded/air velocity damping),
 * which has different tuning needs.
 */
const DEFAULT_CONTROLLER_DAMPING = 0.95;
const rotation$1 = new Quat();
/**
 * Apply a CameraFrame rotate delta to camera Euler angles.
 *
 * CameraFrame rotate uses [yaw, pitch, roll]-style input deltas, while camera
 * angles are stored as [pitch, yaw, roll].
 *
 * @param angles - Camera Euler angles to mutate.
 * @param rotate - Frame rotate delta.
 * @param minPitch - Minimum pitch angle in degrees.
 * @param maxPitch - Maximum pitch angle in degrees.
 * @returns The mutated angles.
 */
const applyFrameRotation = (angles, rotate, minPitch = -90, maxPitch = 90) => {
    angles.x -= rotate[1];
    angles.y -= rotate[0];
    angles.z = 0;
    angles.x = math.clamp(angles.x, minPitch, maxPitch);
    return angles;
};
/**
 * Calculate camera-relative basis vectors from Euler angles.
 *
 * @param angles - Camera Euler angles in degrees.
 * @param forward - Receives the forward vector.
 * @param right - Receives the right vector.
 * @param up - Receives the up vector.
 */
const setCameraBasis = (angles, forward, right, up) => {
    rotation$1.setFromEulerAngles(angles);
    rotation$1.transformVector(Vec3.FORWARD, forward);
    rotation$1.transformVector(Vec3.RIGHT, right);
    rotation$1.transformVector(Vec3.UP, up);
};
/**
 * Calculate a camera forward vector from Euler angles.
 *
 * @param angles - Camera Euler angles in degrees.
 * @param forward - Receives the forward vector.
 */
const setCameraForward = (angles, forward) => {
    rotation$1.setFromEulerAngles(angles);
    rotation$1.transformVector(Vec3.FORWARD, forward);
};
/**
 * Calculate yaw-only movement basis vectors.
 *
 * @param yaw - Camera yaw angle in degrees.
 * @param forward - Receives the horizontal forward vector.
 * @param right - Receives the horizontal right vector.
 */
const setYawBasis = (yaw, forward, right) => {
    rotation$1.setFromEulerAngles(0, yaw, 0);
    rotation$1.transformVector(Vec3.FORWARD, forward);
    rotation$1.transformVector(Vec3.RIGHT, right);
};
/**
 * Build a world-space offset from local movement along camera basis vectors.
 *
 * @param out - Receives the world-space offset.
 * @param x - Local right movement.
 * @param y - Local up movement.
 * @param z - Local forward movement.
 * @param forward - Forward basis vector.
 * @param right - Right basis vector.
 * @param up - Up basis vector.
 * @returns The mutated output vector.
 */
const setBasisOffset = (out, x, y, z, forward, right, up) => {
    out.set(right.x * x + up.x * y + forward.x * z, right.y * x + up.y * y + forward.y * z, right.z * x + up.z * y + forward.z * z);
    return out;
};
/**
 * Lerp Euler angles toward a target using frame-rate-independent shortest-path
 * interpolation. Yaw/roll on both `angles` and `target` are wrapped into
 * `[0, 360)` so `lerpAngle`'s single-shift shortest-path stays valid after
 * many full rotations (otherwise the camera takes the long way around). Pitch
 * is left untouched since callers clamp it.
 *
 * @param angles - Current angles, mutated toward target.
 * @param target - Target angles. Yaw/roll are wrapped in place to keep
 * accumulated drift bounded across frames.
 * @param damping - Damping factor in [0, 1]. Higher = smoother (1 = never moves).
 * @param dt - Delta time in seconds.
 * @returns The mutated angles.
 */
const dampAngles = (angles, target, damping, dt) => {
    if (dt <= 0) {
        return angles;
    }
    const t = damp(damping, dt);
    angles.y = mod(angles.y, 360);
    angles.z = mod(angles.z, 360);
    target.y = mod(target.y, 360);
    target.z = mod(target.z, 360);
    angles.x = math.lerpAngle(angles.x, target.x, t);
    angles.y = math.lerpAngle(angles.y, target.y, t);
    angles.z = math.lerpAngle(angles.z, target.z, t);
    return angles;
};
/**
 * Discard any pending input deltas in the frame. `InputFrame.read()` zeros
 * deltas as a side-effect of reading, so calling this prevents accumulated
 * input from leaking into the next controller when a non-input-driven mode
 * (e.g. animation) is active.
 *
 * @param frame - The camera frame whose deltas should be drained.
 */
const drainInputFrame = (frame) => {
    frame.read();
};

class CubicSpline {
    // control times
    times;
    // control data: in-tangent, point, out-tangent
    knots;
    // dimension of the knot points
    dim;
    constructor(times, knots) {
        this.times = times;
        this.knots = knots;
        this.dim = knots.length / times.length / 3;
    }
    evaluate(time, result) {
        const { times } = this;
        const last = times.length - 1;
        if (time <= times[0]) {
            this.getKnot(0, result);
        }
        else if (time >= times[last]) {
            this.getKnot(last, result);
        }
        else {
            let seg = 0;
            while (time >= times[seg + 1]) {
                seg++;
            }
            this.evaluateSegment(seg, (time - times[seg]) / (times[seg + 1] - times[seg]), result);
        }
    }
    getKnot(index, result) {
        const { knots, dim } = this;
        const idx = index * 3 * dim;
        for (let i = 0; i < dim; ++i) {
            result[i] = knots[idx + i * 3 + 1];
        }
    }
    // evaluate the spline segment at the given normalized time t
    evaluateSegment(segment, t, result) {
        const { knots, dim } = this;
        const t2 = t * t;
        const twot = t + t;
        const omt = 1 - t;
        const omt2 = omt * omt;
        let idx = segment * dim * 3; // each knot has 3 values: tangent in, value, tangent out
        for (let i = 0; i < dim; ++i) {
            const p0 = knots[idx + 1]; // p0
            const m0 = knots[idx + 2]; // outgoing tangent
            const m1 = knots[idx + dim * 3]; // incoming tangent
            const p1 = knots[idx + dim * 3 + 1]; // p1
            idx += 3;
            result[i] =
                p0 * ((1 + twot) * omt2) +
                    m0 * (t * omt2) +
                    p1 * (t2 * (3 - twot)) +
                    m1 * (t2 * (t - 1));
        }
    }
    // calculate cubic spline knots from points
    // times: time values for each control point
    // points: control point values to be interpolated (n dimensional)
    // smoothness: 0 = linear, 1 = smooth
    static calcKnots(times, points, smoothness) {
        const n = times.length;
        const dim = points.length / n;
        const knots = new Array(n * dim * 3);
        for (let i = 0; i < n; i++) {
            const t = times[i];
            for (let j = 0; j < dim; j++) {
                const idx = i * dim + j;
                const p = points[idx];
                let tangent;
                if (i === 0) {
                    tangent = (points[idx + dim] - p) / (times[i + 1] - t);
                }
                else if (i === n - 1) {
                    tangent = (p - points[idx - dim]) / (t - times[i - 1]);
                }
                else {
                    tangent = (points[idx + dim] - points[idx - dim]) / (times[i + 1] - times[i - 1]);
                }
                // convert to derivatives w.r.t normalized segment parameter
                const inScale = i > 0 ? (times[i] - times[i - 1]) : (times[1] - times[0]);
                const outScale = i < n - 1 ? (times[i + 1] - times[i]) : (times[i] - times[i - 1]);
                knots[idx * 3] = tangent * inScale * smoothness;
                knots[idx * 3 + 1] = p;
                knots[idx * 3 + 2] = tangent * outScale * smoothness;
            }
        }
        return knots;
    }
    static fromPoints(times, points, smoothness = 1) {
        return new CubicSpline(times, CubicSpline.calcKnots(times, points, smoothness));
    }
    // create a looping spline by duplicating animation points at the end and beginning
    static fromPointsLooping(length, times, points, smoothness = 1) {
        if (times.length < 2) {
            return CubicSpline.fromPoints(times, points);
        }
        const dim = points.length / times.length;
        const newTimes = times.slice();
        const newPoints = points.slice();
        // append first two points
        newTimes.push(length + times[0], length + times[1]);
        newPoints.push(...points.slice(0, dim * 2));
        // prepend last two points
        newTimes.splice(0, 0, times[times.length - 2] - length, times[times.length - 1] - length);
        newPoints.splice(0, 0, ...points.slice(points.length - dim * 2));
        return CubicSpline.fromPoints(newTimes, newPoints, smoothness);
    }
}

// track an animation cursor with support for repeat and ping-pong loop modes
class AnimCursor {
    duration = 0;
    loopMode = 'none';
    timer = 0;
    cursor = 0;
    constructor(duration, loopMode) {
        this.reset(duration, loopMode);
    }
    update(deltaTime) {
        // update animation timer
        this.timer += deltaTime;
        // update the track cursor
        this.cursor += deltaTime;
        if (this.cursor >= this.duration) {
            switch (this.loopMode) {
                case 'none':
                    this.cursor = this.duration;
                    break;
                case 'repeat':
                    this.cursor %= this.duration;
                    break;
                case 'pingpong':
                    this.cursor %= (this.duration * 2);
                    break;
            }
        }
    }
    reset(duration, loopMode) {
        this.duration = duration;
        this.loopMode = loopMode;
        this.timer = 0;
        this.cursor = 0;
    }
    set value(value) {
        this.cursor = mod(value, this.duration);
    }
    get value() {
        return this.cursor > this.duration ? 2 * this.duration - this.cursor : this.cursor;
    }
}

// manage the state of a camera animation track
class AnimState {
    spline;
    cursor = new AnimCursor(0, 'none');
    frameRate;
    result = [];
    position = new Vec3();
    target = new Vec3();
    fov = 90;
    constructor(spline, duration, loopMode, frameRate) {
        this.spline = spline;
        this.cursor.reset(duration, loopMode);
        this.frameRate = frameRate;
    }
    // update given delta time
    update(dt) {
        const { cursor, result, spline, frameRate, position, target } = this;
        // update the animation cursor
        cursor.update(dt);
        // evaluate the spline
        spline.evaluate(cursor.value * frameRate, result);
        if (result.every(isFinite)) {
            position.set(result[0], result[1], result[2]);
            target.set(result[3], result[4], result[5]);
            this.fov = result[6];
        }
    }
    // construct an animation from a settings track
    static fromTrack(track) {
        const { keyframes, duration, frameRate, loopMode, smoothness } = track;
        const { times, values } = keyframes;
        const { position, target, fov } = values;
        // construct the points array containing position, target and fov
        const points = [];
        for (let i = 0; i < times.length; i++) {
            points.push(position[i * 3], position[i * 3 + 1], position[i * 3 + 2]);
            points.push(target[i * 3], target[i * 3 + 1], target[i * 3 + 2]);
            points.push(fov[i]);
        }
        const extra = (duration === times[times.length - 1] / frameRate) ? 1 : 0;
        const spline = CubicSpline.fromPointsLooping((duration + extra) * frameRate, times, points, smoothness);
        return new AnimState(spline, duration, loopMode, frameRate);
    }
}

class AnimController {
    animState;
    constructor(animTrack) {
        this.animState = AnimState.fromTrack(animTrack);
        this.animState.update(0);
    }
    onEnter(camera) {
        camera.look(this.animState.position, this.animState.target);
        camera.fov = this.animState.fov;
    }
    update(deltaTime, inputFrame, camera) {
        this.animState.update(deltaTime);
        camera.look(this.animState.position, this.animState.target);
        camera.fov = this.animState.fov;
        drainInputFrame(inputFrame);
    }
    onExit(camera) {
    }
}

const rotation = new Quat();
const avec = new Vec3();
const bvec = new Vec3();
class Camera {
    position = new Vec3();
    angles = new Vec3();
    distance = 1;
    fov = 65;
    constructor(other) {
        if (other) {
            this.copy(other);
        }
    }
    copy(source) {
        this.position.copy(source.position);
        this.angles.copy(source.angles);
        this.distance = source.distance;
        this.fov = source.fov;
    }
    lerp(a, b, t) {
        a.calcFocusPoint(avec);
        b.calcFocusPoint(bvec);
        this.position.lerp(a.position, b.position, t);
        avec.lerp(avec, bvec, t).sub(this.position);
        this.distance = avec.length();
        vecToAngles(this.angles, avec.mulScalar(1.0 / this.distance));
        this.fov = math.lerp(a.fov, b.fov, t);
    }
    look(from, to) {
        this.position.copy(from);
        this.distance = from.distance(to);
        const dir = avec.sub2(to, from).normalize();
        vecToAngles(this.angles, dir);
    }
    calcFocusPoint(result) {
        rotation.setFromEulerAngles(this.angles)
            .transformVector(Vec3.FORWARD, result)
            .mulScalar(this.distance)
            .add(this.position);
    }
}

/**
 * Captures a controller's pose at its initial spawn so it can be restored
 * later (e.g. via the "reset" UI gesture). Shared by fly and walk controllers
 * which both implement `resetToSpawn`.
 *
 * Position / angles / distance are the basic camera-pose components. Callers
 * with extra controller-specific state (e.g. walk's grounded flag) keep that
 * alongside as a separate field.
 */
class SpawnState {
    _position = new Vec3();
    _angles = new Vec3();
    _distance = 1;
    _has = false;
    /**
     * True once `store` has been called at least once.
     *
     * @returns Whether a spawn pose has been captured.
     */
    get has() {
        return this._has;
    }
    /**
     * Capture the given pose as the spawn state.
     *
     * @param position - World-space position to remember.
     * @param angles - Euler angles to remember.
     * @param distance - Camera distance (orbit-style) to remember.
     */
    store(position, angles, distance) {
        this._position.copy(position);
        this._angles.copy(angles);
        this._distance = distance;
        this._has = true;
    }
    /**
     * Forget any previously-stored spawn pose so a subsequent `has` check
     * reports false. Used by controllers that scope spawn to a single mode
     * entry (e.g. walk).
     */
    clear() {
        this._has = false;
    }
    /**
     * Copy the captured pose into the supplied targets. Caller must check
     * `has` first; calling `restore` before `store` returns the field
     * defaults (position and angles zeroed, distance `1`).
     *
     * @param position - Mutated with the stored world position.
     * @param angles - Mutated with the stored Euler angles.
     * @returns The stored camera distance.
     */
    restore(position, angles) {
        position.copy(this._position);
        angles.copy(this._angles);
        return this._distance;
    }
}

/** Small clearance that keeps the sphere from resting exactly on a collision surface */
const COLLISION_SKIN = 1e-3;
/** Maximum surface planes to slide along in a single frame */
const MAX_SLIDE_ITERATIONS = 3;
const MIN_MOVE_SQ = 1e-10;
const INV_SQRT2 = 1 / Math.sqrt(2);
const SWEEP_RAY_OFFSETS = [
    [0, 0, true],
    [1, 0, false],
    [-1, 0, false],
    [0, 1, false],
    [0, -1, false],
    [INV_SQRT2, INV_SQRT2, false],
    [-INV_SQRT2, INV_SQRT2, false],
    [-INV_SQRT2, -INV_SQRT2, false],
    [INV_SQRT2, -INV_SQRT2, false]
];
const v$1 = new Vec3();
const remainingMove = new Vec3();
const collisionPush = new Vec3();
const sweepDir = new Vec3();
const sweepNormal = new Vec3();
const sweepTangent = new Vec3();
const sweepBitangent = new Vec3();
const sweepOrigin = new Vec3();
const worldUp = new Vec3(0, 1, 0);
const worldRight = new Vec3(1, 0, 0);
/** Pre-allocated push-out vector for sphere collision */
const pushOut = { x: 0, y: 0, z: 0 };
const sweepHit = {
    x: 0,
    y: 0,
    z: 0,
    nx: 0,
    ny: 1,
    nz: 0,
    travel: 0
};
class SphereMover {
    collision = null;
    radius;
    _lastClearPosition = new Vec3();
    _hasLastClearPosition = false;
    constructor(radius) {
        this.radius = radius;
    }
    reset(position) {
        this._setLastClearPosition(position);
    }
    move(position, move) {
        if (!this.collision) {
            position.add(move);
            this._setLastClearPosition(position);
            return;
        }
        remainingMove.copy(move);
        if (this._isMoveComplete(remainingMove)) {
            this.resolve(position);
            return;
        }
        for (let i = 0; i < MAX_SLIDE_ITERATIONS; i++) {
            if (this._isMoveComplete(remainingMove)) {
                break;
            }
            if (!this._moveAndSlide(position, remainingMove)) {
                break;
            }
        }
    }
    resolve(position) {
        if (!this.collision) {
            this._setLastClearPosition(position);
            return;
        }
        this._resolveSphere(position, collisionPush);
        if (!this._isSphereClear(position) && this._hasLastClearPosition) {
            position.copy(this._lastClearPosition);
        }
        if (this._isSphereClear(position)) {
            this._setLastClearPosition(position);
        }
    }
    _moveAndSlide(position, move) {
        const moveSq = move.x * move.x + move.y * move.y + move.z * move.z;
        const distance = Math.sqrt(moveSq);
        sweepDir.copy(move).mulScalar(1 / distance);
        if (!this._querySweep(position, sweepDir, distance, sweepHit)) {
            position.add(move);
            this.resolve(position);
            return false;
        }
        position.add(v$1.copy(sweepDir).mulScalar(sweepHit.travel));
        this.resolve(position);
        sweepNormal.set(sweepHit.nx, sweepHit.ny, sweepHit.nz);
        move.add(v$1.copy(sweepDir).mulScalar(-sweepHit.travel));
        this._clipMove(move, sweepNormal);
        return true;
    }
    _querySweep(position, dir, distance, out) {
        if (Math.abs(dir.y) < 0.99) {
            sweepTangent.cross(dir, worldUp).normalize();
        }
        else {
            sweepTangent.cross(dir, worldRight).normalize();
        }
        sweepBitangent.cross(dir, sweepTangent).normalize();
        let found = false;
        let bestTravel = Infinity;
        for (let i = 0; i < SWEEP_RAY_OFFSETS.length; i++) {
            const [tx, ty, centerRay] = SWEEP_RAY_OFFSETS[i];
            const radiusOffset = centerRay ? 0 : this.radius;
            const rayExtension = centerRay ? this.radius : 0;
            sweepOrigin.copy(position);
            if (!centerRay) {
                sweepOrigin.add(v$1.copy(sweepTangent).mulScalar(tx * radiusOffset));
                sweepOrigin.add(v$1.copy(sweepBitangent).mulScalar(ty * radiusOffset));
            }
            const hit = this.collision.queryRay(sweepOrigin.x, sweepOrigin.y, sweepOrigin.z, dir.x, dir.y, dir.z, distance + rayExtension + COLLISION_SKIN);
            if (!hit) {
                continue;
            }
            const hx = hit.x - sweepOrigin.x;
            const hy = hit.y - sweepOrigin.y;
            const hz = hit.z - sweepOrigin.z;
            const hitDistance = Math.max(0, hx * dir.x + hy * dir.y + hz * dir.z);
            const clearance = centerRay ? this.radius : 0;
            const travel = math.clamp(hitDistance - clearance - COLLISION_SKIN, 0, distance);
            if (travel >= bestTravel) {
                continue;
            }
            const surfaceNormal = this.collision.querySurfaceNormal(hit.x, hit.y, hit.z, dir.x, dir.y, dir.z);
            found = true;
            bestTravel = travel;
            out.x = hit.x;
            out.y = hit.y;
            out.z = hit.z;
            out.nx = surfaceNormal.nx;
            out.ny = surfaceNormal.ny;
            out.nz = surfaceNormal.nz;
            out.travel = travel;
        }
        return found;
    }
    _resolveSphere(position, push) {
        // `querySphere` is already corner-aware (resolveIterative inside the
        // collider iterates up to 4 passes with constraint-normal projection),
        // so a single call here is enough.
        if (!this.collision.querySphere(position.x, position.y, position.z, this.radius, pushOut)) {
            push.set(0, 0, 0);
            return false;
        }
        position.x += pushOut.x;
        position.y += pushOut.y;
        position.z += pushOut.z;
        push.x = pushOut.x;
        push.y = pushOut.y;
        push.z = pushOut.z;
        return true;
    }
    _clipMove(move, push) {
        const normalSq = push.x * push.x + push.y * push.y + push.z * push.z;
        if (normalSq <= MIN_MOVE_SQ) {
            return;
        }
        const invPushLen = 1 / Math.sqrt(normalSq);
        const nx = push.x * invPushLen;
        const ny = push.y * invPushLen;
        const nz = push.z * invPushLen;
        const dot = move.x * nx + move.y * ny + move.z * nz;
        if (dot < 0) {
            move.x -= dot * nx;
            move.y -= dot * ny;
            move.z -= dot * nz;
        }
    }
    _isMoveComplete(move) {
        return move.x * move.x + move.y * move.y + move.z * move.z <= MIN_MOVE_SQ;
    }
    _isSphereClear(position) {
        return !this.collision.querySphere(position.x, position.y, position.z, this.radius, pushOut);
    }
    _setLastClearPosition(position) {
        this._lastClearPosition.copy(position);
        this._hasLastClearPosition = !this.collision || this._isSphereClear(position);
    }
}

/** Maximum Euclidean distance (metres) from the spawn origin to search for a valid placement. */
const SEARCH_RADIUS = 5;
const SEARCH_RADIUS_SQ = SEARCH_RADIUS * SEARCH_RADIUS;
/** Ray budget when probing for ground/ceiling under or above a candidate column. */
const RAY_MAX_DIST = 1000;
// Scratch values reused across calls — these helpers run only at spawn time
// so the lack of re-entrancy is fine.
const scratchPush = { x: 0, y: 0, z: 0 };
/**
 * Find the closest sphere placement to (ox, oy, oz) where a sphere of `radius`
 * fits clear of geometry. Output is the sphere centre. Used for fly-camera
 * spawn — fly cameras have no ground constraint.
 *
 * Lattice search across voxel-spaced offsets from the origin (step =
 * `collision.voxelResolution`), ordered by Chebyshev shell with Euclidean
 * tie-break within a shell. Search bounded by `SEARCH_RADIUS`.
 *
 * @param collision - Active collision implementation.
 * @param ox - Origin X (world space).
 * @param oy - Origin Y (world space).
 * @param oz - Origin Z (world space).
 * @param radius - Sphere radius.
 * @param out - Receives the sphere centre on success.
 * @param minY - Optional floor of the admissible band: candidate centres below
 *   it are skipped. Fly cameras have no ground constraint, but they must not be
 *   relocated *below* the surface the camera already stood above: the ice-age
 *   hall saved its camera 13 cm above the floor, the sphere overlapped the floor
 *   voxel, and the nearest free cell turned out to be 0.6 m under the slab —
 *   first frame pitch black (meanLuma 0.1) and "forward" meant into the void.
 * @returns True if a valid placement was found.
 */
const findSphereSpawn = (collision, ox, oy, oz, radius, out, minY) => {
    const step = collision.voxelResolution;
    const maxCells = Math.ceil(SEARCH_RADIUS / step);
    let bestDistSq = Infinity;
    let found = false;
    for (let r = 0; r <= maxCells; r++) {
        const shellMinDistSq = (r * step) * (r * step);
        if (shellMinDistSq >= bestDistSq)
            break;
        for (let dy = -r; dy <= r; dy++) {
            const absDy = dy < 0 ? -dy : dy;
            for (let dz = -r; dz <= r; dz++) {
                const absDz = dz < 0 ? -dz : dz;
                for (let dx = -r; dx <= r; dx++) {
                    const absDx = dx < 0 ? -dx : dx;
                    // Only cells on the Chebyshev shell of radius r.
                    if (absDx < r && absDy < r && absDz < r)
                        continue;
                    const distSq = (dx * dx + dy * dy + dz * dz) * step * step;
                    if (distSq >= bestDistSq || distSq > SEARCH_RADIUS_SQ)
                        continue;
                    const cx = ox + dx * step;
                    const cy = oy + dy * step;
                    const cz = oz + dz * step;
                    if (minY !== undefined && cy < minY) continue;
                    if (collision.querySphere(cx, cy, cz, radius, scratchPush))
                        continue;
                    bestDistSq = distSq;
                    out.x = cx;
                    out.y = cy;
                    out.z = cz;
                    found = true;
                }
            }
        }
    }
    return found;
};
/**
 * Find the closest standable cylinder placement to (ox, oy, oz). Output is the
 * floor world position the cylinder rests on (highest geometry hit across the
 * footprint). Used for walk-camera spawn.
 *
 * The algorithm:
 *
 * 1. Lattice search for the closest free voxel `C` (per `isFreeAt`) that has
 *    geometry somewhere below — i.e. a downward ray from `C` hits.
 * 2. At `(C.x, C.z)`, fan rays up and down from `C.y` through every cell
 *    (step = `collision.voxelResolution`) within the xz footprint disc.
 *    Compute, across columns:
 *      - `floor = max(yDown_i)`         (highest ground in the footprint)
 *      - `ceiling = min(yUp_i)`         (lowest obstruction overhead, or ∞)
 *    Every column must have a `yDown` hit; otherwise the cylinder is partly
 *    unsupported and the candidate is discarded.
 * 3. The cylinder fits iff `floor + halfHeight ≤ ceiling - halfHeight`,
 *    i.e. enough vertical clearance for the full cylinder above the floor.
 *    The "resting on ground" placement has centre at `floor + halfHeight`.
 *
 * Cylinder math (flat ends, no hemispheres) intentionally matches the carve,
 * which used a separable XYZ dilation.
 *
 * @param collision - Active collision implementation.
 * @param ox - Origin X (world space).
 * @param oy - Origin Y (world space).
 * @param oz - Origin Z (world space).
 * @param halfHeight - Cylinder half-height (full height = 2 × halfHeight).
 * @param radius - Cylinder radius.
 * @param out - Receives the floor position the cylinder rests on.
 * @returns True if a valid placement was found.
 */
const findCylinderSpawn = (collision, ox, oy, oz, halfHeight, radius, out) => {
    const step = collision.voxelResolution;
    const maxCells = Math.ceil(SEARCH_RADIUS / step);
    // Round up so float division (e.g. 0.2 / 0.05) can't accidentally drop
    // the outer ring of footprint cells; the Euclidean check below trims any
    // overshoot back to the true radius.
    const footCells = Math.ceil(radius / step);
    const radiusSq = radius * radius;
    let bestDistSq = Infinity;
    let found = false;
    for (let r = 0; r <= maxCells; r++) {
        const shellMinDistSq = (r * step) * (r * step);
        if (shellMinDistSq >= bestDistSq)
            break;
        for (let dy = -r; dy <= r; dy++) {
            const absDy = dy < 0 ? -dy : dy;
            for (let dz = -r; dz <= r; dz++) {
                const absDz = dz < 0 ? -dz : dz;
                for (let dx = -r; dx <= r; dx++) {
                    const absDx = dx < 0 ? -dx : dx;
                    if (absDx < r && absDy < r && absDz < r)
                        continue;
                    const distSq = (dx * dx + dy * dy + dz * dz) * step * step;
                    if (distSq >= bestDistSq || distSq > SEARCH_RADIUS_SQ)
                        continue;
                    const cx = ox + dx * step;
                    const cy = oy + dy * step;
                    const cz = oz + dz * step;
                    // Stage 1: cheap filter — only consider free voxels.
                    // The footprint loop below will reject candidates whose
                    // center column has no ground support, so no separate
                    // down-ray probe is needed here.
                    if (!collision.isFreeAt(cx, cy, cz))
                        continue;
                    // Stage 2/3: fan rays through the xz footprint.
                    let floor = -Infinity;
                    let ceiling = Infinity;
                    let supported = true;
                    for (let i = -footCells; i <= footCells && supported; i++) {
                        const fxOff = i * step;
                        const fxOffSq = fxOff * fxOff;
                        for (let j = -footCells; j <= footCells; j++) {
                            const fzOff = j * step;
                            if (fxOffSq + fzOff * fzOff > radiusSq)
                                continue;
                            const fx = cx + fxOff;
                            const fz = cz + fzOff;
                            const down = collision.queryRay(fx, cy, fz, 0, -1, 0, RAY_MAX_DIST);
                            if (!down) {
                                supported = false;
                                break;
                            }
                            if (down.y > floor)
                                floor = down.y;
                            const up = collision.queryRay(fx, cy, fz, 0, 1, 0, RAY_MAX_DIST);
                            if (up && up.y < ceiling)
                                ceiling = up.y;
                        }
                    }
                    if (!supported)
                        continue;
                    // Cylinder vertical extent = 2 × halfHeight. Need that
                    // much room between floor and ceiling.
                    if (floor + 2 * halfHeight > ceiling)
                        continue;
                    bestDistSq = distSq;
                    out.x = cx;
                    out.y = floor;
                    out.z = cz;
                    found = true;
                }
            }
        }
    }
    return found;
};

/** Radius of the camera collision sphere (meters) */
const CAMERA_RADIUS = 0.2;
const forward$2 = new Vec3();
const right$2 = new Vec3();
const up$1 = new Vec3();
const offset$1 = new Vec3();
const spawnProbe$1 = new Vec3();
class FlyController {
    fov = 90;
    rotateDamping = DEFAULT_CONTROLLER_DAMPING;
    _position = new Vec3();
    _angles = new Vec3();
    _targetAngles = new Vec3();
    _distance = 1;
    _spawn = new SpawnState();
    _mover = new SphereMover(CAMERA_RADIUS);
    /** Optional collision for sphere collision with sliding */
    set collision(value) {
        this._mover.collision = value;
        this._mover.reset(this._position);
    }
    get collision() {
        return this._mover.collision;
    }
    onEnter(camera) {
        this.goto(camera);
        // ★★ 2026-11-05 飞行落点不许掉到「机位脚下已有的地面」之下（与行走同一把尺子）：
        //   实测冰河期保存机位 y=0.18 在地板面 0.045 上方 13cm ⇒ 半径 0.2 的球与地板体素重叠
        //   ⇒ 原「最近自由格」搜索把它挪到地板**下方 0.6m**（厅底之下），第一帧即全黑
        //   （meanLuma 0.1），再按 W 就是往虚空里飞（5s 后 y=−8.46，离地 15m）。
        //   行走侧从不犯这个错，因为它要求落点「下方有地面」；飞行无地面约束，
        //   于是给它一条下限：脚下 2.5m 内探到地面 ⇒ 落点不得低于 地面+球半径。
        //   探不到地面（本来就在空中/无碰撞体）⇒ 维持原行为，不加任何约束。
        let minY;
        const C = this.collision;
        if (C && typeof C.queryRay === 'function') {
            const hit = C.queryRay(this._position.x, this._position.y + 0.2, this._position.z, 0, -1, 0, 2.5);
            if (hit && Number.isFinite(hit.y)) minY = hit.y + CAMERA_RADIUS;
        }
        if (C &&
            findSphereSpawn(C, this._position.x, this._position.y, this._position.z, CAMERA_RADIUS, spawnProbe$1, minY)) {
            this._position.copy(spawnProbe$1);
            this._mover.reset(this._position);
        }
        this._storeSpawn();
    }
    /** 相机注视点（环绕 pivot）= position + forward × distance：保存构图的主角在这里。 */
    _lookTarget(camera) {
        if (!camera.calcFocusPoint) return null;
        const t = new Vec3();
        camera.calcFocusPoint(t);
        return t;
    }
    /** 相机水平视线单位向量（用注视点减眼睛，忽略俯仰）。 */
    _lookDir(camera) {
        const t = this._lookTarget(camera);
        if (!t) return null;
        const dx = t.x - camera.position.x;
        const dz = t.z - camera.position.z;
        const l = Math.hypot(dx, dz);
        return l > 0.2 ? { x: dx / l, z: dz / l } : null;
    }
    /** 运行时胶囊是否真的全在自由空间：轴上取 6 点（脚 → 头顶）问 isFreeAt。
     *  柱/射线判据与 isFreeAt 会不一致（实测"放得下"的柱子整轴嵌在实体里）。 */
    _capsuleFree(x, eyeY, z) {
        for (let t = 0; t <= 5; t++) {
            if (!this.collision.isFreeAt(x, eyeY - this.eyeHeight + t * 0.32, z)) return false;
        }
        return true;
    }
    update(deltaTime, inputFrame, camera) {
        const { move, rotate } = inputFrame.read();
        applyFrameRotation(this._targetAngles, rotate);
        dampAngles(this._angles, this._targetAngles, this.rotateDamping, deltaTime);
        this._step(move);
        camera.position.copy(this._position);
        camera.angles.set(this._angles.x, this._angles.y, 0);
        camera.distance = this._distance;
        camera.fov = this.fov;
    }
    onExit(_camera) {
    }
    goto(camera) {
        this._position.copy(camera.position);
        this._angles.set(camera.angles.x, camera.angles.y, 0);
        this._targetAngles.copy(this._angles);
        this._distance = camera.distance;
        this._mover.reset(this._position);
    }
    resetToSpawn(camera) {
        if (!this._spawn.has) {
            return false;
        }
        this._distance = this._spawn.restore(this._position, this._angles);
        this._targetAngles.copy(this._angles);
        this._mover.reset(this._position);
        camera.position.copy(this._position);
        camera.angles.copy(this._angles);
        camera.distance = this._distance;
        camera.fov = this.fov;
        return true;
    }
    _storeSpawn() {
        this._spawn.store(this._position, this._angles, this._distance);
    }
    _step(move) {
        setCameraBasis(this._angles, forward$2, right$2, up$1);
        setBasisOffset(offset$1, move[0], move[1], move[2], forward$2, right$2, up$1);
        this._mover.move(this._position, offset$1);
    }
}

const RAD_TO_DEG = 180 / Math.PI;
const shortestAngle = (angle) => ((angle % 360) + 540) % 360 - 180;
const smoothstep = (edge0, edge1, value) => {
    const t = math.clamp((value - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
};
const approach = (value, target, maxDelta) => {
    if (value < target) {
        return Math.min(target, value + maxDelta);
    }
    return Math.max(target, value - maxDelta);
};
const smoothTurnRate = (currentRate, angleDiff, maxTurnRate, turnGain, dt) => {
    if (dt <= 0) {
        return currentRate;
    }
    const desiredRate = math.clamp(angleDiff * turnGain, -maxTurnRate, maxTurnRate);
    const smoothing = 1 - Math.exp(-4 * turnGain * dt);
    return currentRate + (desiredRate - currentRate) * smoothing;
};
const clampTurnStep = (rate, remaining, dt) => {
    const step = rate * dt;
    if (Math.abs(remaining) < 1e-4) {
        return 0;
    }
    return Math.sign(step) === Math.sign(remaining) && Math.abs(step) > Math.abs(remaining) ?
        remaining :
        step;
};
const getYawToTarget = (dx, dz) => Math.atan2(-dx, -dz) * RAD_TO_DEG;
const getYawDiffToTarget = (dx, dz, yaw) => {
    return shortestAngle(getYawToTarget(dx, dz) - yaw);
};
const getPitchToDirection = (dirY) => {
    return Math.asin(math.clamp(dirY, -1, 1)) * RAD_TO_DEG;
};
class ProgressTracker {
    _blockedTime = 0;
    _prevDist = Infinity;
    reset() {
        this._blockedTime = 0;
        this._prevDist = Infinity;
    }
    update(distance, dt, blockedSpeed, blockedDuration, active = true) {
        if (active && this._prevDist !== Infinity && dt > 0) {
            const speed = (this._prevDist - distance) / dt;
            if (speed < blockedSpeed) {
                this._blockedTime += dt;
                if (this._blockedTime >= blockedDuration) {
                    this._prevDist = distance;
                    return true;
                }
            }
            else {
                this._blockedTime = 0;
            }
        }
        this._prevDist = distance;
        return false;
    }
}

const DEG_TO_RAD = Math.PI / 180;
/** Target-space radius to keep visible at the stopping distance */
const STOP_VIEW_RADIUS = 0.75;
/** Minimum standoff from the target */
const MIN_STOP_DIST = 0.75;
/** Maximum standoff from the target */
const MAX_STOP_DIST = 4.0;
/** Distance from the standoff point below which arrival can complete */
const ARRIVAL_EPSILON = 0.03;
/** Forward speed below which arrival can complete */
const ARRIVAL_SPEED = 0.05;
/** Converts remaining standoff distance to final approach speed */
const ARRIVAL_RATE = 1.75;
/** Minimum progress speed (m/s) to not count as blocked */
const BLOCKED_SPEED$1 = 0.25;
/** Seconds of continuous low-progress before stopping the flight */
const BLOCKED_DURATION$1 = 0.5;
const toTarget = new Vec3();
const forward$1 = new Vec3();
const postTurnAngles = new Vec3();
const getStopDistance = (fov) => {
    const halfFov = math.clamp(fov, 15, 120) * DEG_TO_RAD * 0.5;
    return math.clamp(STOP_VIEW_RADIUS / Math.tan(halfFov), MIN_STOP_DIST, MAX_STOP_DIST);
};
/**
 * Generates synthetic move/rotate input to auto-fly toward a target position.
 */
class FlySource {
    /**
     * Forward input scale (matches InputController.moveSpeed).
     */
    flySpeed = 4;
    /**
     * Maximum pitch/yaw turn rate in degrees per second.
     */
    maxTurnRate = 180;
    /**
     * Proportional gain mapping angular error (degrees) to desired turn rate.
     */
    turnGain = 4;
    /**
     * Maximum forward acceleration in meters per second squared.
     */
    moveAcceleration = 6;
    /**
     * Maximum forward braking in meters per second squared.
     */
    moveDeceleration = 8;
    /**
     * Callback fired when an auto-flight completes or is cancelled.
     */
    onComplete = null;
    _target = null;
    _yawRate = 0;
    _pitchRate = 0;
    _speed = 0;
    _progress = new ProgressTracker();
    _speedMul = 1;
    get isActive() {
        return this._target !== null;
    }
    /**
     * Begin auto-flying toward a world-space target position.
     *
     * @param target - The destination.
     * @param speedMul - Forward-speed multiplier (mirrors gaming-controls
     * shift/ctrl: 4 for boost, 0.25 for slow). Defaults to 1.
     */
    navigateTo(target, speedMul = 1) {
        const wasFlying = this._target !== null;
        if (!this._target) {
            this._target = new Vec3();
        }
        this._target.copy(target);
        this._speedMul = speedMul;
        if (!wasFlying) {
            this._yawRate = 0;
            this._pitchRate = 0;
            this._speed = 0;
        }
        this._progress.reset();
    }
    /**
     * Cancel any active auto-flight.
     */
    cancel() {
        if (this._target) {
            this._target = null;
            this._yawRate = 0;
            this._pitchRate = 0;
            this._speed = 0;
            this._progress.reset();
            this.onComplete?.();
        }
    }
    /**
     * Compute fly deltas and append them to the frame. Must be called before
     * the camera controller reads the frame.
     *
     * @param dt - Frame delta time in seconds.
     * @param camera - The current camera state (read-only).
     * @param frame - The shared CameraFrame to append deltas to.
     */
    update(dt, camera, frame) {
        if (!this._target)
            return;
        const target = this._target;
        const cameraPosition = camera.position;
        const cameraAngles = camera.angles;
        toTarget.sub2(target, cameraPosition);
        const dist = toTarget.length();
        const stopDistance = getStopDistance(camera.fov);
        const remainingDist = dist - stopDistance;
        const activeRemainingDist = Math.max(0, remainingDist);
        if (activeRemainingDist <= ARRIVAL_EPSILON && this._speed <= ARRIVAL_SPEED) {
            this.cancel();
            return;
        }
        if (dt <= 0) {
            return;
        }
        const invDist = 1 / dist;
        const dirX = toTarget.x * invDist;
        const dirY = toTarget.y * invDist;
        const dirZ = toTarget.z * invDist;
        const yawDiff = getYawDiffToTarget(toTarget.x, toTarget.z, cameraAngles.y);
        const pitchDiff = getPitchToDirection(dirY) - cameraAngles.x;
        this._yawRate = smoothTurnRate(this._yawRate, yawDiff, this.maxTurnRate, this.turnGain, dt);
        this._pitchRate = smoothTurnRate(this._pitchRate, pitchDiff, this.maxTurnRate, this.turnGain, dt);
        const yawStep = clampTurnStep(this._yawRate, yawDiff, dt);
        const pitchStep = clampTurnStep(this._pitchRate, pitchDiff, dt);
        this._yawRate = yawStep / dt;
        this._pitchRate = pitchStep / dt;
        // FlyController applies: _angles += [-rotateY, -rotateX, 0]
        frame.deltas.rotate.append([-yawStep, -pitchStep, 0]);
        postTurnAngles.set(cameraAngles.x + pitchStep, cameraAngles.y + yawStep, 0);
        setCameraForward(postTurnAngles, forward$1);
        const alignment = math.clamp(forward$1.x * dirX + forward$1.y * dirY + forward$1.z * dirZ, 0, 1);
        const alignmentScale = smoothstep(0.05, 0.95, alignment);
        const brakeSpeed = Math.sqrt(2 * this.moveDeceleration * activeRemainingDist);
        const arrivalSpeed = activeRemainingDist * ARRIVAL_RATE;
        const maxSpeed = Math.min(this.flySpeed * this._speedMul, brakeSpeed, arrivalSpeed);
        if (maxSpeed > this._speed) {
            this._speed = approach(this._speed, maxSpeed, this.moveAcceleration * alignmentScale * dt);
        }
        else {
            this._speed = approach(this._speed, maxSpeed, this.moveDeceleration * dt);
        }
        const arrivalMove = activeRemainingDist * (1 - Math.exp(-ARRIVAL_RATE * dt));
        const moveDist = Math.min(this._speed * dt, arrivalMove);
        if (moveDist > 0) {
            frame.deltas.move.append([0, 0, moveDist]);
        }
        // Only treat low progress as blocked once the camera is substantially
        // facing the target; otherwise a large turn-in-place would cancel early.
        if (this._progress.update(dist, dt, BLOCKED_SPEED$1, BLOCKED_DURATION$1, alignment > 0.5 && this._speed > BLOCKED_SPEED$1)) {
            this.cancel();
        }
    }
}

const p = new Pose();
class OrbitController {
    controller;
    fov = 90;
    /**
     * ★ 2026-10-31 速度倍率（父页滑块）：playcanvas OrbitController 没有速度字段，
     *   旋转/平移/缩放全部由输入增量驱动 ⇒ 在这里把增量乘上倍率（不影响阻尼手感）。
     *   walk/fly 的速度在各自的 Source 上，由 m06.setSpeed 一并设置。
     */
    speed = 1;
    /** 缩放用的临时 frame 包装（避免改动共享 frame 的原始增量） */
    _scaledFrame = {
        read: () => {
            const { move, rotate } = this._rawFrame.read();
            const k = this.speed;
            return { move: [move[0] * k, move[1] * k, move[2] * k], rotate: [rotate[0] * k, rotate[1] * k, rotate[2] * k] };
        }
    };
    constructor() {
        this.controller = new OrbitController$1();
        this.controller.zoomRange = new Vec2(0.01, Infinity);
        this.controller.pitchRange = new Vec2(-90, 90);
        this.controller.rotateDamping = DEFAULT_CONTROLLER_DAMPING;
        this.controller.moveDamping = DEFAULT_CONTROLLER_DAMPING;
        this.controller.zoomDamping = DEFAULT_CONTROLLER_DAMPING;
    }
    onEnter(camera) {
        this._attach(camera);
    }
    update(deltaTime, inputFrame, camera) {
        let pose;
        if (this.speed !== 1 && inputFrame) {
            this._rawFrame = inputFrame;
            pose = this.controller.update(this._scaledFrame, deltaTime);
        }
        else {
            pose = this.controller.update(inputFrame, deltaTime);
        }
        camera.position.copy(pose.position);
        camera.angles.copy(pose.angles);
        camera.distance = pose.distance;
        camera.fov = this.fov;
    }
    onExit(_camera) {
    }
    goto(camera) {
        this.fov = camera.fov;
        this._attach(camera);
    }
    _attach(camera) {
        p.position.copy(camera.position);
        p.angles.copy(camera.angles);
        // ★ 2026-11-05 环绕 zoom 上下限按**当前场景尺度**给，废除 (0.01, ∞)：
        //   实测冰河期连续滚轮把 distance 缩到 0 ⇒ 相机正好落进包围盒中心（厅上方 7.6m 的空中），
        //   画面瞬间失焦；反向放大则一步把模型丢没。下限=人体尺度，上限=场景尺度×2.5。
        //   ★★ 上限必须再与「进来的距离」取 max：#93 把取景盒从虚胖立方收到内容盒后
        //   halfLen 会变小，若只按 halfLen×2.5 封顶，会把策展人保存的远机位**悄悄拉近**
        //   （构图被改，属降级）。保存机位永远优先，上限只约束用户此后的滚轮外扩。
        const _sb = window.__wbSceneBound;
        const _half = (_sb && _sb.halfExtents) ? Math.max(1, _sb.halfExtents.length()) : 0;
        // ★ 2026-11-06（对齐官方滚轮手感）：官方 zoomRange=(0.01, ∞)，我们此前 (0.6, half*2.5) 太窄
        //   ⇒ 近处看不到细节、远处一步就到底。保留"防塌/防丢"的兜底，但把量级放回官方附近：
        //   下界 0.1m（远离 0 就不会像旧 bug 那样钻进包围盒中心失焦），
        //   上界 6×half（42.7m 的场景≈256m，仍看得见模型，不会一步丢没）。
        const _lo = 0.1;
        const _hi = _half ? Math.max(20, _half * 6, camera.distance || 0) : Infinity;
        this.controller.zoomRange = new Vec2(_lo, _hi);
        p.distance = Math.min(Math.max(camera.distance, _lo), _hi);
        this.controller.attach(p, false);
    }
}

const FIXED_DT = 1 / 60;
const MAX_SUBSTEPS = 10;
/**
 * 沿「保存镜头的视线方向」往前找第一个能站住的柱子。
 *
 * Why：海报机位常是贴着店面、甚至站在建筑体块里拍的（实测刘祠堂背：机位 x=-2.14，
 * 街道中心 x≈7 ⇒ 那一柱从 0.37 到 3m+ 全实心）。这时"原地站"不可能，而横向环搜会
 * 飘到别处。用户保存的是**一条视线** ⇒ 最合直觉的落点是视线与可站地面的第一个交点。
 */
function findSpawnAlongView(collision, cam, dir, halfHeight, out) {
    if (!dir) return false;
    const stepY = halfHeight * 2;
    const eye = stepY - 0.2;                       // hover 0.2 + eye 1.3
    for (let d = 0; d <= 80; d += 1) {
        const x = cam.x + dir.x * d;
        const z = cam.z + dir.z * d;
        // ★ 逐层往下穿：这台街上空挂着成排装饰（实测从上方打射线先命中的是装饰顶棚，
        //   于是"同层"判据把整条视线全拒了）。命中面若头顶不够胶囊高 ⇒ 判为遮挡层，
        //   从它下方 0.25m 续探，直到找到真正站得住的那一层（最多 4 层）。
        let from = cam.y + 2;
        for (let layer = 0; layer < 4; layer++) {
            const h = collision.queryRay(x, from, z, 0, -1, 0, 30);
            if (!h) break;
            if (h.y > cam.y + 0.5 || h.y < cam.y - 8) break;      // 天上/过深空腔：这条线放弃
            const up = collision.queryRay(x, h.y + 0.3, z, 0, 1, 0, stepY + 0.4);
            const tall = !up || up.y - h.y >= stepY;
            if (tall) {
                let free = true;
                for (let t = 0; t <= 5; t++) {
                    if (!collision.isFreeAt(x, h.y + eye - 1.3 + t * 0.32, z)) { free = false; break; }
                }
                if (free) { out.set(x, h.y, z); return true; }
            }
            from = h.y - 0.25;
        }
    }
    return false;
}

/**
 * 兜底出生点：相机在网格外/高空（showcase 自动取景常在场景外几十米）时，
 * 从相机位置沿竖直方向找不到落点 ⇒ 玩家会一直自由落体。改为从碰撞网格中心
 * 及其四周找一块"胶囊放得下"的地面。
 */
function findFallbackSpawn(collision, halfHeight, radius, out) {
    const res = collision.voxelResolution;
    const gx = collision.gridMinX;
    const gz = collision.gridMinZ;
    if (!res || typeof gx !== 'number' || typeof gz !== 'number') {
        return false;
    }
    const w = collision.numVoxelsX * res;
    const hgt = collision.numVoxelsY * res;
    const dep = collision.numVoxelsZ * res;
    const cx = gx + w * 0.5;
    const cz = gz + dep * 0.5;
    const topY = collision.gridMinY + hgt - 1;
    const r = Math.max(2, Math.min(w, dep) * 0.2);
    const cands = [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r], [r, r], [-r, -r], [r, -r], [-r, r]];
    for (const [ox, oz] of cands) {
        if (findCylinderSpawn(collision, cx + ox, topY, cz + oz, halfHeight, radius, out)) {
            return true;
        }
    }
    return false;
}
/** Pre-allocated push-out vector for capsule collision */
const out = { x: 0, y: 0, z: 0 };
const v = new Vec3();
const d = new Vec3();
const forward = new Vec3();
const right$1 = new Vec3();
const moveStep = [0, 0, 0];
const offset = new Vec3();
const spawnProbe = new Vec3();
/**
 * First-person camera controller with spring-damper suspension over collision terrain.
 *
 * Movement is constrained to the horizontal plane (XZ) relative to the camera yaw.
 * Vertical positioning uses a spring-damper system that hovers the capsule above the
 * collision surface, filtering out terrain noise for smooth camera motion. Capsule
 * collision handles walls and obstacles. When airborne, normal gravity applies.
 */
class WalkController {
    /** 相机注视点（环绕 pivot）= position + forward × distance：保存构图的主角在这里。 */
    _lookTarget(camera) {
        if (!camera.calcFocusPoint) return null;
        const t = new Vec3();
        camera.calcFocusPoint(t);
        return t;
    }
    /** 相机水平视线单位向量（注视点减眼睛，忽略俯仰）。 */
    _lookDir(camera) {
        const t = this._lookTarget(camera);
        if (!t) return null;
        const dx = t.x - camera.position.x;
        const dz = t.z - camera.position.z;
        const l = Math.hypot(dx, dz);
        return l > 0.2 ? { x: dx / l, z: dz / l } : null;
    }
    /** 运行时胶囊是否真的全在自由空间：轴上取 6 点（脚 → 头顶）问 isFreeAt。 */
    _capsuleFree(x, eyeY, z) {
        for (let t = 0; t <= 5; t++) {
            if (!this.collision.isFreeAt(x, eyeY - this.eyeHeight + t * 0.32, z)) return false;
        }
        return true;
    }
    /**
     * Optional collision for capsule collision with sliding
     */
    collision = null;
    /**
     * Field of view in degrees for walk mode.
     */
    fov = 90;
    /**
     * Total capsule height in meters (default: human proportion)
     */
    capsuleHeight = 1.5;
    /**
     * Capsule radius in meters
     */
    capsuleRadius = 0.2;
    /**
     * Camera height from the bottom of the capsule in meters
     */
    eyeHeight = 1.3;
    /**
     * Gravity acceleration in m/s^2
     */
    gravity = 9.8;
    /**
     * Jump velocity in m/s
     */
    jumpSpeed = 4;
    /**
     * Movement speed in m/s when grounded
     */
    moveGroundSpeed = 7;
    /**
     * Movement speed in m/s when in the air (for air control)
     */
    moveAirSpeed = 1;
    /**
     * Rotation damping factor (0 = no damping, 1 = full damping)
     */
    rotateDamping = DEFAULT_CONTROLLER_DAMPING;
    /**
     * Velocity damping factor when grounded (0 = no damping, 1 = full damping)
     */
    velocityDampingGround = 0.99;
    /**
     * Velocity damping factor when in the air (0 = no damping, 1 = full damping)
     */
    velocityDampingAir = 0.998;
    /**
     * Target clearance from capsule bottom to ground surface in meters.
     * The capsule hovers this far above terrain to avoid bouncing on noisy surfaces.
     */
    hoverHeight = 0.2;
    /**
     * Spring stiffness for ground-following suspension (higher = stiffer tracking).
     */
    springStiffness = 800;
    /**
     * Damping coefficient for ground-following suspension.
     * Critical damping is approximately 2 * sqrt(springStiffness).
     */
    springDamping = 57;
    /**
     * Maximum downward raycast distance to search for ground below the capsule.
     */
    groundProbeRange = 1.0;
    _position = new Vec3();
    _prevPosition = new Vec3();
    _angles = new Vec3();
    _targetAngles = new Vec3();
    _distance = 1;
    _spawn = new SpawnState();
    _spawnGrounded = false;
    _velocity = new Vec3();
    /** 世界底闸门状态：连续自由落体计时 + 上一个确实着地的位置 */
    _fallTime = 0;
    _lastSafe = new Vec3();
    _hasLastSafe = false;
    _pendingMove = [0, 0, 0];
    _accumulator = 0;
    _grounded = false;
    _jumping = false;
    _jumpHeld = false;
    onEnter(camera) {
        // ★★ 2026-11-20（用户实锤：进步行后点地面不走/光圈乱跑）：
        //   老模型没有保存机位时，进入前的 orbit 可能**仰视**（实测 angles.x=+16.5°），
        //   walk 直接继承该俯仰 ⇒ 点画面下方时射线仍朝上，碰撞打空 → 无 navigateTo。
        //   进入步行时把俯仰钳到 [-45°, +5°]：允许低头看地面，禁止仰视天花板。
        try {
            const _MAX_UP = 5, _MAX_DOWN = -45;
            if (camera && camera.angles) {
                if (camera.angles.x > _MAX_UP) camera.angles.x = _MAX_UP;
                else if (camera.angles.x < _MAX_DOWN) camera.angles.x = _MAX_DOWN;
            }
        } catch (_e) { /* 角度钳制失败不影响进入 */ }
        this.goto(camera);
        if (this.collision) {
            // Spawn is scoped to this walk-mode entry; reset so a stale spawn
            // from a previous entry can't be restored if this entry fails.
            this._spawn.clear();
            // Treat the walk capsule as a tight-superset cylinder for spawn.
            // The carve was produced with a separable XYZ dilation (flat ends,
            // no hemispheres), so cylinder math matches the data exactly.
            // Include `hoverHeight` in the height so the ceiling-clearance
            // check accounts for the placed capsule's full vertical envelope:
            // foot sits at `floor + hoverHeight`, head at `floor + hoverHeight
            // + capsuleHeight`.
            const _half = (this.capsuleHeight + this.hoverHeight) * 0.5;
            // ★ 落点搜索中心搬到「相机正下方的可见地面」：官方按相机点做 ±5m 三维格点搜索，
            //   而点云只扫到表面、街面以下是**未观测空腔**（对碰撞体而言是自由空间），
            //   于是最近的合法落点常在地下 ⇒ 一进行走就沉到地里（用户实测刘祠堂背）。
            //   以可见地面为中心后：① 落点必然贴着看得见的街面；② 第 0 格即命中，
            //   把"整个 ±5m 立方 × 每候选 25 列双向射线"的搜索缩掉，切换耗时同步下降。
            let _ox = camera.position.x;
            let _oy = camera.position.y;
            let _oz = camera.position.z;
            // ★★ 用户定稿口径：**保存过镜头 ⇒ 行走就站在保存机位的 XZ 上**，水平一律不动，
            //   只把眼睛抬到脚下地面之上；该点胶囊若嵌在实体里，只允许沿**竖直方向**往上
            //   抬到自由（最多 +2.4m）。旧实现拿"能不能站住"当理由横向搜索，实测把人放到
            //   77m 外的网格中心（=建筑体块里）⇒ 用户看到"人凭空跑到模型中间"。
            const _eye = this.hoverHeight + this.eyeHeight;
            // 起跳点抬到相机上方 2m：机位常正好贴在路面上（实测 y=0.37 而命中也是 0.37），
            // 从表面处起跳会命中皮肤底面 ⇒ 地面基准取错。
            const _f0 = this.collision.queryRay(_ox, _oy + 2, _oz, 0, -1, 0, 22);
            let _ok = false;
            if (_f0) {
                for (let i = 0; i <= 8; i++) {
                    const _ey = _f0.y + _eye + i * 0.3;
                    if (this._capsuleFree(_ox, _ey, _oz)) {
                        spawnProbe.set(_ox, _ey - _eye, _oz);
                        _ok = true;
                        break;
                    }
                }
            }
            // ② 机位在墙里/楼里 ⇒ 沿保存镜头的视线往前走，站到"你看的那个东西"上
            if (!_ok) {
                const _ld = this._lookDir(camera);
                const _ft = this._lookTarget(camera);
                const _ff = _ft ? this.collision.queryRay(_ft.x, _ft.y + 2, _ft.z, 0, -1, 0, 26) : null;
                _ok = findSpawnAlongView(this.collision, camera.position, _ld, _half, spawnProbe);
                void _ff;
            }
            // ③ 视线上也没有 ⇒ 才退回官方就近搜索
            if (!_ok) {
                if (_f0) _oy = _f0.y + _half * 0.9;
                _ok = findCylinderSpawn(this.collision, _ox, _oy, _oz, _half, this.capsuleRadius, spawnProbe);
            }
            if (_ok && _f0 && spawnProbe.y < _f0.y - 0.5) _ok = false;
            if (!_ok) _ok = findFallbackSpawn(this.collision, _half, this.capsuleRadius, spawnProbe);
            if (_ok) {
                // spawnProbe is the floor world position the cylinder rests
                // on. Eye sits hoverHeight + eyeHeight above the floor.
                this._position.set(spawnProbe.x, spawnProbe.y + this.hoverHeight + this.eyeHeight, spawnProbe.z);
                this._grounded = true;
                this._velocity.y = 0;
                this._storeSpawn();
            }
            this._prevPosition.copy(this._position);
        }
    }
    update(deltaTime, inputFrame, camera) {
        const { move, rotate } = inputFrame.read();
        // apply rotation at display rate for responsive mouse look
        applyFrameRotation(this._targetAngles, rotate);
        dampAngles(this._angles, this._targetAngles, this.rotateDamping, deltaTime);
        // accumulate movement input so frames without a physics step don't lose input
        this._pendingMove[0] += move[0];
        this._pendingMove[1] = this._pendingMove[1] || move[1];
        this._pendingMove[2] += move[2];
        this._accumulator = Math.min(this._accumulator + deltaTime, MAX_SUBSTEPS * FIXED_DT);
        const numSteps = Math.floor(this._accumulator / FIXED_DT);
        if (numSteps > 0) {
            const invSteps = 1 / numSteps;
            moveStep[0] = this._pendingMove[0] * invSteps;
            moveStep[1] = this._pendingMove[1];
            moveStep[2] = this._pendingMove[2] * invSteps;
            for (let i = 0; i < numSteps; i++) {
                this._prevPosition.copy(this._position);
                this._step(FIXED_DT, moveStep);
                this._accumulator -= FIXED_DT;
            }
            this._pendingMove[0] = 0;
            this._pendingMove[1] = 0;
            this._pendingMove[2] = 0;
        }
        const alpha = this._accumulator / FIXED_DT;
        camera.position.lerp(this._prevPosition, this._position, alpha);
        camera.angles.set(this._angles.x, this._angles.y, 0);
        camera.distance = this._distance;
        camera.fov = this.fov;
    }
    _step(dt, move) {
        // ground probe: cast a ray downward to find the terrain surface
        const groundY = this._probeGround(this._position);
        const hasGround = groundY !== null;
        // ★★ 2026-11-05 世界底闸门（防"无限下坠"这一类，不是掩盖根因）：
        //   `_probeGround` 只向脚下探 groundProbeRange(1.0m)，一旦掉到地板板底/网格之外，
        //   就永远探不到地面 ⇒ 重力一直累加，实测冰河期 20s 内掉到 y=−1081m、屏幕全黑。
        //   根因（碰撞体没覆盖可见厅）已在生成侧修掉；这里补的是**任何模型都不该出现的**
        //   不可恢复状态：持续自由落体超过 2s 或落到网格底界以下 ⇒ 回到上一个确实着地的位置。
        if (hasGround) {
            this._fallTime = 0;
        }
        else {
            this._fallTime += dt;
            const _C = this.collision;
            const _belowGrid = !!(_C && typeof _C.gridMinY === 'number'
                && this._position.y - this.eyeHeight < _C.gridMinY);
            if (this._fallTime > 2 || _belowGrid) {
                if (this._hasLastSafe) {
                    this._position.copy(this._lastSafe);
                    this._prevPosition.copy(this._position);
                    this._velocity.set(0, 0, 0);
                    this._fallTime = 0;
                    this._grounded = true;
                }
                else if (_belowGrid) {
                    // 从没着地过（进场就在网格外）：停止下坠，避免一路掉出世界
                    this._velocity.y = 0;
                }
            }
        }
        // jump (require release before re-triggering)
        if (this._velocity.y < 0) {
            this._jumping = false;
        }
        if (move[1] && !this._jumping && this._grounded && !this._jumpHeld) {
            this._jumping = true;
            this._velocity.y = this.jumpSpeed;
            this._grounded = false;
        }
        this._jumpHeld = !!move[1];
        // vertical force: spring-damper when ground is detected, gravity when airborne
        if (hasGround && !this._jumping) {
            const targetY = groundY + this.hoverHeight + this.eyeHeight;
            const displacement = this._position.y - targetY;
            if (displacement > 0.1) {
                // well above target (jump/ledge): freefall, snap to rest height on arrival
                this._velocity.y -= this.gravity * dt;
                const nextY = this._position.y + this._velocity.y * dt;
                if (nextY <= targetY) {
                    this._position.y = targetY;
                    this._velocity.y = 0;
                }
                this._grounded = false;
            }
            else {
                // at or near target (walking/slopes): spring tracks terrain
                const springForce = -this.springStiffness * displacement - this.springDamping * this._velocity.y;
                this._velocity.y += springForce * dt;
                this._grounded = true;
            }
            if (this._grounded) {
                // 记一次"确实站在地上"的位置，供世界底闸门回退
                this._lastSafe.set(this._position.x, targetY, this._position.z);
                this._hasLastSafe = true;
            }
        }
        else {
            this._velocity.y -= this.gravity * dt;
            this._grounded = false;
        }
        // move
        setYawBasis(this._angles.y, forward, right$1);
        setBasisOffset(offset, move[0], 0, move[2], forward, right$1, Vec3.UP);
        this._velocity.add(offset.mulScalar(this._grounded ? this.moveGroundSpeed : this.moveAirSpeed));
        const dampFactor = this._grounded ? this.velocityDampingGround : this.velocityDampingAir;
        const alpha = damp(dampFactor, dt);
        this._velocity.x = math.lerp(this._velocity.x, 0, alpha);
        this._velocity.z = math.lerp(this._velocity.z, 0, alpha);
        this._position.add(v.copy(this._velocity).mulScalar(dt));
        // capsule collision: walls, ceiling, and fallback floor contact
        this._checkCollision(this._position, d);
    }
    onExit(_camera) {
        // nothing to clean up
    }
    /**
     * Teleport the controller to a given camera state (used for transitions).
     *
     * @param camera - The camera state to jump to.
     */
    goto(camera) {
        // position
        this._position.copy(camera.position);
        this._prevPosition.copy(this._position);
        // angles (clamp pitch to avoid gimbal lock)
        this._angles.set(camera.angles.x, camera.angles.y, 0);
        this._targetAngles.copy(this._angles);
        this._distance = camera.distance;
        // reset velocity and state
        this._resetMotion();
    }
    /**
     * Reset the controller to the spawn pose captured on the last walk-mode entry.
     *
     * @param camera - Camera state to update with the spawn pose.
     * @returns True if a spawn pose was available.
     */
    resetToSpawn(camera) {
        if (!this._spawn.has) {
            return false;
        }
        this._distance = this._spawn.restore(this._position, this._angles);
        this._prevPosition.copy(this._position);
        this._targetAngles.copy(this._angles);
        this._resetMotion();
        this._grounded = this._spawnGrounded;
        camera.position.copy(this._position);
        camera.angles.copy(this._angles);
        camera.distance = this._distance;
        camera.fov = this.fov;
        return true;
    }
    _storeSpawn() {
        this._spawn.store(this._position, this._angles, this._distance);
        this._spawnGrounded = this._grounded;
    }
    _resetMotion() {
        this._velocity.set(0, 0, 0);
        this._grounded = false;
        this._jumping = false;
        this._jumpHeld = false;
        this._pendingMove[0] = 0;
        this._pendingMove[1] = 0;
        this._pendingMove[2] = 0;
        this._accumulator = 0;
    }
    /**
     * Cast multiple rays downward to find the average ground surface height.
     * Uses 5 rays (center + 4 cardinal at capsule radius) to spatially filter
     * noisy collision heights, giving the spring a smoother target.
     *
     * @param pos - Eye position in PlayCanvas world space.
     * @returns Average ground surface Y in PlayCanvas space, or null if no ground found.
     */
    _probeGround(pos) {
        if (!this.collision)
            return null;
        const oy = pos.y - this.eyeHeight;
        const r = this.capsuleRadius;
        const range = this.groundProbeRange;
        let totalY = 0;
        let hitCount = 0;
        for (let i = 0; i < 5; i++) {
            let ox = pos.x;
            let oz = pos.z;
            if (i === 1)
                ox -= r;
            else if (i === 2)
                ox += r;
            else if (i === 3)
                oz += r;
            else if (i === 4)
                oz -= r;
            const hit = this.collision.queryRay(ox, oy, oz, 0, -1, 0, range);
            if (hit) {
                totalY += hit.y;
                hitCount++;
            }
        }
        return hitCount > 0 ? totalY / hitCount : null;
    }
    /**
     * Check for capsule collision and apply push-out displacement.
     * Handles walls, ceiling hits, and fallback floor contact when airborne.
     *
     * @param pos - Eye position in PlayCanvas world space.
     * @param disp - Pre-allocated vector to receive the collision push-out displacement.
     */
    _checkCollision(pos, disp) {
        const center = pos.y - this.eyeHeight + this.capsuleHeight * 0.5;
        const half = this.capsuleHeight * 0.5 - this.capsuleRadius;
        if (this.collision.queryCapsule(pos.x, center, pos.z, half, this.capsuleRadius, out)) {
            disp.set(out.x, out.y, out.z);
            pos.add(disp);
            // ceiling collision: cancel upward velocity
            if (disp.y < 0 && this._velocity.y > 0) {
                this._velocity.y = 0;
            }
            // airborne floor collision: transition to grounded as a fallback safety net
            if (!this._grounded && disp.y > 0 && this._velocity.y < 0) {
                this._velocity.y = 0;
                this._grounded = true;
            }
        }
    }
}

/** XZ distance below which the walker considers itself arrived (地面目标) */
const ARRIVAL_DIST = 0.5;
/** ★ 2026-10-31 受阻自动绕行：每次受阻向一侧偏转的角度 / 持续时间 / 最多尝试次数 */
const DETOUR_DEG = 35;
const DETOUR_SEC = 0.8;
const DETOUR_MAX_TRIES = 3;
/** 目标近于这个距离时不做绕行（点墙 = 想走到墙边停住，绕过去是错的） */
const DETOUR_MIN_DIST = 3;
/** ★ 预判避障参数（用户规则：提前绕开即将触碰的障碍，不许"撞上才停"） */
const AVOID_PROBE_DIST = 1.4;     // 前向探测距离（米）
const AVOID_HALF_WIDTH = 0.3;     // 探测走廊半宽（胶囊半径 0.2 + 余量）
const AVOID_ANGLES = [18, -18, 36, -36, 54, -54, 72, -72, 90, -90];
const AVOID_RATE = 220;           // 偏转角平滑速度（度/秒）
/**
 * 墙面目标的到达半径（米）= 停距。标准取「运行时胶囊半径 0.2 + 10cm 余量」：
 * 点击墙体表面后停在墙前 0.3m，既不贴脸（贴脸时 0.2 胶囊已顶墙、视线里全是墙面像素），
 * 也不至于退太远显得「点了没反应」。地面目标维持 ARRIVAL_DIST（走到点附近即可）。
 */
const WALL_STANDOFF = 0.3;
/** 判墙阈值：|n.y| < cos45° ⇒ 坡度 > 45°（不可站立的立面），按墙处理 */
const WALL_NORMAL_Y = 0.7071067811865476;
/** Minimum XZ speed (m/s) to not count as blocked */
const BLOCKED_SPEED = 0.6;
/** Seconds of continuous low-progress before stopping the walk */
const BLOCKED_DURATION = 0.2;
/**
 * Generates synthetic move/rotate input to auto-walk toward a target position.
 *
 * Designed to feed into WalkController's existing update path so there is no
 * duplicated physics. Each frame it appends yaw-rotation and forward-movement
 * deltas to the shared CameraFrame, and monitors arrival / blocked conditions.
 */
class WalkSource {
    /**
     * Forward input scale (matches InputController.moveSpeed for consistent
     * speed with regular WASD walking).
     */
    walkSpeed = 4;
    /**
     * Maximum yaw turn rate in degrees per second.
     */
    maxTurnRate = 192;
    /**
     * Proportional gain mapping yaw error (degrees) to desired turn rate.
     * Below maxTurnRate / turnGain degrees the turn rate scales linearly;
     * above that it is capped at maxTurnRate. The rate filter is
     * automatically critically damped so there is no overshoot.
     */
    turnGain = 5;
    /**
     * Callback fired when an auto-walk completes (arrival or obstacle).
     */
    onComplete = null;
    _target = null;
    _arrivalDist = ARRIVAL_DIST;
    _yawRate = 0;
    _progress = new ProgressTracker();
    _speedMul = 1;
    /** 上一次 update 到目标的水平距离（米），用于末段限速 */
    _lastXzDist = null;
    /** 上一次 update 实测的行进距离（米）——自校准步长，不依赖任何速度常数 */
    _lastMoved = 0;
    /** 绕行状态：剩余绕行时间 / 偏向（+1 右 / -1 左）/ 已交换次数 */
    _detour = 0;
    _detourSide = 1;
    _detourCount = 0;
    _detourFromDist = 0;
    /** 受阻判定：连续"推不动"的累计时间 / 上一帧下发的步长 */
    _stallTime = 0;
    _lastInput = 0;
    /** 预判避障：已应用的偏转角（度，平滑值）/ 目标偏转角 / 上次成功方向 */
    _avoid = 0;
    _avoidTarget = 0;
    _avoidSign = 1;
    /** 碰撞体引用（m06 在构造后注入；没有就退化成"撞上再绕"） */
    collision = null;
    /** A* 路径（m28-walk-nav 规划后注入）：世界坐标路点，逐段推进 */
    _path = null;
    _pathIndex = 0;
    /** true = 部分路径（目标完全封死，走到最近可达处就停） */
    _pathPartial = false;
    get isActive() {
        return this._target !== null;
    }
    /**
     * Begin auto-walking toward a world-space target position.
     *
     * @param target - The destination (XZ used for navigation).
     * @param speedMul - Forward-speed multiplier (mirrors gaming-controls
     * shift/ctrl: 2 for run, 0.5 for crawl). Defaults to 1.
     */
    navigateTo(target, speedMul = 1, normal = null) {
        if (!this._target) {
            this._target = new Vec3();
        }
        this._target.copy(target);
        this._speedMul = speedMul;
        // ★ 墙面按停距到达（0.3m），地面仍按 ARRIVAL_DIST（0.5m）。法线由点选射线给出。
        this._arrivalDist = (normal && Math.abs(normal.y) < WALL_NORMAL_Y) ? WALL_STANDOFF : ARRIVAL_DIST;
        this._progress.reset();
        this._lastXzDist = null;
        this._lastMoved = 0;
        this._detour = 0;
        this._detourSide = 1;
        this._detourCount = 0;
        this._avoid = 0;
        this._avoidTarget = 0;
        this._stallTime = 0;
        this._lastInput = 0;
        this._path = null;
        this._pathIndex = 0;
        this._pathPartial = false;
    }
    /**
     * 注入 A* 规划出的路点（世界坐标数组 [[x,y,z], ...]，含终点）。
     * 只负责"朝哪一个点走"，到达/受阻/末段限速仍按最终目标算。
     */
    setPath(points) {
        if (!Array.isArray(points) || points.length === 0) {
            this._path = null;
            this._pathIndex = 0;
            return;
        }
        this._path = points.map((p) => new Vec3(p[0], p[1], p[2]));
        this._pathPartial = !!points.partial;
        this._pathIndex = 0;
    }
    /**
     * Cancel any active auto-walk.
     */
    cancel() {
        if (this._target) {
            this._target = null;
            this._arrivalDist = ARRIVAL_DIST;
            this._yawRate = 0;
            this._progress.reset();
            this._lastXzDist = null;
            this._lastMoved = 0;
            this._detour = 0;
            this._avoid = 0;
            this._avoidTarget = 0;
            this._path = null;
            this._pathIndex = 0;
            this._pathPartial = false;
            this.onComplete?.();
        }
    }
    /**
     * Compute walk deltas and append them to the frame. Must be called
     * before* the camera controller reads the frame.
     *
     * @param dt - Frame delta time in seconds.
     * @param camera - The current camera state (read-only).
     * @param frame - The shared CameraFrame to append deltas to.
     */
    update(dt, camera, frame) {
        if (!this._target)
            return;
        const target = this._target;
        const cameraPosition = camera.position;
        const cameraAngles = camera.angles;
        const dxT = target.x - cameraPosition.x;
        const dzT = target.z - cameraPosition.z;
        const xzDist = Math.sqrt(dxT * dxT + dzT * dzT);
        // ★ 路径跟随：朝当前路点走，进入 1m 就推进到下一段；xDist（到终点）仍用于到达/末段限速
        let dx = dxT;
        let dz = dzT;
        if (this._path && this._path.length) {
            while (this._pathIndex < this._path.length - 1) {
                const wp = this._path[this._pathIndex];
                if (Math.hypot(wp.x - cameraPosition.x, wp.z - cameraPosition.z) < 1.0) {
                    this._pathIndex++;
                    this._lastXzDist = null;      // 换段：重置测距基线
                    this._stallTime = 0;
                }
                else {
                    break;
                }
            }
            const wp = this._path[Math.min(this._pathIndex, this._path.length - 1)];
            dx = wp.x - cameraPosition.x;
            dz = wp.z - cameraPosition.z;
            // ★★ 2026-11-20（走起来左右摆根因）：稠密格路径（0.3m/点）如果只盯"下一格"，
            //   朝向会在对角阶梯上逐格 ±20° 抖动。改纯追踪：沿剩余折线找 ~1.2m 处瞄准点，
            //   即使上游给出稠密路点，朝向也是沿整段方向的平滑值。
            const LOOKAHEAD_M = 1.2;
            {
                let px = cameraPosition.x;
                let pz = cameraPosition.z;
                let left = LOOKAHEAD_M;
                for (let k = this._pathIndex; k < this._path.length; k++) {
                    const q = this._path[k];
                    const seg = Math.hypot(q.x - px, q.z - pz);
                    if (seg >= left) {
                        const t = left / Math.max(1e-3, seg);
                        dx = px + (q.x - px) * t - cameraPosition.x;
                        dz = pz + (q.z - pz) * t - cameraPosition.z;
                        break;
                    }
                    left -= seg;
                    px = q.x;
                    pz = q.z;
                    dx = q.x - cameraPosition.x;
                    dz = q.z - cameraPosition.z;
                }
            }
            // ★ 部分路径（目标完全封死）：走到最近可达处就停，不再朝墙里顶
            if (this._pathPartial && this._pathIndex >= this._path.length - 1 && Math.hypot(dx, dz) < 0.8) {
                this.cancel();
                return;
            }
        }
        // arrival（墙面目标用 WALL_STANDOFF，地面用 ARRIVAL_DIST）
        if (xzDist < this._arrivalDist) {
            this.cancel();
            return;
        }
        // blocked detection: compare with previous frame's distance
        // ★ 用**模拟步进时间**而非真实帧时间：WalkController 的物理累加器每帧最多推进
        //   MAX_SUBSTEPS*FIXED_DT（0.167s）。60fps→3fps 时真实 dt=0.33s，会把「每帧最多
        //   推进 0.67m」的正常行走折算成 <0.6m/s ⇒ 误判受阻、点墙走一半就停（用户实测观感）。
        //
        // ★★ 2026-10-31「走走停停」根因：**输入**也必须用同一个钳制后的时间。
        //   原先 input 用真实 dt（0.47s 的卡帧 → 输入 1.88m），而物理只推进 0.167s，
        //   多出来的输入被摊进 10 个步长 ⇒ 速度尖峰，下一帧再被阻尼拉回，周而复始。
        //   实测（丽水，稳定 60fps 基线）：无偏航、非绕行，速度在 0.3↔1.8 m/s 间抖动；
        //   统一用 simDt 后输入与物理严格同源。
        const simDt = Math.min(dt, MAX_SUBSTEPS * FIXED_DT);
        const remain = xzDist - this._arrivalDist;
        // ★★ 2026-10-31 受阻判定换成**自校准口径**：上一帧"指令步长 vs 实测推进"。
        //   旧口径是"速度 < 0.6 m/s 持续 0.2s"——预判避障会主动降速转弯，被它误判成撞墙，
        //   走两步就取消（实测 30s 位移 24m → 4.4m）。只有"给了输入却推不动"才是真被挡。
        const expected = this._lastInput;
        const stalled = expected > 1e-4 && this._lastMoved < expected * 0.25;
        this._stallTime = stalled ? this._stallTime + simDt : 0;
        // ★ 末段（<1.2m）本来就会主动降速，不能当"受阻"——否则最后一步会被判卡住并取消。
        // ★★ 2026-11-01 #39：受阻还必须"前方走廊确实不通"。丽水实测（logs/_logic_ls.json）
        //   直线走廊按体素判定通畅、avoid 占比 0%，detour 却占了 11.2% 时长：碰撞体把胶囊
        //   往侧向推时"到目标的距离"几乎不降甚至回升，自校准口径就把它当成撞墙，于是空地上
        //   白拐一下（用户观感＝没有障碍也自动转圈）。刘祠是薄碰撞体（裸 carve），同条件
        //   detour 占比 0%，佐证差异来自推挤而非阻挡。
        //   保留硬兜底：卡住超过 BLOCKED_DURATION*6（≈1.2s）即使走廊读数通畅也照原逻辑处理，
        //   防止"探针说通、身体过不去"时彻底没出路。
        const stallTripped = remain >= 1.2 && this._detour <= 0 && this._stallTime >= BLOCKED_DURATION;
        if (stallTripped && (this._stallTime >= BLOCKED_DURATION * 6
            || !this._corridorClear(getYawToTarget(dx, dz), cameraPosition))) {
            this._stallTime = 0;
            // ★ 2026-10-31 受阻自动绕行（用户实测：前面一根树干挡住就不走了）。
            //   官方导航只有"直线 + 胶囊推出"，没有寻路；这里在受阻时偏向一侧继续走，
            //   连续换边 DETOUR_MAX_TRIES 次仍无进展才放弃。树/柱/墙角能绕开，楼梯与死胡同不行。
            //   ★ 只在"目标还在 3m 开外"时绕行：点墙（目标就在眼前）时用户要的是走到墙边停住，
            //     绕过去反而是错的。
            //   ★ 绕行期间**不做受阻判定**：偏转本身就会让 alignment 降低、速度掉到阈值以下，
            //     否则会"转向→被判受阻→再转向"，实测打转 340°。
            // ★ 2026-10-31 只在"目标就在眼前"时不绕行：点墙（目标 0.3~1m）用户要的是
            //   走到墙边停住，绕过去反而是错的。
            // ★★ 2026-11-01 修「A* 绕环路走一半就放弃」（刘祠实测）：这条判据原先一律用
            //   到**最终目标**的距离。走直线时没问题，但 A* 的路径会绕着街区转圈，
            //   此时"离终点 1.93m"和"眼前就是墙"是两件完全不同的事 —— 实测路点
            //   [-8.39,-6.48]→[-5.09,-6.78]→终点 这一段被挡时，因 xzDist(终点)=1.93 < 3m
            //   直接 cancel，剩下两腿根本没走（停在 1.93m，而规划是完整路径 partial=false、
            //   终点那一列可站）。⇒ 有路径时按**当前这一腿**判；最后一腿路点就是终点，
            //   自然退化回原口径（点墙仍然走到墙边停，不绕）。
            const legDist = (this._path && this._path.length) ? Math.hypot(dx, dz) : xzDist;
            if (legDist < DETOUR_MIN_DIST || this._detourCount >= DETOUR_MAX_TRIES) {
                this.cancel();
                return;
            }
            this._detourCount++;
            if (this._detour <= 0) {
                this._detourSide = -this._detourSide;      // 新一轮受阻才换边
            }
            this._detour = DETOUR_SEC;
            this._detourFromDist = xzDist;
            this._progress.reset();
        }
        // ★★ 2026-10-31 预判避障（用户规则）：不是撞上了才停，而是提前 1.4m 探测并提前偏开。
        //   探测沿"目标方位"做一条走廊（中轴 + 胶囊左右，膝/胸两处高度），不通就按
        //   ±18/36/54/72/90° 找最小偏转的可行方向，平滑过渡；全不通才交给受阻兜底。
        const baseYaw = getYawToTarget(dx, dz);
        const avoid = this._updateAvoid(dx, dz, xzDist, cameraPosition, simDt);
        let yawDiff = shortestAngle(baseYaw + avoid - cameraAngles.y);
        if (this._detour > 0) {
            yawDiff += this._detourSide * DETOUR_DEG;     // 绕行：暂时偏开原方向
            this._detour = Math.max(0, this._detour - dt);
            // 绕行确实拉近了目标 ⇒ 额度复位（长街上遇到多个障碍时不会用完次数）
            if (this._detour === 0 && xzDist < this._detourFromDist - 0.4) {
                this._detourCount = 0;
            }
        }
        // ★ 转向也用钳制后的时间：长帧（实测会出现 200~360ms 的帧）里按真实 dt 转，
        //   单帧可转 60°+，观感就是一"甩"一"顿"。与位移同源后，单帧转角 ≤ maxTurnRate*0.167。
        this._yawRate = smoothTurnRate(this._yawRate, yawDiff, this.maxTurnRate, this.turnGain, simDt);
        const yawStep = clampTurnStep(this._yawRate, yawDiff, simDt);
        this._yawRate = simDt > 0 ? yawStep / simDt : this._yawRate;
        // WalkController applies: _angles.y += -rotate[0]
        frame.deltas.rotate.append([-yawStep, 0, 0]);
        // scale forward speed by alignment: turn in place first, then accelerate
        // ★ 2026-10-31 预判避障后必须保底：偏转 40°+ 时 cos 会掉到 0.1 以下 ⇒ 几乎不前进
        //   ⇒ 被判受阻、整段走不动（实测 30s 位移从 24m 掉到 8.5m）。保留 25% 前进分量，
        //   剩下的交给胶囊推出（贴墙滑行）。
        const alignment = Math.max(0.25, Math.cos(yawDiff * Math.PI / 180));
        let input = this.walkSpeed * this._speedMul * simDt * alignment;
        // ★ 末段限速（自校准）：重场景一步可跨 0.6~1m，直接冲过到达半径会被胶囊顶在墙上
        //   ⇒ 实际停距退化成「胶囊半径」，永远拿不到稳定停距。这里用上一帧**实测推进距离**
        //   反推还要多少步，把最后 1.2m 的输入按剩余距离缩小（不引入速度常数、不改物理）。
        if (remain < 1.2 && this._lastMoved > 1e-4) {
            //   0.75 余量：末步略欠一点，宁可停在停距外侧，也不要跨过边界再被胶囊顶回来。
            const scale = Math.max(0.05, Math.min(1, (remain / this._lastMoved) * 0.75));
            input *= scale;
        }
        frame.deltas.move.append([0, 0, input]);
        this._lastInput = input;
        // ★ 2026-10-31：受阻判定与末段限速的"推进距离"必须按**当前瞄准点**（路点）算。
        //   跟 A* 路径时第一段可能朝后走，距**终点**会暂时变大 ⇒ 旧口径把它判成"卡住"并取消，
        //   实测 30s 只走了 3.1m（直线场景 24m）。换成瞄准点后，绕行段也是单调逼近的。
        const aimDist = Math.hypot(dx, dz);
        this._lastMoved = this._lastXzDist === null ? 0 : Math.max(0, this._lastXzDist - aimDist);
        this._lastXzDist = aimDist;
    }
    /**
     * 走廊是否可走：沿 yawDeg 方向探 AVOID_PROBE_DIST 米，
     * 取「中轴 + 胶囊左右各 AVOID_HALF_WIDTH」×「膝高 + 胸高」共 12 个点。
     */
    _corridorClear(yawDeg, pos) {
        const C = this.collision;
        const rad = yawDeg * Math.PI / 180;
        const fx = -Math.sin(rad);
        const fz = -Math.cos(rad);
        const px = -fz;                       // 右向
        const pz = fx;
        for (const d of [AVOID_PROBE_DIST * 0.45, AVOID_PROBE_DIST]) {
            for (const s of [-AVOID_HALF_WIDTH, 0, AVOID_HALF_WIDTH]) {
                const x = pos.x + fx * d + px * s;
                const z = pos.z + fz * d + pz * s;
                // 膝高（低矮障碍/台阶）+ 胸高（墙体/树干）；眼高 po 减去胶囊的一半身位
                if (!C.isFreeAt(x, pos.y - 1.0, z) || !C.isFreeAt(x, pos.y - 0.15, z)) {
                    return false;
                }
            }
        }
        return true;
    }
    /**
     * 每帧算出叠加到「目标方位」上的偏转角（度）：直行通畅就回 0；
     * 否则优先保持当前偏转，仍不通就按 ±18/36/54/72/90° 找最小可行偏转（沿用上次方向）。
     * 全部不通返回 0 —— 交给受阻兜底逻辑决定放弃。
     */
    _updateAvoid(dx, dz, xzDist, pos, dt) {
        if (!this.collision || xzDist <= this._arrivalDist + 1.0) {
            this._avoid = this._avoidTarget = 0;
            return 0;
        }
        const base = getYawToTarget(dx, dz);
        let target = this._avoidTarget;
        if (this._corridorClear(base, pos)) {
            target = 0;                                        // 直行通畅
        } else if (!this._corridorClear(base + this._avoidTarget, pos)) {
            let found = null;
            for (const a of AVOID_ANGLES) {
                const off = a * this._avoidSign;
                if (this._corridorClear(base + off, pos)) { found = off; break; }
            }
            if (found === null) {
                for (const a of AVOID_ANGLES) {
                    const off = -a * this._avoidSign;
                    if (this._corridorClear(base + off, pos)) { found = off; break; }
                }
            }
            if (found === null) {
                target = 0;                                    // 四周全封死
            }
            else {
                target = found;
                this._avoidSign = Math.sign(found) || 1;        // 记住哪边能走
            }
        }
        this._avoidTarget = target;
        const step = AVOID_RATE * Math.max(dt, 0);
        this._avoid += math.clamp(target - this._avoid, -step, step);
        return this._avoid;
    }
}

const tmpCamera = new Camera();
const tmpv = new Vec3();
// Walk mode is only enabled when the scene's horizontal footprint is large
// enough to walk around in. Vertical extent (Y) is irrelevant — a tall but
// narrow scene isn't walkable. Both X and Z ranges must exceed this
// minimum (in metres); below it walk mode is hidden and the viewer falls
// back to fly as the default first-person mode.
const WALK_MIN_HORIZONTAL_RANGE = 5;
const isWalkAllowed = (bbox, collision) => {
    const { x, z } = bbox.halfExtents;
    return !!collision && x * 2 >= WALK_MIN_HORIZONTAL_RANGE && z * 2 >= WALK_MIN_HORIZONTAL_RANGE;
};
const createCamera = (position, target, fov) => {
    const result = new Camera();
    result.look(position, target);
    result.fov = fov;
    return result;
};
const createFrameCamera = (bbox, fov) => {
    const sceneSize = bbox.halfExtents.length();
    const distance = sceneSize / Math.sin(fov / 180 * Math.PI * 0.5);
    return createCamera(new Vec3(2, 1, 2).normalize().mulScalar(distance).add(bbox.center), bbox.center, fov);
};
