import { ImprovedNoise } from "three/addons/math/ImprovedNoise.js";
import { TITAN } from "./titanConstants.ts";

// The ground height field and the sampling grid of the terrain mesh. No three.js scene objects, so the
// terrain worker (terrainWorker.ts) can import it; ImprovedNoise has a fixed permutation, so the
// worker and the main thread compute identical heights.
// x = east, z = south, y = up, metres. The landing site is the origin, in the middle of an interdune.

/**
 * Linear (longitudinal) dunes of Shangri-La near Selk crater. Titan's linear dunes are 1–2 km
 * wide with 1–4 km spacing (Lorenz 2006; Radebaugh 2008), ~3 km in Shangri-La.
 * They run roughly west–east (built by net eastward sand transport), along the x axis here.
 * Cross-section: a sharp-crested dune body on a wide, shallow sand plinth (the terminal linear dunes of
 * Quattaniya, Egypt, the analogue for the landing site: Lorenz 2021). Shape in docs/writeup.md §3.3.
 */
export const DUNES = {
  /** Crest-to-crest spacing, m. */
  spacing: 2800,
  /**
   * Full width of the dune body as a fraction of the spacing: ⅓ (Lorenz 2006, "typically a third
   * as wide as their crest spacing"; Radebaugh 2008: mean 1 km wide at 3 km spacing) → ~0.93 km.
   */
  bodyWidth: 1 / 3,
  /** Half-width of the plinth (crest line to its toe) as a fraction of the spacing. GUESS: ~1 km. */
  plinthHalfWidth: 0.36,
  /** Share of the crest height made up by the plinth. GUESS: ~20 m, slopes of ~2°. */
  plinthShare: 0.2,
  /**
   * Largest sideways shift of the crest within the body, as a fraction of the body half-width. The flank
   * toward which the crest shifts is steeper; the side alternates along the dune, as on seif-type
   * linear dunes, where two seasonal oblique winds pile sand on opposite flanks (Tsoar 1983). GUESS: amount and wavelength.
   */
  crestShift: 0.35,
  /** Typical crest height, m. TOO TALL: Lorenz 2021 expect a few tens of metres at the site (docs/writeup.md §16). */
  height: 105,
};

/**
 * Where the drone starts (world x, z in m) and the way it faces (degrees clockwise from north): on the interdune, 20 m south of where dune sand covers half
 * the ground. Chosen for the view, along the dune with the interdune to its right; the real Dragonfly would land mid-interdune (the origin).
 */
export const START = { x: 0, z: -516, headingDeg: 60 };

/** Half-size of the terrain mesh, m. Far enough that the haze hides its edge from altitude. */
export const TERRAIN_HALF_SIZE = 120000;
export const GRID_SEGMENTS = 512;
/** Grid warp strength: x = H·sinh(k·u)/sinh(k). k = 9.05 gives ~1 m cells at the centre, ~4 km at the edge. */
const WARP_K = 9.05;
/** Dunes fade out between these distances: the coarse far mesh cannot sample them without aliasing. */
const DUNE_FADE_START = 45000;
const DUNE_FADE_END = 70000;

const noise = new ImprovedNoise();

const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

/** Sideways meander of the dune lines, m. */
const duneWarp = (x: number, z: number) =>
  340 * noise.noise(x / 9000, z / 11000, 0.5) + 110 * noise.noise(x / 1700, z / 1700, 2.5);
const WARP_ORIGIN = duneWarp(0, 0);

/** Along-dune scale of the noise that ends dunes, m. Sets dune lengths and how long their tapers are. */
const PRESENCE_SCALE = 11000;
/** Presence noise below LO: no dune; above HI: full size; between: a tapering end. */
const PRESENCE_LO = -0.16;
const PRESENCE_HI = 0.08;

