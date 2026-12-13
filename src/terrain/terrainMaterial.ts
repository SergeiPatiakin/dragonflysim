import * as THREE from "three";
import { addHaze } from "../atmosphere.ts";
import { ROCK_OCCLUSION_GLSL, ROCK_TINT_GLSL, rockOcclusionCenterUniform, rockOcclusionStrengthUniform, rockOcclusionUniform } from "../rocks/rockOcclusion.ts";
import { seededRandom } from "../random.ts";
import { addWorldPosition } from "../shaderHelpers.ts";
import { DRONE_OCCLUSION_GLSL, hullDiscsUniform } from "../drone/droneOcclusion.ts";

// Titan surface coloured per pixel: a small patch on a
// MeshStandardMaterial so lighting and log-depth stay three's own; only the base
// colour (from world position, slope, the per-vertex sand cover and procedural noise) and the
// haze are ours. The only texture is the value-noise lattice below, generated at load.
//
// Colours are albedos under white light. Titan's surface is dark (reflectance peaking at ~0.18
// near 830 nm at the Huygens site) and redder toward longer wavelengths across the visible
// (Tomasko 2005; Schröder 2008); dune sand is darker than the interdunes (Cassini VIMS/RADAR,
// Rodriguez 2014). The orange cast comes from the light.

export const SURFACE_COLORS = {
  interdune: new THREE.Color(0x8c7a66), // gravelly ice + organics
  interduneDark: new THREE.Color(0x6a5c4f),
  dune: new THREE.Color(0x4c3d31), // dark organic sand
  duneLight: new THREE.Color(0x5e4c3c), // wind-sorted sand on the upper flanks
};

/** Lattice cells per side of the value-noise texture. It tiles; each octave's own rotation hides that. */
const NOISE_SIZE = 256;
const NOISE_SEED = 7;

/**
 * Value-noise lattice as a texture: one random value per texel, generated at load from a seeded
 * PRNG (so it is code, not an asset). The colour mottling and the fine relief read their lattice
 * values from it instead of hashing them, so the GPU's texture filtering does their anti-aliasing:
 * trilinear mipmapping plus anisotropic filtering (AF) average each octave over the pixel's real,
 * elongated footprint. That keeps detail across the view at grazing angles, where fading whole
 * octaves by the footprint's major axis blurred the ground near the horizon (docs/writeup.md §4.4, §4.5).
 */
function createNoiseTexture(): THREE.DataTexture {
  const random = seededRandom(NOISE_SEED);
  const data = new Uint8Array(NOISE_SIZE * NOISE_SIZE);
  for (let i = 0; i < data.length; i++) data[i] = Math.floor(random() * 256);
  const tex = new THREE.DataTexture(data, NOISE_SIZE, NOISE_SIZE, THREE.RedFormat, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}
const noiseTextureUniform = { value: createNoiseTexture() };

/** Max anisotropy for the noise texture (1–16): pass renderer.capabilities.getMaxAnisotropy(). */
export function setNoiseAnisotropy(n: number): void {
  noiseTextureUniform.value.anisotropy = n;
  noiseTextureUniform.value.needsUpdate = true;
}

export function createTerrainMaterial(): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ roughness: 0.97, metalness: 0 });
  const uniforms = Object.fromEntries(Object.entries(SURFACE_COLORS).map(([k, c]) => [`c_${k}`, { value: c }]));
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms, { uRockOcclusion: rockOcclusionUniform, uRockOcclusionCenter: rockOcclusionCenterUniform, uRockOcclusionStrength: rockOcclusionStrengthUniform, uNoiseTex: noiseTextureUniform, uHullDiscs: hullDiscsUniform });
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float aSand;\nattribute float aCover;\ncentroid varying float vSand;\ncentroid varying float vCover;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvSand = aSand;\nvCover = aCover;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\ncentroid varying float vSand;\ncentroid varying float vCover;\n${ROCK_OCCLUSION_GLSL}\n${ROCK_TINT_GLSL}\n${DRONE_OCCLUSION_GLSL}\n${TERRAIN_GLSL}`)
      .replace("#include <map_fragment>", "#include <map_fragment>\ndiffuseColor.rgb *= terrainColor(clamp(dot(normalize(vNormal), normalize(vViewPosition)), 0.01, 1.0));")
      // Rocks and the drone hide part of the sky from the ground: dim the sky (indirect) light only.
      .replace("#include <aomap_fragment>", "#include <aomap_fragment>\nreflectedLight.indirectDiffuse *= rockSkyVisibility(vWorldP.xz, vCover) * droneSkyVisibility(vWorldP);")
      // Bump-map the millimetre relief (the mesh itself is ~1 m at its finest).
      .replace("#include <normal_fragment_maps>", "#include <normal_fragment_maps>\nnormal = bumpNormal(normal, -vViewPosition, gRelief);");
    addHaze(shader);
    addWorldPosition(shader); // last: inserts its helpers directly after <common>, ahead of the code above
  };
  return material;
}

const TERRAIN_GLSL = /* glsl */ `
uniform vec3 c_interdune;
uniform vec3 c_interduneDark;
uniform vec3 c_dune;
uniform vec3 c_duneLight;

