# -*- coding: utf-8 -*-
"""Blender 5.3 headless: 生成绑骨人体 GLB + 多套动作。
用法: blender.exe -b -P scripts/blender/gen_skeleton_human.py
输出: src/web-frontend/public/skeleton/human-skeleton.glb
"""
import bpy, math, os, sys

OUT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..",
        "src", "web-frontend", "public", "skeleton", "human-skeleton.glb"))

# ---------------- 骨架定义（Z-up，身高约1.7m，T-pose） ----------------
# name: (head, tail, parent)
BONES = [
    ("hips",       (0, 0, 0.95), (0, 0, 1.05), None),
    ("spine",      (0, 0, 1.05), (0, 0, 1.18), "hips"),
    ("chest",      (0, 0, 1.18), (0, 0, 1.32), "spine"),
    ("neck",       (0, 0, 1.32), (0, 0, 1.44), "chest"),
    ("head",       (0, 0, 1.44), (0, 0, 1.66), "neck"),
    ("shoulder.L", (0.03, 0, 1.32), (0.17, 0, 1.32), "chest"),
    ("upper_arm.L",(0.17, 0, 1.32), (0.45, 0, 1.32), "shoulder.L"),
    ("forearm.L",  (0.45, 0, 1.32), (0.70, 0, 1.32), "upper_arm.L"),
    ("hand.L",     (0.70, 0, 1.32), (0.82, 0, 1.32), "forearm.L"),
    ("shoulder.R", (-0.03, 0, 1.32), (-0.17, 0, 1.32), "chest"),
    ("upper_arm.R",(-0.17, 0, 1.32), (-0.45, 0, 1.32), "shoulder.R"),
    ("forearm.R",  (-0.45, 0, 1.32), (-0.70, 0, 1.32), "upper_arm.R"),
    ("hand.R",     (-0.70, 0, 1.32), (-0.82, 0, 1.32), "forearm.R"),
    ("thigh.L",    (0.10, 0, 0.92), (0.10, 0, 0.50), "hips"),
    ("shin.L",     (0.10, 0, 0.50), (0.10, 0, 0.10), "thigh.L"),
    ("foot.L",     (0.10, 0, 0.10), (0.10, -0.16, 0.03), "shin.L"),
    ("toe.L",      (0.10, -0.16, 0.03), (0.10, -0.26, 0.03), "foot.L"),
    ("thigh.R",    (-0.10, 0, 0.92), (-0.10, 0, 0.50), "hips"),
    ("shin.R",     (-0.10, 0, 0.50), (-0.10, 0, 0.10), "thigh.R"),
    ("foot.R",     (-0.10, 0, 0.10), (-0.10, -0.16, 0.03), "shin.R"),
    ("toe.R",      (-0.10, -0.16, 0.03), (-0.10, -0.26, 0.03), "foot.R"),
]

bpy.ops.wm.read_factory_settings(use_empty=True)

arm_data = bpy.data.armatures.new("HumanRig")
rig = bpy.data.objects.new("HumanRig", arm_data)
bpy.context.collection.objects.link(rig)

bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode='EDIT')
for name, head, tail, parent in BONES:
    b = arm_data.edit_bones.new(name)
    b.head, b.tail = head, tail
    if parent:
        b.parent = arm_data.edit_bones[parent]
        b.use_connect = False
bpy.ops.object.mode_set(mode='OBJECT')

