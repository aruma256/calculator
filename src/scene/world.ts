import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { Chip } from '../sim/chip.ts';
import { GATE_D, WIDTH, type Layout } from '../sim/layout.ts';
import type { Machine } from '../sim/machine.ts';
import { buildBoard, buildBody, buildLabels, type Body } from './body.ts';
import { buildGates, buildWires } from './gates.ts';
import type { Lcd } from './lcd.ts';
import { shared, STATE_W } from './shaders.ts';

export type View = 'calc' | 'xray' | 'explode' | 'board';
interface Look { explode: number; front: number; mid: number; dark: number }
const LOOKS: Record<View, Look> = {
  calc: { explode: 0, front: 1, mid: 1, dark: 0 },
  xray: { explode: 0, front: 0.13, mid: 0.45, dark: 1 },
  explode: { explode: 1, front: 1, mid: 1, dark: 1 },
  board: { explode: 1, front: 0, mid: 0, dark: 1 },
};
const LIGHT_BG = new THREE.Color('#d9d2c5'), DARK_BG = new THREE.Color('#0b1114');

export class World {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(32, 1, 1, 3000);
  private controls: OrbitControls;
  private root = new THREE.Group();
  private body: Body;
  private internals = new THREE.Group();
  private board = new THREE.Group();
  private state: Uint8Array;
  private tex: THREE.DataTexture;
  private smooth: Float32Array;
  private act: Float32Array;
  private mark: Uint8Array;
  private look: Look = { ...LOOKS.calc };
  private tween: { t: number; dur: number; from: Look; to: Look; p0: THREE.Vector3; p1: THREE.Vector3; t0: THREE.Vector3; t1: THREE.Vector3 } | null = null;
  private floor: THREE.Mesh;
  private sun: THREE.DirectionalLight;
  private fingers = new Set<string>();
  private L: Layout;
  private lcd: Lcd;
  private canvas: HTMLCanvasElement;
  /** UI パネルに隠れる幅(px)。被写体を残りの領域の中央に置く */
  inset = { left: 0, right: 0, top: 0, bottom: 0 };
  view: View = 'calc';
  onKeyDown?: (key: string) => void;
  onKeyUp?: (key: string) => void;
  onPick?: (gate: number | null) => void;