// Value noise sits on an axis-aligned grid, which shows as blocks over kilometres of flat
// ground: rotate the domain between octaves.
float rFbm(vec2 p) {
  const mat2 R = mat2(0.80, 0.60, -0.60, 0.80);
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    s += a * qNoiseAA(p);
    p = R * p * 2.03 + 17.0;
    a *= 0.5;
  }
  return s / 0.9375;
}

// --- Millimetre to metre relief, seen within a few tens of metres of the camera ---------------
// One ladder of octaves from 2 m down to 1.7 mm, each 1.9× smaller and in its own rotated domain,
// so no grid shows and detail thins out one octave at a time with distance instead of all at once.
// The relief and the colour mottling read the noise texture (texNoise), so the GPU filters each
// octave over the pixel footprint; the loop stops at the first octave that the mip chain has
// averaged away (frequency clamping). Screen derivatives are taken once per fragment, outside any
// branch, because they are undefined inside non-uniform control flow.

/** Dune sand: contrast of the wind streaks, and of the small and large ripples' height and lit sides. GUESS, by eye. */
const float STREAK = 0.16;
const float R_TONE_S = 0.12;
const float R_LIT_S = 0.22;
const float R_TONE_L = 0.09;
const float R_LIT_L = 0.22;
/** Metres per pixel along the footprint's major axis; fades the procedural grains. Set by terrainColor(). */
float gPixelW = 1.0;
/** Fine relief height, metres, for the bump map. Set by terrainColor(). */
float gRelief = 0.0;

vec2 uHash2(vec2 cell) {
  return vec2(uHash(cell), uHash(cell + vec2(7919.0, 104729.0)));
}

uniform sampler2D uNoiseTex;
const float NOISE_SIZE = ${NOISE_SIZE.toFixed(1)};
/** Screen derivatives of world xz (metres per pixel). Set once per fragment by terrainColor(). */
vec2 gDx = vec2(0.0);
vec2 gDy = vec2(0.0);
/**
 * Value noise in [0, 1] at p (in lattice cells), filtered by the GPU over the pixel footprint given
 * by its screen derivatives (dpdx, dpdy, also in cells).
 * - Smooth interpolation through hardware bilinear filtering: the sample point is moved to
 *   i + quintic(f), so at mip 0 the bilinear blend becomes the quintic ("smootherstep") blend of
 *   qNoise: continuous curvature, so no creases under bump mapping.
 * - textureGrad with explicit gradients: the remapped coordinates would give the hardware wrong
 *   derivatives, so it gets the true ones and picks mip level and anisotropy from the real
 *   footprint. Explicit gradients also allow reads inside the octave loops' non-uniform branches.
 */
