# -*- coding: utf-8 -*-
"""重定向核心：用解析式 matrix_basis 计算替代 pb.matrix 赋值。
pose_world = parent_pose_world @ parent_rest^-1 @ rest @ matrix_basis
=> matrix_basis = (parent_pose_world @ parent_rest^-1 @ rest)^-1 @ target_world
不依赖目标骨架当前求值状态（避免多段拼接时父级被上一段关键帧污染）。
"""
import bpy


def bake_analytic(act, src_arm, src_action, dst_arm, bone_map, dst_hint_fps=30,
                  step=1, dst_start=1, src_fps=30, trim_sec=None, pos_scale=1.0,
                  fps_fix=True, auto_scale_hips=None, mode="world"):
    old = src_arm.animation_data.action
    src_arm.animation_data.action = src_action
    dst_arm.animation_data_create()
    dst_arm.animation_data.action = act

    bones = {}
    for d_name in bone_map.values():
        pb = dst_arm.pose.bones.get(d_name)
        if pb:
            bones[d_name] = pb
    order = sorted(bones.values(), key=lambda pb: len(list(pb.parent_recursive)))
    hips_name = None
    for d_name in bone_map.values():
        if d_name.endswith("Hips"):
            hips_name = d_name
            break

    inv_dst = dst_arm.matrix_world.inverted()
    src_mw = src_arm.matrix_world
    f0, f1 = [int(round(v)) for v in src_action.frame_range]
    if auto_scale_hips:
        bpy.context.scene.frame_set(f0)
        bpy.context.view_layer.update()
        for s_name, d_name in bone_map.items():
            if d_name.endswith('Hips'):
                spb = src_arm.pose.bones.get(s_name)
                if spb:
                    h = (src_mw @ spb.matrix).translation.z
                    if h > 0.01:
                        pos_scale = auto_scale_hips / h
                break
    if trim_sec:
        f1 = min(f1, f0 + int(trim_sec * src_fps))
    delta = max(1, round(step * dst_hint_fps / float(src_fps))) if fps_fix else step

    n = 0
    for fr in range(f0, f1 + 1, step):
        scene_f = dst_start + n * delta
        bpy.context.scene.frame_set(fr)
        bpy.context.view_layer.update()
        desired = {}
        for s_name, d_name in bone_map.items():
            spb = src_arm.pose.bones.get(s_name)
            dpb_r = dst_arm.pose.bones.get(d_name)
            if not spb or not dpb_r:
                continue
            if mode == "delta":
                # 只搬运“动作增量”，保留目标骨架自身 rest（roll/朝向）
                src_rest_w = src_mw @ spb.bone.matrix_local
                dst_rest_w = dst_arm.matrix_world @ dpb_r.bone.matrix_local
                dm = (src_mw @ spb.matrix) @ src_rest_w.inverted()
                m = dm @ dst_rest_w
                # 平移用目标 rest 中心 + 源增量位移
                m.translation = dst_rest_w.translation + (( src_mw @ spb.matrix).translation - src_rest_w.translation) * (pos_scale if pos_scale != 1.0 else 1.0)
            else:
                m = src_mw @ spb.matrix
                if pos_scale != 1.0:
                    m.translation = m.translation * pos_scale
            desired[d_name] = inv_dst @ m
        for pb in order:
            if pb.name not in desired:
                continue
            target = desired[pb.name]
            if pb.parent is not None:
                parent_world = desired.get(pb.parent.name)
                if parent_world is None:
                    parent_world = pb.parent.bone.matrix_local
                A = parent_world @ pb.parent.bone.matrix_local.inverted() @ pb.bone.matrix_local
            else:
                A = pb.bone.matrix_local
            pb.matrix_basis = A.inverted() @ target
            if pb.rotation_mode != 'QUATERNION':
                pb.rotation_mode = 'QUATERNION'
            pb.keyframe_insert("rotation_quaternion", frame=scene_f)
            if pb.name == hips_name:
                pb.keyframe_insert("location", frame=scene_f)
        n += 1
    src_arm.animation_data.action = old
    return dst_start + max(0, n - 1) * delta
