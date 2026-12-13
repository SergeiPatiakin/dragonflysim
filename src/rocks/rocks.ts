import * as THREE from "three";
import { ImprovedNoise } from "three/addons/math/ImprovedNoise.js";
import { duneShape, heightWithDune, sandCover } from "../heightfield.ts";
import { seededRandom } from "../random.ts";

// The rock field: rounded cobbles like those at the Huygens site (probably water ice, Tomasko
// 2005), with that site's size mix and mean surface cover (Tomasko 2005 Fig. 8; docs/writeup.md §4.9).
// GUESS: the Dragonfly interdune is as gravelly as the Huygens site where no dune sand covers it.
//
// Rocks belong to the world, not the camera: each 2 m cell of ground, for each size class, gets its
// own seeded random sequence, so the same rocks are always in the same place. Around the camera only
// those big enough to see are drawn (selectRocks), and the ground's sky occlusion is baked from all of
// them (bakeOcclusion). No three.js scene objects here: the rock worker imports this module.

/** Change to get a different (but repeatable) rock field. */
const ROCK_SEED = 1;
/** Mean fraction of bare interdune covered by rocks: ~13 % within 1.6 m of Huygens. */
export const COVER = 0.13;
/**
 * Sand cover at which rocks run out: their density falls linearly from full on bare ground to zero
 * here, so no rock lies on ground that is mostly dark dune sand. GUESS, by eye.
 */
export const SAND_LIMIT = 0.5;
/** Diameters (m): finer grains are drawn by the ground shader; none larger than 15 cm were seen. */
const D_MIN = 0.01;
const D_MAX = 0.15;
/**
 * A rock is drawn out to REACH × its diameter from the eye (where it would span ~1.5 CSS px), and over
 * the last part of that, from SHRINK_START of the way, the vertex shader shrinks it smoothly to
 * nothing (rockMaterial.ts), so rocks never pop in or out. The ground takes over their colour as they
 * go (ROCK_TINT_GLSL).
 */
export const REACH = 400;
export const SHRINK_START = 0.6;
/** No rock is drawn farther than this from the eye, m. */
export const MAX_DRAW_DISTANCE = REACH * D_MAX;
/**
 * Rocks are picked this much beyond their reach, m: how far the eye can get from where it was at the
 * last pick (rockField.ts). So a rock enters the buffers while still shrunk to nothing.
 */
const PICK_MARGIN = 3;
/** Side of a generation cell, m. */
const CELL = 2;

/**
 * Levels of detail, by how big a rock looks (semi-axis / distance; one CSS pixel is ~0.0015 rad at a
 * 60° field of view): about 50, 16 and 7 px across. Only the few large, close rocks get the dense
 * mesh, and most get the "dome", which has no underside. Capacity: most instances a level can hold
 * (~2× the most seen).
 */
export const TIERS: ReadonlyArray<{ detail: number | "dome"; minAngular: number; capacity: number }> = [
  // IcosahedronGeometry(1, d) has 20·(d+1)² triangles.
  { detail: 4, minAngular: 0.04, capacity: 2000 }, // 500 triangles
  { detail: 2, minAngular: 0.012, capacity: 8000 }, // 180
  { detail: 1, minAngular: 0.005, capacity: 24000 }, // 80
  { detail: "dome", minAngular: 0, capacity: 180000 }, // 7
];

const noise = new ImprovedNoise();

// --- Sizes -------------------------------------------------------------------------------------
// Size = longest horizontal diameter, as measured in the Huygens image. Count per log-diameter ∝
// D^-0.5, i.e. surface cover per log-diameter ∝ D^1.5: fitted to Tomasko 2005 Fig. 8. Most rocks are
// small, but cobbles of 5–15 cm hold ~80 % of the cover. p(D) ∝ D^-1.5. The sizes are split into
// classes so that each class is generated only out to the distance where its largest rock is drawn.

