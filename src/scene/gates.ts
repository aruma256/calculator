import * as THREE from 'three';
import type { Chip } from '../sim/chip.ts';
import { GATE_D, Y, type Layout } from '../sim/layout.ts';
import type { GateType } from '../sim/netlist.ts';
import { gateMaterial, wireMaterial } from './shaders.ts';

/** 論理記号の輪郭。下(z=GATE_D)が入力、上(z=0)が出力 */
function symbol(type: GateType): THREE.BufferGeometry {
  const D = GATE_D;
  const shapes: THREE.Shape[] = [];
  const s = new THREE.Shape();
  const bubble = type === 'NAND' || type === 'NOR' || type === 'NOT';
  const top = bubble ? 0.3 : 0.06;
  switch (type) {
    case 'AND': case 'NAND':
      s.moveTo(0.08, D - 0.05); s.lineTo(0.92, D - 0.05); s.lineTo(0.92, 0.75);
      s.quadraticCurveTo(0.92, top, 0.5, top); s.quadraticCurveTo(0.08, top, 0.08, 0.75);
      break;
    case 'OR': case 'NOR': case 'XOR': {
      const d = type === 'XOR' ? D - 0.24 : D - 0.02;
      s.moveTo(0.06, d); s.quadraticCurveTo(0.5, d - 0.26, 0.94, d);
      s.quadraticCurveTo(0.95, 0.65, 0.5, top); s.quadraticCurveTo(0.05, 0.65, 0.06, d);
      if (type === 'XOR') {
        const t = new THREE.Shape();
        t.moveTo(0.06, D - 0.02); t.quadraticCurveTo(0.5, D - 0.28, 0.94, D - 0.02);
        t.lineTo(0.94, D - 0.11); t.quadraticCurveTo(0.5, D - 0.37, 0.06, D - 0.11);
        shapes.push(t);
      }
      break;
    }
    case 'INPUT': s.absarc(0.5, 0.5, 0.42, 0, Math.PI * 2); break;
    case 'BAR': s.moveTo(0, -0.07); s.lineTo(1, -0.07); s.lineTo(1, 0.07); s.lineTo(0, 0.07); break;
    case 'SW':
      // キー接点: 向かい合う 2 枚の半円
      for (const k of [-1, 1]) {
        const t = new THREE.Shape();
        const c = 0.5 + k * 0.07, a = k < 0 ? Math.PI / 2 : -Math.PI / 2;
        t.absellipse(c, 0, 0.43, 1.6, a, a + Math.PI, false, 0);
        shapes.push(t);
      }
      break;
    default: s.moveTo(0.08, D - 0.05); s.lineTo(0.92, D - 0.05); s.lineTo(0.5, top); // BUF, NOT
  }
  if (type !== 'SW') shapes.push(s);
  if (bubble) { const c = new THREE.Shape(); c.absarc(0.5, 0.16, 0.13, 0, Math.PI * 2); shapes.push(c); }
  const flat = type === 'BAR' || type === 'SW';
  const g = new THREE.ExtrudeGeometry(shapes, { depth: flat ? 0.12 : 0.45, bevelEnabled: false, curveSegments: type === 'SW' ? 16 : 5 });
  g.rotateX(Math.PI / 2); // (x, y) → (x, z)。押し出しは -y 方向
  g.translate(0, flat ? 0.12 : 0.45, 0);
  if (flat) g.scale(1, 1, 1);
  return g;
}

export function buildGates(chip: Chip, L: Layout): THREE.Group {
  const group = new THREE.Group();
  const byType = new Map<GateType, number[]>();
  for (const g of chip.gates) {
    if (g.type === 'INPUT' && L.gates[g.id].layer) continue; // キー入力 = 指
    if (g.type === 'BAR' && !g.inputs.length) continue;
    byType.set(g.type, [...(byType.get(g.type) ?? []), g.id]);
  }
  for (const [type, ids] of byType) {
    const src = symbol(type);
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', src.getAttribute('position'));
    const pos = new Float32Array(ids.length * 4), net = new Float32Array(ids.length * 2);
    ids.forEach((id, i) => {
      const p = L.gates[id];
      const y = type === 'SW' ? Y.keyBoard : type === 'BAR' ? (p.layer ? Y.bar : Y.m2) - 0.06 : 0;
      pos.set([p.x, y, p.z, p.layer], i * 4);
      net.set([id, type === 'BAR' || type === 'SW' ? p.w : 1], i * 2);
    });
    geo.setAttribute('aPos', new THREE.InstancedBufferAttribute(pos, 4));
    geo.setAttribute('aNet', new THREE.InstancedBufferAttribute(net, 2));
    geo.instanceCount = ids.length;
    const mesh = new THREE.Mesh(geo, gateMaterial);
    mesh.frustumCulled = false;
    group.add(mesh);
  }
  return group;
}

export function buildWires(L: Layout): THREE.Mesh {
  const geo = new THREE.InstancedBufferGeometry();
  const v = [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1, 1, 1, 1];
  geo.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  // 底面は見えないので省く
  geo.setIndex([2, 6, 3, 3, 6, 7, 4, 5, 6, 5, 7, 6, 0, 2, 1, 1, 2, 3, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5]);
  const n = L.segs.length;
  const a = new Float32Array(n * 3), b = new Float32Array(n * 3), info = new Float32Array(n * 4);
  L.segs.forEach((s, i) => { a.set(s.a, i * 3); b.set(s.b, i * 3); info.set([s.net, s.la, s.lb, s.w], i * 4); });
  geo.setAttribute('aA', new THREE.InstancedBufferAttribute(a, 3));
  geo.setAttribute('aB', new THREE.InstancedBufferAttribute(b, 3));
  geo.setAttribute('aInfo', new THREE.InstancedBufferAttribute(info, 4));
  geo.instanceCount = n;
  const mesh = new THREE.Mesh(geo, wireMaterial);
  mesh.frustumCulled = false;
  return mesh;
}
