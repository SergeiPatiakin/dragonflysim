import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { DRONE } from "./droneConstants.ts";

// The Dragonfly drone model: the detailed GLB below, loaded at start. Until it arrives there is no
// drone to draw: `status` says so, and the sim waits (main.ts); there is deliberately no stand-in model
// (docs/writeup.md §6.1). Faces −z; the origin is the bottom of the skids, so
// position.y = ground height means standing on the ground.

export interface Rotor {
  blades: THREE.Object3D;
  /** Motion-blur disc, shown more as the rotor spins faster. */
  disc: THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>;
  /** +1 / −1: coaxial pairs counter-rotate. */
  dir: number;
}

export type ModelStatus = "loading" | "ready" | "failed";

export interface DroneModel {
  /** Empty until the model has loaded. */
  group: THREE.Group;
  /** Empty until the model has loaded. */
  rotors: Rotor[];
  status: ModelStatus;
  /** Download progress, 0..1 (stays 0 if the server sends no length). */
  progress: number;
}

/** Start loading the model; the returned object fills in when it arrives. */
export function buildDrone(): DroneModel {
  const model: DroneModel = { group: new THREE.Group(), rotors: [], status: "loading", progress: 0 };
  loadDetailedModel(model);
  return model;
}

// Detailed model: "NASA Dragonfly Octocopter" by Emil van Dam, CC BY 4.0,
// https://sketchfab.com/3d-models/nasa-dragonfly-octocopter-fa2d23cbce6642598f5e6e6f65b8b312
// An artist's model from public imagery, not NASA CAD. Its units are arbitrary: scaled so the blades
// match the real rotor radius (blade length 1.89 units), which also gives a plausibly sized MMRTG.
const GLB_URL = "models/dragonfly.glb";
const GLB_BLADE_LENGTH = 1.89;
const GLB_SCALE = DRONE.rotorRadius / GLB_BLADE_LENGTH;
/** Bottom of the skids in model units (y up after the GLB root's z-up conversion). */
const GLB_SKID_BOTTOM = -2.51;

let environment: THREE.Texture | null = null;
/**
 * Environment map for the detailed model's materials. Most of them are metallic, and metals reflect
 * only their surroundings: without one they render near-black. Call before `buildDrone`.
 */
export function setModelEnvironment(env: THREE.Texture): void {
  // Applied as the model loads (loading starts in buildDrone).
  environment = env;
}

let environmentIntensity = 1;
const envMaterials = new Set<THREE.MeshStandardMaterial>();
/**
 * Scale the environment map, so the drone's reflections follow the daylight as the hemisphere light
 * does (the map is built once, at full daylight). Applies now and to the model when it loads.
 */
export function setModelEnvironmentIntensity(k: number): void {
  environmentIntensity = k;
  for (const m of envMaterials) m.envMapIntensity = k;
}

/**
 * Rotor blades: dark grey, non-metallic. The GLB's "Blade" material (used by the blades only) is a
 * polished metal (metalness 1, roughness ~0 in its texture), so the blades mirrored the orange sky and
 * ground-bounce light and read as terrain-coloured against the ground. Rotor blades like Dragonfly's are
 * carbon-fibre composite rather than bare metal (GUESS: colour and finish unpublished), so a dark,
 * satin dielectric is also the more plausible look.
 */
const BLADE_COLOR = 0x3a3b3d;
const BLADE_ROUGHNESS = 0.55;
function bladeMaterial(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ name: "Blade", color: BLADE_COLOR, roughness: BLADE_ROUGHNESS, metalness: 0, side: THREE.DoubleSide });
}

/** HGA hinge: the axis of the "Spin Cilinder" (along x), in GLB scene units, before our transform. */
const HGA_HINGE = new THREE.Vector3(0, 0.92, 0.91);
/**
 * Fold about +x: the dish face (+z in the GLB) turns up and the dish lies aft over the deck. Not a
 * full 90°: at the model's hinge height the dish would cut 0.36 units (13 cm) into the dome-topped
 * unit on the aft deck ("Cylinder", "Cube.002"). 78° is the largest fold that clears it (raycast
 * against the GLB's triangles; 80° already overlaps by 1 cm), so the dish rests 12° from horizontal.
 */
const HGA_FOLD = THREE.MathUtils.degToRad(-78);

