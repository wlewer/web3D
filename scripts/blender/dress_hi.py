# -*- coding: utf-8 -*-
"""给高保真人体按骨骼权区分区上装（上衣/长裤/鞋），保留写实皮肤，导出无动画皮肤包。
用法: blender -b -P dress_hi.py -- <char.glb>
"""
import bpy, os, sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
path = os.path.join(ROOT, argv[0])

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=path)

def make_mat(name, color, rough):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*color, 1)
    bsdf.inputs["Roughness"].default_value = rough
    return m

TOP = make_mat("HI_Suit_Top", (0.10, 0.14, 0.24), 0.75)
BOTTOM = make_mat("HI_Suit_Bottom", (0.07, 0.075, 0.085), 0.8)
SHOES = make_mat("HI_Suit_Shoes", (0.03, 0.03, 0.035), 0.45)

TOP_B = {"spine_01","spine_02","spine_03","clavicle_l","clavicle_r","upperarm_l","upperarm_r","lowerarm_l","lowerarm_r"}
BOT_B = {"pelvis","thigh_l","thigh_r","calf_l","calf_r"}
SHOE_B = {"foot_l","foot_r","ball_l","ball_r"}
HAND_B = {"hand_l","hand_r"} | {f"{p}_{i}_{s}" for p in ("index","middle","pinky","ring","thumb") for i in ("01","02","03","04") for s in ("l","r")}
SKIN_B = {"Head","neck_01"} | HAND_B

def slot_of(gi, name):
    if gi is None: return 0
    if name in SHOE_B: return 3
    if name in BOT_B: return 2
    if name in TOP_B: return 1
    return 0

for ob in [o for o in bpy.data.objects if o.type == 'MESH']:
    me = ob.data
    gi_name = {g.index: g.name for g in ob.vertex_groups}
    arm = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
    pelvis_w = (arm.matrix_world @ arm.pose.bones["pelvis"].bone.matrix_local).translation
    waist_z = pelvis_w.z * 1.02
    ankle_z = pelvis_w.z * 0.16
    mw = ob.matrix_world
    # 面 → 主导骨骼区
    poly_slot = []
    for poly in me.polygons:
        scores = [0.0, 0.0, 0.0, 0.0]
        for vi in poly.vertices:
            for ge in me.vertices[vi].groups:
                nm = gi_name.get(ge.group, "")
                s = slot_of(ge.group, nm)
                # 手部/头颈权重抬高皮肤分，防袖子/裤脚误判
                if nm in SKIN_B:
                    scores[0] += ge.weight * 1.2
                else:
                    scores[s] += ge.weight
        slot = max(range(4), key=lambda i: scores[i])
        c = mw @ poly.center
        if c.z < ankle_z:
            slot = 3
        elif c.z < waist_z and slot in (0, 1):
            slot = 2
        elif c.z >= waist_z and slot == 2:
            slot = 1
        poly_slot.append(slot)
    # 邻接面多数投票平滑（消除分界锯齿）
    for _ in range(3):
        adj = [set() for _ in me.polygons]
        for e in me.edges:
            for f in e.link_faces if hasattr(e, "link_faces") else []:
                pass
        # 用多边形边构建邻接
        edge_faces = {}
        for poly in me.polygons:
            for ek in poly.edge_keys:
                edge_faces.setdefault(tuple(sorted(ek)), []).append(poly.index)
        for faces in edge_faces.values():
            if len(faces) == 2:
                a, b = faces
                adj[a].add(b); adj[b].add(a)
        poly_slot = [max(set([poly_slot[i]] + [poly_slot[j] for j in adj[i]]), key=lambda s: ([poly_slot[i]] + [poly_slot[j] for j in adj[i]]).count(s)) for i in range(len(poly_slot))]
    # 材质槽：0=原皮肤，1=上衣，2=裤，3=鞋
    if len(me.materials) == 0:
        me.materials.append(bpy.data.materials.new("skin"))
    while len(me.materials) < 4:
        me.materials.append(bpy.data.materials.new(f"slot{len(me.materials)}"))
    me.materials[1] = TOP; me.materials[2] = BOTTOM; me.materials[3] = SHOES
    for poly, s in zip(me.polygons, poly_slot):
        poly.material_index = s

    # 权重平滑：吸收髋/肩关节裂缝（导出即生效，不改骨架）
    bpy.ops.object.select_all(action='DESELECT')
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.mode_set(mode='WEIGHT_PAINT')
    for _ in range(2):
        bpy.ops.object.vertex_group_smooth(group_select_mode='ALL', factor=0.5, repeat=1, expand=0.0)
    bpy.ops.object.mode_set(mode='OBJECT')

# 移除动画，快速导出皮肤包（动作由 ext 提供）
for o in bpy.data.objects:
    ad = o.animation_data
    if ad:
        ad.action = None
        for tr in list(ad.nla_tracks):
            ad.nla_tracks.remove(tr)
for a in list(bpy.data.actions):
    a.use_fake_user = False
for a in list(bpy.data.actions):
    if a.users == 0:
        bpy.data.actions.remove(a)

bpy.ops.object.select_all(action='DESELECT')
arm = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
arm.select_set(True)
for o in bpy.data.objects:
    if o.type == 'MESH': o.select_set(True)
bpy.context.view_layer.objects.active = arm
bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True,
                          export_skins=True, export_animations=False, export_yup=True)
print("DRESSED", path, os.path.getsize(path))
