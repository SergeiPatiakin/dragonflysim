// Fast iteration against the visible Chrome started by scripts/chrome-cdp.sh (real GPU).
// Attaches over CDP on 127.0.0.1, (re)loads the page, optionally places the drone and sets the
// wind and sun, holds keys, then saves a screenshot and prints state + fps + console errors. Leaves Chrome open.
//
//   node scripts/remote-control.ts [--out name.png] [--place x,y,z[,heading]] [--agl x,agl,z[,heading]]
//        [--wind speed,turb] [--sun elev,az] [--no-rocks]
//        [--keys "W:2000,W+ArrowUp:1500"] [--press C] [--cam cockpit] [--no-reload] [--wait 800] [--paused]
//        [--view x,y,z]  (debug camera at that world offset from the drone, looking at it)
// --place y is absolute (clamped to the ground); --agl gives the height above the ground instead.
// --keys: steps run in sequence; within a step, keys joined by + are held together. Letters map to KeyX.
import { mkdirSync } from "node:fs";
import { parseArgs } from "node:util";
import { attach, measureFps, sim, waitForModel } from "./playwright-helpers.ts";

const OUT = new URL("../untracked/screenshots/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

const { values: opt } = parseArgs({
  options: {
    out: { type: "string", default: "shot.png" },
    place: { type: "string" },
    agl: { type: "string" },
    sun: { type: "string" },
    "no-rocks": { type: "boolean", default: false },
    wind: { type: "string" },
    keys: { type: "string" },
    press: { type: "string" },
    cam: { type: "string" },
    view: { type: "string" },
    "no-reload": { type: "boolean", default: false },
    paused: { type: "boolean", default: false }, // stay in the paused state the sim starts in
    wait: { type: "string", default: "800" },
  },
});
const key = (k: string) => (/^[A-Za-z]$/.test(k) ? `Key${k.toUpperCase()}` : k);

const { page, issues, detach } = await attach({ reload: !opt["no-reload"] });

try {
  await waitForModel(page);
  if (opt.place) await sim(page, (s, a: number[]) => s.place(...a), opt.place.split(",").map(Number));
  if (opt.agl) await sim(page, (s, a: number[]) => s.placeAgl(...a), opt.agl.split(",").map(Number));
  if (opt.sun) await sim(page, (s, a: number[]) => s.setSun(a[0], a[1]), opt.sun.split(",").map(Number));
  if (opt["no-rocks"]) await sim(page, (s) => s.setRocks(false));
  if (opt.wind) await sim(page, (s, a: number[]) => s.setWind(a[0], a[1]), opt.wind.split(",").map(Number));
  if (opt.view) await sim(page, (s, a: number[]) => s.view(...a), opt.view.split(",").map(Number));
  if (opt.cam) await sim(page, (s, m: string) => s.setCamera(m), opt.cam);
  // The sim starts paused (the player presses RESUME); unpause unless asked not to.
  if (!opt.paused) await sim(page, (s) => s.setPaused(false));
  await page.waitForTimeout(Number(opt.wait));
  for (const step of opt.keys?.split(",").filter(Boolean) ?? []) {
    const [ks, ms] = step.split(":");
    const keys = ks.split("+").map(key);
    for (const k of keys) await page.keyboard.down(k);
    await page.waitForTimeout(Number(ms ?? 500));
    for (const k of keys) await page.keyboard.up(k);
  }
  if (opt.press) await page.keyboard.press(key(opt.press));
  await page.waitForTimeout(300);

  const path = OUT + opt.out;
  await page.screenshot({ path });
  const s = await sim(page, (s) => s.state());
  const fps = await measureFps(page);
  console.log(JSON.stringify({ ...(s as object), fps: Math.round(fps) }));
  console.log(`screenshot: ${path}`);
} finally {
  await detach();
}
if (issues.length) console.log(issues.join("\n"));
