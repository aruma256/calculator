import * as THREE from 'three';

export const STATE_W = 64;

/** 全マテリアルで共有する値。uState は 1 テクセル = 1 ネット (R: 電圧, G: 最近の変化, B: 選択) */
export const shared = {
  uState: { value: null as THREE.DataTexture | null },
  uOffset: { value: new THREE.Vector3() },
  /** 上側の基板(キー/LCD)に属する部品の見え方 0..1 */
  uUpper: { value: 1 },
  uDim: { value: 0 },
  uSel: { value: -1 },
  uPx: { value: 0.001 },
  /** 基板座標でのカメラ位置(遠くの配線が消えないよう太さを補う) */
  uCam: { value: new THREE.Vector3() },
};

const STATE = /* glsl */ `
  uniform sampler2D uState;
  uniform vec3 uOffset;
  uniform float uUpper;
  vec4 netState(float net) {
    int n = int(net + 0.5);
    return texelFetch(uState, ivec2(n % ${STATE_W}, n / ${STATE_W}), 0);
  }
  float layerY(float l) { return l < 0.5 ? uOffset.x : l < 1.5 ? uOffset.y : uOffset.z; }
`;
const COLOR = /* glsl */ `
  uniform float uDim;
  vec3 signalColor(vec4 s) {
    vec3 c = mix(vec3(0.07, 0.17, 0.23), vec3(1.0, 0.56, 0.08), s.r);
    c += vec3(0.22, 0.20, 0.14) * s.g;
    if (uDim > 0.5) {
      if (s.b > 0.9) c = mix(vec3(0.02, 0.45, 0.62), vec3(0.45, 0.95, 1.0), s.r);
      else if (s.b > 0.3) c = mix(vec3(0.50, 0.12, 0.38), vec3(1.0, 0.45, 0.80), s.r);
      else c *= 0.28;
    }
    return c;
  }
  float shade(vec3 p) {
    vec3 n = normalize(cross(dFdx(p), dFdy(p)));
    return 0.62 + 0.38 * abs(n.y) + 0.12 * n.x;
  }
`;
const OUT = /* glsl */ `
  #include <colorspace_fragment>
`;

export const wireMaterial = new THREE.ShaderMaterial({
  uniforms: shared,
  vertexShader: /* glsl */ `
    ${STATE}
    uniform float uPx;
    uniform vec3 uCam;
    attribute vec3 aA; attribute vec3 aB; attribute vec4 aInfo; // net, la, lb, w
    varying vec4 vS; varying vec3 vP;
    void main() {
      vS = netState(aInfo.x);
      vec3 a = aA, b = aB;
      a.y += layerY(aInfo.y); b.y += layerY(aInfo.z);
      vec3 lo = min(a, b), hi = max(a, b);
      vec3 mid = clamp(uCam, lo, hi);
      float w = max(aInfo.w, min(0.07, distance(mid, uCam) * uPx));
      if (vS.b > 0.3) w *= 1.8;
      if (max(aInfo.y, aInfo.z) > 0.5 && uUpper < 0.02) w = 0.0, hi = lo;
      vP = mix(lo - w * 0.5, hi + w * 0.5, position);
      gl_Position = projectionMatrix * modelViewMatrix * vec4(vP, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    ${COLOR}
    varying vec4 vS; varying vec3 vP;
    void main() {
      gl_FragColor = vec4(signalColor(vS) * shade(vP), 1.0);
      ${OUT}
    }`,
});

export const gateMaterial = new THREE.ShaderMaterial({
  uniforms: shared,
  vertexShader: /* glsl */ `
    ${STATE}
    uniform float uSel;
    attribute vec4 aPos;  // x, y, z, layer
    attribute vec2 aNet;  // net, 横方向の倍率
    varying vec4 vS; varying vec3 vP; varying float vTop; varying float vSel;
    void main() {
      vS = netState(aNet.x);
      vSel = abs(uSel - aNet.x) < 0.5 ? 1.0 : 0.0;
      vTop = position.y;
      vec3 p = position; p.x *= aNet.y; p.y *= 1.0 + vSel;
      p += aPos.xyz; p.y += layerY(aPos.w);
      if (aPos.w > 0.5 && uUpper < 0.02) p = vec3(0.0);
      vP = p;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    ${COLOR}
    varying vec4 vS; varying vec3 vP; varying float vTop; varying float vSel;
    void main() {
      vec3 c = signalColor(vS);
      c = mix(c * 0.45, c + 0.05, smoothstep(0.1, 0.42, vTop));
      if (vSel > 0.5) c = mix(c, vec3(1.0), 0.45);
      gl_FragColor = vec4(c * shade(vP), 1.0);
      ${OUT}
    }`,
});
