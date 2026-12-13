// Smoke test in the dev Chrome (scripts/chrome-cdp.sh) against the running dev server (npm run dev):
// reloads the page, checks the world loaded (rock field picked around the camera), flies one keyboard
// circuit (arm, climb, forward, yaw, descend, land, disarm) and checks the terrain followed, drives both
// virtual sticks with two-finger touch through CDP, then looks at the site from altitude. Audio: starts it
// with a real click (autoplay rule), sets the master volume to 0 (silent test: levels are read before the
// fader) and checks that rotor speed and wind flow follow the flight, in either camera. Saves screenshots to
// untracked/screenshots/ and fails on console errors or any step not doing what it should.
// Connection and request blocking live in scripts/playwright-helpers.ts.
import { mkdirSync } from "node:fs";
import { type Sim, attach, measureFps, sim, waitForModel } from "./playwright-helpers.ts";

const OUT = new URL("../untracked/screenshots/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

const { page, issues: errors, detach } = await attach(); // reloads the tab
// Right after the reload the drone model is still downloading: the warning line says so.
const loadingText = await page
  .waitForFunction(() => document.getElementById("hud-line2")?.textContent?.startsWith("LOADING DRAGONFLY") && document.getElementById("hud-line2")!.textContent, null, { timeout: 5000 })
  .then((h) => h.jsonValue())
  .catch(() => "");

let failed = false;
const check = (ok: boolean, msg: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${msg}`);
  if (!ok) failed = true;
};
const state = () => sim(page, (s) => s.state());
const audio = () => sim(page, (s) => s.audio());
/** Peak mix RMS over `ms` (the rotors beat, the wind gusts). */
const peakRms = (ms: number) =>
  sim(
    page,
    (s, dur: number) =>
      new Promise<number>((resolve) => {
        let peak = 0;
        const t0 = performance.now();
        const step = () => {
          peak = Math.max(peak, s.audio().rms);
          if (performance.now() - t0 < dur) setTimeout(step, 20);
          else resolve(peak);
        };
        step();
      }),
    ms,
  );
const levels: string[] = [];
const shot = (name: string) => page.screenshot({ path: OUT + name });
const hold = async (key: string, ms: number) => {
  await page.keyboard.down(key);
  await page.waitForTimeout(ms);
  await page.keyboard.up(key);
};

try {
  await waitForModel(page);
  // Calm air: gusts (2 m/s RMS) can momentarily cancel the airspeed that the wind-noise checks sample.
  await sim(page, (s) => s.setWind(0, 0));
  await page.waitForTimeout(800);
  let s = await state();
  await shot("01-start.png");
  check(Boolean(loadingText), `while the model loads, the warning line says so ("${loadingText}")`);
  check(await page.evaluate(() => document.getElementById("hud-line2")!.textContent === "PAUSED"), "once the model is in, the loading line gives way to PAUSED");
  check(s.arm === "ARMED" && s.onGround, `starts armed (rotors idling) on the ground (${s.arm}, onGround=${s.onGround})`);
  const f = await measureFps(page);
  console.log(`     fps=${f.toFixed(0)} calls=${s.drawCalls} tris=${s.triangles}`);
  check(f > 1, "renders frames");
  const hudLine = await page.evaluate(() => document.getElementById("hud-line1")!.textContent ?? "");
  const hudFps = Number(/FPS (\d+)/.exec(hudLine)?.[1] ?? 0);
  check(hudFps > 1, `the HUD shows the frame rate ("${hudLine}")`);
  // The first full bake of the rock occlusion map takes ~1 s in the browser's worker.
  for (let t = 0; t < 50 && !(s.rocks.lastOcclusionMs > 0); t++) {
    await page.waitForTimeout(200);
    s = await state();
  }
  const rockCount = s.rocks.tiers.reduce((n, t) => n + t.count, 0);
  check(rockCount > 1000 && s.rocks.lastOcclusionMs > 0, `rock field picked and occlusion baked around the camera (${rockCount} rocks)`);

  // The sim starts paused; the player's first action is RESUME, which (as a tap) also unlocks the audio.
  check(
    s.paused && (await page.evaluate(() => document.getElementById("btn-pause")!.textContent === "RESUME" && document.getElementById("hud-line2")!.textContent === "PAUSED")),
    `starts paused, with RESUME and the pause menu showing (paused=${s.paused})`,
  );
  // Pause menu → CREDITS (above RESET) opens the credits panel; CONTROLS replaces it.
  const tap = (id: string) => page.evaluate((i) => document.getElementById(i)!.dispatchEvent(new PointerEvent("pointerup", { button: 0, bubbles: true })), id);
  const shown = (id: string) => page.evaluate((i) => getComputedStyle(document.getElementById(i)!).display !== "none", id);
  await tap("btn-credits");
  await page.waitForTimeout(200);
  const creditsText = await page.evaluate(() => document.getElementById("credits")!.innerText.replace(/\s+/g, " ").trim());
  const creditsAboveReset = await page.evaluate(() => document.getElementById("btn-credits")!.getBoundingClientRect().bottom <= document.getElementById("btn-reset")!.getBoundingClientRect().top);
  await shot("01b-credits.png");
  check(
    (await shown("credits")) && creditsAboveReset && creditsText.includes("Emil van Dam, CC BY 4.0") && creditsText.includes("Sergei Patiakin"),
    `CREDITS (above RESET) opens the credits panel ("${creditsText}")`,
  );
  await tap("btn-controls");
  check((await shown("help")) && !(await shown("credits")), "CONTROLS replaces the credits panel");
  await tap("btn-controls");

  // Silent test: the master is set before the audio exists (levels are read before the fader).
  await sim(page, (s) => s.setVolume(0));
  // Tap RESUME with a finger, as on a phone. (Dev Chrome would allow audio anyway, so this checks the
  // wiring, not the browser's unlock rule.)
  const cdpStart = await page.context().newCDPSession(page);
  const resume = await page.evaluate(() => {
    const r = document.getElementById("btn-pause")!.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, id: 9 };
  });
  await cdpStart.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [resume] } as never);
  await cdpStart.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] } as never);
  await cdpStart.detach();
  await page.waitForFunction(() => (window as unknown as { __sim: Sim }).__sim.audio().ctx === "running", null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(500);
  s = await state();
  let a = await audio();
  check(!s.paused && a.ctx === "running", `tapping RESUME starts the sim and its audio (paused=${s.paused}, audio ${a.ctx})`);
  let rms = await peakRms(800);
  levels.push(`idle on ground ${rms.toFixed(3)}`);
  check(a.rotors !== null && a.rotors.rpmPct > 25 && a.rotors.rpmPct < 45 && rms > 0.003, `idling rotors are heard at idle speed (rpm ${a.rotors?.rpmPct.toFixed(0)}% of hover, rms ${rms.toFixed(3)})`);
  check(
    await page.evaluate(() => {
      const shown = (id: string) => getComputedStyle(document.getElementById(id)!).display !== "none";
      return shown("btn-pause") && !shown("btn-camera") && !shown("help");
    }),
    "in flight only PAUSE shows (no pause menu, controls panel hidden)",
  );

  await hold("KeyW", 2500);
  s = await state();
  await shot("02-climb.png");
  check(s.arm === "ARMED" && s.agl > 2, `W climbs (${s.arm}, agl=${s.agl.toFixed(1)} m)`);
  a = await audio();
  // Above hover rpm only while accelerating upward; a steady climb needs thrust ≈ weight, so ~hover rpm.
  check(a.rotors!.rpmPct > 90 && a.rotors!.bpf > 49, `climbing spins the rotors up from idle to hover rpm or above (${a.rotors!.rpmPct.toFixed(0)}%, BPF ${a.rotors!.bpf.toFixed(0)} Hz)`);
  // Stopping a 3 m/s climb takes ~2 s at most −g (the vertical-speed loop cuts thrust to 0), then the
  // rotors spin back up to hover speed.
  await page.waitForTimeout(4000);
  a = await audio();
  rms = await peakRms(800);
  levels.push(`hover ${rms.toFixed(3)}`);
  check(Math.abs(a.rotors!.rpmPct - 100) < 10, `hovering settles at hover rpm (${a.rotors!.rpmPct.toFixed(0)}%)`);

  // Titan's low gravity: a 30° tilt only gives g·tan 30° ≈ 0.8 m/s², so allow several seconds.
  await page.keyboard.down("ArrowUp");
  await page.waitForTimeout(6000);
  s = await state();
  await shot("03-forward.png");
  await page.keyboard.up("ArrowUp");
  check(s.groundSpeed > 2 && s.pitchDeg > 10, `↑ tilts forward and accelerates (gs=${s.groundSpeed.toFixed(1)} m/s, pitch=${s.pitchDeg.toFixed(0)}°)`);
  check(s.terrain.rebuilds > 0, `the terrain mesh re-centred under the moving camera (${s.terrain.rebuilds} rebuilds)`);
  a = await audio();
  check(a.windFlow > 2, `in forward flight the on-board microphone hears the airspeed, in the chase view too (${a.windFlow.toFixed(1)} m/s)`);

  await page.keyboard.press("KeyC");
  await page.waitForTimeout(400);
  await shot("04-cockpit.png");
  check((await state()).camera === "cockpit", "C switches to the cockpit camera");
  a = await audio();
  rms = await peakRms(800);
  levels.push(`cruise ${rms.toFixed(3)}`);
  check(a.windFlow > 2, `the cockpit view hears the same microphone (${a.windFlow.toFixed(1)} m/s)`);
  await page.keyboard.press("KeyC");

  const h0 = (await state()).headingDeg;
  await hold("KeyD", 1500);
  s = await state();
  check(s.headingDeg - h0 > 20, `D yaws right (${(s.headingDeg - h0).toFixed(0)}°)`);

  // Descend, land, keep S held to disarm.
  await page.keyboard.down("KeyS");
  const t0 = Date.now();
  while (!(s = await state()).onGround && Date.now() - t0 < 30000) await page.waitForTimeout(200);
  check(s.onGround, `S descends to touchdown (${s.touchdownSpeed.toFixed(1)} m/s)`);
  const t1 = Date.now();
  while ((s = await state()).arm !== "DISARMED" && Date.now() - t1 < 5000) await page.waitForTimeout(200);
  await page.keyboard.up("KeyS");
  check(s.arm === "DISARMED", `holding S on the ground disarms after ~1.5 s (${((Date.now() - t1) / 1000).toFixed(1)} s)`);
  await page.waitForTimeout(2500); // still slowing from flight speed at the touchdown, not only from idle
  a = await audio();
  rms = await peakRms(800);
  levels.push(`disarmed, spinning down ${rms.toFixed(3)}`);
  check(a.rotors!.rpmPct < 20, `disarmed rotors spin down (${a.rotors!.rpmPct.toFixed(0)}% of hover)`);
  await shot("05-landed.png");

  // Touch: two thumbs at once. Left thumb up (throttle), right thumb up (pitch forward).
  const cdp = await page.context().newCDPSession(page);
  const { width, height } = page.viewportSize() ?? (await page.evaluate(() => ({ width: innerWidth, height: innerHeight })));
  const L = { x: width * 0.15, y: height * 0.75, id: 1 };
  const R = { x: width * 0.85, y: height * 0.75, id: 2 };
  const touch = (type: string, points: { x: number; y: number; id: number }[]) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points } as never);
  await touch("touchStart", [L]);
  await touch("touchStart", [L, R]);
  for (let k = 1; k <= 10; k++) {
    await touch("touchMove", [
      { ...L, y: L.y - 9 * k },
      { ...R, y: R.y - 9 * k },
    ]);
    await page.waitForTimeout(30);
  }
  await page.waitForTimeout(1500);
  s = await state();
  await shot("06-touch-sticks.png");
  check(s.input.last === "touch", `touch switches the hints to touch (${s.input.last})`);
  check(s.input.u.throttle > 0.5 && s.input.u.pitch > 0.5, `two thumbs drive throttle and pitch together (u.throttle=${s.input.u.throttle.toFixed(2)}, u.pitch=${s.input.u.pitch.toFixed(2)})`);
  check(s.arm === "ARMED" && s.agl > 0.5, `left thumb up re-arms and lifts off (${s.arm}, agl=${s.agl.toFixed(1)} m)`);
  await touch("touchEnd", []);
  await page.waitForTimeout(500);
  s = await state();
  check(Math.abs(s.input.y.throttle) < 0.05 && Math.abs(s.input.y.pitch) < 0.05, "releasing both thumbs re-centres the sticks");

  // PAUSE with one thumb still on the left stick: browsers send no click for a tap made while another
  // finger is down, so the buttons must act on pointerup.
  const b = await page.evaluate(() => {
    const r = document.getElementById("btn-pause")!.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, id: 3 };
  });
  const held = { ...L, y: L.y - 40 };
  await touch("touchStart", [L]);
  await touch("touchMove", [held]);
  await touch("touchStart", [held, b]);
  await touch("touchEnd", [b]); // lifts only the button finger
  await page.waitForTimeout(300);
  s = await state();
  check(s.paused === true, "PAUSE works while the other thumb holds a stick");
  check((await audio()).ctx === "suspended", "pausing suspends the audio");
  await touch("touchEnd", []);
  await page.keyboard.press("KeyP");
  await cdp.detach();

  // The landing site and the dunes to the north from altitude (no rocks are drawn from 45 m up).
  await sim(page, (s) => s.placeAgl(0, 600, 0));
  await page.waitForTimeout(1500);
  s = await state();
  await shot("07-altitude.png");
  check(s.agl > 590 && !s.onGround, `hovers at altitude (agl=${s.agl.toFixed(0)} m)`);
} finally {
  await detach(); // disconnects only; Chrome stays open
}

if (errors.length) {
  console.log(`\n${errors.length} console/page issue(s):`);
  for (const e of errors) console.log("  " + e);
}
console.log(`\nmix RMS peaks (before the fader): ${levels.join(" · ")}`);
console.log(`screenshots: ${OUT}`);
process.exit(failed || errors.some((e) => !e.startsWith("console.warning")) ? 1 : 0);
