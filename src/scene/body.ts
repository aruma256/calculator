import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { BLOCKS } from '../blocks.ts';
import { WIDTH, Y, type Layout } from '../sim/layout.ts';
import { KEYS } from '../sim/microcode.ts';

const CASE_X = 5, CASE_Z = 5, R = 9;
const FRONT_Y = 10;

export interface KeyMesh { key: string; group: THREE.Group; press: number }
export interface Body {
  front: THREE.Group;
  bottom: THREE.Group;
  keyBoard: THREE.Mesh;
  lcd: THREE.Group;
  keys: KeyMesh[];
  /** 不透明度を 0..1 で変える */
  fadeFront(a: number): void;
  fadeMid(a: number): void;
}

function roundRect<T extends THREE.Path>(s: T, x0: number, z0: number, x1: number, z1: number, r: number): T {
  s.moveTo(x0 + r, z0); s.lineTo(x1 - r, z0); s.absarc(x1 - r, z0 + r, r, -Math.PI / 2, 0);
  s.lineTo(x1, z1 - r); s.absarc(x1 - r, z1 - r, r, 0, Math.PI / 2);
  s.lineTo(x0 + r, z1); s.absarc(x0 + r, z1 - r, r, Math.PI / 2, Math.PI);
  s.lineTo(x0, z0 + r); s.absarc(x0 + r, z0 + r, r, Math.PI, Math.PI * 1.5);
  return s;
}

/** (x, z) 平面の形を y0..y0+h に押し出す */
function slab(shape: THREE.Shape, y0: number, h: number, bevel = 0) {
  const g = new THREE.ExtrudeGeometry(shape, { depth: h - bevel * 2, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelOffset: -bevel, bevelSegments: 3, curveSegments: 10 });
  g.rotateX(Math.PI / 2);
  g.translate(0, y0 + h - bevel, 0);
  return g;
}

