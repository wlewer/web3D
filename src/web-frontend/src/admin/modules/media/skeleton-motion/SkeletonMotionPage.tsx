/**
 * 骨骼动态体系（媒体组，与「模型环绕录制」同级）
 * 写实真人皮肤人体（可切换角色/皮肤）+ 专业动捕动作库：
 *   - 位移 locomotion：100STYLE 长片段（45s 不重复）
 *   - 功夫套路 kungfu / 格斗 combat：UAL 剑术拳法连招
 *   - 日常 daily：UAL 生活动画
 * 资产管线：scripts/blender/retarget_mocap_library.py（Blender 5.3 无头重定向）
 * 动作清单：public/skeleton/motions.json
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Badge, Button, Card, ColorPicker, Drawer, Segmented, Slider, Space, Switch, Tabs, Tag, Tooltip, Typography } from 'antd';
import { SettingOutlined, UnorderedListOutlined } from '@ant-design/icons';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

const MOTIONS_URL = '/skeleton/motions.json';

interface CharacterDef { id: string; label: string; glb: string; ext?: string; embedded?: boolean }
const CHARACTERS: CharacterDef[] = [
  { id: 'hi-female', label: '高保真·女', glb: '/skeleton/human-hi-female.glb', ext: '/skeleton/human-hi-female-ext.glb' },
  { id: 'hi-male', label: '高保真·男', glb: '/skeleton/human-hi-male.glb', ext: '/skeleton/human-hi-male-ext.glb' },
];

// 高保真人体自带 UE 骨架动捕：按命名归类并生成本角色的动作清单
const UE_CATEGORY = (name: string): string => {
  if (/Sword|Melee|Hook|Combo|Throw|Shield|Axe|Aerial|GroundPound|Uppercut|Slash/i.test(name)) return 'kungfu';
  if (/Punch|Attack|Dodge|Block|Hit|Kick|Duck|Bend|Counter/i.test(name)) return 'combat';
  if (/Walk|Run|Jog|Sprint|Idle|Slide|Climb|Jump|Crawl|Crouch|Lay|Land|Start|Exit|Enter/i.test(name)) return 'locomotion';
  return 'daily';
};
const UE_LABEL = (name: string) =>
  name.replace(/_/g, ' ').replace(/Loop/gi, '循环').replace(/Fwd/gi, '前').replace(/Bwd/gi, '后');

interface MotionMeta { id: string; category: string; label: string; frames: number; fps: number }

const CATEGORY_TABS: Record<string, string> = {
  locomotion: '位移',
  taichi: '太极',
  radiogym: '广播体操',
  kungfu: '功夫套路',
  combat: '格斗',
  daily: '日常',
  mocap: '原始动捕',
};

const sanName = (n: string) => THREE.PropertyBinding.sanitizeNodeName(n);
// mixamo 名 → UE 名别名（高保真人体为 UE 骨架）
const UE_ALIAS: Record<string, string> = { Hips: 'pelvis', LeftHand: 'hand_l', RightHand: 'hand_r', Head: 'Head' };
const aliasOf = (n: string) => {
  const base = n.replace(/^mixamorig:?/i, '');
  return UE_ALIAS[base] || base;
};

const LS_KEY = 'skeleton-motion-settings';
interface Settings { speed: number; showSkeleton: boolean; showGround: boolean; loop: boolean; tint: string; character: string }
const defaultSettings: Settings = { speed: 1, showSkeleton: false, showGround: true, loop: true, tint: '#ffffff', character: 'hi-female' };
const loadSettings = (): Settings => {
  try { return { ...defaultSettings, ...JSON.parse(localStorage.getItem(LS_KEY) || '{}') }; } catch { return defaultSettings; }
};

const SkeletonMotionPage: React.FC = () => {
  const mountRef = useRef<HTMLDivElement>(null);
  const modelGroupRef = useRef<THREE.Group | null>(null);
  const mixerRef = useRef<THREE.AnimationMixer | null>(null);
  const bonesRef = useRef<Record<string, THREE.Bone>>({});
  const clipCacheRef = useRef<Record<string, THREE.AnimationClip>>({});
  const helperRef = useRef<THREE.SkeletonHelper | null>(null);
  const gridRef = useRef<THREE.GridHelper | null>(null);
  const matsRef = useRef<THREE.MeshStandardMaterial[]>([]);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const rafRef = useRef(0);
  const attachGenRef = useRef(0);
  const restRef = useRef<Record<string, { q: THREE.Quaternion; p: THREE.Vector3; s: THREE.Vector3 }>>({});
  const [metas, setMetas] = useState<MotionMeta[]>([]);
  const [active, setActive] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [notReady, setNotReady] = useState(false);
  const [jointCount, setJointCount] = useState(0);
  const [tab, setTab] = useState<string>('locomotion');
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [drawer, setDrawer] = useState(false);
  const [motionDrawer, setMotionDrawer] = useState(false);
  const [charLoading, setCharLoading] = useState(false);
  const activeRef = useRef('');
  activeRef.current = active;

  const play = useCallback((name: string) => {
    const mixer = mixerRef.current;
    const clip = clipCacheRef.current[name];
    if (!mixer || !clip) return;
    mixer.stopAllAction();
    // 骨骼先归位到绑定姿态，避免未被新动作覆盖的骨骼残留上一套姿态
    const rest = restRef.current;
    Object.values(bonesRef.current).forEach((b) => {
      const r = rest[b.name];
      if (r) { b.quaternion.copy(r.q); b.position.copy(r.p); b.scale.copy(r.s); }
    });
    const action = mixer.clipAction(clip);
    action.reset().setLoop(settings.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity).play();
    action.timeScale = settings.speed;
    (mixer as any)._currentAction = action;
    setActive(name);
  }, [settings.loop, settings.speed]);

  const applySettings = useCallback((s: Settings) => {
    setSettings(s);
    localStorage.setItem(LS_KEY, JSON.stringify(s));
    if (helperRef.current) helperRef.current.visible = s.showSkeleton;
    if (gridRef.current) gridRef.current.visible = s.showGround;
    matsRef.current.forEach((m) => { m.color.set(s.tint); m.needsUpdate = true; });
    const action = (mixerRef.current as any)?._currentAction;
    if (action) {
      action.setLoop(s.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
      action.clampWhenFinished = !s.loop;
      action.timeScale = s.speed;
    }
  }, []);

  const attachCharacter = useCallback((char: CharacterDef, motions: MotionMeta[]) => {
    const scene = sceneRef.current;
    if (!scene) return;
    const gen = ++attachGenRef.current;
    if (modelGroupRef.current) {
      scene.remove(modelGroupRef.current);
      modelGroupRef.current.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) { m.geometry?.dispose(); }
      });
    }
    if (helperRef.current) { scene.remove(helperRef.current); helperRef.current = null; }
    setCharLoading(true);
    new GLTFLoader().loadAsync(char.glb).then((gltf: any) => {
      if (gen !== attachGenRef.current) {
        gltf.scene.traverse((o: THREE.Object3D) => {
          const m = o as THREE.Mesh;
          if (m.isMesh) { m.geometry?.dispose(); }
        });
        return;
      }
      const group = new THREE.Group();
      group.add(gltf.scene);
      scene.add(group);
      modelGroupRef.current = group;

      const mixer = new THREE.AnimationMixer(gltf.scene);
      mixerRef.current = mixer;
      const cache: Record<string, THREE.AnimationClip> = {};
      gltf.animations.forEach((c: THREE.AnimationClip) => { cache[c.name] = c; });
      clipCacheRef.current = cache;

      const bones: Record<string, THREE.Bone> = {};
      const rest: Record<string, { q: THREE.Quaternion; p: THREE.Vector3; s: THREE.Vector3 }> = {};
      gltf.scene.traverse((o: THREE.Object3D) => {
        if ((o as THREE.Bone).isBone) {
          const b = o as THREE.Bone;
          bones[b.name] = b;
          rest[b.name] = { q: b.quaternion.clone(), p: b.position.clone(), s: b.scale.clone() };
        }
      });
      bonesRef.current = bones;
      restRef.current = rest;
      setJointCount(Object.keys(bones).length);

      const helper = new THREE.SkeletonHelper(gltf.scene);
      helper.visible = settings.showSkeleton;
      helperRef.current = helper;
      scene.add(helper);

      matsRef.current = [];
      gltf.scene.traverse((o: THREE.Object3D) => {
        const m = o as THREE.Mesh;
        m.castShadow = true; m.receiveShadow = true;
        if (m.isMesh && (m.material as any)?.isMeshStandardMaterial) {
          const mt = m.material as THREE.MeshStandardMaterial;
          mt.envMapIntensity = 0.85;
          mt.roughness = Math.min(1, (mt.roughness ?? 0.6) * 1.05);
          if (/Outfit|Hair|Beard|Headwear/i.test(mt.name || '')) {
            mt.polygonOffset = true;
            mt.polygonOffsetFactor = -1;
            mt.polygonOffsetUnits = -1;
          }
          if (!/HI_Suit/i.test(mt.name || '')) matsRef.current.push(mt);
        }
      });
      matsRef.current.forEach((mt) => mt.color.set(settings.tint));

      let effectiveMotions: MotionMeta[] = motions;
      if (char.embedded) {
        effectiveMotions = gltf.animations
          .filter((c: THREE.AnimationClip) => c.duration >= 1)
          .map((c: THREE.AnimationClip) => ({
            id: c.name,
            category: UE_CATEGORY(c.name),
            label: UE_LABEL(c.name),
            frames: Math.round(c.duration * 30),
            fps: 30,
          }));
        setMetas(effectiveMotions);
        setTab(effectiveMotions[0]?.category || 'locomotion');
      }
      const available = effectiveMotions.filter((mm) => !!cache[mm.id]);
      // 扩展动作包（太极/广播体操）异步合并，覆写同名旧剪辑
      if (char.ext) new GLTFLoader().loadAsync(char.ext).then((extG: any) => {
        if (gen !== attachGenRef.current) return;
        const merged: string[] = [];
        extG.animations.forEach((c: THREE.AnimationClip) => { cache[c.name] = c; merged.push(c.name); });
        clipCacheRef.current = { ...cache };
        console.info('[skeleton-motion] ext merged:', merged.length, 'clips');
        const h = (window as any).__skeletonMotion;
        if (h) h.animations = Object.keys(cache);
        if (merged.includes(activeRef.current)) play(activeRef.current);
        else if (!activeRef.current) {
          const first = pref.map((id) => merged.find((m) => m === id)).find(Boolean) || merged.find((m) => /^Idle_/.test(m)) || merged[0];
          if (first) play(first);
        }
      }).catch((e: any) => {
        console.warn('[skeleton-motion] ext load failed:', char.ext, e?.message || e);
        setError(`扩展动作包加载失败: ${e?.message || e}`);
      });

      const pref = ['locomotion.Neutral_ID', 'kungfu.leg_basic', 'kungfu.extended_1'];
      const idle = available.find((mm) => /^Idle_/i.test(mm.id));
      const resume = available.find((mm) => mm.id === activeRef.current)
        || pref.map((id) => available.find((mm) => mm.id === id)).find(Boolean)
        || (char.embedded ? idle : undefined)
        || available[0];
      if (resume) play(resume.id);
      setCharLoading(false);

      (window as any).__skeletonMotion = {
        animations: Object.keys(cache),
        metas: effectiveMotions,
        boneNames: Object.keys(bones),
        character: char.id,
        play,
        getBoneWorld: (n: string) => {
          const b = bones[n] || bones[sanName(n)] || bones[sanName(n).replace(/^mixamorig_?/i, '')] || bones[sanName(aliasOf(n))];
          if (!b) return null;
          const v = new THREE.Vector3();
          b.getWorldPosition(v);
          return [v.x, v.y, v.z];
        },
      };
    }).catch((e: any) => {
      if (gen !== attachGenRef.current) return;
      setCharLoading(false);
      setError(`角色「${char.label}」加载失败: ${e?.message || e}`);
    });
  }, [play, settings.showSkeleton, settings.tint]);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setSize(mount.clientWidth, mount.clientHeight || 620);
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xeef0f3);
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    sceneRef.current = scene;
    const camera = new THREE.PerspectiveCamera(40, mount.clientWidth / (mount.clientHeight || 620), 0.05, 60);
    camera.position.set(1.2, 1.5, 2.6);

    const grid = new THREE.GridHelper(8, 32, 0xc4c8cf, 0xe2e5ea);
    gridRef.current = grid;
    scene.add(grid);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8a9099, 0.9));
    const dir = new THREE.DirectionalLight(0xffffff, 2.2);
    dir.position.set(2.5, 4.5, 3);
    dir.castShadow = true;
    dir.shadow.mapSize.set(1024, 1024);
    dir.shadow.camera.near = 0.5; dir.shadow.camera.far = 12;
    dir.shadow.camera.left = -3; dir.shadow.camera.right = 3;
    dir.shadow.camera.top = 3; dir.shadow.camera.bottom = -3;
    dir.shadow.bias = -0.0005;
    scene.add(dir);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(30, 30), new THREE.ShadowMaterial({ opacity: 0.22 }));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0.95, 0);
    controls.enableDamping = true;

    const ro = new ResizeObserver(() => {
      const w = mount.clientWidth || 1;
      const h = mount.clientHeight || 1;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    });
    ro.observe(mount);

    let retryTimer = 0;
    const loadAll = () => {
      fetch(MOTIONS_URL).then((r) => {
        const ct = r.headers.get('content-type') || '';
        if (!r.ok || !ct.includes('json')) throw new Error('NOT_READY');
        return r.json();
      }).then((motions: MotionMeta[]) => {
        setNotReady(false);
        setMetas(motions);
        const first = motions.find((m) => m.category === 'locomotion') || motions[0];
        if (first) setTab(first.category);
        const char = CHARACTERS.find((c) => c.id === settings.character) || CHARACTERS[0];
        attachCharacter(char, motions);
      }).catch((e: any) => {
        if (e?.message === 'NOT_READY') {
          setNotReady(true);
          retryTimer = window.setTimeout(loadAll, 5000);
        } else {
          setError(`动作清单加载失败: ${e?.message || e}`);
        }
      });
    };
    loadAll();

    const clock = new THREE.Clock();
    let last = { t: 0, p: new THREE.Vector3() };
    const loopFn = () => {
      const dt = clock.getDelta();
      mixerRef.current?.update(dt);
      // 原地锚定：按髋骨世界水平位移反向平移模型组（保 y 高度）
      const group = modelGroupRef.current;
      const hip = bonesRef.current['mixamorigHips'] || bonesRef.current['Hips'] || bonesRef.current['pelvis'];
      if (group && hip) {
        group.position.set(0, 0, 0);
        hip.updateWorldMatrix(true, false);
        const hw = new THREE.Vector3();
        hip.getWorldPosition(hw);
        group.position.set(-hw.x, 0, -hw.z);
      }
      controls.update();
      renderer.render(scene, camera);
      const hand = bonesRef.current[sanName('mixamorig:LeftHand')] || bonesRef.current['LeftHand'] || bonesRef.current['hand_l'];
      if (hand) {
        const now = performance.now();
        const p = new THREE.Vector3();
        hand.getWorldPosition(p);
        if (last.t && now - last.t > 400) {
          const el = document.getElementById('wrist-speed');
          if (el) el.textContent = (p.distanceTo(last.p) / ((now - last.t) / 1000)).toFixed(2);
          last = { t: now, p };
        } else if (!last.t) {
          last = { t: now, p };
        }
      }
      rafRef.current = requestAnimationFrame(loopFn);
    };
    loopFn();

    return () => {
      attachGenRef.current++;
      cancelAnimationFrame(rafRef.current);
      clearTimeout(retryTimer);
      ro.disconnect();
      if (modelGroupRef.current && sceneRef.current) {
        sceneRef.current.remove(modelGroupRef.current);
        modelGroupRef.current = null;
      }
      delete (window as any).__skeletonMotion;
      mixerRef.current?.stopAllAction();
      controls.dispose();
      renderer.dispose();
      if (renderer.domElement.parentElement === mount) mount.removeChild(renderer.domElement);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const byCat = useMemo(() => {
    const g: Record<string, MotionMeta[]> = {};
    metas.forEach((m) => { (g[m.category] = g[m.category] || []).push(m); });
    return g;
  }, [metas]);

  const tabItems = useMemo(
    () => Object.keys(CATEGORY_TABS).filter((c) => byCat[c]?.length).map((c) => ({ key: c, label: `${CATEGORY_TABS[c]}（${byCat[c].length}）` })),
    [byCat],
  );

  const list = byCat[tab] || [];
  const dur = (m: MotionMeta) => Math.round((m.frames / (m.fps || 30)) * 10) / 10;

  return (
    <div style={{ padding: 16 }}>
      <Card
        title="写实人体 · 动捕库"
        extra={
          <Space>
            <Tag>{jointCount ? `${jointCount} 根骨骼` : '加载中'}</Tag>
            <Tag color={charLoading ? 'blue' : 'green'}>{charLoading ? '切换中' : '动捕'}</Tag>
            <Button icon={<UnorderedListOutlined />} onClick={() => setMotionDrawer(true)} data-testid="motion-panel">
              动态体系<Badge count={metas.length} size="small" style={{ marginLeft: 6, backgroundColor: '#1677ff' }} />
            </Button>
            <Tooltip title="人体与播放设置">
              <Button icon={<SettingOutlined />} onClick={() => setDrawer(true)} data-testid="motion-settings" />
            </Tooltip>
          </Space>
        }
        styles={{ body: { padding: 0 } }}
        style={{ width: '100%' }}
      >
        {error && <Alert type="error" message={error} closable onClose={() => setError('')} style={{ margin: 12 }} />}
        {notReady && (
          <Alert type="info" showIcon style={{ margin: 12 }}
            message="动捕库生成中"
            description="写实人体与动作库正在由 Blender 重定向管线烘焙，页面每 5 秒自动重试。" />
        )}
        <div ref={mountRef} style={{ width: '100%', height: 'calc(100vh - 160px)', minHeight: 520 }} />
      </Card>
      <Drawer
        title={<Space>动态体系<Badge count={list.length} size="small" style={{ backgroundColor: '#1677ff' }} /><Typography.Text type="secondary" style={{ fontSize: 12 }}>点哪套动哪套</Typography.Text></Space>}
        placement="right"
        width={440}
        open={motionDrawer}
        onClose={() => setMotionDrawer(false)}
        data-testid="motion-drawer"
      >
        <Tabs items={tabItems} activeKey={tab} onChange={(k) => setTab(k)} size="small" />
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 8, maxHeight: 'calc(100vh - 280px)', minHeight: 200, overflowY: 'auto' }}>
          {list.map((m) => (
            <Button
              key={m.id}
              type={active === m.id ? 'primary' : 'default'}
              block
              onClick={() => play(m.id)}
              data-testid={`motion-${m.id}`}
              style={{ height: 56, whiteSpace: 'normal' }}
            >
              <div style={{ fontSize: 13 }}>{m.label}</div>
              <Typography.Text type="secondary" style={{ fontSize: 11 }}>{dur(m)}s</Typography.Text>
            </Button>
          ))}
          {!list.length && <Typography.Text type="secondary">{notReady ? '动捕库生成中，稍后自动出现…' : '该分类暂无动作'}</Typography.Text>}
        </div>
        <Typography.Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 8 }}>
          同一套骨骼，点哪套动哪套；左手速度 <span id="wrist-speed">-</span> m/s
          <br />动作来源：Universal Animation Library (CC0) · 100STYLE · Open Motion Project by ACCAD/Ohio State (CC BY 3.0)
        </Typography.Text>
      </Drawer>
      <Drawer title="人体与播放设置" open={drawer} onClose={() => setDrawer(false)} width={320}>
        <Space direction="vertical" style={{ width: '100%' }} size="large">
          <div>
            <Typography.Text>角色 / 仿真皮肤</Typography.Text>
            <Segmented
              block
              style={{ marginTop: 8 }}
              value={settings.character}
              options={CHARACTERS.map((c) => ({ label: c.label, value: c.id }))}
              onChange={(v) => {
                const s = { ...settings, character: v as string };
                applySettings(s);
                attachCharacter(CHARACTERS.find((c) => c.id === v)!, metas);
              }}
              data-testid="character-switch"
            />
          </div>
          <div>
            <Typography.Text>播放速度（{settings.speed.toFixed(2)}×）</Typography.Text>
            <Slider min={0.25} max={2} step={0.05} value={settings.speed} onChange={(v) => applySettings({ ...settings, speed: v })} />
          </div>
          <Space style={{ width: '100%', justifyContent: 'space-between' }}>
            <Typography.Text>循环播放</Typography.Text>
            <Switch checked={settings.loop} onChange={(v) => applySettings({ ...settings, loop: v })} />
          </Space>
          <Space style={{ width: '100%', justifyContent: 'space-between' }}>
            <Typography.Text>显示骨架</Typography.Text>
            <Switch checked={settings.showSkeleton} onChange={(v) => applySettings({ ...settings, showSkeleton: v })} />
          </Space>
          <Space style={{ width: '100%', justifyContent: 'space-between' }}>
            <Typography.Text>显示地面网格</Typography.Text>
            <Switch checked={settings.showGround} onChange={(v) => applySettings({ ...settings, showGround: v })} />
          </Space>
          <Space style={{ width: '100%', justifyContent: 'space-between' }}>
            <Typography.Text>肤色/服装色调</Typography.Text>
            <ColorPicker value={settings.tint} onChange={(c: any) => applySettings({ ...settings, tint: c?.toHexString?.() || '#ffffff' })} />
          </Space>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>设置即时生效并持久化（下次进入保持）。</Typography.Text>
        </Space>
      </Drawer>
    </div>
  );
};

export default SkeletonMotionPage;
