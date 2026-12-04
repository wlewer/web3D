# -*- coding: utf-8 -*-
"""Blender 5.3 headless: 把 UAL1/UAL2/100STYLE 的 UE 骨架动捕重定向到 Michelle 写实人体，
合成带分组动作的 GLB + motions.json。
用法: blender.exe -b -P scripts/blender/retarget_mocap_library.py
"""
import bpy, json, os, re, sys
sys.path.insert(0, os.path.dirname(__file__))
from _retarget_core import bake_analytic

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
TMP = os.path.join(ROOT, "assets-tmp")
OUT_DIR = os.path.join(ROOT, "src", "web-frontend", "public", "skeleton")
PROFILE = os.environ.get("RETARGET_PROFILE", "mixamo")       # mixamo | ue
DST_GLB = os.environ.get("RETARGET_DST", os.path.join(TMP, "michelle.glb"))
OUT_GLB = os.environ.get("RETARGET_OUT", os.path.join(OUT_DIR, "michelle-full.glb"))
EXT_MODE = os.environ.get("RETARGET_EXT", "0") == "1"
OUT_JSON = os.path.join(OUT_DIR, "motions.json")

MAP = {
    "pelvis": "mixamorig:Hips", "spine_01": "mixamorig:Spine", "spine_02": "mixamorig:Spine1",
    "spine_03": "mixamorig:Spine2", "neck_01": "mixamorig:Neck", "Head": "mixamorig:Head",
    "clavicle_l": "mixamorig:LeftShoulder", "upperarm_l": "mixamorig:LeftArm",
    "lowerarm_l": "mixamorig:LeftForeArm", "hand_l": "mixamorig:LeftHand",
    "clavicle_r": "mixamorig:RightShoulder", "upperarm_r": "mixamorig:RightArm",
    "lowerarm_r": "mixamorig:RightForeArm", "hand_r": "mixamorig:RightHand",
    "thigh_l": "mixamorig:LeftUpLeg", "calf_l": "mixamorig:LeftLeg",
    "foot_l": "mixamorig:LeftFoot", "ball_l": "mixamorig:LeftToeBase",
    "thigh_r": "mixamorig:RightUpLeg", "calf_r": "mixamorig:RightLeg",
    "foot_r": "mixamorig:RightFoot", "ball_r": "mixamorig:RightToeBase",
}

if PROFILE == "ue":
    MAP = {k: k for k in MAP}
FPS = 30
PREFIX_HIPS = 'mixamorig:Hips' if '"mixamorig:Hips"' in MAP.values().__repr__() else 'Hips'
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.scene.render.fps = FPS

manifest = []
dst_arm = None
dst_meshes = []

def import_glb(path):
    before_obj = set(bpy.data.objects)
    before_act = set(bpy.data.actions)
    bpy.ops.import_scene.gltf(filepath=path)
    new_obj = [o for o in bpy.data.objects if o not in before_obj]
    new_act = [a for a in bpy.data.actions if a not in before_act]
    arms = [o for o in new_obj if o.type == 'ARMATURE']
    return new_obj, new_act, (arms[0] if arms else None)

def purge(objs):
    for o in objs:
        try:
            bpy.data.objects.remove(o, do_unlink=True)
        except Exception:
            pass

def bake(act, src_arm, src_action, step=1, dst_start=1, src_fps=30, trim_sec=None):
    return bake_analytic(act, src_arm, src_action, dst_arm, MAP, FPS,
                         step=step, dst_start=dst_start, src_fps=src_fps, trim_sec=trim_sec)

def new_action(name):
    act = bpy.data.actions.new(name)
    act.use_fake_user = True
    return act

# ---------- Michelle ----------
objs, mich_acts, arm = import_glb(DST_GLB)
dst_arm = arm
for o in objs:
    if o.type == 'MESH':
        dst_meshes.append(o)
        o.hide_set(True); o.hide_viewport = True