function canvasTexture(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d')!);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

const plane = (x0: number, z0: number, x1: number, z1: number, y: number, m: THREE.Material) => {
  const g = new THREE.PlaneGeometry(x1 - x0, z1 - z0);
  g.rotateX(-Math.PI / 2);
  const p = new THREE.Mesh(g, m);
  p.position.set((x0 + x1) / 2, y, (z0 + z1) / 2);
  return p;
};

export function buildBoard(L: Layout, maxTex: number): THREE.Group {
  const group = new THREE.Group();
  const D = L.depth;
  const px = Math.min(4096, maxTex) / D;
  const tex = canvasTexture(Math.round(WIDTH * px), Math.round(D * px), (c) => {
    c.fillStyle = '#0a1a1c'; c.fillRect(0, 0, WIDTH * px, D * px);
    c.scale(px, px);
    c.font = '700 1.5px system-ui, "Hiragino Sans", "Noto Sans JP", sans-serif';
    c.textBaseline = 'top';
    for (const b of L.blocks) {
      c.fillStyle = 'rgba(110,190,190,.055)';
      c.fillRect(b.x0 - 0.5, b.z0 - 0.2, b.x1 - b.x0 + 1, b.z1 - b.z0 + 0.4);
      c.strokeStyle = 'rgba(150,215,210,.30)'; c.lineWidth = 0.08;
      c.strokeRect(b.x0 - 0.5, b.z0 - 0.2, b.x1 - b.x0 + 1, b.z1 - b.z0 + 0.4);
    }
  });
  const board = new THREE.Mesh(new THREE.BoxGeometry(WIDTH, 0.8, D), new THREE.MeshBasicMaterial({ color: 0x16393a }));
  board.position.set(WIDTH / 2, -0.45, D / 2);
  group.add(board, plane(0, 0, WIDTH, D, -0.02, new THREE.MeshBasicMaterial({ map: tex })));
  return group;
}

const KEY_STYLE = (k: string): [string, string] =>
  k === 'AC' || k === 'C' ? ['#d8582f', '#fff6ee']
    : /^[\d.]$/.test(k) ? ['#f4f1ea', '#23282c']
      : /^M|√|%|±/.test(k) ? ['#8b9196', '#ffffff'] : ['#4b5258', '#ffffff'];

export function buildBody(L: Layout, lcdCanvas: HTMLCanvasElement): Body {
  const D = L.depth;
  const x0 = -CASE_X, x1 = WIDTH + CASE_X, z0 = -CASE_Z, z1 = D + CASE_Z;
  const front = new THREE.Group(), bottom = new THREE.Group(), lcd = new THREE.Group();
  const frontMats: THREE.Material[] = [], midMats: { m: THREE.Material; base: number }[] = [];
  const std = (color: THREE.ColorRepresentation, roughness: number, extra: THREE.MeshStandardMaterialParameters = {}) => {
    const m = new THREE.MeshStandardMaterial({ color, roughness, ...extra });
    frontMats.push(m);
    return m;
  };

  // ---- 上ケース: 窓とキーの穴をあけた板 + 側壁 ----------------------------------
  const shell = std('#dcdad3', 0.55);
  const lcdWin = [9, 23, WIDTH - 9, 55] as const;
  const solar = [62, 3, WIDTH - 9, 15] as const;
  const kh = L.keyPos[1][0].z - L.keyPos[0][0].z;
  const kw = 18.6, kd = kh * 0.72;
  const plate = roundRect(new THREE.Shape(), x0, z0, x1, z1, R);
  plate.holes.push(roundRect(new THREE.Path(), ...lcdWin, 1.2), roundRect(new THREE.Path(), ...solar, 0.8));
  L.keyPos.flat().forEach(({ x, z }) => plate.holes.push(roundRect(new THREE.Path(), x - kw / 2 - 0.6, z - kd / 2 - 0.6, x + kw / 2 + 0.6, z + kd / 2 + 0.6, 2.6)));
  const ring = roundRect(new THREE.Shape(), x0, z0, x1, z1, R);
  ring.holes.push(roundRect(new THREE.Path(), x0 + 2, z0 + 2, x1 - 2, z1 - 2, R - 2));
  front.add(new THREE.Mesh(slab(plate, FRONT_Y, 2.4, 0.5), shell), new THREE.Mesh(slab(ring, 3, 7.2), shell));
  // LCD まわりの黒いベゼル
  const bezel = roundRect(new THREE.Shape(), 3, 17.5, WIDTH - 3, 60, 3);
  bezel.holes.push(roundRect(new THREE.Path(), ...lcdWin, 1.2));
  front.add(new THREE.Mesh(slab(bezel, FRONT_Y + 2.3, 0.45, 0.15), std('#23272a', 0.35)));
  // 太陽電池
  const solarMat = new THREE.MeshStandardMaterial({
    roughness: 0.25, metalness: 0.2,
    map: canvasTexture(512, 128, (c) => {
      c.fillStyle = '#2a1a22'; c.fillRect(0, 0, 512, 128);
      for (let i = 0; i < 4; i++) { c.fillStyle = ['#3a2530', '#35212c'][i % 2]; c.fillRect(i * 128 + 2, 0, 124, 128); }
    }),
  });
  frontMats.push(solarMat);
  front.add(plane(solar[0], solar[1], solar[2], solar[3], FRONT_Y + 1.2, solarMat));
  const label = new THREE.MeshBasicMaterial({
    transparent: true,
    map: canvasTexture(700, 160, (c) => {
      c.fillStyle = '#3a4046';
      c.font = '800 66px system-ui, sans-serif'; c.fillText('GATE-8', 4, 74);
      c.font = '500 30px system-ui, sans-serif'; c.fillText('8 DIGITS   TWO WAY POWER', 6, 126);
    }),
  });
  frontMats.push(label);
  front.add(plane(4, 2.5, 60, 15.3, FRONT_Y + 2.45, label));

  // ---- キー ---------------------------------------------------------------
  const keys: KeyMesh[] = [];
  const cap = new RoundedBoxGeometry(kw, 7, kd, 4, 1.7);
  const capMats = new Map<string, THREE.Material>();
  KEYS.forEach((row, r) => row.forEach((key, c) => {
    const [bg, fg] = KEY_STYLE(key);
    if (!capMats.has(bg)) capMats.set(bg, std(bg, 0.5));
    const legend = new THREE.MeshBasicMaterial({
      transparent: true, depthWrite: false,
      map: canvasTexture(192, 160, (g) => {
        g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.font = `600 ${key.length > 1 ? 66 : 92}px system-ui, "Helvetica Neue", sans-serif`;
        g.fillText({ '-': '−', 'M-': 'M−', '±': '+/−' }[key] ?? key, 96, 86, 184);
      }),
    });
    frontMats.push(legend);
    const g = new THREE.Group();
    g.position.set(L.keyPos[r][c].x, FRONT_Y + 1.6, L.keyPos[r][c].z);
    const m = new THREE.Mesh(cap, capMats.get(bg)!);
    const l = plane(-7.8, -6.5, 7.8, 6.5, 3.53, legend);
    m.userData.key = l.userData.key = key;
    g.add(m, l);
    front.add(g);
    keys.push({ key, group: g, press: 0 });
  }));
  front.traverse((o) => { if (o instanceof THREE.Mesh) { o.castShadow = true; o.receiveShadow = true; } });

  // ---- 下ケース ------------------------------------------------------------
  const back = new THREE.MeshStandardMaterial({ color: '#cfccc4', roughness: 0.6 });
  bottom.add(
    new THREE.Mesh(slab(roundRect(new THREE.Shape(), x0, z0, x1, z1, R), -4, 2, 0.5), back),
    new THREE.Mesh(slab(ring, -2.6, 5.4), back),
  );
  bottom.traverse((o) => { o.castShadow = true; o.receiveShadow = true; });

  // ---- LCD とキー基板 --------------------------------------------------------
  const mid = <T extends THREE.Material>(m: T, base: number) => { m.transparent = true; midMats.push({ m, base }); return m; };
  const tex = new THREE.CanvasTexture(lcdCanvas);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  lcd.userData.texture = tex;
  lcd.add(plane(8, 22, WIDTH - 8, 56, Y.lcd + 0.95, mid(new THREE.MeshStandardMaterial({ map: tex, roughness: 0.3 }), 1)));
  const glass = new THREE.Mesh(new THREE.BoxGeometry(WIDTH - 6, 0.8, 56), mid(new THREE.MeshStandardMaterial({ color: '#9fc0b8', roughness: 0.1, depthWrite: false }), 0.28));
  glass.position.set(WIDTH / 2, Y.lcd + 0.45, 29);
  lcd.add(glass);
  const kz0 = L.keyPos[0][0].z - 11;
  const keyBoard = new THREE.Mesh(new THREE.BoxGeometry(WIDTH, 0.12, D - kz0), mid(new THREE.MeshStandardMaterial({ color: '#1f6b52', roughness: 0.6, depthWrite: false }), 0.42));
  keyBoard.position.set(WIDTH / 2, Y.keyBoard - 0.1, (D + kz0) / 2);

  const fade = (m: THREE.Material, a: number) => {
    const t = a < 0.995;
    if (m.transparent !== t && !(m instanceof THREE.MeshBasicMaterial)) { m.transparent = t; m.needsUpdate = true; }
    m.opacity = a;
    if (!(m instanceof THREE.MeshBasicMaterial)) m.depthWrite = !t;
  };
  return {
    front, bottom, keyBoard, lcd, keys,
    fadeFront(a) { front.visible = a > 0.01; frontMats.forEach((m) => fade(m, a)); front.traverse((o) => { o.castShadow = a > 0.6; }); },
    fadeMid(a) { keyBoard.visible = lcd.visible = a > 0.01; midMats.forEach(({ m, base }) => { m.opacity = base * a; }); },
  };
}

/** ブロック名の札。拡大しても読めるよう板に貼った別テクスチャにする */
export function buildLabels(L: Layout): THREE.Group {
  const g = new THREE.Group();
  for (const b of L.blocks) {
    const text = BLOCKS[b.name].title;
    let w = 0;
    const tex = canvasTexture(1024, 96, (c) => {
      c.font = '700 60px system-ui, "Hiragino Sans", "Noto Sans JP", sans-serif';
      c.textBaseline = 'middle';
      w = Math.min(1000, c.measureText(text).width + 40);
      c.fillStyle = 'rgba(6,18,20,.86)'; c.fillRect(0, 0, w, 96);
      c.fillStyle = '#d9f2ee'; c.fillText(text, 20, 52);
    });
    tex.repeat.x = w / 1024;
    const h = 1.9, len = (h * w) / 96;
    const m = plane(b.x0, b.z0 - 0.3, b.x0 + len, b.z0 - 0.3 + h, 2.2, new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
    m.renderOrder = 5;
    g.add(m);
  }
  return g;
}