const CLASS_COUNT = 8;
const sizeEdge = (k: number) => D_MIN * (D_MAX / D_MIN) ** (k / CLASS_COUNT);
/** ∫ p(D) dD from a to b, unnormalised (p = D^-1.5). */
const sizeMass = (a: number, b: number) => 2 * (a ** -0.5 - b ** -0.5);
/** Patchy: clusters and sparser ground between them, never bare ("variable spatial distribution",
 *  Tomasko 2005). Share of candidates kept, 25–100 %. GUESS. */
function clusterKeep(x: number, z: number): number {
  const cluster = noise.noise(x / 6, z / 6, 31.7) + 0.25 * noise.noise(x / 1.5, z / 1.5, 32.1);
  return 0.25 + 0.75 * THREE.MathUtils.smoothstep(cluster, -0.35, 0.15);
}

/** Candidates per m², before clustering and sand thin them, so the mean cover on bare ground is COVER. */
const CANDIDATE_DENSITY = (() => {
  // Mean ellipse area π·a·b: a = D/2, b = a · U(0.65, 1).
  const meanD2 = ((2 / 3) * (D_MAX ** 1.5 - D_MIN ** 1.5)) / sizeMass(D_MIN, D_MAX); // E[D²] = ∫D²p / ∫p
  const meanArea = (Math.PI / 4) * meanD2 * 0.825;
  let keep = 0;
  const n = 200;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) keep += clusterKeep(1000 + i * 1.37, -500 + j * 1.29);
  return COVER / (meanArea * (keep / (n * n)));
})();

const CLASSES = Array.from({ length: CLASS_COUNT }, (_, k) => {
  const lo = sizeEdge(k);
  const hi = sizeEdge(k + 1);
  return {
    lo,
    hi,
    /** Candidates per generation cell. */
    perCell: CANDIDATE_DENSITY * (sizeMass(lo, hi) / sizeMass(D_MIN, D_MAX)) * CELL * CELL,
    /** Farthest any rock of this class is picked, m. */
    drawRadius: REACH * hi + PICK_MARGIN,
  };
});

// --- Generation ----------------------------------------------------------------------------------

/** Per rock: x, z, ground height, semi-axes (long, vertical, short), yaw, tilts (x, z), centre height
 *  above ground, colour (linear r, g, b). */
const STRIDE = 13;
export type Cell = Float64Array;

function cellSeed(ix: number, iz: number, k: number): number {
  let h = Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iz, 0x165667b1) ^ Math.imul(k + 1, 0x9e3779b1) ^ ROCK_SEED;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  return (h ^ (h >>> 13)) >>> 0;
}

function poisson(mean: number, random: () => number): number {
  const limit = Math.exp(-mean);
  let n = -1;
  for (let p = 1; p > limit; p *= random()) n++;
  return n;
}

const colour = new THREE.Color();
/** Pale ice, more or less stained by organics (0–1). Sets and returns `colour`. */
const rockColour = (stain: number) => colour.setHSL(0.08 + 0.03 * stain, 0.1 + 0.18 * stain, 0.74 - 0.22 * stain, THREE.SRGBColorSpace);
/** Mean colour of the rocks (linear), as the ground far off is tinted: stain is uniform in 0–1. */
export const MEAN_ROCK_COLOUR = rockColour(0.5).clone();