float texNoise(vec2 p, vec2 dpdx, vec2 dpdy) {
  vec2 i = floor(p);
  vec2 f = p - i;
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return textureGrad(uNoiseTex, (i + u + 0.5) / NOISE_SIZE, dpdx / NOISE_SIZE, dpdy / NOISE_SIZE).r;
}
/**
 * Frequency clamping for texNoise octaves: 0 while the octave is resolved, rising to 1 once even
 * the footprint's minor axis spans 2–4 cells. By then the mip chain has averaged the octave close
 * to its mean, so it is faded out and skipped, which saves texture reads.
 */
float octaveClamp(float cell) {
  return smoothstep(2.0, 4.0, min(length(gDx), length(gDy)) / cell);
}

/**
 * Colour mottling from 17 cm to ~11 m: seven equal-strength octaves of texNoise, each twice the
 * last and in its own rotated domain. As the pixel footprint grows they average out one at a time,
 * so mottling thins gradually with height and distance instead of vanishing at one scale. Zero
 * mean, standard deviation ~0.75. The footprint derivatives are rotated along with each octave.
 */
float mottle(vec2 xz) {
  const mat2 R = mat2(0.6, -0.8, 0.8, 0.6);
  float m = 0.0;
  float cell = 0.17;
  vec2 p = xz;
  vec2 dx = gDx, dy = gDy;
  for (int k = 0; k < 7; k++) {
    p = R * p + 1.7;
    dx = R * dx;
    dy = R * dy;
    float c = octaveClamp(cell);
    if (c < 1.0) m += (texNoise(p / cell, dx / cell, dy / cell) - 0.5) * (1.0 - c);
    cell *= 2.0;
  }
  return m;
}

const int RELIEF_OCTAVES = 12;
const float RELIEF_COARSEST = 1.98; // m: 8 cm × 1.9^5, where the mesh's finest relief (2 m) takes over
const float RELIEF_RATIO = 1.9;
/** Octaves up to this size are self-similar; coarser ones are tapered toward the mesh's gentle slopes. */
const float RELIEF_SELF_SIMILAR = 0.08; // m

/**
 * Fine relief (metres) and a matching brightness offset (hollows darker). Up to 8 cm the amplitude
 * is ~0.25 × cell size (self-similar roughness: the same slopes at every scale), so each octave adds
 * as much shading as the next. GUESS, tuned by eye against the Huygens surface image.
 *
 * From 15 cm to 2 m, amplitude and shading are tapered by (s / 8 cm)^-0.5, so slopes fall from ~10 %
 * to ~2 % at 2 m and meet the mesh's micro-relief (terrain.ts, ±2 cm at 2 m) without a step. Without
 * these octaves, nothing shaded the ground between 8 cm and the mesh: where the 8 cm octave faded,
 * ~8–15° below the horizon from the 2 m view, the ground went visibly blank. GUESS, by eye.
 */
float microRelief(vec2 xz, out float shade) {
  const mat2 R = mat2(0.737, 0.676, -0.676, 0.737); // ~42.5° per octave
  float h = 0.0;
  shade = 0.0;
  float s = RELIEF_COARSEST;
  vec2 p = xz;
  vec2 dx = gDx, dy = gDy; // rotated with p: no derivatives are taken inside the loop
  for (int k = 0; k < RELIEF_OCTAVES; k++) {
    float c = octaveClamp(s);
    if (c >= 1.0) break; // this and every finer octave are averaged away
    p = R * p + 0.37;
    dx = R * dx;
    dy = R * dy;
    float n = (texNoise(p / s, dx / s, dy / s) - 0.5) * (1.0 - c) * min(1.0, inversesqrt(s / RELIEF_SELF_SIMILAR));
    h += 0.25 * s * n;
    shade += 0.16 * n;
    s /= RELIEF_RATIO;
  }
  return h;
}