/** Dune shape at (x, z): 0 in interdunes, ~1 at a full-height crest. */
export function duneShape(x: number, z: number): number {
  const S = DUNES.spacing;
  // Phase across the dunes; the origin sits at phase 0 = the middle of an interdune.
  const t = (z + duneWarp(x, z) - WARP_ORIGIN) / S;
  const k = Math.floor(t); // which dune (its centre line is at phase k + 0.5)
  const d = (t - k - 0.5) * S; // m from the dune's centre line, + = south
  const fade = 1 - smoothstep(DUNE_FADE_START, DUNE_FADE_END, Math.hypot(x, z));
  // Each dune ends now and then, which joins neighbouring interdunes. Width and height shrink
  // together toward an end, so the dune tapers to a point in plan with its slopes unchanged: the
  // "slender dark triangles" of dunes that peter out (Lorenz 2021). Seeded so both dunes
  // flanking the landing site are present there; the next one north ends ~5 km east of it.
  const presence = smoothstep(PRESENCE_LO, PRESENCE_HI, noise.noise(x / PRESENCE_SCALE, k * 5.37 + 0.21, 4.1));
  if (presence === 0 || fade === 0) return 0;
  const size = presence * (1 + 0.12 * noise.noise(x / 5000, k * 2.3, 8));
  // Height varies along the dune: slowly, and in a row of peaks and saddles ~1.5 km apart
  // (the "saw-toothed sand peaks" of the analogue, Lorenz 2021). GUESS: their amplitude.
  const height = presence * (0.9 + 0.3 * noise.noise(x / 3000, k * 5.13, 6.2)) * (1 + 0.15 * noise.noise(x / 1500, k * 3.1, 9.4));
  const bodyHalf = 0.5 * DUNES.bodyWidth * S * size;
  const plinthHalf = DUNES.plinthHalfWidth * S * size;
  // The crest shifts toward one flank, making it the steeper one; which flank changes along the dune.
  const lean = Math.min(Math.max(1.8 * noise.noise(x / 2200, k * 4.71, 10.3), -1), 1);
  const crest = DUNES.crestShift * bodyHalf * lean;
  const e = d - crest;
  const flank = e >= 0 ? bodyHalf - crest : bodyHalf + crest; // crest to body edge on this side
  const p = Math.min(Math.max(1 - Math.abs(e) / flank, 0), 1);
  // Body: concave lower flanks and a sharp crest. Plinth: a wide, concave apron.
  const body = 0.55 * p * p * (3 - 2 * p) + 0.45 * p * p;
  const q = Math.min(Math.max(1 - Math.abs(d) / plinthHalf, 0), 1);
  const shape = (1 - DUNES.plinthShare) * body + DUNES.plinthShare * q * q;
  return shape * Math.max(height, 0) * fade;
}

/** Ground height at (x, z) given its duneShape(x, z), so the grid computes the dune shape only once. */
export function heightWithDune(x: number, z: number, dune: number): number {
  const regional = 30 * noise.noise(x / 25000, z / 25000, 11.3) + 6 * noise.noise(x / 4000, z / 4000, 12.7);
  // Interdune micro-relief, metres to decimetres: only the dense mesh near the camera resolves it.
  const micro = 0.6 * noise.noise(x / 40, z / 40, 21.1) + 0.2 * noise.noise(x / 9, z / 9, 22.9) + 0.05 * noise.noise(x / 2, z / 2, 23.3);
  const curvature = (x * x + z * z) / (2 * TITAN.radius);
  return regional + DUNES.height * dune + micro - curvature;
}

/**
 * Where dune sand gives way to the interdune floor, by sand thickness (m). All dune relief is sand
 * piled on the floor, `DUNES.height · duneShape` thick, so any ground above the floor is sand; only the
 * last few decimetres of the thinning edge show the floor through. The cover rises from 0 to 1 as the
 * thickness goes from `thickness` (±~0.15 m of noise at 70 m and 23 m, for a ragged edge; at least
 * 5 cm) to `width` more. GUESS: the numbers, by eye.
 */