# Michelle 自带动捕（three.js 官方 mocap 片段）：直接保留原 action
for a in mich_acts:
    base = re.split(r"[:|]", a.name)[-1]
    nm = f"mocap.{re.sub(r'[^A-Za-z0-9_]+','_',base)[:40]}"
    a.name = nm
    manifest.append({"id": nm, "category": "mocap", "label": base, "frames": int(round(a.frame_range[1] - a.frame_range[0]) + 1), "fps": FPS})

CN_UAL = {
 "Punch_Jab":"左刺拳","Punch_Cross":"右直拳","Sword_Attack":"剑击","Sword_Idle":"持剑戒备","Dance_Loop":"街舞律动",
 "Walk_Formal_Loop":"正步走","Jog_Fwd_Loop":"慢跑","Sprint_Loop":"冲刺","Idle_Torch_Loop":"持炬待机",
 "Sitting_Idle_Loop":"坐姿待机","Swim_Fwd_Loop":"游泳","Roll":"翻滚","Jump_Loop":"跳跃","OverhandThrow":"投掷",
 "Sword_Regular_A":"剑法·壹","Sword_Regular_B":"剑法·贰","Sword_Regular_C":"剑法·叁","Sword_Heavy_Combo":"重剑连招",
 "Sword_Regular_Combo":"剑法连招","Sword_Block":"格挡","Sword_Dash":"剑步突进","Melee_Hook":"勾拳",
 "TreeChopping_Loop":"劈柴","Farm_Harvest":"收割","Consume":"进食","Idle_TalkingPhone_Loop":"通话待机",
 "Yes":"点头应答","Zombie_Walk_Fwd_Loop":"僵尸步","ClimbUp_1m":"攀爬","Slide_Loop":"滑铲",
 "Idle_FoldArms_Loop":"抱臂待机","Hit_Knockback":"受击后退","Driving_Loop":"驾驶","Interact":"交互",
}

def retarget_library(path, category, src_fps=30, keep_objs=False):
    objs, acts, src_arm = import_glb(path)
    if not src_arm:
        print("NO ARMATURE:", path)
        return None
    for o in objs:
        if o.type == 'MESH':
            o.hide_set(True); o.hide_viewport = True
    by_name = {}
    for a in acts:
        base = re.split(r"[:|]", a.name)[-1]
        if base == "A_TPose":
            continue
        nm = f"{category}.{re.sub(r'[^A-Za-z0-9_]+','_',base)[:44]}"
        act = new_action(nm)
        end = bake(act, src_arm, a, step=2, src_fps=src_fps)
        manifest.append({"id": nm, "category": category, "label": CN_UAL.get(base, base), "frames": end, "fps": FPS})
        by_name[base] = a
    if keep_objs:
        return objs, by_name, src_arm
    purge(objs)
    return None

ual1 = retarget_library(os.path.join(TMP, "UAL1_Standard.glb"), "combat", keep_objs=True)
ual2 = retarget_library(os.path.join(TMP, "UAL2_Standard.glb"), "daily", keep_objs=True)

# ---------- 100STYLE 长片段（60fps，裁 45s，step=2） ----------
CN_STYLE = {
 "Neutral_FW":"自然行走·45s","Neutral_ID":"自然站立·45s","Neutral_FR":"自然跑步·45s","Neutral_BW":"倒退行走·45s",
 "Akimbo_FW":"叉腰行走·45s","Angry_FW":"愤怒行走·45s","BigSteps_FW":"大步流星·45s","Balance_FW":"平衡步态·45s",
 "ArmsAboveHead_FW":"举臂行走·45s","BouncyLeft_FW":"弹跳步·45s","Aeroplane_SW":"飞机步侧行·45s","ArmsFolded_ID":"抱臂站立·45s",
 "BentKnees_SW":"屈膝侧行·45s","BeatChest_ID":"拍胸待机·45s",
}
clip_dir = os.path.join(TMP, "100style")
for fn in sorted(os.listdir(clip_dir)):
    if not fn.endswith(".glb"):
        continue
    key = fn[:-4]
    try:
        objs, acts, src_arm = import_glb(os.path.join(clip_dir, fn))
    except RuntimeError as e:
        print("skip bad clip", fn, e)
        continue
    for o in objs:
        if o.type == 'MESH':
            o.hide_set(True); o.hide_viewport = True
    if not src_arm or not acts:
        purge(objs)
        continue
    a = acts[0]
    nm = f"locomotion.{key}"
    act = new_action(nm)
    end = bake(act, src_arm, a, step=6, src_fps=60, trim_sec=30)
    manifest.append({"id": nm, "category": "locomotion", "label": CN_STYLE.get(key, key).replace("45s","30s"), "frames": end, "fps": FPS})
    purge(objs)

