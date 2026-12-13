import * as THREE from "three";
import { AO_SIZE, AO_TEXEL, COVER, MAX_DRAW_DISTANCE, MEAN_ROCK_COLOUR, MEAN_SKY_VISIBILITY, SAND_LIMIT, SHRINK_START } from "./rocks.ts";

// What the rocks do to the ground, as the terrain shader reads it: the sky they hide from it nearby
// (below), and the colour they give it far off, where they are too small to draw (ROCK_TINT_GLSL).
//
// Sky occlusion of the ground by nearby rocks: The map is baked in
// the rock worker (bakeOcclusion in rocks.ts): a wrap-around window of ±20.48 m that follows the
// camera. This only dims the sky (indirect) light; the sun (~10 %) casts no shadows
// (docs/writeup.md §4.11, §5.5).

export const rockOcclusionUniform = { value: createOcclusionTexture() };
/** World x, z of the centre of the window the map holds; beyond it, the field's mean darkening. */
export const rockOcclusionCenterUniform = { value: new THREE.Vector2() };
/** 1 with the rocks shown, 0 without (then no darkening anywhere, the far mean included). */
export const rockOcclusionStrengthUniform = { value: 1 };

/** The occlusion map texture; its data is replaced whenever the worker sends a new window. */
function createOcclusionTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array(AO_SIZE * AO_SIZE).fill(255), AO_SIZE, AO_SIZE, THREE.RedFormat, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping; // world texel I is stored at I mod AO_SIZE
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

const SPAN = AO_SIZE * AO_TEXEL;

/**
 * The baked map blends into the mean beyond it over this range of horizontal distance from the camera
 * (m). It ends 3.5 m inside the window, whose centre lags the camera by up to ~2 m: the blend follows
 * the camera smoothly, whereas one tied to the window jumped with every bake, as a wave on the ground.
 */
const BLEND_START = 7;
const BLEND_END = 17;

/**
 * GLSL: sky visibility at a world (x, z) with sand cover `cover`. Near the camera, the baked map;
 * farther off, the mean darkening of the rock field (MEAN_SKY_VISIBILITY), thinned by sand as the rocks
 * are (SAND_LIMIT): a hard edge there showed as a line across the ground, ~4 % brighter beyond.
 */
export const ROCK_OCCLUSION_GLSL = /* glsl */ `
uniform sampler2D uRockOcclusion;
uniform vec2 uRockOcclusionCenter;
uniform float uRockOcclusionStrength;
float rockSkyVisibility(vec2 xz, float cover) {
  // Sampled outside any branch (mipmaps need derivatives). The texture repeats: the wrap is seamless
  // inside the window, whose edge (where the newest and oldest texels meet) is blended away.
  float baked = texture2D(uRockOcclusion, xz / ${SPAN.toFixed(4)}).r;
  float rocks = 1.0 - min(cover / ${SAND_LIMIT.toFixed(4)}, 1.0);
  float mean = 1.0 - ${(1 - MEAN_SKY_VISIBILITY).toFixed(4)} * rocks;
  float beyond = smoothstep(${BLEND_START.toFixed(1)}, ${BLEND_END.toFixed(1)}, distance(xz, cameraPosition.xz));
  // And always outside the window, for when the camera has left it behind (a jump, or high up).
  vec2 d = abs(xz - uRockOcclusionCenter);
  beyond = max(beyond, smoothstep(${(SPAN / 2 - 1).toFixed(4)}, ${(SPAN / 2 - 2 * AO_TEXEL).toFixed(4)}, max(d.x, d.y)));
  return mix(1.0, mix(baked, mean, beyond), uRockOcclusionStrength);
}
`;

/** Fine staining and speckle in the rock shader (rockMottle) darken a rock's colour by this on average. */
const MEAN_MOTTLE = 0.89;
/** A rock's height above the ground over its long semi-axis, averaged over the field (rocks.ts). */
const MEAN_HEIGHT = 0.83;

/** Cubic terms of a rock's shrinking drawn area, (1 − x)² scaled to reach 1 at SHRINK_START. */
const SHRINK_AREA = 1.5 / (1 - SHRINK_START) ** 2;
const hidden = (t: number) => 1 - SHRINK_AREA * (2 / 3 - 4 * t - 2 * t * t + (16 / 3) * t ** 1.5);

/**
 * GLSL: the ground's colour with the rocks too small to draw mixed in as their mean colour, so the
 * drawn field has no visible edge. Include after ROCK_OCCLUSION_GLSL.
 *
 * - Rocks drop out smallest first, so the share of their cover missing at distance d is computed from
 *   the size mix (cover per diameter ∝ √D) and the shrinking (rocks.ts): with t = d / the largest
 *   rock's reach, and the rocks under 1 cm neglected, it is ∝ t^1.5 until the largest starts to shrink.
 * - Seen at a low angle δ to the ground itself (sinD; not to the horizontal, or a dune
 *   rising ahead would count as edge-on at eye height), a rock hides the ground behind it too: its shadow along the view, as a
 *   half-ellipsoid's, covers ½(1 + √(1 + (h/a)² cot²δ)) × its own area. Overlaps: 1 − e^−cover.
 * - A rock's sides face less sky than the ground does, so it looks darker from the side. GUESS.
 */
export const ROCK_TINT_GLSL = /* glsl */ `
vec3 tintByRocks(vec3 ground, vec3 worldPos, float sand, float patches, float sinD) {
  float d = distance(cameraPosition, worldPos);
  float t = min(d / ${MAX_DRAW_DISTANCE.toFixed(4)}, 1.0);
  float t15 = t * sqrt(t);
  float missing = t < ${SHRINK_START.toFixed(4)}
    ? ${(hidden(SHRINK_START) / SHRINK_START ** 1.5).toFixed(5)} * t15
    : 1.0 - ${SHRINK_AREA.toFixed(5)} * (0.66667 - 4.0 * t - 2.0 * t * t + 5.33333 * t15);
  float cot2 = 1.0 / (sinD * sinD) - 1.0;
  float stretch = 0.5 * (1.0 + sqrt(1.0 + ${(MEAN_HEIGHT ** 2).toFixed(4)} * cot2));
  // Clumped like the rocks (GUESS: the ground's own patches), and thinned by sand like them.
  float clump = max(1.0 + 0.5 * patches, 0.0);
  float cover = ${COVER.toFixed(4)} * missing * clump * (1.0 - min(sand / ${SAND_LIMIT.toFixed(4)}, 1.0));
  float hidden = 1.0 - exp(-cover * stretch);
  vec3 rock = vec3(${MEAN_ROCK_COLOUR.toArray().map((c) => (c * MEAN_MOTTLE).toFixed(4)).join(", ")}) * mix(0.85, 0.95, sinD);
  return mix(ground, rock, hidden * uRockOcclusionStrength);
}
`;