# ---------------- 人体网格（原语拼合 + 体素重构，保证连通可蒙皮） ----------------
parts = [
    # (type, loc, scale/size, rot)
    ("box",  (0, 0, 1.02), (0.15, 0.10, 0.14)),      # 骨盆
    ("box",  (0, 0, 1.18), (0.16, 0.10, 0.14)),      # 腹
    ("box",  (0, 0, 1.33), (0.19, 0.11, 0.15)),      # 胸
    ("cylz", (0, 0, 1.44), (0.045, 0.045, 0.07)),    # 颈
    ("sph",  (0, 0, 1.56), (0.105, 0.12, 0.12)),     # 头
    ("cylx", (0.305, 0, 1.32), (0.052, 0.052, 0.30)),
    ("cylx", (0.575, 0, 1.32), (0.045, 0.045, 0.26)),
    ("cylx", (0.76, 0, 1.32), (0.042, 0.028, 0.12)),
    ("box",  (0.10, 0, 0.71), (0.095, 0.095, 0.42)), # 大腿L
    ("box",  (0.10, 0, 0.30), (0.072, 0.072, 0.40)), # 小腿L
    ("box",  (0.10, -0.08, 0.035), (0.08, 0.17, 0.06)),
    ("mirror", None, None),
]
meshes = []
for p in parts:
    kind, loc, sc = p[0], p[1], p[2]
    if kind == "mirror":
        continue
    if kind == "box":
        bpy.ops.mesh.primitive_cube_add(location=loc)
    elif kind == "cylz":
        bpy.ops.mesh.primitive_cylinder_add(location=loc, vertices=16)
    elif kind == "cylx":
        bpy.ops.mesh.primitive_cylinder_add(location=loc, vertices=16, rotation=(0, math.radians(90), 0))
    elif kind == "sph":
        bpy.ops.mesh.primitive_uv_sphere_add(location=loc, segments=20, ring_count=14)
    o = bpy.context.active_object
    o.scale = sc
    meshes.append(o)

# 右侧镜像（所有 x>0.05 的原语）
left = [m for m in meshes if m.location.x > 0.05]
for m in left:
    is_cyl_x = abs(m.rotation_euler.y) > 0.5
    if is_cyl_x:
        bpy.ops.mesh.primitive_cylinder_add(location=(-m.location.x, m.location.y, m.location.z), vertices=16, rotation=(0, math.radians(-90), 0))
    else:
        bpy.ops.mesh.primitive_cube_add(location=(-m.location.x, m.location.y, m.location.z))
    o = bpy.context.active_object
    o.scale = m.scale
    meshes.append(o)

bpy.ops.object.select_all(action='DESELECT')
for m in meshes:
    m.select_set(True)
bpy.context.view_layer.objects.active = meshes[0]
bpy.ops.object.transform_apply(scale=True, rotation=True)
bpy.ops.object.join()
body = bpy.context.active_object
body.name = "HumanBody"
rm = body.modifiers.new("remesh", 'REMESH')
rm.mode = 'VOXEL'
rm.voxel_size = 0.03
bpy.context.view_layer.objects.active = body
bpy.ops.object.modifier_apply(modifier=rm.name)
sm = body.modifiers.new("smooth", 'SMOOTH')
sm.factor, sm.iterations = 0.8, 6
bpy.ops.object.modifier_apply(modifier=sm.name)

# 材质（简单 PBR，glTF 兼容）
mat = bpy.data.materials.new("skin")
mat.use_nodes = True
mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.8, 0.6, 0.5, 1)
mat.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.6
body.data.materials.append(mat)

# 蒙皮：自动权重
bpy.ops.object.select_all(action='DESELECT')
body.select_set(True); rig.select_set(True)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.parent_set(type='ARMATURE_AUTO')

# ---------------- 动作库 ----------------
FPS = 24
def key(rot, frame):
    for pb, (rx, ry, rz, loc) in rot.items():
        if pb not in rig.pose.bones:
            continue
        b = rig.pose.bones[pb]
        b.rotation_mode = 'XYZ'
        b.rotation_euler = (rx, ry, rz)
        if loc:
            b.location = loc
        else:
            b.location = (0, 0, 0)
        b.keyframe_insert("rotation_euler", frame=frame)
        b.keyframe_insert("location", frame=frame)

def make_action(name, seconds, fn, samples=12):
    """fn(phase)->list[(bone, rx,ry,rz, loc or None)]"""
    act = bpy.data.actions.new(name)
    act.use_fake_user = True
    rig.animation_data_create()
    rig.animation_data.action = act
    n = int(seconds * FPS)
    for i in range(samples + 1):
        frame = 1 + int(i * n / samples)
        rot = {}
        for bone, rx, ry, rz, loc in fn(i / samples):
            rot[bone] = (rx, ry, rz, loc)
        key(rot, min(frame, n + 1))
    return act