/** The rocks of size class k in cell (ix, iz): always the same. */
export function generateCell(k: number, ix: number, iz: number): Cell {
  const cls = CLASSES[k];
  const random = seededRandom(cellSeed(ix, iz, k));
  const n = poisson(cls.perCell, random);
  const out = new Float64Array(n * STRIDE);
  let m = 0;
  const a0 = cls.lo ** -0.5;
  const a1 = cls.hi ** -0.5;
  for (let i = 0; i < n; i++) {
    // Every candidate draws the same random numbers, kept or not, so each stays where it is.
    const x = (ix + random()) * CELL;
    const z = (iz + random()) * CELL;
    const diameter = (a0 - random() * (a0 - a1)) ** -2; // inverse CDF of p(D) within the class
    const keep = random();
    const bare = random();
    const shortRatio = 0.65 + random() * 0.35; // short horizontal semi-axis / long
    const heightRatio = 0.5 + random() * 0.27; // vertical semi-axis / long
    const burial = 0.1 + random() * 0.4;
    const yaw = random() * Math.PI * 2;
    const tiltX = (random() - 0.5) * 0.4;
    const tiltZ = (random() - 0.5) * 0.4;
    const stain = random();
    if (keep > clusterKeep(x, z)) continue;
    // Rocks lie only where the floor shows: their density falls to zero as sand covers the ground.
    const dune = duneShape(x, z);
    if (bare < Math.min(sandCover(x, z, dune) / SAND_LIMIT, 1)) continue;
    const semiAxis = diameter / 2;
    const heightSemiAxis = semiAxis * heightRatio;
    rockColour(stain);
    const o = m++ * STRIDE;
    out[o] = x;
    out[o + 1] = z;
    out[o + 2] = heightWithDune(x, z, dune);
    out[o + 3] = semiAxis;
    out[o + 4] = heightSemiAxis;
    out[o + 5] = semiAxis * shortRatio;
    out[o + 6] = yaw;
    out[o + 7] = tiltX;
    out[o + 8] = tiltZ;
    out[o + 9] = heightSemiAxis * burial; // partly buried: the centre sits below the top of the rock
    out[o + 10] = colour.r;
    out[o + 11] = colour.g;
    out[o + 12] = colour.b;
  }
  return out.slice(0, m * STRIDE);
}

/** Generated cells, by class and position; dropped once far from the camera. */
export class CellCache {
  private cells = new Map<string, Cell>();
  get(k: number, ix: number, iz: number): Cell {
    const key = `${k},${ix},${iz}`;
    let c = this.cells.get(key);
    if (!c) this.cells.set(key, (c = generateCell(k, ix, iz)));
    return c;
  }
  /** Drop cells whose centre is farther than keep(k) from (x, z) in either axis. */
  evict(x: number, z: number, keep: (k: number) => number): void {
    for (const key of this.cells.keys()) {
      const [k, ix, iz] = key.split(",").map(Number);
      const r = keep(k) + CELL;
      if (Math.abs((ix + 0.5) * CELL - x) > r || Math.abs((iz + 0.5) * CELL - z) > r) this.cells.delete(key);
    }
  }
  get size(): number {
    return this.cells.size;
  }
}

/** Call fn for every cell of class k overlapping the box [x0, x1] × [z0, z1]. */
function forCells(cache: CellCache, k: number, x0: number, x1: number, z0: number, z1: number, fn: (c: Cell) => void): void {
  for (let iz = Math.floor(z0 / CELL); iz <= Math.floor(z1 / CELL); iz++)
    for (let ix = Math.floor(x0 / CELL); ix <= Math.floor(x1 / CELL); ix++) fn(cache.get(k, ix, iz));
}

// --- Selection: which rocks to draw, at which level of detail ---------------------------------------

export type InstanceBuffers = { matrices: Float32Array[]; colors: Float32Array[] };
export const newInstanceBuffers = (): InstanceBuffers => ({
  matrices: TIERS.map((t) => new Float32Array(t.capacity * 16)),
  colors: TIERS.map((t) => new Float32Array(t.capacity * 3)),
});

const m4 = new THREE.Matrix4();
const q = new THREE.Quaternion();
const euler = new THREE.Euler();
const pos = new THREE.Vector3();
const scale = new THREE.Vector3();

/**
 * Fill the instance buffers with the rocks to draw from eye (ex, ey, ez), positioned relative to
 * (cx, 0, cz): every rock within its reach of the eye, plus PICK_MARGIN. Returns the count per level of detail. (Ordering each level nearest
 * first made no difference to GPU time on the development Mac and tripled the cost of a pick.)
 */
