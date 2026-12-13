import * as THREE from "three";

// The sky that the drone's hull hides from the ground and rocks under it (docs/writeup.md §5.8). ~90 %
// of the light is skylight, so near the ground this is a far stronger landing cue than the sun's shadow.
// The hull is long and narrow (0.7 × 2.9 m in the model): three horizontal discs in a row, at its
// underside. The rotors are left out: their blades hide little sky, spread widely.

/** Disc centres in the drone's frame (nose −z, skid bottoms at y = 0), m. Measured from the model. */
const DISCS = [-0.85, 0.1, 1.05].map((z) => new THREE.Vector3(0, 0.53, z));
/** Radius of each, m: together the hull's area. */
const DISC_RADIUS = 0.46;

/** World positions of the discs; far overhead, where they hide nothing, until the drone is placed. */
export const hullDiscsUniform = { value: DISCS.map(() => new THREE.Vector3(0, 1e6, 0)) };

/** Move the discs to the drone as drawn. Call every frame. */
export function updateDroneOcclusion(drone: THREE.Object3D): void {
  DISCS.forEach((d, i) => hullDiscsUniform.value[i].copy(d).applyQuaternion(drone.quaternion).add(drone.position));
}

/**
 * GLSL: fraction of the sky's light still reaching a level surface at world position p. A disc of radius
 * r at height h and sideways distance d hides exactly ½(1 − (h² + d² − r²) / √((h² + d² + r²)² − 4r²d²)) of it.
 */
export const DRONE_OCCLUSION_GLSL = /* glsl */ `
uniform vec3 uHullDiscs[${DISCS.length}];
float droneSkyVisibility(vec3 p) {
  const float r2 = ${(DISC_RADIUS ** 2).toFixed(4)};
  vec3 m = uHullDiscs[1] - p;
  if (dot(m, m) > 100.0) return 1.0; // over 10 m away: under 1 % hidden
  float hidden = 0.0;
  for (int i = 0; i < ${DISCS.length}; i++) {
    vec3 v = uHullDiscs[i] - p;
    float h = max(v.y, 0.02); // not below the disc: hides nothing beside it
    float d2 = dot(v.xz, v.xz);
    float s = h * h + d2;
    hidden += 0.5 - 0.5 * (s - r2) / sqrt((s + r2) * (s + r2) - 4.0 * r2 * d2);
  }
  return 1.0 - min(hidden, 1.0);
}
`;