export const SAND_EDGE = { thickness: 0.3, width: 0.25 };

/**
 * Fraction of the ground covered by dune sand at (x, z), 0–1, from the sand's thickness. The terrain
 * paints with it (per vertex) and rock placement thins with it, so rocks lie only where the floor shows.
 * Pass duneShape(x, z) if it is already known.
 */
export function sandCover(x: number, z: number, dune = duneShape(x, z)): number {
  const thickness = DUNES.height * dune;
  if (thickness <= 0) return 0;
  const edge = Math.max(SAND_EDGE.thickness + 0.3 * noise.noise(x / 70, z / 70, 41.7) + 0.12 * noise.noise(x / 23, z / 23, 43.1), 0.05);
  return smoothstep(edge, edge + SAND_EDGE.width, thickness);
}

/** Ground height in metres at world (x, z), including the drop from Titan's curvature. */
export function getHeight(x: number, z: number): number {
  return heightWithDune(x, z, duneShape(x, z));
}

/** Grid offsets from the centre, m, for grid index 0..GRID_SEGMENTS: dense in the middle, sparse at the edge. */
const GRID_OFFSETS = Float64Array.from({ length: GRID_SEGMENTS + 1 }, (_, i) => {
  const u = -1 + (2 * i) / GRID_SEGMENTS;
  return (TERRAIN_HALF_SIZE * Math.sinh(WARP_K * u)) / Math.sinh(WARP_K);
});

/** Vertices in the grid: (GRID_SEGMENTS + 1)². */
export const GRID_VERTICES = (GRID_SEGMENTS + 1) ** 2;

/**
 * Sample the warped grid centred on world (cx, cz): position, normal, dune shape and sand cover. Vertex (ix, iz) is at index iz·(N+1) + ix, the
 * layout of a PlaneGeometry rotated to face up. Positions are relative to the centre in x and z
 * (the mesh is placed at the centre, so they keep full float32 precision) and absolute in y.
 * Normals come from central differences of the neighbouring vertices (one-sided at the edge).
 */
export function fillTerrainGrid(
  cx: number,
  cz: number,
  position: Float32Array,
  normal: Float32Array,
  sand: Float32Array,
  cover: Float32Array,
): void {
  const n = GRID_SEGMENTS + 1;
  const h = new Float64Array(n * n);
  for (let iz = 0; iz < n; iz++) {
    const z = cz + GRID_OFFSETS[iz];
    for (let ix = 0; ix < n; ix++) {
      const x = cx + GRID_OFFSETS[ix];
      const i = iz * n + ix;
      const dune = duneShape(x, z);
      h[i] = heightWithDune(x, z, dune);
      sand[i] = dune;
      cover[i] = sandCover(x, z, dune);
      position[3 * i] = GRID_OFFSETS[ix];
      position[3 * i + 1] = h[i];
      position[3 * i + 2] = GRID_OFFSETS[iz];
    }
  }
  for (let iz = 0; iz < n; iz++) {
    const z0 = Math.max(iz - 1, 0);
    const z1 = Math.min(iz + 1, n - 1);
    const dz = GRID_OFFSETS[z1] - GRID_OFFSETS[z0];
    for (let ix = 0; ix < n; ix++) {
      const x0 = Math.max(ix - 1, 0);
      const x1 = Math.min(ix + 1, n - 1);
      const dx = GRID_OFFSETS[x1] - GRID_OFFSETS[x0];
      // Normal of a height field: (−∂h/∂x, 1, −∂h/∂z), normalised.
      const gx = (h[iz * n + x1] - h[iz * n + x0]) / dx;
      const gz = (h[z1 * n + ix] - h[z0 * n + ix]) / dz;
      const inv = 1 / Math.sqrt(gx * gx + 1 + gz * gz);
      const i = 3 * (iz * n + ix);
      normal[i] = -gx * inv;
      normal[i + 1] = inv;
      normal[i + 2] = -gz * inv;
    }
  }
}