export function selectRocks(cache: CellCache, ex: number, ey: number, ez: number, cx: number, cz: number, out: InstanceBuffers): number[] {
  const counts = TIERS.map(() => 0);
  CLASSES.forEach((cls, k) => {
    const R = cls.drawRadius;
    forCells(cache, k, ex - R, ex + R, ez - R, ez + R, (c) => {
      for (let o = 0; o < c.length; o += STRIDE) {
        const y = c[o + 2] + c[o + 9];
        const dist = Math.max(Math.hypot(c[o] - ex, y - ey, c[o + 1] - ez), 0.5);
        if (dist > REACH * 2 * c[o + 3] + PICK_MARGIN) continue;
        const t = TIERS.findIndex((tier) => c[o + 3] / dist >= tier.minAngular);
        if (counts[t] >= TIERS[t].capacity) continue;
        const i = counts[t]++;
        q.setFromEuler(euler.set(c[o + 7], c[o + 6], c[o + 8]));
        m4.compose(pos.set(c[o] - cx, y, c[o + 1] - cz), q, scale.set(c[o + 3], c[o + 4], c[o + 5]));
        m4.toArray(out.matrices[t], i * 16);
        const col = out.colors[t];
        col[i * 3] = c[o + 10];
        col[i * 3 + 1] = c[o + 11];
        col[i * 3 + 2] = c[o + 12];
      }
    });
  });
  return counts;
}

// --- Sky occlusion of the ground ---------------------------------------------------------------------
// Most of Titan's surface light is skylight (~90 %, Tomasko 2005), so the ground next to a rock
// is darker where the rock hides part of the sky: the main cue that a rock rests on the ground rather
// than floating above it. Baked into a wrap-around (toroidal) map that follows the camera: world texel
// (I, J) is stored at (I mod AO_SIZE, J mod AO_SIZE), so a move only bakes the strip it uncovers.
// Baked from every rock, drawn or not: rocks too small to draw still darken the ground a little,
// which the map's mipmaps average into a faint tone, as real gravel would.

/** Texels per side of the occlusion map. */
export const AO_SIZE = 2048;
/** Texel size, m (2 cm): the map covers ±AO_SIZE·AO_TEXEL/2 = ±20.48 m. */
export const AO_TEXEL = 0.02;
/**
 * Mean sky visibility of bare interdune under the rock field (cover 13 %), measured from baked maps
 * at the landing site and 3 km east of it (0.9335, 0.9317). Beyond the baked window the ground gets
 * this mean darkening, thinned by sand like the rocks, so the window's edge does not show.
 */
export const MEAN_SKY_VISIBILITY = 0.933;
/** Part of the occluded sky still lit, as light reflected off the rock itself. GUESS (pale ice). */
const ROCK_REFLECTION = 0.3;
/** The occluder is a dome, not the box (azimuth × elevation) that the formula integrates. GUESS. */
const DOME_SHAPE = 0.75;
/**
 * Occlusion is baked out to 3.5× a rock's largest semi-axis. It falls as 1/d³: beyond, a rock hides
 * under ~0.4 % of the sky, one step of the 8-bit map.
 */
const occlusionReach = (c: Cell, o: number) => 3.5 * Math.max(c[o + 3], c[o + 5], c[o + 4] + c[o + 9]);
const MAX_OCCLUSION_REACH = 3.5 * (D_MAX / 2) * 1.3;

/**
 * Fraction of cosine-weighted sky hidden by one rock, seen from a ground point at offset (dx, dz)
 * from its centre. The rock's outline in that direction is treated as a block of azimuth width φ up
 * to elevation θ, which hides (φ / 2π)·sin²θ of the sky. θ is the elevation of the tangent from the
 * point to the rock's vertical section toward it: an ellipse of half-width a (the horizontal semi-axis
 * in that direction) and half-height b, centred c above the ground, which gives
 *   tan θ = (d·c + √(b²(d² − a²) + a²c²)) / (d² − a²)   for d > a, else θ = 90°
 * (the undercut of a rock whose equator sits above the ground included). Per-rock values are passed
 * in precomputed: this runs for every texel near every rock.
 */
