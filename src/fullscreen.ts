// Full-screen mode for the whole page (canvas and overlays). Enter / leave with F or the FULL button;
// Esc also leaves (the browser's own exit, which always works). On phones, landscape is locked while
// full screen where the browser allows it (Android Chrome). No iPhone browser has element full screen
// (all use WebKit), so there the button is hidden.

type WebkitDocument = Document & {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void>;
};
type WebkitElement = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> };
type LockableOrientation = ScreenOrientation & { lock?: (o: string) => Promise<void> };

const doc = document as WebkitDocument;

export const fullscreenSupported = (): boolean => Boolean(doc.fullscreenEnabled || doc.webkitFullscreenEnabled);

export const isFullscreen = (): boolean => Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);

export async function toggleFullscreen(): Promise<void> {
  try {
    if (isFullscreen()) {
      await (doc.exitFullscreen ? doc.exitFullscreen() : doc.webkitExitFullscreen?.());
      return;
    }
    const el = document.documentElement as WebkitElement;
    await (el.requestFullscreen ? el.requestFullscreen({ navigationUI: "hide" }) : el.webkitRequestFullscreen?.());
    // Best effort: only some mobile browsers allow it, and only in full screen.
    await (screen.orientation as LockableOrientation | undefined)?.lock?.("landscape").catch(() => {});
  } catch (err) {
    console.warn("Full screen not available:", err);
  }
}
