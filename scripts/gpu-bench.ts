// GPU cost and shimmer of the current build, in the dev Chrome (needs npm run dev + chrome-cdp.sh).
// The drone hovers, paused, at three heights over the landing site with the
// chase camera, and the script prints ms per frame (median of 3 runs of 60 GPU-synchronous frames) and
// the window.__sim.flicker() shimmer metric for a half-pixel tilt and turn, near the horizon and near
// the ground, at the lowest height. Compare builds on the same machine, window size and power state.
//
//   node scripts/gpu-bench.ts [label] [--no-rocks]
import { attach, sim, waitForModel } from "./playwright-helpers.ts";

const label = process.argv.find((a, i) => i >= 2 && !a.startsWith("--")) ?? "";
const rocks = !process.argv.includes("--no-rocks");
/** Heights above ground of the drone, m. The chase camera sits ~3 m above it. */
const HEIGHTS = [0, 60, 2000];
const { page, issues, detach } = await attach({ reload: true });
try {
  await waitForModel(page);
  await page.waitForTimeout(1500);
  await sim(page, (s, on: boolean) => s.setRocks(on), rocks);
  const out: Record<string, number> = {};
  for (const h of [...HEIGHTS].reverse()) {
    await sim(page, (s, h: number) => {
      s.setPaused(false);
      s.placeAgl(0, h, 0);
    }, h);
    // Let the terrain worker and the rock worker catch up with the new eye, then freeze the scene.
    await page.waitForTimeout(2500);
    await sim(page, (s) => s.setPaused(true));
    out[`${h} m AGL, ms`] = await sim(page, (s) => {
      s.bench(20); // warm-up
      return [s.bench(60), s.bench(60), s.bench(60)].sort((a, b) => a - b)[1];
    });
  }
  const HALF_PX = 0.027; // degrees: half a pixel at a 65° field of view, ~1300 px tall
  Object.assign(
    out,
    await sim(
      page,
      (s, d: number) => ({
        "horizon band, tilt": s.flicker(d, 0.3, 0.5, true),
        "horizon band, turn": s.flicker(d, 0.3, 0.5),
        "near ground, tilt": s.flicker(d, 0.75, 0.95, true),
        "near ground, turn": s.flicker(d, 0.75, 0.95),
      }),
      HALF_PX,
    ),
  );
  await sim(page, (s) => s.setPaused(false));
  const size = await page.evaluate(() => `${innerWidth}×${innerHeight} @${devicePixelRatio}x`);
  console.log(`${label} (${size}${rocks ? "" : ", no rocks"})`);
  for (const [k, v] of Object.entries(out)) console.log(`  ${k.padEnd(20)} ${v.toFixed(2)}`);
  if (issues.length) console.log("page issues:", issues);
} finally {
  await detach(); // disconnects only; Chrome stays open
}
