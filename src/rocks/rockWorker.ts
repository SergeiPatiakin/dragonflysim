import { AO_SIZE, AO_TEXEL, CellCache, type InstanceBuffers, bakeOcclusion, cellKeepRadius, selectRocks } from "./rocks.ts";

// Keeps the rock field around the camera off the main thread. Each job picks the rocks to draw from a
// new eye position into the spare instance buffers (transferred, not copied) and sends them back at
// once. The sky-occlusion map then follows in slices, so a long bake (after a jump) never holds up
// the next job; it is sent whole once the window around the new centre is complete.

export type RockJob = { ex: number; ey: number; ez: number; cx: number; cz: number; buffers: InstanceBuffers };
export type RockResult = { type: "rocks"; cx: number; cz: number; counts: number[]; buffers: InstanceBuffers; ms: number; cells: number };
/** The occlusion map, complete for the window centred on world texel (ci, cj). */
export type OcclusionResult = { type: "occlusion"; ci: number; cj: number; map: Uint8Array; ms: number };

const post = (msg: RockResult | OcclusionResult, transfer: Transferable[]) => (self as unknown as Worker).postMessage(msg, transfer);

const cache = new CellCache();
const map = new Uint8Array(AO_SIZE * AO_SIZE).fill(255);
const HALF = AO_SIZE / 2;
/** Centre (world texel) of the window that `map` holds completely, and the one wanted. */
let done: [number, number] | null = null;
let wanted: [number, number] = [0, 0];
let baking = false;

self.onmessage = (e: MessageEvent<RockJob>) => {
  const job = e.data;
  const t0 = performance.now();
  const counts = selectRocks(cache, job.ex, job.ey, job.ez, job.cx, job.cz, job.buffers);
  cache.evict(job.ex, job.ez, cellKeepRadius);
  const b = job.buffers;
  post({ type: "rocks", cx: job.cx, cz: job.cz, counts, buffers: b, ms: performance.now() - t0, cells: cache.size }, [
    ...b.matrices.map((m) => m.buffer),
    ...b.colors.map((c) => c.buffer),
  ]);
  wanted = [Math.round(job.cx / AO_TEXEL), Math.round(job.cz / AO_TEXEL)];
  if (!baking) void bake();
};

/** World-texel rectangles [i0, i1) × [j0, j1) in the window around `to` but not around `from`. */
function uncovered(from: [number, number] | null, to: [number, number]): [number, number, number, number][] {
  const [nx, nz] = to;
  const full: [number, number, number, number] = [nx - HALF, nx + HALF, nz - HALF, nz + HALF];
  if (!from || Math.abs(nx - from[0]) >= AO_SIZE || Math.abs(nz - from[1]) >= AO_SIZE) return [full];
  const [ox, oz] = from;
  const out: [number, number, number, number][] = [];
  // New columns, full height; then new rows within the columns both windows share.
  if (nx > ox) out.push([ox + HALF, nx + HALF, nz - HALF, nz + HALF]);
  if (nx < ox) out.push([nx - HALF, ox - HALF, nz - HALF, nz + HALF]);
  const [s0, s1] = [Math.max(nx, ox) - HALF, Math.min(nx, ox) + HALF];
  if (nz > oz) out.push([s0, s1, oz + HALF, nz + HALF]);
  if (nz < oz) out.push([s0, s1, nz - HALF, oz - HALF]);
  return out;
}

const yieldToJobs = () => new Promise((r) => setTimeout(r, 0));

async function bake(): Promise<void> {
  baking = true;
  while (!done || done[0] !== wanted[0] || done[1] !== wanted[1]) {
    const target: [number, number] = [...wanted];
    const t0 = performance.now();
    let busy = 0; // time spent baking, not waiting for jobs
    for (const [i0, i1, j0, j1] of uncovered(done, target)) {
      // Slices of ~64k texels, with a chance for a rock job to run between them.
      const rows = Math.max(1, Math.floor(65536 / (i1 - i0)));
      for (let j = j0; j < j1; j += rows) {
        const s = performance.now();
        bakeOcclusion(cache, map, i0, i1, j, Math.min(j + rows, j1));
        busy += performance.now() - s;
        await yieldToJobs();
      }
    }
    done = target;
    const copy = map.slice();
    post({ type: "occlusion", ci: target[0], cj: target[1], map: copy, ms: busy || performance.now() - t0 }, [copy.buffer]);
  }
  baking = false;
}
