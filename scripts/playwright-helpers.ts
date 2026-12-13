// Shared: attach to the visible Chrome started by scripts/chrome-cdp.sh and get the game tab.
// Security: only http://localhost:5173 is reachable from the tab; every other request is aborted.
import { chromium, type Browser, type Page } from "playwright";

/** APP_PORT: when another dev server already holds 5173, run this one elsewhere (see docs/developer-guide.md). */
const APP_PORT = process.env.APP_PORT ?? "5173";
export const ORIGIN = `http://localhost:${APP_PORT}`;
const CDP = `http://127.0.0.1:${process.env.CDP_PORT ?? "9222"}`;

export type Attached = { browser: Browser; page: Page; issues: string[]; detach: () => Promise<void> };

export async function attach({ reload = true } = {}): Promise<Attached> {
  let browser: Browser;
  try {
    browser = await chromium.connectOverCDP(CDP);
  } catch {
    throw new Error(`No Chrome on ${CDP}. Start it with ./scripts/chrome-cdp.sh (and the dev server with npm run dev).`);
  }
  const context = browser.contexts()[0];
  const page = context.pages().find((p) => p.url().startsWith(ORIGIN)) ?? (await context.newPage());

  const issues: string[] = [];
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith(ORIGIN + "/") || url.startsWith(`ws://localhost:${APP_PORT}`)) return route.continue();
    issues.push(`blocked request: ${url}`);
    return route.abort();
  });
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") issues.push(`console.${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => issues.push(`pageerror: ${e.message}`));

  await page.bringToFront(); // the game auto-pauses without focus
  if (reload || !page.url().startsWith(ORIGIN)) {
    try {
      await page.goto(ORIGIN + "/", { waitUntil: "load" });
    } catch {
      await browser.close();
      throw new Error(`Could not load ${ORIGIN}. Is the dev server running (npm run dev)?`);
    }
  }

  const detach = async () => {
    await page.unroute("**/*").catch(() => {});
    await browser.close(); // for a CDP connection this only disconnects; Chrome stays open
  };
  return { browser, page, issues, detach };
}

// --- The sim's dev hook, window.__sim (src/main.ts) ---

type Axes = { throttle: number; yaw: number; pitch: number; roll: number };
/** The parts of `__sim.state()` the scripts read. */
export type SimState = {
  model: string;
  arm: string;
  onGround: boolean;
  agl: number;
  groundSpeed: number;
  headingDeg: number;
  pitchDeg: number;
  touchdownSpeed: number;
  camera: string;
  paused: boolean;
  input: { last: string; u: Axes; y: Axes };
  drawCalls: number;
  triangles: number;
  rocks: { tiers: { count: number }[]; lastOcclusionMs: number };
  terrain: { rebuilds: number };
};
export type SimAudio = { ctx: string; rms: number; windFlow: number; rotors: { rpmPct: number; bpf: number } | null };
/** The parts of `window.__sim` the scripts call. */
export type Sim = {
  state: () => SimState;
  audio: () => SimAudio;
  setPaused: (p: boolean) => void;
  setVolume: (v: number) => void;
  place: (...a: number[]) => void;
  placeAgl: (...a: number[]) => void;
  setSun: (elevationDeg: number, azimuthDeg?: number) => void;
  setRocks: (on: boolean) => void;
  setWind: (speed: number, turbulence?: number) => void;
  setCamera: (mode: string) => void;
  view: (...a: number[]) => void;
  bench: (n: number) => number;
  flicker: (deg: number, yTop: number, yBottom: number, pitch?: boolean) => number;
};

/**
 * Run `fn(__sim, ...args)` in the page and return its result (awaited if it is a promise). `fn` is sent
 * as source text, so it cannot use variables from the script: pass them as `args` (JSON-serialisable).
 */
export const sim = <T, A extends unknown[]>(page: Page, fn: (s: Sim, ...a: A) => T, ...args: A): Promise<Awaited<T>> =>
  page.evaluate(
    ([src, a]) => new Function("s", "a", `return (${src})(s, ...a);`)((window as unknown as { __sim: Sim }).__sim, a),
    [fn.toString(), args] as const,
  ) as Promise<Awaited<T>>;

/** The sim waits for the drone model (15 MB) before anything flies: wait until it has loaded. */
export const waitForModel = (page: Page, timeout = 60000) =>
  page.waitForFunction(() => "__sim" in window && (window as unknown as { __sim: Sim }).__sim.state().model === "ready", null, { timeout });

/** Frame rate measured in the page over 60 animation frames. */
export const measureFps = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        let n = 0;
        const t0 = performance.now();
        const tick = () => (++n < 60 ? requestAnimationFrame(tick) : resolve((60 * 1000) / (performance.now() - t0)));
        requestAnimationFrame(tick);
      }),
  );
