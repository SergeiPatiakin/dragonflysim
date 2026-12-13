import { type Sticks, zeroSticks } from "./stick.ts";

// Two floating virtual sticks (docs/writeup.md §7.4). Hard split at the screen
// midline; the half where a touch STARTS owns it. The base appears under the thumb; the stick
// value is the offset from it over a radius R, per axis (square range, like a gimbal).

type Side = "left" | "right";

interface Stick {
  pointerId: number | null;
  x0: number;
  y0: number;
  /** Raw normalised offset, per axis, in [-1, 1]; +y = up. */
  vx: number;
  vy: number;
  base: HTMLElement;
  knob: HTMLElement;
}

/** Deadzone with rescale, so output starts at 0 past the deadzone and still reaches ±1. */
function deadzone(v: number, dz: number): number {
  const a = Math.abs(v);
  return a <= dz ? 0 : (Math.sign(v) * (a - dz)) / (1 - dz);
}

export class TouchSticks {
  readonly u: Sticks = zeroSticks();
  deadzone = 0.08;
  /** Called on every stick touch (switches the on-screen hints to touch). */
  onActivity?: () => void;
  private readonly sticks: Record<Side, Stick>;
  private hintsTimer = 0;

  constructor(
    private readonly surface: HTMLElement,
    private readonly overlay: HTMLElement,
  ) {
    const make = (side: Side): Stick => {
      const hint = document.createElement("div");
      hint.className = `stick-hint ${side}`;
      const base = document.createElement("div");
      base.className = "stick-base";
      const knob = document.createElement("div");
      knob.className = "stick-knob";
      overlay.append(hint, base, knob);
      return { pointerId: null, x0: 0, y0: 0, vx: 0, vy: 0, base, knob };
    };
    this.sticks = { left: make("left"), right: make("right") };
    this.layoutHints();
    window.addEventListener("resize", () => this.layoutHints());

    surface.addEventListener("pointerdown", (e) => this.down(e));
    surface.addEventListener("pointermove", (e) => this.move(e));
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const) {
      surface.addEventListener(type, (e) => this.release(e.pointerId));
    }
    // No long-press menu, and no iOS rubber-band scrolling or zoom over the view.
    surface.addEventListener("contextmenu", (e) => e.preventDefault());
    surface.addEventListener("touchmove", (e) => e.preventDefault(), { passive: false });
  }

  /** Stick radius in CSS px. */
  radius(): number {
    return Math.max(50, Math.min(90, 0.12 * Math.min(window.innerWidth, window.innerHeight)));
  }

  /** Gap between a hint ring and the screen edge, CSS px: just enough to grip the stick at full deflection. */
  static readonly EDGE_GAP = 12;

  private layoutHints(): void {
    this.overlay.style.setProperty("--stick-r", `${this.radius()}px`);
    this.overlay.style.setProperty("--stick-edge", `${TouchSticks.EDGE_GAP}px`);
  }

  private down(e: PointerEvent): void {
    if (e.pointerType !== "touch") return; // mouse and pen never start a stick
    e.preventDefault();
    const s = this.sticks[e.clientX < window.innerWidth / 2 ? "left" : "right"];
    if (s.pointerId !== null) return; // that stick already has a thumb
    s.pointerId = e.pointerId;
    this.surface.setPointerCapture(e.pointerId);
    s.x0 = e.clientX;
    s.y0 = e.clientY;
    s.vx = s.vy = 0;
    const r = this.radius();
    Object.assign(s.base.style, { left: `${s.x0}px`, top: `${s.y0}px`, width: `${2 * r}px`, height: `${2 * r}px` });
    s.base.classList.add("active");
    s.knob.classList.add("active");
    this.placeKnob(s, r);
    this.onActivity?.();
    // Idle hints fade a few seconds after the first touch: the view should stay clear.
    if (!this.hintsTimer) this.hintsTimer = window.setTimeout(() => this.overlay.classList.add("hints-faded"), 4000);
  }

  private move(e: PointerEvent): void {
    const s = this.find(e.pointerId);
    if (!s) return;
    const r = this.radius();
    s.vx = Math.max(-1, Math.min(1, (e.clientX - s.x0) / r));
    s.vy = Math.max(-1, Math.min(1, -(e.clientY - s.y0) / r));
    this.placeKnob(s, r);
  }

  private placeKnob(s: Stick, r: number): void {
    s.knob.style.left = `${s.x0 + s.vx * r}px`;
    s.knob.style.top = `${s.y0 - s.vy * r}px`;
  }

  private release(pointerId: number): void {
    const s = this.find(pointerId);
    if (!s) return;
    s.pointerId = null;
    s.vx = s.vy = 0;
    s.base.classList.remove("active");
    s.knob.classList.remove("active");
  }

  private find(pointerId: number): Stick | undefined {
    return Object.values(this.sticks).find((s) => s.pointerId === pointerId);
  }

  clear(): void {
    for (const s of Object.values(this.sticks)) if (s.pointerId !== null) this.release(s.pointerId);
  }

  /** Left stick: throttle (vertical) and yaw (horizontal). Right stick: pitch and roll. */
  update(): void {
    const { left, right } = this.sticks;
    this.u.throttle = deadzone(left.vy, this.deadzone);
    this.u.yaw = deadzone(left.vx, this.deadzone);
    this.u.pitch = deadzone(right.vy, this.deadzone);
    this.u.roll = deadzone(right.vx, this.deadzone);
  }
}
