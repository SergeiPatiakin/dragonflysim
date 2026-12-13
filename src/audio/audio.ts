import type { Drone } from "../drone/drone.ts";
import { AudioEngine } from "./engine.ts";
import { RotorNoise } from "./rotorNoise.ts";
import { WindNoise } from "./windNoise.ts";

// The sim's sound: wind and rotor noise, driven by the flight model once per frame
// (docs/writeup.md §10). The listener is always the on-board microphone, whichever camera is in use: it
// hears the drone's airspeed and rotor wake, which makes the sound more varied (§10.4).

export class SimAudio {
  readonly engine = new AudioEngine();
  private wind?: WindNoise;
  private rotors?: RotorNoise;

  constructor() {
    this.engine.onStart = () => {
      this.wind = new WindNoise(this.engine);
      this.rotors = new RotorNoise(this.engine);
    };
    // Audio may only start during a user activation: a key press, a mouse press, or a finger LIFTING
    // (pointerup / touchend; a touch landing does not count). touchend too, because older iOS WebKit
    // unlocked audio only there. The sim starts paused, so the first RESUME tap unlocks it. Capture
    // phase, so this runs before the sim's own handlers (the RESUME handler then resumes the context).
    const start = () => this.engine.start();
    for (const type of ["keydown", "pointerdown", "pointerup", "touchend"] as const) window.addEventListener(type, start, { capture: true });
  }

  setPaused(paused: boolean): void {
    this.engine.setPaused(paused);
  }

  /** Once per frame. `dt` is 0 while paused. */
  update(drone: Drone, dt: number): void {
    const ctx = this.engine.ctx;
    if (!ctx || !this.wind || !this.rotors || ctx.state !== "running") return;
    const t = ctx.currentTime;
    // The microphone rides on the drone: it hears the airspeed (gusts included) and the rotor wake.
    this.wind.update(drone.airVelocity.length(), drone.thrust / drone.weight, dt, t);
    this.rotors.update(drone.rotorSpin, t);
  }

  /** For the dev hook and tests. */
  state() {
    return {
      ctx: this.engine.state,
      rms: this.engine.rms(),
      windFlow: this.wind?.flow ?? 0,
      rotors: this.rotors ? { ...this.rotors.state } : null,
    };
  }
}