/**
 * The model's high-gain antenna stands upright; stow it nearly flat on the deck. Everything above
 * the hinge rotates about it; the three legs that carry the hinge stay. Call on the untransformed scene.
 */
function foldHighGainAntenna(root: THREE.Object3D): void {
  root.updateMatrixWorld(true);
  const parts: THREE.Object3D[] = [];
  root.traverse((o) => {
    if (/^High-Gain_Antenna_(Mirror|Mirror_Structure_0\d|Sensor_Structure|Sensors|Spin_Cilinder)$/.test(o.name)) parts.push(o);
  });
  if (parts.length !== 6) {
    console.warn(`dragonfly.glb: expected 6 HGA parts to fold, found ${parts.length}; leaving it upright`);
    return;
  }
  const hinge = new THREE.Object3D();
  hinge.position.copy(HGA_HINGE);
  root.add(hinge);
  hinge.updateMatrixWorld(true);
  for (const p of parts) hinge.attach(p); // keeps each part's current pose
  hinge.rotation.x = HGA_FOLD;
}

/** Load the GLB into `model`, or mark it failed. */
function loadDetailedModel(model: DroneModel): void {
  new GLTFLoader().load(
    GLB_URL,
    (gltf) => {
      const root = gltf.scene;
      foldHighGainAntenna(root);
      // The GLB's nose (navigation cameras) faces +z; the sim's nose faces −z.
      root.rotation.y = Math.PI;
      root.scale.setScalar(GLB_SCALE);
      root.position.y = -GLB_SKID_BOTTOM * GLB_SCALE;
      root.traverse((o) => {
        const mesh = o as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
        if (mesh.isMesh) {
          if (mesh.material.name === "Blade") mesh.material = bladeMaterial();
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          if (environment) {
            mesh.material.envMap = environment;
            mesh.material.envMapIntensity = environmentIntensity;
            envMaterials.add(mesh.material);
          }
        }
      });
      root.updateMatrixWorld(true);

      const blades = [] as THREE.Object3D[];
      root.traverse((o) => {
        // GLTFLoader sanitises names ("Blades 01" → "Blades_01").
        if (/^Blades[ _]0\d$/.test(o.name)) blades.push(o);
      });
      if (blades.length !== 8) {
        console.error(`dragonfly.glb: expected 8 blade nodes, found ${blades.length}`);
        model.status = "failed";
        return;
      }
      const discGeo = new THREE.CircleGeometry(DRONE.rotorRadius, 32).rotateX(-Math.PI / 2);
      const p = new THREE.Vector3();
      const rotors: Rotor[] = blades.map((b) => {
        // Hub position in the drone frame (group space; the group is still at the origin here).
        b.getWorldPosition(p);
        const disc = new THREE.Mesh(
          discGeo,
          new THREE.MeshBasicMaterial({ color: 0x1c1c1e, transparent: true, opacity: 0, depthWrite: false }),
        );
        disc.position.copy(p);
        disc.visible = false;
        // Upper rotor of each pair is the higher one. Diagonal rotors share a direction so yaw torques
        // cancel; each coaxial pair counter-rotates.
        const upper = p.y > 0.8;
        const diagonal = Math.sign(p.x) === Math.sign(p.z) ? 1 : -1;
        return { blades: b, disc, dir: (upper ? 1 : -1) * diagonal };
      });

      model.group.add(root, ...rotors.map((r) => r.disc));
      model.rotors.push(...rotors);
      model.progress = 1;
      model.status = "ready";
    },
    (e) => {
      if (e.lengthComputable && e.total > 0) model.progress = e.loaded / e.total;
    },
    (err) => {
      console.error("dragonfly.glb failed to load", err);
      model.status = "failed";
    },
  );
}

/** Spin the rotors. `spin` is 0 (stopped) .. 1 (full rpm). */
export function animateRotors(rotors: Rotor[], spin: number, dt: number): void {
  // Drawn at a capped rate (real hover rpm would alias at 60 fps); the blur disc carries the speed.
  const rate = Math.min(spin * 120, 22);
  const opacity = 0.45 * THREE.MathUtils.smoothstep(spin, 0.1, 0.5);
  for (const r of rotors) {
    r.blades.rotateZ(r.dir * rate * dt); // the GLB's blade nodes spin about their local z
    r.disc.material.opacity = opacity;
    r.disc.visible = opacity > 0.01;
  }
}