# ---------- 功夫套路组合 ----------
def build_combo(name, label, parts, src):
    objs, by_name, src_arm = src
    act = new_action(name)
    cursor = 1
    total_src = 0
    for p in parts:
        a = by_name.get(p)
        if not a:
            print("combo part missing:", p)
            continue
        f0, f1 = [int(round(v)) for v in a.frame_range]
        end = bake(act, src_arm, a, step=2, dst_start=cursor, src_fps=30)
        cursor = end + 2
        total_src = end
    manifest.append({"id": name, "category": "kungfu", "label": label, "frames": total_src, "fps": FPS})

if ual1:
    build_combo("kungfu.fist_form", "功夫拳法套路·连招", ["Sword_Idle", "Punch_Jab", "Punch_Cross", "Melee_Hook" if "Melee_Hook" in ual1[1] else "Punch_Jab", "Roll"], ual1)
    build_combo("kungfu.sword_form", "剑术套路·连招", ["Sword_Idle", "Sword_Regular_A", "Sword_Regular_B", "Sword_Regular_C", "Sword_Attack"], ual1)
if ual2:
    build_combo("combat.sword_heavy_form", "重剑连招套路", ["Sword_Idle", "Sword_Block", "Sword_Dash", "Sword_Heavy_Combo", "Sword_Regular_Combo"], ual2)

# ---------- 导出 ----------
for _obj in bpy.data.objects:
    _ad = _obj.animation_data
    if _ad:
        _ad.action = None
        for _tr in list(_ad.nla_tracks):
            _ad.nla_tracks.remove(_tr)
import json as _json
if os.environ.get("RETARGET_EXT", "0") == "1":
    keep_ids = {m["id"] for m in _json.load(open(os.path.join(ROOT, "src/web-frontend/public/skeleton/motions.json"), encoding="utf-8"))}
else:
    keep_ids = {m["id"] for m in manifest}
for a in list(bpy.data.actions):
    if a.name not in keep_ids:
        a.use_fake_user = False
for a in list(bpy.data.actions):
    if a.users == 0 and a.name not in keep_ids:
        try:
            bpy.data.actions.remove(a)
        except Exception:
            pass
if EXT_MODE:
    for m in list(dst_meshes):
        bpy.data.objects.remove(m, do_unlink=True)
    dst_meshes = []
else:
    for m in dst_meshes:
        m.hide_set(False); m.hide_viewport = False
os.makedirs(OUT_DIR, exist_ok=True)
bpy.context.scene.frame_set(1)
dst_arm.animation_data.action = None
bpy.ops.object.select_all(action='DESELECT')
dst_arm.select_set(True)
for m in dst_meshes:
    m.select_set(True)
bpy.context.view_layer.objects.active = dst_arm
bpy.ops.export_scene.gltf(filepath=OUT_GLB, export_format='GLB', use_selection=True,
                          export_skins=True, export_animations=True,
                          export_animation_mode='ACTIONS', export_yup=True)
if not EXT_MODE:
    with open(OUT_JSON, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=1)
print("EXPORTED", OUT_GLB, os.path.getsize(OUT_GLB), "bytes; clips:", len(manifest))
