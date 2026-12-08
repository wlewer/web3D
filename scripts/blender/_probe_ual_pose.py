import bpy, os, sys
sys.path.insert(0, os.path.dirname(__file__))
from _retarget_core import bake_analytic
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
P="mixamorig:"
CORE=["Hips","Spine","Spine1","Spine2","Neck","Head","LeftShoulder","LeftArm","LeftForeArm","LeftHand","RightShoulder","RightArm","RightForeArm","RightHand","LeftUpLeg","LeftLeg","LeftFoot","LeftToeBase","RightUpLeg","RightLeg","RightFoot","RightToeBase"]
UEMAP={"pelvis":"Hips","spine_01":"Spine","spine_02":"Spine1","spine_03":"Spine2","neck_01":"Neck","head":"Head","clavicle_l":"LeftShoulder","upperarm_l":"LeftArm","lowerarm_l":"LeftForeArm","hand_l":"LeftHand","clavicle_r":"RightShoulder","upperarm_r":"RightArm","lowerarm_r":"RightForeArm","hand_r":"RightHand","thigh_l":"LeftUpLeg","calf_l":"LeftLeg","foot_l":"LeftFoot","ball_l":"LeftToeBase","thigh_r":"RightUpLeg","calf_r":"RightLeg","foot_r":"RightFoot","ball_r":"RightToeBase"}
MAP={k:(P+v) for k,v in UEMAP.items()}
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.scene.render.fps=30
bpy.ops.import_scene.gltf(filepath=os.path.join(ROOT,"src/web-frontend/public/skeleton/michelle-full.glb"))
dst=next(o for o in bpy.data.objects if o.type=='ARMATURE')
for o in bpy.data.objects:
    if o.type=='MESH': o.hide_set(True); o.hide_viewport=True
for ual,tag in (("UAL2_Standard.glb","s2"),("UAL1_Standard.glb","s1")):
    before=set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=os.path.join(ROOT,"assets-tmp",ual))
    src=next(o for o in bpy.data.objects if o.type=='ARMATURE' and o not in before)
    acts=[a for a in bpy.data.actions if a.name.endswith(("Idle_No_Loop","Sword_Attack","Punch_Jab","Walk_Carry_Loop"))]
    print("src scale",ual,[round(v,3) for v in src.matrix_world.to_scale()],"actions",[a.name for a in acts][:4])
    for a in acts[:2]:
        act=bpy.data.actions.new("probe."+a.name); act.use_fake_user=True
        end=bake_analytic(act,src,a,dst,MAP,30,step=2,src_fps=30)
        dst.animation_data.action=act
        hz=[];fz=[]
        for fr in range(1,min(end,150)+1,5):
            bpy.context.scene.frame_set(fr); bpy.context.view_layer.update()
            mw=dst.matrix_world
            hz.append((mw@dst.pose.bones[P+"Hips"].matrix).translation.z)
            fz.append(min((mw@dst.pose.bones[P+"LeftFoot"].matrix).translation.z,(mw@dst.pose.bones[P+"RightFoot"].matrix).translation.z))
        print(f"PROBE {a.name}: frames={end} hipsZ=[{min(hz):.2f},{max(hz):.2f}] feetZ=[{min(fz):.2f},{max(fz):.2f}]")
    for o in list(before.__class__([o for o in bpy.data.objects if o not in before])): pass
    for o in [o for o in bpy.data.objects if o not in before]: bpy.data.objects.remove(o,do_unlink=True)
print("UAPROBE DONE")
