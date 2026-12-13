import * as THREE from "three";
import {
  REFERENCE_SUN_ELEVATION,
  SUN_DISC_RADIANCE,
  atmosphereUniforms,
  createSky,
  daylight,
  directSunTransmission,
} from "./atmosphere.ts";
import { SimAudio } from "./audio/audio.ts";
import { ChaseCamera } from "./camera.ts";
import { setModelEnvironment, setModelEnvironmentIntensity } from "./drone/droneModel.ts";
import { fullscreenSupported, isFullscreen, toggleFullscreen } from "./fullscreen.ts";
import { getHeight } from "./heightfield.ts";
import { Ui } from "./ui.ts";
import { Input } from "./input/input.ts";
import { rockStats, rocksAreEnabled, setRocksEnabled, updateRocks } from "./rocks/rockField.ts";
import { createWorld, terrainStats, updateTerrain } from "./terrain/terrain.ts";
import { SURFACE_COLORS, setNoiseAnisotropy } from "./terrain/terrainMaterial.ts";
import { Drone } from "./drone/drone.ts";
import { updateDroneOcclusion } from "./drone/droneOcclusion.ts";
import { Wind } from "./wind.ts";

// The simulation: the drone, flight model, controls, cameras and UI flying over the landing site
// (dunes, interdune, cobble field, haze, sky), with wind and rotor sound. How it works and why: docs/writeup.md.

// Log depth: the view spans pebbles beside the nose camera (~5 cm) to the haze horizon (tens of km).
// Its depth must be read inside each triangle (centroid): on an antialiased edge of ground seen edge-on it
// was extrapolated far outside, so hidden ground showed through as bright dashes (docs/writeup.md §5.7).
for (const chunk of ["logdepthbuf_pars_vertex", "logdepthbuf_pars_fragment"] as const)
  THREE.ShaderChunk[chunk] = THREE.ShaderChunk[chunk].replace("varying float vFragDepth", "centroid varying float vFragDepth");
const renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
// The real surface is ~1000× darker than an Earth day; we render as an eye or camera adapted to it.
renderer.toneMappingExposure = 1.0;
// Only the drone casts a shadow (onto the terrain): a landing cue. Rocks cast none (docs/writeup.md §5.5).
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
document.body.prepend(renderer.domElement);
// Chrome turns a trackpad pinch into Ctrl+wheel, which zooms the whole page (overlay included).
renderer.domElement.addEventListener("wheel", (e) => e.ctrlKey && e.preventDefault(), { passive: false });

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(65, window.innerWidth / window.innerHeight, 0.05, 300000);
scene.add(createSky());

// --- Lighting (docs/writeup.md §5) ---
// Diffuse skylight, orange because the haze absorbs blue, plus a direct sun. Huygens: ~90 % of the
// light comes from the sky (Tomasko 2005). DIRECT_SHARE is the sun's share on flat ground at
// the reference sun elevation; the total is fixed separately, so exposure does not change if the share does.
const SKY_LIGHT = new THREE.Color(0xffb46a);
// Ground bounce: a matte surface under a diffuse sky has radiance ≈ albedo × sky, so the hemisphere
// light's ground colour is the sky filtered by the mean interdune albedo (~0.16).
const GROUND_BOUNCE = SKY_LIGHT.clone().multiply(SURFACE_COLORS.interdune.clone().lerp(SURFACE_COLORS.interduneDark, 0.5));
const SUN_LIGHT = new THREE.Color(0xffd8a8);
/** Irradiance on flat ground at the reference sun elevation, in three.js units. Tuned by eye. */
const TOTAL_IRRADIANCE = 1.58;
const DIRECT_SHARE = 0.1;
const luminance = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
const HEMI_AT_FULL_DAYLIGHT = (TOTAL_IRRADIANCE * (1 - DIRECT_SHARE)) / luminance(SKY_LIGHT);
const SUN_AT_REFERENCE = (TOTAL_IRRADIANCE * DIRECT_SHARE) / (luminance(SUN_LIGHT) * Math.sin(REFERENCE_SUN_ELEVATION));
const hemi = new THREE.HemisphereLight(SKY_LIGHT, GROUND_BOUNCE, HEMI_AT_FULL_DAYLIGHT);
const sun = new THREE.DirectionalLight(SUN_LIGHT, SUN_AT_REFERENCE);
// Shadow map: a 50 m square that follows the drone (docs/writeup.md §5.5).
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
const sc = sun.shadow.camera;
sc.left = sc.bottom = -25;
sc.right = sc.top = 25;
sc.near = 1;
sc.far = 400;
sun.shadow.bias = -0.0003;
sun.shadow.normalBias = 0.02;
scene.add(hemi, sun, sun.target);