S = math.sin; C = math.cos; TAU = 2 * math.pi
D = math.radians

def bones_x(pattern, amp, phase, loc_hips=None):
    """把 amp*sin(TAU*phase+offset) 应用到匹配 pattern 的骨骼 rx"""
    out = []
    for side, sgn in (("L", 1), ("R", -1)):
        for base, off in pattern:
            out.append((f"{base}.{side}", sgn * amp * S(TAU * phase + off), 0, 0, loc_hips if base == "hips" else None))
    return out

ACTIONS = []

def reg(nm, sec, fn):
    ACTIONS.append((nm, sec, fn))

# 1 idle 呼吸摇摆
reg("idle", 3.0, lambda p: [("chest", D(2 + 2 * S(TAU * p)), 0, 0, None),
                            ("hips", 0, 0, 0, (0, 0, 0.01 * S(TAU * p)))])
# 2 walk 行走（原地踏步位移由 hips x 平移 2m/循环）
def walk(p):
    out = bones_x([("thigh", 0), ("shin", -1.6)], D(30), p)
    out += bones_x([("upper_arm", math.pi), ("forearm", math.pi - 0.5)], D(20), p)
    out += bones_x([("foot", 0.9)], D(15), p)
    out.append(("hips", 0, 0, 0, (2.0 * p, 0, 0.02 * C(2 * TAU * p))))
    return out
reg("walk", 1.2, walk)
# 3 run 跑步
def run(p):
    out = bones_x([("thigh", 0), ("shin", -1.5)], D(50), p)
    out += bones_x([("upper_arm", math.pi), ("forearm", math.pi)], D(45), p)
    out.append(("chest", D(12), 0, 0, None))
    out.append(("hips", 0, 0, 0, (4.0 * p, 0, 0.08 * C(2 * TAU * p))))
    return out
reg("run", 0.8, run)
# 4 boxing 拳击直拳
def boxing(p):
    q = p * 2 % 1
    punch = S(TAU * q)
    out = [("upper_arm.R", D(-60 * max(0, punch)), 0, D(30 * max(0, punch)), None),
           ("forearm.R", D(60 - 70 * max(0, punch)), 0, 0, None),
           ("upper_arm.L", D(-50), 0, D(20 * max(0, -punch)), None),
           ("forearm.L", D(70), 0, 0, None),
           ("chest", 0, 0, D(10 * punch), None),
           ("hips", 0, 0, D(15 * punch), None)]
    return out
reg("boxing", 1.6, boxing)
# 5 kungfu 功夫云手（左右大摆 + 弓步）
def kungfu(p):
    a = S(TAU * p)
    return [("upper_arm.L", D(-30 + 40 * a), 0, D(60 * a), None),
            ("forearm.L", D(50 - 30 * a), 0, 0, None),
            ("upper_arm.R", D(-30 - 40 * a), 0, D(-60 * a), None),
            ("forearm.R", D(50 + 30 * a), 0, 0, None),
            ("chest", 0, 0, D(18 * a), None),
            ("hips", 0, 0, D(10 * a), None),
            ("thigh.L", D(-15 * a), 0, 0, None),
            ("thigh.R", D(15 * a), 0, 0, None)]
reg("kungfu", 4.0, kungfu)
# 6 taiji 太极拳单鞭
def taiji(p):
    a = S(TAU * p)
    return [("upper_arm.L", D(-45), 0, D(70 + 20 * a), None),
            ("forearm.L", D(20), 0, 0, None),
            ("upper_arm.R", D(-20), 0, D(-90 + 40 * a), None),
            ("forearm.R", D(-30 - 20 * a), 0, 0, None),
            ("chest", D(5 * a), 0, D(8 * a), None),
            ("head", 0, 0, D(10 * a), None)]