  constructor(canvas: HTMLCanvasElement, chip: Chip, L: Layout, lcd: Lcd) {
    this.canvas = canvas; this.L = L; this.lcd = lcd;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.toneMapping = THREE.NoToneMapping;

    const n = chip.gates.length, h = Math.ceil(n / STATE_W);
    this.state = new Uint8Array(STATE_W * h * 4);
    this.tex = new THREE.DataTexture(this.state, STATE_W, h);
    shared.uState.value = this.tex;
    this.smooth = new Float32Array(n);
    this.act = new Float32Array(n);
    this.mark = new Uint8Array(n);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.42;
    this.scene.background = LIGHT_BG.clone();

    this.body = buildBody(L, lcd.canvas);
    this.board.add(buildBoard(L, this.renderer.capabilities.maxTextureSize), buildLabels(L));
    this.internals.add(buildGates(chip, L), buildWires(L));
    this.root.add(this.body.bottom, this.board, this.internals, this.body.keyBoard, this.body.lcd, this.body.front);
    this.root.position.set(-WIDTH / 2, 0, -L.depth / 2);
    this.scene.add(this.root);

    this.sun = new THREE.DirectionalLight('#fff4e2', 1.25);
    this.sun.position.set(-110, 210, -90);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.radius = 5;
    this.sun.shadow.normalBias = 0.25;
    Object.assign(this.sun.shadow.camera, { left: -150, right: 150, top: 150, bottom: -150, near: 20, far: 500 });
    this.scene.add(this.sun);
    const floorGeo = new THREE.PlaneGeometry(2000, 2000);
    floorGeo.rotateX(-Math.PI / 2);
    this.floor = new THREE.Mesh(floorGeo, new THREE.ShadowMaterial({ opacity: 0.26 }));
    this.floor.position.y = -4;
    this.floor.receiveShadow = true;
    this.scene.add(this.floor);

    this.controls = new OrbitControls(this.camera, canvas);
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.12, minDistance: 8, maxDistance: 900, zoomToCursor: true, maxPolarAngle: Math.PI * 0.54 });
    this.controls.addEventListener('start', () => { if (this.tween) this.tween.dur = this.tween.t; });
    this.bindPointer();
    this.resize();
    const [p, t] = this.pose('calc');
    this.camera.position.copy(p); this.controls.target.copy(t);
  }

  // ---- カメラ ---------------------------------------------------------------
  /** 大きさ (w × d) の面が、パネルを除いた領域に収まる距離 */
  private fit(w: number, d: number) {
    const W = this.canvas.clientWidth, H = this.canvas.clientHeight;
    const { left, right, top, bottom } = this.inset;
    const tan = Math.tan((this.camera.fov * Math.PI) / 360);
    return Math.max((d * H) / Math.max(120, H - top - bottom), (w * H) / Math.max(120, W - left - right)) / (2 * tan);
  }

  private pose(v: View): [THREE.Vector3, THREE.Vector3] {
    const D = this.L.depth;
    if (v === 'explode') {
      const r = this.fit(238, 240);
      return [new THREE.Vector3(-0.52, 0.5, 0.72).normalize().multiplyScalar(r).add(new THREE.Vector3(0, 40, 0)), new THREE.Vector3(0, 40, 0)];
    }
    if (v === 'board') return [new THREE.Vector3(0, this.fit(WIDTH + 6, D + 10), 1), new THREE.Vector3(0, 0, 0)];
    const r = this.fit(WIDTH + 64, D + 26);
    const dir = v === 'calc' ? new THREE.Vector3(0.07, 1, 0.42) : new THREE.Vector3(-0.2, 1, 0.5);
    return [dir.normalize().multiplyScalar(r), new THREE.Vector3(0, 4, 0)];
  }

  setView(v: View) {
    this.view = v;
    const [p, t] = this.pose(v);
    this.go(p, t, LOOKS[v], 1.3);
  }

  /** 基板上の長方形へ寄る */
  focus(x0: number, x1: number, z0: number, z1: number) {
    this.view = 'board';
    const c = new THREE.Vector3((x0 + x1) / 2 - WIDTH / 2, 0, (z0 + z1) / 2 - this.L.depth / 2);
    const r = Math.max(14, this.fit((x1 - x0) * 1.08, (z1 - z0) * 1.25));
    this.go(new THREE.Vector3(0, 0.9, 0.43).normalize().multiplyScalar(r).add(c), c, LOOKS.board, 1.2);
  }

  private go(p1: THREE.Vector3, t1: THREE.Vector3, to: Look, dur: number) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) dur = 0.001;
    this.tween = { t: 0, dur, from: { ...this.look }, to, p0: this.camera.position.clone(), p1, t0: this.controls.target.clone(), t1 };
  }

  resize() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    const { left, right, top, bottom } = this.inset;
    this.camera.setViewOffset(w, h, (right - left) / 2, (bottom - top) / 2, w, h);
    this.camera.updateProjectionMatrix();
  }

  // ---- 入力 ----------------------------------------------------------------
  private ray(e: PointerEvent) {
    const r = this.canvas.getBoundingClientRect();
    const rc = new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2), this.camera);
    return rc;
  }
  private keyAt(e: PointerEvent): string | null {
    if (!this.body.front.visible) return null;
    const hit = this.ray(e).intersectObjects(this.body.front.children, true)[0];
    return hit?.object.userData.key ?? null;
  }
  gateAt(e: PointerEvent): number | null {
    const o = this.ray(e).ray, y = 0.4 + shared.uOffset.value.x;
    const t = (y - o.origin.y) / o.direction.y;
    if (t <= 0) return null;
    const x = o.origin.x + o.direction.x * t + WIDTH / 2, z = o.origin.z + o.direction.z * t + this.L.depth / 2;
    for (const row of this.L.rows) {
      if (z < row.z - 0.15 || z > row.z + GATE_D + 0.15) continue;
      return row.gates.find((g) => x >= this.L.gates[g].x && x < this.L.gates[g].x + 1) ?? null;
    }
    return null;
  }

  private bindPointer() {
    const c = this.canvas;
    let down: { x: number; y: number; key: string | null; id: number } | null = null;
    // OrbitControls より先に受け取り、キーを押したときは視点を動かさない
    c.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary || e.button) { if (down) down.x = NaN; return; }
      const key = this.keyAt(e);
      down = { x: e.clientX, y: e.clientY, key, id: e.pointerId };
      if (key) {
        this.controls.enabled = false;
        this.onKeyDown?.(key);
        e.stopImmediatePropagation();
      }
    }, { capture: true });
    const up = (e: PointerEvent) => {
      if (!down || e.pointerId !== down.id) return;
      if (down.key) { this.onKeyUp?.(down.key); this.controls.enabled = true; }
      else if (e.type === 'pointerup' && this.look.front < 0.5 && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 6) this.onPick?.(this.gateAt(e));
      down = null;
    };
    addEventListener('pointerup', up);
    addEventListener('pointercancel', up);
    c.addEventListener('pointermove', (e) => {
      if (e.buttons || e.pointerType !== 'mouse') return;
      const hot = this.look.front > 0.5 ? this.keyAt(e) !== null : this.look.front < 0.05 && this.gateAt(e) !== null;
      c.style.cursor = hot ? 'pointer' : 'grab';
    });
  }

  finger(key: string, down: boolean) { if (down) this.fingers.add(key); else this.fingers.delete(key); }

  /** 選んだゲートの入力線・出力線だけを浮かび上がらせる */
  select(gate: number | null, inputs: number[]) {
    this.mark.fill(0);
    inputs.forEach((n) => { this.mark[n] = 128; });
    if (gate !== null) this.mark[gate] = 255;
    shared.uSel.value = gate ?? -1;
    shared.uDim.value = gate === null ? 0 : 1;
  }

  frame(machine: Machine, dt: number, slow: boolean) {
    const tw = this.tween;
    if (tw) {
      tw.t = Math.min(tw.dur, tw.t + dt);
      const k = tw.dur > 0 ? tw.t / tw.dur : 1, e = k * k * (3 - 2 * k);
      (Object.keys(tw.to) as (keyof Look)[]).forEach((n) => { this.look[n] = tw.from[n] + (tw.to[n] - tw.from[n]) * e; });
      this.camera.position.lerpVectors(tw.p0, tw.p1, e);
      this.controls.target.lerpVectors(tw.t0, tw.t1, e);
      if (tw.t >= tw.dur) { this.look = { ...tw.to }; this.tween = null; }
    }
    this.controls.update();

    const { explode: x, front, mid, dark } = this.look;
    const b = this.body;
    b.front.position.y = x * 92; b.lcd.position.y = x * 62; b.keyBoard.position.y = 6.3 + x * 40;
    b.bottom.position.y = -x * 16; this.floor.position.y = -4 - x * 16;
    shared.uOffset.value.set(0, x * 40, x * 62);
    shared.uUpper.value = mid;
    b.fadeFront(front); b.fadeMid(mid);
    (this.scene.background as THREE.Color).lerpColors(LIGHT_BG, DARK_BG, dark);
    this.sun.castShadow = dark < 0.5;
    this.floor.visible = dark < 0.98;
    this.sun.intensity = 1.25 - dark * 0.45;
    // ふたが閉まっている間は中身を描かない(計算は続いている)
    this.internals.visible = this.board.visible = !(front >= 0.995 && x < 0.005);

    const held = machine.held;
    for (const k of b.keys) {
      const on = held.has(k.key) || this.fingers.has(k.key);
      k.press = on ? Math.min(1, k.press + dt * 16) : Math.max(0, k.press - dt * 9);
      k.group.position.y = 11.6 - k.press * 2.2;
    }

    if (this.lcd.update(machine.sim.val, dt)) (b.lcd.userData.texture as THREE.Texture).needsUpdate = true;
    this.updateState(machine, dt, slow);
    shared.uPx.value = (1.1 * 2 * Math.tan((this.camera.fov * Math.PI) / 360)) / (this.canvas.clientHeight * this.renderer.getPixelRatio());
    shared.uCam.value.copy(this.camera.position).sub(this.root.position);
    this.renderer.render(this.scene, this.camera);
  }

  /** 高速動作中は残像つきの平均、スロー中はその瞬間の値を見せる */
  private updateState(machine: Machine, dt: number, slow: boolean) {
    const { val, toggled } = machine.sim;
    const { state, smooth, act, mark } = this;
    const k = slow ? 1 : 1 - Math.exp(-dt / 0.12), decay = Math.exp(-dt / (slow ? 0.5 : 0.18));
    for (let i = 0; i < val.length; i++) {
      smooth[i] += (val[i] - smooth[i]) * k;
      act[i] = toggled[i] ? (slow ? 1 : act[i] + (1 - act[i]) * 0.3) : act[i] * decay;
      toggled[i] = 0;
      state[i * 4] = smooth[i] * 255;
      state[i * 4 + 1] = act[i] * 255;
      state[i * 4 + 2] = mark[i];
      state[i * 4 + 3] = 255;
    }
    this.tex.needsUpdate = true;
  }
}