// Drone-only environment map (docs/writeup.md §5.6): the sky and ground-bounce gradient of the hemisphere light at
// full daylight, so its metals have something to reflect. Not scene.environment, which would add a
// second sky term to the terrain. Radiance = colour · intensity / π gives the hemisphere's irradiance.
{
  const envScene = new THREE.Scene();
  const k = HEMI_AT_FULL_DAYLIGHT / Math.PI;
  envScene.add(
    new THREE.Mesh(
      new THREE.SphereGeometry(10, 32, 16),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        uniforms: { uSky: { value: SKY_LIGHT.clone().multiplyScalar(k) }, uGround: { value: GROUND_BOUNCE.clone().multiplyScalar(k) } },
        vertexShader: "varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
        fragmentShader:
          "uniform vec3 uSky, uGround; varying vec3 vDir; void main() { float t = normalize(vDir).y * 0.5 + 0.5; gl_FragColor = vec4(mix(uGround, uSky, t), 1.0); }",
      }),
    ),
  );
  const pmrem = new THREE.PMREMGenerator(renderer);
  setModelEnvironment(pmrem.fromScene(envScene, 0).texture);
  pmrem.dispose();
}

// Sun position: elevation above the horizon, azimuth clockwise from north (−z), degrees. Fixed in play;
// the dev hook (__sim.setSun) moves it.
let sunElevationDeg = 40;
let sunAzimuthDeg = 155; // across the east–west dunes, so their flanks differ
const sunDir = atmosphereUniforms.uSunDir.value;
function applySun(): void {
  sunElevationDeg = THREE.MathUtils.clamp(sunElevationDeg, -20, 90);
  sunAzimuthDeg = THREE.MathUtils.euclideanModulo(sunAzimuthDeg, 360);
  const el = THREE.MathUtils.degToRad(sunElevationDeg);
  const az = THREE.MathUtils.degToRad(sunAzimuthDeg);
  sunDir.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
  const day = daylight(el);
  atmosphereUniforms.uDaylight.value = day;
  hemi.intensity = HEMI_AT_FULL_DAYLIGHT * day;
  setModelEnvironmentIntensity(day);
  const transmission = directSunTransmission(el);
  sun.intensity = SUN_AT_REFERENCE * transmission;
  sun.castShadow = transmission > 0;
  atmosphereUniforms.uSunDisc.value = SUN_DISC_RADIANCE * transmission;
}
applySun();

// --- World ---
setNoiseAnisotropy(renderer.capabilities.getMaxAnisotropy());
createWorld(scene);

// --- Drone, input, cameras, UI ---
const drone = new Drone();
scene.add(drone.mesh);
const wind = new Wind();
const input = new Input(renderer.domElement, document.getElementById("touch")!);
const chase = new ChaseCamera(camera);
const audio = new SimAudio();

const reset = () => {
  drone.reset();
  input.clear();
  chase.snap(drone);
};
let paused = false;
const setPaused = (p: boolean) => {
  paused = p;
  accumulator = 0; // don't replay time that passed while paused
  ui.setPaused(p);
  audio.setPaused(p); // the sound stops with the picture
};
// While paused the chase camera does not move (dt = 0), so jump straight to the new view.
const toggleCamera = () => {
  chase.toggle();
  if (paused) chase.snap(drone);
};
const ui = new Ui({
  pause: () => setPaused(!paused),
  camera: toggleCamera,
  reset,
  fullscreen: fullscreenSupported() ? () => void toggleFullscreen() : undefined,
});
chase.snap(drone);