reg("taiji", 6.0, taiji)
# 7 radio 广播体操：扩胸+上举交替
def radio(p):
    q = int(p * 4) % 4
    up = 1 if q in (1, 3) else 0
    open_ = 1 if q in (2, 3) else 0
    return [("upper_arm.L", D(-90 * up - 60 * open_ + 20), 0, D(-30 * open_), None),
            ("upper_arm.R", D(-90 * up - 60 * open_ + 20), 0, D(30 * open_), None),
            ("forearm.L", D(20 * up), 0, 0, None),
            ("forearm.R", D(20 * up), 0, 0, None),
            ("hips", 0, 0, 0, (0, 0, 0.03 * abs(S(TAU * p * 2))))]
reg("radio", 4.0, radio)
# 8 jump 开合跳
def jump(p):
    s = abs(S(TAU * p))
    return [("upper_arm.L", D(-150 * s), 0, D(10 * s), None),
            ("upper_arm.R", D(-150 * s), 0, D(-10 * s), None),
            ("thigh.L", D(-35 * s), 0, D(15 * s), None),
            ("thigh.R", D(-35 * s), 0, D(-15 * s), None),
            ("shin.L", D(30 * s), 0, 0, None),
            ("shin.R", D(30 * s), 0, 0, None),
            ("hips", 0, 0, 0, (0, 0, 0.25 * S(TAU * p)))]
reg("jump", 1.2, jump)
# 9 wave 挥手
def wave(p):
    return [("upper_arm.R", D(-110), 0, D(-30), None),
            ("forearm.R", D(-40), 0, D(40 * S(TAU * p * 2)), None),
            ("hand.R", 0, 0, D(25 * S(TAU * p * 2)), None)]
reg("wave", 2.0, wave)
# 10 squat 深蹲
def squat(p):
    d = (1 - C(TAU * p)) / 2
    return [("thigh.L", D(-70 * d), 0, 0, None),
            ("thigh.R", D(-70 * d), 0, 0, None),
            ("shin.L", D(90 * d), 0, 0, None),
            ("shin.R", D(90 * d), 0, 0, None),
            ("chest", D(20 * d), 0, 0, None),
            ("hips", 0, 0, 0, (0, 0, -0.35 * d)),
            ("foot.L", D(-20 * d), 0, 0, None),
            ("foot.R", D(-20 * d), 0, 0, None)]
reg("squat", 3.0, squat)
# 11 kick 正踢腿
def kick(p):
    q = p * 2 % 1
    k = max(0, S(TAU * q))
    return [("thigh.R", D(-80 * k), 0, 0, None),
            ("shin.R", D(60 * k), 0, 0, None),
            ("chest", D(15 * k), 0, 0, None),
            ("upper_arm.L", D(40 * k), 0, 0, None),
            ("upper_arm.R", D(-40 * k), 0, 0, None),
            ("hips", 0, 0, 0, (0, 0, 0.05 * k))]
reg("kick", 2.0, kick)
# 12 bow 鞠躬
reg("bow", 2.5, lambda p: [("chest", D(45 * S(math.pi * p)), 0, 0, None),
                           ("spine", D(15 * S(math.pi * p)), 0, 0, None),
                           ("hips", 0, 0, 0, (0, 0, -0.1 * S(math.pi * p))),
                           ("upper_arm.L", D(5), 0, 0, None),
                           ("upper_arm.R", D(5), 0, 0, None)])

for nm, sec, fn in ACTIONS:
    make_action(nm, sec, fn)
# 停在静止帧
bpy.context.scene.frame_set(1)

# ---------------- 导出 ----------------
os.makedirs(os.path.dirname(OUT), exist_ok=True)
bpy.ops.object.select_all(action='DESELECT')
rig.select_set(True); body.select_set(True)
try:
    bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', use_selection=True,
                              export_skins=True, export_animations=True,
                              export_yup=True)
except AttributeError:
    import addon_utils; addon_utils.enable("io_scene_gltf2")
    bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', use_selection=True)
print("EXPORTED:", OUT, os.path.getsize(OUT), "bytes,", len(ACTIONS), "actions")