/** Round grains at random spots: one per cell at most, kept inside its cell so no neighbour search. */
float grainLayer(vec2 xz, float cell, float w, vec2 offset, float lightFrac, float darkFrac) {
  vec2 p = xz / cell + offset;
  vec2 c = floor(p);
  vec2 rnd = uHash2(c);
  float kind = uHash(c + 3.7);
  float sign_ = kind < lightFrac ? 1.0 : (kind > 1.0 - darkFrac ? -1.0 : 0.0);
  if (sign_ == 0.0) return 0.0;
  float r = 0.18 + 0.2 * rnd.x;                       // radius, in cells
  vec2 centre = 0.5 + (rnd - 0.5) * (1.0 - 2.0 * r);  // stays inside the cell
  float px = w / cell;                                 // pixel size in cells
  float cover = 1.0 - smoothstep(r - 0.5 * px, r + 0.5 * px, length(fract(p) - centre));
  return sign_ * cover;
}

/** Individual light and dark grains (~3 mm and ~1.6 mm cells). Fades to 0 (its mean) when sub-pixel. */
float grainSpeckle(vec2 xz, float w) {
  float v = 0.0;
  const mat2 R1 = mat2(0.940, 0.342, -0.342, 0.940);
  const mat2 R2 = mat2(0.423, -0.906, 0.906, 0.423);
  float f1 = smoothstep(0.25, 0.8, w / 0.003);
  if (f1 < 1.0) v += (1.0 - f1) * grainLayer(R1 * xz, 0.003, w, vec2(0.0), 0.16, 0.10);
  float f2 = smoothstep(0.25, 0.8, w / 0.0016);
  if (f2 < 1.0) v += (1.0 - f2) * 0.7 * grainLayer(R2 * xz, 0.0016, w, vec2(0.31, 0.77), 0.14, 0.10);
  return v;
}

/**
 * Wind ripples of wavelength lambda, crests across the wind (which blows toward angle a, from +x toward +z).
 * Returns x = height (about −1 to 1) and yz = slope in x and z (relative), both faded out once sub-pixel.
 * Three waves a little apart in direction and wavelength are summed as phasors; the sum's phase is the
 * ripple pattern, and where the waves cancel it forks and ends crests as real ripples do.
 */
vec3 ripples(vec2 xz, float lambda, float a) {
  float c = cos(a), s = sin(a);
  vec2 k = vec2(c, s) / lambda;
  float px = max(abs(dot(k, gDx)), abs(dot(k, gDy))); // cycles per pixel, across the crests
  float fade = 1.0 - smoothstep(0.12, 0.45, px);
  if (fade <= 0.0) return vec3(0.0);
  float L = lambda * 11.0;
  float warp = 5.0 * (texNoise(xz / L + 0.31, gDx / L, gDy / L) - 0.5);
  float x = 6.28318 * dot(k, xz) + warp;
  float y = 6.28318 * dot(vec2(-k.y, k.x), xz);
  float p1 = x, p2 = 1.10 * x + 0.17 * y + 1.3, p3 = 0.91 * x - 0.14 * y + 4.1;
  vec2 z = vec2(cos(p1), sin(p1)) + 0.8 * vec2(cos(p2), sin(p2)) + 0.7 * vec2(cos(p3), sin(p3));
  float ph = atan(z.y, z.x);
  float amp = fade * smoothstep(0.05, 0.7, length(z));
  // Wide, gentle upwind side; sharp crest; short, steep lee.
  float u = fract(ph / 6.28318);
  float h = u < 0.72 ? pow(u / 0.72, 1.4) : 1.0 - smoothstep(0.72, 1.0, u);
  float slope = u < 0.72 ? 0.35 : -smoothstep(0.72, 0.78, u) * (1.0 - smoothstep(0.92, 1.0, u));
  return amp * vec3(2.0 * h - 0.85, slope * vec2(c, s));
}