const kb = input.keyboard;
kb.onPress("KeyC", toggleCamera);
kb.onPress("KeyF", () => void toggleFullscreen());
kb.onPress("KeyH", () => ui.toggleHud());
// No reset key: X was too easy to hit by accident. Reset is the pause menu's RESET button.
kb.onPress("KeyP", () => setPaused(!paused));
// In full screen, Esc is the browser's exit key: let it do only that, without also pausing.
kb.onPress("Escape", () => !isFullscreen() && setPaused(!paused));
// Auto-pause when the window loses focus (input state is cleared then anyway).
window.addEventListener("blur", () => setPaused(true));

window.addEventListener("resize", () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// Fixed-step physics for stable integration regardless of frame rate (docs/writeup.md §1.2).
const STEP = 1 / 120;
const timer = new THREE.Timer();
timer.connect(document);
let accumulator = 0;
let simTime = 0;

/** Once per frame, after the drone has moved: everything that follows the drawn drone or the camera. */
function followDrone(dt: number): void {
  // Shadow map: 50 m square around the drone, lit along the current sun direction.
  sun.target.position.copy(drone.mesh.position);
  sun.position.copy(drone.mesh.position).addScaledVector(sunDir, 200);
  if (drone.model.status === "ready") updateDroneOcclusion(drone.mesh);
  chase.update(drone, dt);
  // The terrain mesh, rock field and rock occlusion map follow the camera (docs/writeup.md §3.2, §4.9, §4.11).
  updateTerrain(camera);
  updateRocks(camera);
}

// Start paused: the player begins by pressing RESUME (or P / Esc). On touch screens that tap is what lets
// the audio start: browsers unlock audio when a finger lifts, not when it lands, so a game that started
// running stayed silent while the thumbs held the sticks (docs/writeup.md §9.3).
setPaused(true);

renderer.setAnimationLoop((timestamp: number) => {
  timer.update(timestamp);
  // The sim waits for the drone: nothing to draw or fly until its model has loaded.
  const ready = drone.model.status === "ready";
  const dt = paused || !ready ? 0 : Math.min(timer.getDelta(), 0.1);
  accumulator += dt;
  while (!paused && accumulator >= STEP) {
    input.update(STEP);
    wind.update(STEP, drone.velocity, drone.agl);
    drone.update(STEP, input.y, wind.velocity);
    accumulator -= STEP;
    simTime += STEP;
  }
  drone.interpolate(accumulator / STEP);
  drone.animate(dt);
  followDrone(dt);
  audio.update(drone, dt);
  ui.update(drone, paused);
  renderer.render(scene, camera);
});

// Debug hook for the scripts in scripts/ (dev builds only).
if (import.meta.env.DEV) {
  (window as unknown as { __sim: unknown }).__sim = {
    reset,
    /** Armed and hovering at (x, y, z), y no lower than the ground. */
    place: (x: number, y: number, z: number, headingDeg = 0) => {
      drone.place(x, y, z, headingDeg);
      chase.snap(drone);
    },
    /** Armed and hovering `agl` metres above the ground at (x, z). */
    placeAgl: (x: number, agl: number, z: number, headingDeg = 0) => {
      drone.place(x, getHeight(x, z) + agl, z, headingDeg);
      chase.snap(drone);
    },
    setCamera: (mode: "chase" | "cockpit") => {
      chase.mode = mode;
      chase.snap(drone);
    },
    /** Debug view: camera at a world offset from the drone, looking at it; no args restores the chase. */
    view: (x?: number, y?: number, z?: number) => {
      chase.debugOffset = x === undefined ? null : new THREE.Vector3(x, y, z);
    },
    setPaused,
    /** Audio state: context, mix RMS (before the master fader), wind flow, rotor speed. */
    audio: () => audio.state(),
    /** Master volume, 0–1 (0 for silent tests: the RMS is measured before the fader). */
    setVolume: (v: number) => audio.engine.setMaster(v),
    setWind: (speed: number, turbulence = wind.turbulence) => {
      wind.speed = speed;
      wind.turbulence = turbulence;
    },
    setSun: (elevationDeg: number, azimuthDeg = sunAzimuthDeg) => {
      sunElevationDeg = elevationDeg;
      sunAzimuthDeg = azimuthDeg;
      applySun();
    },
    /** Terrain noise texture: max anisotropy, 1–16 (default: the GPU's maximum). */
    setNoiseAnisotropy: (n: number) => setNoiseAnisotropy(n),
    /** Hide or show the rocks and their darkening of the ground. */
    setRocks: (on: boolean) => setRocksEnabled(on),
    /**
     * GPU time per frame in ms, averaged over n frames. Each frame is forced to finish (readPixels)
     * before the next, so this measures rendering, not the browser's frame-rate cap.
     */
    bench: (n: number) => {
      const gl = renderer.getContext();
      const px = new Uint8Array(4);
      renderer.render(scene, camera);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const t0 = performance.now();
      for (let i = 0; i < n; i++) {
        updateRocks(camera);
        renderer.render(scene, camera);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      }
      return (performance.now() - t0) / n;
    },
    /**
     * Temporal-aliasing (shimmer) metric (docs/writeup.md §11): mean absolute grey difference (0–255) in a
     * horizontal screen band (yTop..yBottom, fractions of the height from the top) between two frames,
     * before and after turning the camera by `deg` (yaw, or pitch if `pitch`). Pause first, or the
     * chase camera moves between the two frames.
     */
    flicker: (deg: number, yTop: number, yBottom: number, pitch = false) => {
      const gl = renderer.getContext();
      const w = gl.drawingBufferWidth;
      const h = gl.drawingBufferHeight;
      const y0 = Math.round(h * (1 - yBottom));
      const rows = Math.round(h * (yBottom - yTop));
      const grab = () => {
        updateRocks(camera);
        renderer.render(scene, camera);
        const buf = new Uint8Array(w * rows * 4);
        gl.readPixels(0, y0, w, rows, gl.RGBA, gl.UNSIGNED_BYTE, buf);
        return buf;
      };
      const q0 = camera.quaternion.clone();
      const a = grab();
      if (pitch) camera.rotateX(THREE.MathUtils.degToRad(deg));
      else camera.rotateOnWorldAxis(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(deg));
      const b = grab();
      camera.quaternion.copy(q0);
      let sum = 0;
      for (let i = 0; i < a.length; i += 4) sum += Math.abs(a[i] + a[i + 1] + a[i + 2] - (b[i] + b[i + 1] + b[i + 2])) / 3;
      return sum / (a.length / 4);
    },
    state: () => ({
      simTime,
      paused,
      arm: drone.arm,
      onGround: drone.onGround,
      agl: drone.agl,
      position: drone.position.toArray().map((n) => Math.round(n * 100) / 100),
      velocity: drone.velocity.toArray().map((n) => Math.round(n * 100) / 100),
      groundSpeed: Math.hypot(drone.velocity.x, drone.velocity.z),
      headingDeg: THREE.MathUtils.radToDeg(drone.heading),
      pitchDeg: THREE.MathUtils.radToDeg(drone.pitch),
      rollDeg: THREE.MathUtils.radToDeg(drone.roll),
      thrustToWeight: drone.thrust / drone.weight,
      rotorSpin: drone.rotorSpin,
      touchdownSpeed: drone.touchdownSpeed,
      camera: chase.mode,
      model: drone.model.status,
      cameraPosition: camera.position.toArray().map((n) => Math.round(n * 100) / 100),
      cameraAgl: camera.position.y - getHeight(camera.position.x, camera.position.z),
      input: { last: input.last, u: { ...input.u }, x: { ...input.x }, y: { ...input.y } },
      wind: wind.velocity.toArray(),
      sunElevationDeg,
      sunAzimuthDeg,
      rocksEnabled: rocksAreEnabled(),
      rocks: rockStats,
      terrain: terrainStats,
      drawCalls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
    }),
  };
}
