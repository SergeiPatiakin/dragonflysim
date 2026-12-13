# DragonFlySim developer guide

How to run, build, test and find your way around this repository. Read the [user guide](user-guide.md) first for what
the sim does and how it is flown. How it works and why: [`writeup.md`](writeup.md).

Stack: three.js, TypeScript, Vite.

## Run, build and test

Needs Node 26 or later, then `npm ci` once:

```sh
npm run dev          # http://localhost:5173
npm run typecheck
npm run build        # production build → dist/: static files with relative paths, upload the folder to any static host or subfolder
npm run smoke-test   # flies a keyboard circuit (with silent audio checks), a two-finger touch test and an altitude view in the dev Chrome (needs npm run dev + chrome-cdp.sh)
./scripts/chrome-cdp.sh     # visible Chrome on the real GPU, DevTools on 127.0.0.1:9222
node scripts/remote-control.ts --keys "W:2000,W+ArrowUp:3000" --press C --out x.png   # hold keys, screenshot, print state
node scripts/remote-control.ts --agl 0,200,-400 --sun 15,200 --out dunes.png          # hover 200 m up, low sun
node scripts/remote-control.ts --view 2.2,1.25,0.3 --out close.png   # debug camera at a world offset from the vehicle
node scripts/gpu-bench.ts mylabel   # GPU ms per frame at 0 m, 60 m and 2 km, plus shimmer (compare builds back to back)
```

What the smoke test and the benchmark check, and how to read their numbers: `writeup.md` §11–§12.

`untracked/ENV-NOTES.md` may exist with notes specific to the local environment (gitignored). Read it before
running anything.

**Ports.** Vite dev servers default to port 5173, and the dev Chrome to 9222. If another dev server holds
5173, run this one elsewhere and tell the scripts: `npx vite --host localhost --port 5174 --strictPort`, then
`APP_PORT=5174 node scripts/smoke-test.ts` (and `APP_PORT=5174 ./scripts/chrome-cdp.sh` for a fresh Chrome).

**On a phone.** To try it on a phone on the same Wi-Fi, serve on all interfaces
(`npx vite --host 0.0.0.0 --port 5174 --strictPort`) and open the "Network" URL Vite prints. Anyone on that
network can then load the dev server, source included: stop it when done.

## Dev hooks

- **`window.__sim`** (dev builds): state, placement, sun, rocks, noise filtering, volume, `bench` and
  `flicker`. Details: `writeup.md` §11. The sun, the rocks and the noise filtering have no keys; change them
  here or through the scripts.
- **The controls panel** is static markup in `index.html` (`#help`); add new controls there. It leaves
  out arming, disarming and RESET (intuitive, or a button right beside it).
- **Key bindings** live in `KEY_BINDINGS` in `src/input/keyboard.ts`. RESET deliberately has no key: X was too
  easy to press by accident.
- **Sound** (`src/audio/`): the synthesis and its parameters are in `writeup.md` §10.

## Layout

- `src/main.ts`: renderer, lighting (movable sun), the fixed-step frame loop, dev hook
- The world: `heightfield.ts` (`getHeight()`, the ground for both rendering and collisions), `terrain/`
  (`terrain.ts`, `terrainWorker.ts`, `terrainMaterial.ts`), `rocks/` (`rocks.ts`, `rockWorker.ts`, `rockField.ts`,
  `rockMaterial.ts`, `rockOcclusion.ts`), `atmosphere.ts`, `shaderHelpers.ts`, `random.ts`
- Flight: `input/` (stick layer), `drone/` (`drone.ts`: command layer, flight model, ground contact;
  `droneModel.ts`; `droneOcclusion.ts`; `droneConstants.ts`), `wind.ts`, `camera.ts`, `ui.ts`, `fullscreen.ts`,
  `style.css`, `index.html`
- Sound: `audio/engine.ts` (engine and on-board microphone), `audio/windNoise.ts`, `audio/rotorNoise.ts`;
  `audio/audio.ts` drives them from the flight state each frame
- `src/titanConstants.ts`: Titan constants shared across modules, with sources. The dune shape and start
  position (`DUNES`, `START`) are in `heightfield.ts`
- `src/drone/droneConstants.ts`: vehicle constants shared across modules, with sources and GUESSES
- `scripts/`: `smoke-test.ts`, `remote-control.ts`, `gpu-bench.ts`, `playwright-helpers.ts` and
  `chrome-cdp.sh`
- `public/models/dragonfly.glb`: the vehicle model (below)
- `public/favicon.svg`: the page icon, hand-written SVG (the dune horizon seen at load)

## Vehicle model

`public/models/dragonfly.glb` (author and licence in the user guide's Credits; CC BY 4.0 requires that
attribution wherever the model is distributed, which the in-sim CREDITS panel also carries). The file is
unmodified; all changes are made at load time in `src/drone/droneModel.ts`: scaled to 1.35 m rotors,
high-gain antenna folded aft to 78°, the eight blade nodes spun, and the blades recoloured from polished metal
(which mirrored the orange terrain) to dark grey. Details: `writeup.md` §6.1.

It carries 15 MB of PNG textures: shrink them before shipping to phones. Until it has downloaded, the sim
waits; there is no stand-in model.
