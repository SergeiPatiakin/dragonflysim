import * as THREE from "three";
import { GRID_SEGMENTS, GRID_VERTICES, START, fillTerrainGrid } from "../heightfield.ts";
import { createRocks } from "../rocks/rockField.ts";
import { createTerrainMaterial } from "./terrainMaterial.ts";
import type { TerrainJob, TerrainResult } from "./terrainWorker.ts";

// Procedural interdune landing site in a field of linear dunes (Shangri-La, near Selk crater).
// x = east, z = south, y = up, metres. The landing site is the origin, in the middle of an interdune.
// The ground itself is defined in heightfield.ts.

/**
 * The terrain mesh re-centres on the camera in steps of this, m: a few of the ~1 m cells at its
 * centre. Each step re-samples the whole grid in a worker (~263k heights) and swaps it in.
 */
const RECENTER_STEP = 4;

type GridBuffers = { position: Float32Array; normal: Float32Array; sand: Float32Array; cover: Float32Array };
const newGridBuffers = (): GridBuffers => ({
  position: new Float32Array(GRID_VERTICES * 3),
  normal: new Float32Array(GRID_VERTICES * 3),
  sand: new Float32Array(GRID_VERTICES),
  cover: new Float32Array(GRID_VERTICES),
});

let terrain: THREE.Mesh;
let worker: Worker;
/** Buffers the worker fills next; the mesh's current ones become the spares after each swap. */
let spare: GridBuffers | null = newGridBuffers();
/** World x, z of the mesh centre. */
const terrainCenter = { x: START.x, z: START.z };
/** Debug: grid rebuilds done and the last one's time in the worker, ms. */
export const terrainStats = { center: terrainCenter, rebuilds: 0, lastRebuildMs: 0 };

export function createWorld(scene: THREE.Scene): void {
  // The plane supplies only the triangle index; its vertices are replaced by the sampled grid.
  const geo = new THREE.PlaneGeometry(2, 2, GRID_SEGMENTS, GRID_SEGMENTS);
  geo.rotateX(-Math.PI / 2);
  geo.deleteAttribute("uv");
  // First build on the main thread, so the ground is there on the first frame.
  const grid = newGridBuffers();
  fillTerrainGrid(START.x, START.z, grid.position, grid.normal, grid.sand, grid.cover);
  geo.setAttribute("position", new THREE.BufferAttribute(grid.position, 3));
  geo.setAttribute("normal", new THREE.BufferAttribute(grid.normal, 3));
  // Per vertex: the dune shape (aSand, for the sand's tone) and the sand cover (aCover: dark organic
  // dune sand vs. the brighter interdune floor; rocks are placed with the same sandCover()).
  geo.setAttribute("aSand", new THREE.BufferAttribute(grid.sand, 1));
  geo.setAttribute("aCover", new THREE.BufferAttribute(grid.cover, 1));
  terrain = new THREE.Mesh(geo, createTerrainMaterial());
  terrain.position.set(START.x, 0, START.z);
  // The mesh always surrounds the camera, and its bounds change with every re-centring.
  terrain.frustumCulled = false;
  // Only the drone casts a shadow, onto the ground (docs/writeup.md §5.5); rocks neither cast nor receive.
  terrain.receiveShadow = true;
  scene.add(terrain);

  worker = new Worker(new URL("./terrainWorker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (e: MessageEvent<TerrainResult>) => swapIn(e.data);

  createRocks(scene);
}

/** Start re-centring the terrain mesh if the camera has moved a step from its centre. Call every frame. */
export function updateTerrain(camera: THREE.Camera): void {
  if (!spare) return; // a rebuild is in flight
  const cx = Math.round(camera.position.x / RECENTER_STEP) * RECENTER_STEP;
  const cz = Math.round(camera.position.z / RECENTER_STEP) * RECENTER_STEP;
  if (cx === terrainCenter.x && cz === terrainCenter.z) return;
  const job: TerrainJob = { cx, cz, ...spare };
  worker.postMessage(job, [spare.position.buffer, spare.normal.buffer, spare.sand.buffer, spare.cover.buffer]);
  spare = null;
}

function swapIn(r: TerrainResult): void {
  const geo = terrain.geometry;
  const swap = (name: string, array: Float32Array): Float32Array => {
    const attr = geo.getAttribute(name) as THREE.BufferAttribute;
    const old = attr.array as Float32Array;
    attr.array = array;
    attr.needsUpdate = true;
    return old;
  };
  spare = {
    position: swap("position", r.position),
    normal: swap("normal", r.normal),
    sand: swap("aSand", r.sand),
    cover: swap("aCover", r.cover),
  };
  terrain.position.set(r.cx, 0, r.cz);
  terrainCenter.x = r.cx;
  terrainCenter.z = r.cz;
  terrainStats.rebuilds++;
  terrainStats.lastRebuildMs = r.ms;
}