/** @param sinView sine of the angle between the line of sight and the ground. */
vec3 terrainColor(float sinView) {
  vec3 p = vWorldP;
  // Pixel footprint on the ground: texNoise hands both axes to the hardware; the grains fade by
  // the major axis (length(fwidth()) would overstate it ~1.5–2× and fade detail too early).
  gDx = dFdx(p.xz);
  gDy = dFdy(p.xz);
  gPixelW = max(length(gDx), length(gDy));
  vec2 q = mat2(0.87, 0.5, -0.5, 0.87) * p.xz; // rotated copy for the large scales
  float big = rFbm(q / 1800.0);   // regional brightness variation
  float mid = rFbm(q / 70.0);     // breaks up edges
  // Gravel and sand patches, 17 cm to ~11 m (finer scales come from microRelief).
  float patches = mottle(p.xz);

  // Interdune: mottled bright and dark substrate with gravel grain.
  vec3 inter = mix(c_interdune, c_interduneDark, smoothstep(0.3, 0.7, big + (mid - 0.5) * 0.25));
  inter *= 1.0 + 0.15 * patches;
  // Fine grain: darker in the hollows of the relief, plus individual light and dark grains.
  float shade;
  gRelief = microRelief(p.xz, shade);
  inter *= 1.0 + shade + 0.35 * grainSpeckle(p.xz, gPixelW);
  // Thin sand sheets in the interdunes, drawn out along the east–west wind.
  float sheet = smoothstep(0.58, 0.72, rFbm(vec2(p.x / 2500.0, p.z / 260.0)));

  // Dune sand: smooth, darker; a bit lighter high on the flanks.
  vec3 dune = mix(c_dune, c_duneLight, smoothstep(0.3, 0.9, vSand));
  dune *= 0.94 + 0.12 * qNoiseAA(p.xz / 3.0);
  // Sand cover from the sand's thickness (aCover = sandCover() in heightfield.ts, per vertex): rocks
  // are placed with the same function, so they lie only where the floor shows. The sheets add
  // partial cover on the flat interdune (shader only: rocks show through them).
  float sheetCover = smoothstep(0.15, 0.75, sheet * 0.45 + (mid - 0.5) * 0.4);
  float duneCover = max(vCover, sheetCover);
  // Wind-blown sand: streaks along the wind, ripples of 16 cm and 2.6 m across it. GUESS: every number.
  vec2 st = vec2(0.045, 0.55);
  float streak = texNoise(p.xz * st, gDx * st, gDy * st) + 0.6 * texNoise(p.xz * st * 2.7 + 9.1, gDx * st * 2.7, gDy * st * 2.7) - 0.8;
  dune *= 1.0 + STREAK * streak + 0.03 * patches + 0.25 * shade + 0.25 * grainSpeckle(p.xz, gPixelW);
  vec2 rp = p.xz;
  float calm = smoothstep(0.25, 0.6, texNoise(rp / 37.0, gDx / 37.0, gDy / 37.0));
  vec3 small = ripples(rp, 0.16, 0.10) * mix(0.35, 1.0, calm);
  vec3 large = ripples(rp, 2.6, -0.22) * mix(0.5, 1.0, smoothstep(0.2, 0.6, texNoise(rp / 90.0 + 3.3, gDx / 90.0, gDy / 90.0)));
  vec2 sunXZ = -uSunDir.xz; // a slope that rises away from the sun faces it
  dune *= 1.0 + R_TONE_S * small.x + R_LIT_S * dot(small.yz, sunXZ);
  // The lit side also stands in for the skylight, which is brighter toward the sun.
  dune *= 1.0 + R_TONE_L * large.x + R_LIT_L * dot(large.yz, sunXZ);
  gRelief = mix(gRelief, 0.05 * gRelief + 0.004 * small.x + 0.05 * large.x, duneCover);
  // Rocks by the dunes' sand only (vCover): they show through the sheets.
  return tintByRocks(mix(inter, dune, duneCover), p, vCover, patches, sinView);
}
`;