function occlusion(rx: number, ry: number, rz: number, cs: number, sn: number, c: number, groundRatio: number, dx: number, dz: number): number {
  const lx = dx * cs - dz * sn;
  const lz = dx * sn + dz * cs;
  let d = Math.sqrt(lx * lx + lz * lz);
  // Horizontal semi-axis of the ellipsoid in this direction, and of its ground section.
  const a = d > 1e-9 ? d / Math.sqrt((lx / rx) ** 2 + (lz / rz) ** 2) : rx;
  d = Math.max(d, a * groundRatio); // under the rock: hidden anyway, keep the value continuous
  let sin2 = 1;
  if (d > a) {
    const d2a2 = d * d - a * a;
    const t = (d * c + Math.sqrt(ry * ry * d2a2 + a * a * c * c)) / d2a2;
    sin2 = (t * t) / (1 + t * t);
  }
  const phi = 2 * Math.asin(Math.min(a / d, 1));
  return DOME_SHAPE * (phi / (2 * Math.PI)) * sin2;
}

const wrap = (i: number) => ((i % AO_SIZE) + AO_SIZE) % AO_SIZE;

/**
 * Bake sky visibility (255 = open sky) for the world texels [i0, i1) × [j0, j1) into the toroidal map,
 * from the rocks of every size class around them.
 */
export function bakeOcclusion(cache: CellCache, map: Uint8Array, i0: number, i1: number, j0: number, j1: number): void {
  const w = i1 - i0;
  const visibility = new Float32Array(w * (j1 - j0)).fill(1);
  const [x0, x1, z0, z1] = [i0 * AO_TEXEL, i1 * AO_TEXEL, j0 * AO_TEXEL, j1 * AO_TEXEL];
  const m = MAX_OCCLUSION_REACH;
  for (let k = 0; k < CLASS_COUNT; k++) {
    forCells(cache, k, x0 - m, x1 + m, z0 - m, z1 + m, (c) => {
      for (let o = 0; o < c.length; o += STRIDE) {
        const rxw = c[o];
        const rzw = c[o + 1];
        const reach = occlusionReach(c, o);
        if (rxw + reach < x0 || rxw - reach > x1 || rzw + reach < z0 || rzw - reach > z1) continue;
        const rx = c[o + 3];
        const ry = c[o + 4];
        const rz = c[o + 5];
        const cs = Math.cos(c[o + 6]);
        const sn = Math.sin(c[o + 6]);
        const centre = c[o + 9];
        const b = Math.min(centre / ry, 0.99);
        const groundRatio = Math.sqrt(1 - b * b);
        const a0 = Math.max(i0, Math.floor((rxw - reach) / AO_TEXEL));
        const a1 = Math.min(i1 - 1, Math.ceil((rxw + reach) / AO_TEXEL));
        const b0 = Math.max(j0, Math.floor((rzw - reach) / AO_TEXEL));
        const b1 = Math.min(j1 - 1, Math.ceil((rzw + reach) / AO_TEXEL));
        for (let j = b0; j <= b1; j++) {
          const dz = (j + 0.5) * AO_TEXEL - rzw;
          for (let i = a0; i <= a1; i++) {
            const dx = (i + 0.5) * AO_TEXEL - rxw;
            if (dx * dx + dz * dz > reach * reach) continue;
            visibility[(j - j0) * w + (i - i0)] *= 1 - (1 - ROCK_REFLECTION) * occlusion(rx, ry, rz, cs, sn, centre, groundRatio, dx, dz);
          }
        }
      }
    });
  }
  for (let j = j0; j < j1; j++) {
    const row = wrap(j) * AO_SIZE;
    for (let i = i0; i < i1; i++) map[row + wrap(i)] = Math.round(255 * visibility[(j - j0) * w + (i - i0)]);
  }
}

/** Size classes' draw radii and the occlusion map's reach, for keeping and dropping cells. */
export function cellKeepRadius(k: number): number {
  return Math.max(CLASSES[k].drawRadius, (AO_SIZE / 2) * AO_TEXEL + MAX_OCCLUSION_REACH);
}
