import { Keyboard } from "./keyboard.ts";
import { AXES, type Sticks, clamp1, expo, slew, zeroSticks } from "./stick.ts";
import { TouchSticks } from "./touch.ts";

/** docs/writeup.md §7.1. Placeholders, but they felt right in testing. */
const PARAMS = {
  /** Keyboard slew away from / back toward centre, per second. */
  keyIn: 4,
  keyOut: 8,
  /** Touch: effectively instant toward the thumb, eased back on release. */
  touchIn: 1000,
  touchOut: 8,
  expo: 0.4,
};
export type InputKind = "keys" | "touch";

/**
 * Both producers are always live (no up-front detection, docs/writeup.md §7.2). Each slews its own u into
 * its own x; the merged x = clamp(x_keys + x_touch) then goes through expo into y, which is all the
 * command layer sees. Only the on-screen hints follow the last-used input.
 */
export class Input {
  readonly keyboard: Keyboard;
  readonly touch: TouchSticks;
  /** Merged target, for display only. */
  readonly u: Sticks = zeroSticks();
  readonly x: Sticks = zeroSticks();
  readonly y: Sticks = zeroSticks();
  last: InputKind;
  private readonly xKeys = zeroSticks();
  private readonly xTouch = zeroSticks();

  constructor(surface: HTMLElement, overlay: HTMLElement) {
    this.keyboard = new Keyboard();
    this.touch = new TouchSticks(surface, overlay);
    this.keyboard.onActivity = () => this.setLast("keys");
    this.touch.onActivity = () => this.setLast("touch");
    // Let go of everything when the window loses focus or the tab is hidden: releases may never arrive.
    window.addEventListener("blur", () => this.clear());
    document.addEventListener("visibilitychange", () => document.hidden && this.clear());
    // First guess only; corrected by the first real input.
    const touchFirst = window.matchMedia("(pointer: coarse)").matches || navigator.maxTouchPoints > 0;
    this.last = touchFirst ? "touch" : "keys";
    this.setLast(this.last);
  }

  private setLast(kind: InputKind): void {
    this.last = kind;
    document.body.dataset.input = kind;
  }

  clear(): void {
    this.keyboard.clear();
    this.touch.clear();
  }

  update(dt: number): void {
    const p = PARAMS;
    this.keyboard.update();
    this.touch.update();
    for (const a of AXES) {
      this.xKeys[a] = slew(this.xKeys[a], this.keyboard.u[a], p.keyIn, p.keyOut, dt);
      this.xTouch[a] = slew(this.xTouch[a], this.touch.u[a], p.touchIn, p.touchOut, dt);
      this.u[a] = clamp1(this.keyboard.u[a] + this.touch.u[a]);
      this.x[a] = clamp1(this.xKeys[a] + this.xTouch[a]);
      this.y[a] = expo(this.x[a], p.expo);
    }
  }
}
