import type * as THREE from "three";

// GLSL helpers shared by the procedural materials (terrain, rocks). The atmosphere lives in atmosphere.ts.

export const NOISE_GLSL = /* glsl */ `
// Integer hash: no float-precision limit, so noise holds up far from the origin.
float uHash(vec2 cell) {
  uvec2 q = uvec2(ivec2(cell)) * uvec2(1597334673u, 3812015801u);
  uint n = (q.x ^ q.y) * 1597334673u;
  return float(n) * (1.0 / 4294967296.0);
}

// Value noise, 0..1, with quintic blending: continuous curvature, so bump lighting shows no creases
// along cell edges (a cubic blend does).
float qNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = p - i;
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(uHash(i), uHash(i + vec2(1.0, 0.0)), u.x),
             mix(uHash(i + vec2(0.0, 1.0)), uHash(i + vec2(1.0, 1.0)), u.x), u.y);
}

// qNoise faded to its mean as its cells approach the pixel footprint's major axis (isotropic
// filtering), so fine detail doesn't shimmer (alias) at distance or in motion.
float qNoiseAA(vec2 p) {
  vec2 dx = dFdx(p), dy = dFdy(p); // derivatives first, outside the branch below
  float w = max(length(dx), length(dy));
  float f = smoothstep(0.35, 1.0, w);
  return f >= 1.0 ? 0.5 : mix(qNoise(p), 0.5, f); // fully faded: skip the noise (aerial views)
}
`;

export const BUMP_GLSL = /* glsl */ `
/**
 * Bump mapping from screen-space derivatives (Mikkelsen 2010, as three.js does for bumpMap):
 * tilts the view-space normal by the gradient of a height field given in metres.
 */
vec3 bumpNormal(vec3 n, vec3 viewPos, float h) {
  vec3 dpdx = dFdx(viewPos);
  vec3 dpdy = dFdy(viewPos);
  vec3 r1 = cross(dpdy, n);
  vec3 r2 = cross(n, dpdx);
  float det = dot(dpdx, r1);
  vec3 grad = sign(det) * (dFdx(h) * r1 + dFdy(h) * r2);
  return normalize(abs(det) * n - grad);
}
`;

/**
 * Adds a world-space position varying `vWorldP` (vec3) and the noise and bump helpers to a built-in
 * material's shaders (centroid: read inside each triangle, or antialiased edges of ground seen edge-on get
 * values from far outside it). Call it AFTER inserting your own code after `#include <common>`: it
 * inserts at the same spot, so its declarations end up ahead of (and visible to) yours.
 */
export function addWorldPosition(shader: THREE.WebGLProgramParametersWithUniforms): void {
  shader.vertexShader = shader.vertexShader
    .replace("#include <common>", "#include <common>\ncentroid varying vec3 vWorldP;")
    .replace(
      "#include <worldpos_vertex>",
      "#include <worldpos_vertex>\nvWorldP = (modelMatrix * vec4(transformed, 1.0)).xyz;",
    );
  shader.fragmentShader = shader.fragmentShader.replace(
    "#include <common>",
    `#include <common>\ncentroid varying vec3 vWorldP;\n${NOISE_GLSL}${BUMP_GLSL}`,
  );
}
