import * as THREE from "three";

// Titan's sky and aerial perspective ("haze"), as one GLSL function shared by the sky dome and
// every hazed material, so distant terrain fades into exactly the sky colour behind it.
//
// What we know (docs/writeup.md §5):
// - Light at the surface is ~0.1 % of Earth's and strongly reddened: the haze absorbs blue.
// - ~90 % of the light comes from the sky (Tomasko 2005). The haze scatters strongly
//   forward, so there is a bright aureole around the sun.
// - When the sun is high its disc IS visible: a small bright spot ~1/10 the size of the sun
//   seen from Earth, "like a car headlight seen from about 150 m"; not visible when the sun is
//   low (Tomasko 2005). Drawn by sunDisc() in the sky dome only.
// - The haze has no clear layer below the tropopause; extinction continues to the ground.
// The colours and distances below are GUESSES tuned by eye on top of that.

/**
 * Angular radius of the sun seen from Saturn's mean distance (9.54 AU), radians: the sun's
 * 0.2666° from Earth divided by 9.54. Tomasko 2005: "ten times smaller" than from Earth.
 */
export const SUN_ANGULAR_RADIUS = (0.2666 / 9.54) * (Math.PI / 180);

export const atmosphereUniforms = {
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uZenith: { value: new THREE.Color(0xa0662e) },
  uHorizon: { value: new THREE.Color(0xe0a35c) },
  uSunGlow: { value: new THREE.Color(0xffd59a) },
  /** Overall sky brightness, follows sun elevation (see daylight()). */
  uDaylight: { value: 1 },
  /** Distance over which haze transmittance falls to 1/e, m. GUESS. */
  uHazeDistance: { value: 30000 },
  /** Radiance of the sun's disc, same units as the sky (set from directSunTransmission()). */
  uSunDisc: { value: 0 },
  uSunRadius: { value: SUN_ANGULAR_RADIUS },
};

/**
 * Direct sunlight is dimmed by the haze along its slant path: transmission exp(−τ·airmass).
 * We only use it relative to the reference sun elevation, at which the lighting is calibrated
 * to Huygens' "~90 % of the light comes from the sky" (Tomasko 2005; that paper gives no
 * sun elevation for it, so the 40° anchor is ours).
 */
export const REFERENCE_SUN_ELEVATION = THREE.MathUtils.degToRad(40);
/** Effective vertical optical depth of the haze for the direct beam. GUESS: chosen so the disc and
 *  direct light fade out below ~20° ("if the Sun is low in the sky, it is not visible"). */
export const HAZE_OPTICAL_DEPTH = 2.0;

/** Direct-beam transmission at a sun elevation (radians), relative to the reference elevation. */
export function directSunTransmission(sunElevation: number): number {
  if (sunElevation <= 0) return 0;
  const airmass = (el: number) => 1 / Math.sin(el);
  return Math.exp(-HAZE_OPTICAL_DEPTH * (airmass(sunElevation) - airmass(REFERENCE_SUN_ELEVATION)));
}

/** Disc radiance at the reference elevation. GUESS, ~30× the sky around it: a "car headlight". */
export const SUN_DISC_RADIANCE = 30;

/** Brightness of the diffuse daylight for a sun elevation (radians): dim twilight, dark night. */
export function daylight(sunElevation: number): number {
  const t = THREE.MathUtils.smoothstep(sunElevation, THREE.MathUtils.degToRad(-12), THREE.MathUtils.degToRad(35));
  return 0.015 + 0.985 * t;
}

export const ATMOSPHERE_GLSL = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSunGlow;
uniform float uDaylight;
uniform float uHazeDistance;
uniform float uSunDisc;
uniform float uSunRadius;

vec3 skyRadiance(vec3 dir) {
  dir = normalize(dir);
  float h = max(dir.y, 0.0);
  vec3 c = mix(uHorizon, uZenith, pow(h, 0.5));
  // Forward-scattering aureole around the sun, plus a broad brightening of that half of the sky.
  float ang = acos(clamp(dot(dir, uSunDir), -1.0, 1.0));
  float sunUp = smoothstep(-0.2, 0.2, uSunDir.y);
  c += uSunGlow * (0.8 * exp(-ang / 0.09) + 0.35 * exp(-ang / 0.5) + 0.12 * exp(-ang / 1.4)) * sunUp;
  // Below the horizon we look into haze over the ground: horizon colour, slightly darker.
  c *= mix(0.85, 1.0, smoothstep(-0.15, 0.0, dir.y));
  return c * uDaylight;
}

// The sun's disc: ~1–3 pixels across at normal zoom, so it is drawn at least ~4 px wide with
// its total light conserved, and anti-aliased over one pixel. The angle comes from the chord
// length, not acos(dot()), which has no precision left at a few tenths of a milliradian.
vec3 sunDisc(vec3 dir) {
  float chord = length(normalize(dir) - uSunDir);
  float px = max(fwidth(chord), 1e-7);
  float r = max(uSunRadius, 2.0 * px);
  float energy = (uSunRadius * uSunRadius) / (r * r);
  float inside = 1.0 - smoothstep(r - 0.5 * px, r + 0.5 * px, chord);
  return uSunGlow * uSunDisc * energy * inside;
}

// Aerial perspective: blend toward the sky colour in the viewing direction.
vec3 applyHaze(vec3 color, vec3 worldPos) {
  vec3 v = worldPos - cameraPosition;
  float d = length(v);
  float t = exp(-d / uHazeDistance);
  return mix(skyRadiance(v / max(d, 1e-3)), color, t);
}
`;

/**
 * Adds aerial perspective to a built-in material: hazes the lit colour before tone mapping (three's
 * own fog blends after tone mapping, so it never matches a tone-mapped sky). Needs `vWorldP`:
 * call addWorldPosition(shader) afterwards, as for the other chunks.
 */
export function addHaze(shader: THREE.WebGLProgramParametersWithUniforms): void {
  Object.assign(shader.uniforms, atmosphereUniforms);
  shader.fragmentShader = shader.fragmentShader
    .replace("#include <common>", `#include <common>\n${ATMOSPHERE_GLSL}`)
    .replace("#include <opaque_fragment>", "outgoingLight = applyHaze(outgoingLight, vWorldP);\n#include <opaque_fragment>");
}

/** Sky dome: a unit sphere drawn first, behind everything, centred on the camera. */
export function createSky(): THREE.Mesh {
  const material = new THREE.ShaderMaterial({
    uniforms: atmosphereUniforms,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
        gl_Position = p.xyww; // on the far plane
        gl_Position.z *= 0.9999;
      }`,
    fragmentShader: /* glsl */ `
      ${ATMOSPHERE_GLSL}
      varying vec3 vDir;
      void main() {
        gl_FragColor = vec4(skyRadiance(vDir) + sunDisc(vDir), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    side: THREE.BackSide,
    depthTest: false,
    depthWrite: false,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), material);
  sky.frustumCulled = false;
  sky.renderOrder = -1000;
  return sky;
}
