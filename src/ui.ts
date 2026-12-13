import * as THREE from "three";
import { HARD_TOUCHDOWN, type Drone } from "./drone/drone.ts";

const $ = (id: string): HTMLElement => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el;
};

/**
 * Fire a button on pointerup, not click: browsers make no click from a tap while another finger is
 * down (a thumb on a stick), but pointer events arrive per finger. pointerup rather than pointerdown,
 * because a touch pointerup counts as a user gesture (needed for full screen) and sliding off cancels.
 */
export function onTap(el: HTMLElement, fn: () => void): void {
  el.addEventListener("pointerup", (e) => {
    if (e.button !== 0) return; // primary mouse button, or any touch / pen contact
    e.preventDefault();
    fn();
  });
}

/**
 * Minimal overlay, the same on desktop and touch: the HUD (flight data line), a status line, and a PAUSE button
 * in the top-right corner. Paused, it reads RESUME and the pause menu (FULL, CAM, HUD, CONTROLS, CREDITS,
 * RESET) appears below it; CONTROLS and CREDITS show their panels, which close again on resume.
 */
export class Ui {
  /** HUD line 1: height above ground, ground speed, heading, frame rate */
  private readonly hudLine1 = $("hud-line1");
  /** HUD line 2: pause / touchdown status */
  private readonly hudLine2 = $("hud-line2");
  private readonly help = $("help");
  private readonly credits = $("credits");
  private lastHud = "";
  /** Frame rate: rendered frames counted over FPS_WINDOW ms, so the number is steady enough to read. */
  private fps = 0;
  private fpsFrames = 0;
  private fpsStart = performance.now();
  private static readonly FPS_WINDOW = 500;
  private lastWarning = "";

  constructor(buttons: { pause: () => void; camera: () => void; reset: () => void; fullscreen?: () => void }) {
    onTap($("btn-pause"), buttons.pause);
    onTap($("btn-camera"), buttons.camera);
    onTap($("btn-reset"), buttons.reset);
    onTap($("btn-hud"), () => this.toggleHud());
    // The controls and credits panels share a place on screen: opening one closes the other.
    onTap($("btn-controls"), () => {
      this.credits.classList.add("hidden");
      this.help.classList.toggle("hidden");
    });
    onTap($("btn-credits"), () => {
      this.help.classList.add("hidden");
      this.credits.classList.toggle("hidden");
    });
    const fs = $("btn-fullscreen");
    if (buttons.fullscreen) onTap(fs, buttons.fullscreen);
    else fs.remove(); // not supported here (every iPhone browser)
  }

  /** In flight only PAUSE shows; paused, it reads RESUME and the pause menu appears below it. */
  setPaused(paused: boolean): void {
    document.body.classList.toggle("paused", paused);
    $("btn-pause").textContent = paused ? "RESUME" : "PAUSE";
    if (!paused) {
      this.help.classList.add("hidden");
      this.credits.classList.add("hidden");
    }
  }

  /** Show or hide the flight data line (H, or the pause menu's HUD button). */
  toggleHud(): void {
    this.hudLine1.classList.toggle("hidden");
  }

  update(v: Drone, paused: boolean): void {
    // Rendered frames, so it keeps counting while paused (rendering continues).
    this.fpsFrames++;
    const now = performance.now();
    if (now - this.fpsStart >= Ui.FPS_WINDOW) {
      this.fps = (1000 * this.fpsFrames) / (now - this.fpsStart);
      this.fpsFrames = 0;
      this.fpsStart = now;
    }
    const model = v.model;
    const ground = Math.hypot(v.velocity.x, v.velocity.z);
    const hdg = THREE.MathUtils.euclideanModulo(Math.round(THREE.MathUtils.radToDeg(v.heading)), 360);
    // Fixed-width fields, zero-padded like HDG, so the labels after a number don't shift when it gains a
    // digit. AGL: "XX.X" below 100 m, "XXXX" from 100 m. GS: "XX.X".
    const agl = Math.max(0, v.agl);
    const aglText = (agl < 99.95 ? agl.toFixed(1) : String(Math.round(agl))).padStart(4, "0");
    const gsText = ground.toFixed(1).padStart(4, "0");
    const line = `AGL ${aglText} · GS ${gsText} · HDG ${String(hdg).padStart(3, "0")} · FPS ${String(Math.min(999, Math.round(this.fps))).padStart(3, "0")}`;
    if (line !== this.lastHud) this.hudLine1.textContent = this.lastHud = line;

    let warn = "";
    // No drone to fly until its model has loaded (15 MB: many seconds on a phone).
    if (model.status === "loading") warn = model.progress > 0 ? `LOADING DRAGONFLY ${Math.round(model.progress * 100)} %` : "LOADING DRAGONFLY…";
    else if (model.status === "failed") warn = "DRAGONFLY FAILED TO LOAD · RELOAD THE PAGE";
    else if (paused) warn = "PAUSED";
    else if (v.touchdownAge < 3) {
      warn = v.touchdownSpeed > HARD_TOUCHDOWN ? "HARD TOUCHDOWN" : "TOUCHDOWN";
    } else if (v.disarmTimer > 0) warn = "DISARMING…";
    if (warn !== this.lastWarning) {
      this.hudLine2.textContent = this.lastWarning = warn;
    }
  }
}
