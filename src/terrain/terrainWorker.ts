import { fillTerrainGrid } from "../heightfield.ts";

// Rebuilds the terrain grid around a new centre off the main thread. The main thread sends spare
// buffers (transferred, not copied); they come back filled.

export type TerrainJob = { cx: number; cz: number; position: Float32Array; normal: Float32Array; sand: Float32Array; cover: Float32Array };
export type TerrainResult = TerrainJob & { ms: number };

self.onmessage = (e: MessageEvent<TerrainJob>) => {
  const job = e.data;
  const t0 = performance.now();
  fillTerrainGrid(job.cx, job.cz, job.position, job.normal, job.sand, job.cover);
  const result: TerrainResult = { ...job, ms: performance.now() - t0 };
  (self as unknown as Worker).postMessage(result, [job.position.buffer, job.normal.buffer, job.sand.buffer, job.cover.buffer]);
};
