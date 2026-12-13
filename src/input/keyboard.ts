import { AXES, type Axis, type Sticks, zeroSticks } from "./stick.ts";

/** Mode 2 on the keyboard: left hand = left stick, right hand = right stick. [positive key, negative key]. */
export const KEY_BINDINGS: Record<Axis, readonly [string, string]> = {
  throttle: ["KeyW", "KeyS"],
  yaw: ["KeyD", "KeyA"],
  pitch: ["ArrowUp", "ArrowDown"],
  roll: ["ArrowRight", "ArrowLeft"],
};

/**
 * Keyboard producer: net target u per axis from held keys, plus one-shot handlers for other keys.
 * Event rules from docs/writeup.md §7.3: event.code, repeats ignored, and browser shortcuts (Cmd / Ctrl / Alt held) left alone.
 */
export class Keyboard {
  readonly u: Sticks = zeroSticks();
  /** Called on every handled key press (used to switch the on-screen hints to keys). */
  onActivity?: () => void;
  private readonly keys = new Set<string>();
  private readonly onceHandlers = new Map<string, () => void>();
  private readonly handled = new Set<string>([...Object.values(KEY_BINDINGS).flat()]);

  constructor() {
    window.addEventListener("keydown", (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (!this.handled.has(e.code)) return; // e.g. F5, Tab: the browser's
      if (e.code !== "Escape") e.preventDefault(); // no scrolling on arrows; Esc stays the browser's full-screen exit
      if (e.repeat) return;
      this.keys.add(e.code);
      this.onActivity?.();
      this.onceHandlers.get(e.code)?.();
    });
    window.addEventListener("keyup", (e) => {
      this.keys.delete(e.code);
    });
  }

  /** Register a handler fired once per key press (camera toggle, reset, ...). */
  onPress(code: string, fn: () => void): void {
    this.onceHandlers.set(code, fn);
    this.handled.add(code);
  }

  clear(): void {
    this.keys.clear();
  }

  /** Recompute u from the held keys. Opposite keys on one axis cancel. */
  update(): void {
    for (const axis of AXES) {
      const [pos, neg] = KEY_BINDINGS[axis];
      this.u[axis] = (this.keys.has(pos) ? 1 : 0) - (this.keys.has(neg) ? 1 : 0);
    }
  }
}
