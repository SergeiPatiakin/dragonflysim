import { defineConfig } from "vite";

export default defineConfig({
  // Relative URLs in the build, so dist/ works from any folder of any static host (a subpath, GitHub
  // Pages, itch.io), not only a domain's root. The model's URL is already relative (drone/droneModel.ts).
  base: "./",
  server: {
    watch: {
      // Not app code: the dev Chrome writes to its profile in untracked/ constantly, and any
      // .html written there made Vite reload the game mid-run.
      ignored: ["**/untracked/**", "**/dist/**"],
    },
  },
});
