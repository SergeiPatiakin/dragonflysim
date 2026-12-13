import * as THREE from "three";
import { ImprovedNoise } from "three/addons/math/ImprovedNoise.js";
import { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { getHeight } from "../heightfield.ts";
import { createRockMaterial } from "./rockMaterial.ts";
import { rockOcclusionCenterUniform, rockOcclusionStrengthUniform, rockOcclusionUniform } from "./rockOcclusion.ts";
import { AO_TEXEL, type InstanceBuffers, MAX_DRAW_DISTANCE, TIERS, newInstanceBuffers } from "./rocks.ts";
import type { OcclusionResult, RockJob, RockResult } from "./rockWorker.ts";

// The rock field around the camera, drawn as one InstancedMesh per level of detail. Which rocks
// exist is fixed by the world (rocks.ts); the worker picks the ones big enough to see from the
// current eye and bakes the ground's sky occlusion under them.

/** The field is re-picked when the eye moves this far sideways, m. */
const RESELECT_STEP = 2;

const group = new THREE.Group();
const meshes: THREE.InstancedMesh[] = [];
let worker: Worker;
/** Buffers the worker fills next; the meshes' current ones become the spares after each swap. */
let spare: InstanceBuffers | null = newInstanceBuffers();
/** Eye of the field drawn (or being picked): x, z snapped to RESELECT_STEP, and height. */
let last: { cx: number; cz: number; ey: number } | null = null;
let enabled = true;

/** Debug: rocks per level of detail, and the worker's timings. */
export const rockStats = {
  tiers: TIERS.map((t) => ({ detail: t.detail, count: 0 })),
  lastSelectMs: 0,
  lastOcclusionMs: 0,
  cachedCells: 0,
};

export function createRocks(scene: THREE.Scene): void {
  const material = createRockMaterial();
  for (const t of TIERS) {
    const mesh = new THREE.InstancedMesh(createRockGeometry(t.detail), material, t.capacity);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(t.capacity * 3), 3);
    mesh.count = 0;
    mesh.frustumCulled = false; // the field surrounds the camera
    // Drawn before the terrain, so the depth test skips the (costly) ground shading hidden behind rocks.
    mesh.renderOrder = -1;
    meshes.push(mesh);
    group.add(mesh);
  }
  scene.add(group);
  worker = new Worker(new URL("./rockWorker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (e: MessageEvent<RockResult | OcclusionResult>) => (e.data.type === "rocks" ? swapIn(e.data) : setOcclusion(e.data));
}

/** Re-pick the rocks if the eye has moved enough since the last pick. Call every frame. */
export function updateRocks(camera: THREE.Camera): void {
  group.visible = enabled;
  if (!spare) return; // a pick is in flight
  const p = camera.position;
  const cx = Math.round(p.x / RESELECT_STEP) * RESELECT_STEP;
  const cz = Math.round(p.z / RESELECT_STEP) * RESELECT_STEP;
  // Height matters too: from higher up, fewer rocks are big enough to see. Re-pick after a change of
  // 5 % of the height above ground (at least 0.25 m); none at all once even the largest is too far.
  const agl = p.y - getHeight(p.x, p.z);
  if (last && agl > MAX_DRAW_DISTANCE && last.ey - getHeight(last.cx, last.cz) > MAX_DRAW_DISTANCE) return;
  if (last && cx === last.cx && cz === last.cz && Math.abs(p.y - last.ey) < Math.max(0.25, 0.05 * agl)) return;
  last = { cx, cz, ey: p.y };
  const job: RockJob = { ex: p.x, ey: p.y, ez: p.z, cx, cz, buffers: spare };
  worker.postMessage(job, [...spare.matrices.map((m) => m.buffer), ...spare.colors.map((c) => c.buffer)]);
  spare = null;
}

function swapIn(r: RockResult): void {
  const matrices: Float32Array[] = [];
  const colors: Float32Array[] = [];
  meshes.forEach((mesh, t) => {
    const n = r.counts[t];
    matrices.push(mesh.instanceMatrix.array as Float32Array);
    colors.push(mesh.instanceColor!.array as Float32Array);
    mesh.instanceMatrix.array = r.buffers.matrices[t];
    mesh.instanceColor!.array = r.buffers.colors[t];
    // Upload only the instances in use.
    mesh.instanceMatrix.clearUpdateRanges();
    mesh.instanceMatrix.addUpdateRange(0, n * 16);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor!.clearUpdateRanges();
    mesh.instanceColor!.addUpdateRange(0, n * 3);
    mesh.instanceColor!.needsUpdate = true;
    mesh.count = n;
    rockStats.tiers[t].count = n;
  });
  spare = { matrices, colors };
  group.position.set(r.cx, 0, r.cz);
  rockStats.lastSelectMs = r.ms;
  rockStats.cachedCells = r.cells;
}

function setOcclusion(r: OcclusionResult): void {
  const texture = rockOcclusionUniform.value;
  texture.image.data = r.map;
  texture.needsUpdate = true;
  rockOcclusionCenterUniform.value.set(r.ci * AO_TEXEL, r.cj * AO_TEXEL);
  rockStats.lastOcclusionMs = r.ms;
}

export function rocksAreEnabled(): boolean {
  return enabled;
}

/** Debug: remove the rocks and their darkening of the ground, to judge the bare terrain. */
export function setRocksEnabled(on: boolean): void {
  enabled = on;
  group.visible = on;
  rockOcclusionStrengthUniform.value = on ? 1 : 0;
}

/** Rock-shape noise (the fixed permutation of ImprovedNoise). */
const noise = new ImprovedNoise();

/**
 * A lumpy unit rock. IcosahedronGeometry repeats each vertex for every face that uses it, which
 * gave every triangle its own flat normal (visible facets): drop normals and UVs and merge the
 * shared vertices first, so computeVertexNormals() averages across faces and shading is smooth.
 * The shape noise depends only on the vertex position, so every level of detail is the same rock.
 */
function createRockGeometry(detail: number | "dome"): THREE.BufferGeometry {
  if (detail === "dome") return createDomeGeometry();
  let geo: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, detail);
  geo.deleteAttribute("normal");
  geo.deleteAttribute("uv");
  geo = mergeVertices(geo);
  const p = geo.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    v.multiplyScalar(1 + 0.18 * noise.noise(v.x * 1.7, v.y * 1.7, v.z * 1.7) + 0.04 * noise.noise(v.x * 5, v.y * 5, v.z * 5));
    p.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * The far-off rock: an octahedron lying on one face, without that face (it is underground). Seven
 * triangles whose outline is a hexagon from above and a trapezoid from the side, with normals of the
 * sphere it stands in for, so it shades as round.
 */
function createDomeGeometry(): THREE.BufferGeometry {
  const [baseR, baseY, topR, topY] = [1.1, -0.4, 0.75, 0.8];
  const position: number[] = [];
  const normal: number[] = [];
  for (let i = 0; i < 6; i++) {
    const top = i % 2 === 1; // alternately a base and a top vertex, 60° apart
    const a = (i * Math.PI) / 3;
    const v = new THREE.Vector3(Math.sin(a) * (top ? topR : baseR), top ? topY : baseY, Math.cos(a) * (top ? topR : baseR));
    position.push(...v.toArray());
    normal.push(...v.normalize().toArray());
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(normal, 3));
  // The sides, base-up and top-down in turn, then the top.
  geo.setIndex([0, 2, 1, 1, 2, 3, 2, 4, 3, 3, 4, 5, 4, 0, 5, 5, 0, 1, 1, 3, 5]);
  return geo;
}
