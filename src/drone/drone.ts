import * as THREE from "three";
import { animateRotors, buildDrone, type DroneModel, type Rotor } from "./droneModel.ts";
import type { Sticks } from "../input/stick.ts";
import { START, getHeight } from "../heightfield.ts";
import { DRONE } from "./droneConstants.ts";
import { TITAN } from "../titanConstants.ts";

// The command layer (docs/writeup.md §8.1) and a minimal flight model.
// - Right stick commands tilt angle (self-levelling); left stick yaw rate and vertical speed.
// - The fast inner loops (motor mixing, rate control) are not modelled: the attitude follows its
//   command with a first-order lag, and thrust is whatever the vertical-speed loop asks for.
// - Thrust is along the body's up axis, so horizontal motion comes only from tilting.
// - Drag acts on the velocity relative to the air, so the wind pushes the drone around.
// - No assists: no altitude hold, no ground-proximity limit. Landing is manual.

const deg = THREE.MathUtils.degToRad;

/** Placeholders, to tune by feel (docs/writeup.md §8.1). */
export const COMMAND = {
  maxTilt: deg(30),
  maxYawRate: deg(60),
  /** m/s at full stick. */
  maxClimb: 3,
  maxDescent: 3,
};
/** Attitude response time constants, s. GUESS: large rotors respond slowly. */
const TILT_TAU = 0.35;
const YAW_TAU = 0.4;
/**
 * Gusts tip the drone downwind until the autopilot levels it: tilt per m/s of sudden wind change, and
 * how long a change counts as sudden, s. A steady wind tips nothing. GUESS: both, for 1–2° of wobble.
 */
const GUST_TILT = deg(1.5);
const GUST_TAU = 0.7;
/**
 * Gusts across the drone also turn its nose into them (weathervaning) until the heading hold turns it
 * back: yaw per m/s of sudden cross-wind change. A steady wind turns nothing: the loop trims it out.
 * GUESS: the size, for 1–3° of wobble, and the sign (side area centred aft of the centre of mass).
 */
const GUST_YAW = deg(2);
/** Vertical-speed loop gain, 1/s. */
const VZ_GAIN = 1.5;

/** Arm/disarm (docs/writeup.md §8.1). */
const ARM_THRESHOLD = 0.1;
const DISARM_STICK = -0.8;
const DISARM_HOLD = 1.5;
/** Thrust while armed and resting on the ground, fraction of weight. */
const IDLE_THRUST = 0.05;
/** Rotor speed at idle, fraction of full. */
const IDLE_SPIN = 0.25;

/** Horizontal speed lost per second on the skids (rate constant), 1/s. */
const GROUND_FRICTION = 6;
/**
 * Touchdowns faster than this are reported as hard, m/s. GUESS: Dragonfly's gear limit is unpublished.
 * Earth helicopter gear must pass an 8–13 in limit drop, ≈ 2.0–2.5 m/s (from memory). 2 m/s sits at the low end of that range.
 */
export const HARD_TOUCHDOWN = 2;

const UP = new THREE.Vector3(0, 1, 0);

export type ArmState = "DISARMED" | "ARMED";

export class Drone {
  readonly mesh: THREE.Group;
  /** The drawn model: empty while it loads (`model.status`). */
  readonly model: DroneModel;
  private readonly rotors: Rotor[];

  readonly position = new THREE.Vector3();
  readonly velocity = new THREE.Vector3();
  readonly quaternion = new THREE.Quaternion();
  /** Nose-down tilt, rad. */
  pitch = 0;
  /** Right-side-down tilt, rad. */
  roll = 0;
  /** Heading, rad clockwise from north (−z). */
  heading = 0;
  yawRate = 0;
  /** Gust-driven heading offset the heading hold has not yet removed, rad (included in `heading`). */
  yawGust = 0;

  arm: ArmState = "DISARMED";
  onGround = true;
  /** Seconds the disarm gesture has been held. */
  disarmTimer = 0;
  /** Current thrust, N. */
  thrust = 0;
  /** Rotor speed, 0..1 of full. */
  rotorSpin = 0;
  /** Vertical speed at the last touchdown, m/s (positive down), and seconds since. */
  touchdownSpeed = 0;
  touchdownAge = Infinity;
  /** Velocity relative to the air, m/s. */
  readonly airVelocity = new THREE.Vector3();

  /** The wind lately (smoothed over GUST_TAU): what differs from it is a gust. */
  private readonly steadyWind = new THREE.Vector3();
  private readonly prevPosition = new THREE.Vector3();
  private readonly prevQuaternion = new THREE.Quaternion();
  private readonly euler = new THREE.Euler(0, 0, 0, "YXZ");
  private readonly tmp = { up: new THREE.Vector3(), force: new THREE.Vector3(), n: new THREE.Vector3(), q: new THREE.Quaternion() };

  constructor() {
    const model = buildDrone();
    this.model = model;
    this.mesh = model.group;
    this.rotors = model.rotors;
    this.reset();
  }

  get weight(): number {
    return DRONE.mass * TITAN.gravity;
  }

  /**
   * Back to the start: on the ground at (x, z), facing `headingDeg`, ARMED with rotors already at
   * idle, so a fresh start visibly runs (a still, disarmed drone looked paused). Disarm as usual.
   */
  reset(x = START.x, z = START.z, headingDeg = START.headingDeg): void {
    this.position.set(x, getHeight(x, z), z);
    this.velocity.set(0, 0, 0);
    this.heading = deg(headingDeg);
    this.yawRate = 0;
    this.yawGust = 0;
    this.arm = "ARMED";
    this.onGround = true;
    this.disarmTimer = 0;
    this.thrust = IDLE_THRUST * this.weight;
    this.rotorSpin = IDLE_SPIN;
    this.touchdownAge = Infinity;
    [this.pitch, this.roll] = this.groundTilt();
    this.settle();
  }

  /** Place the drone armed and hovering (dev/test hooks). */
  place(x: number, y: number, z: number, headingDeg = 0): void {
    this.reset(x, z, headingDeg);
    this.position.y = Math.max(y, this.position.y);
    this.pitch = this.roll = 0;
    this.onGround = this.position.y <= getHeight(x, z) + 0.01;
    this.rotorSpin = 0.7;
    this.settle();
  }

  /**
   * After a jump: no motion to interpolate, and the drawn model moves too, so a camera snapped right after
   * sees the new place (else it snaps to the old one).
   */
  private settle(): void {
    this.composeQuaternion();
    this.prevPosition.copy(this.position);
    this.prevQuaternion.copy(this.quaternion);
    this.interpolate(1);
  }

  update(dt: number, y: Sticks, wind: THREE.Vector3): void {
    this.prevPosition.copy(this.position);
    this.prevQuaternion.copy(this.quaternion);
    const t = this.tmp;
    const m = DRONE.mass;
    const g = TITAN.gravity;
    const maxThrust = DRONE.maxThrustToWeight * this.weight;

    // --- Arm / disarm ---
    if (this.arm === "DISARMED") {
      if (y.throttle > ARM_THRESHOLD) this.arm = "ARMED";
    } else if (this.onGround && y.throttle <= DISARM_STICK) {
      this.disarmTimer += dt;
      if (this.disarmTimer >= DISARM_HOLD) this.arm = "DISARMED";
    } else {
      this.disarmTimer = 0;
    }
    if (this.arm === "DISARMED") this.disarmTimer = 0;
    const armed = this.arm === "ARMED";

    // --- Attitude ---
    this.steadyWind.lerp(wind, 1 - Math.exp(-dt / GUST_TAU));
    if (armed && !this.onGround) {
      const kt = 1 - Math.exp(-dt / TILT_TAU);
      // maxTilt limits the total tilt: pitch and roll together must not tilt (and speed) more than either alone.
      const tilt = COMMAND.maxTilt / Math.max(1, Math.hypot(y.pitch, y.roll));
      // Gust in the heading frame: forward = (sin, −cos), right = (cos, sin) in (x, z).
      const gx = wind.x - this.steadyWind.x;
      const gz = wind.z - this.steadyWind.z;
      const sin = Math.sin(this.heading);
      const cos = Math.cos(this.heading);
      const gustAhead = gx * sin - gz * cos;
      const gustRight = gx * cos + gz * sin;
      this.pitch += (y.pitch * tilt + gustAhead * GUST_TILT - this.pitch) * kt;
      this.roll += (y.roll * tilt + gustRight * GUST_TILT - this.roll) * kt;
      const ky = 1 - Math.exp(-dt / YAW_TAU);
      this.yawRate += (y.yaw * COMMAND.maxYawRate - this.yawRate) * ky;
      // A gust from the left (blowing right) turns the nose left, into it.
      const yawGust = this.yawGust + (-gustRight * GUST_YAW - this.yawGust) * ky;
      this.heading += yawGust - this.yawGust;
      this.yawGust = yawGust;
    } else {
      // Resting on the skids: the ground sets the tilt, and the drone cannot turn.
      const [gp, gr] = this.groundTilt();
      const kg = 1 - Math.exp(-dt * 12);
      this.pitch += (gp - this.pitch) * kg;
      this.roll += (gr - this.roll) * kg;
      this.yawRate = 0;
      this.yawGust = 0;
    }
    this.heading += this.yawRate * dt;
    this.composeQuaternion();
    const up = t.up.copy(UP).applyQuaternion(this.quaternion);

    // --- Thrust: vertical-speed command ---
    const vzCmd = y.throttle * (y.throttle >= 0 ? COMMAND.maxClimb : COMMAND.maxDescent);
    let thrust = 0;
    if (armed) {
      if (this.onGround && vzCmd <= 0) {
        thrust = IDLE_THRUST * this.weight;
      } else {
        const a = VZ_GAIN * (vzCmd - this.velocity.y);
        thrust = (m * (g + a)) / Math.max(up.y, 0.5);
      }
    }
    this.thrust = THREE.MathUtils.clamp(thrust, 0, maxThrust);

    // --- Forces ---
    this.airVelocity.copy(this.velocity).sub(wind);
    const airSpeed = this.airVelocity.length();
    const force = t.force.copy(up).multiplyScalar(this.thrust);
    force.y -= this.weight;
    force.addScaledVector(this.airVelocity, -0.5 * TITAN.airDensity * DRONE.dragArea * airSpeed);
    this.velocity.addScaledVector(force, dt / m);
    this.position.addScaledVector(this.velocity, dt);

    // --- Ground contact (skid bottoms at the origin) ---
    const h = getHeight(this.position.x, this.position.z);
    if (this.position.y <= h) {
      if (!this.onGround) {
        this.touchdownSpeed = Math.max(0, -this.velocity.y);
        this.touchdownAge = 0;
      }
      this.position.y = h;
      if (this.velocity.y < 0) this.velocity.y = 0;
      this.onGround = true;
      const k = Math.exp(-dt * GROUND_FRICTION);
      this.velocity.x *= k;
      this.velocity.z *= k;
    } else if (this.position.y > h + 0.05) {
      this.onGround = false;
    }
    this.touchdownAge += dt;

    // --- Rotors: thrust ∝ rpm², so rpm ∝ √thrust ---
    const spinTarget = armed ? Math.max(IDLE_SPIN, Math.sqrt(this.thrust / maxThrust)) : 0;
    const tau = spinTarget > this.rotorSpin ? 0.4 : 1.5; // spin-down is slower: rotor inertia
    this.rotorSpin += (spinTarget - this.rotorSpin) * (1 - Math.exp(-dt / tau));
    if (this.rotorSpin < 0.002) this.rotorSpin = 0;
  }

  /** Visual-only updates, once per frame. */
  animate(dt: number): void {
    animateRotors(this.rotors, this.rotorSpin, dt);
  }

  /**
   * Show the model, or hide it from the camera only (the cockpit view). Not `visible`: three leaves
   * invisible objects out of the shadow map too, and the shadow must stay.
   */
  setDrawn(drawn: boolean): void {
    this.mesh.traverse((o) => {
      const m = (o as THREE.Mesh<THREE.BufferGeometry, THREE.Material>).material;
      if (!m) return;
      m.colorWrite = drawn;
      if (!m.transparent) m.depthWrite = drawn; // the rotor discs never write depth
    });
  }

  /** Draw between the last two physics steps (alpha 0..1). */
  interpolate(alpha: number): void {
    this.mesh.position.lerpVectors(this.prevPosition, this.position, alpha);
    this.mesh.quaternion.slerpQuaternions(this.prevQuaternion, this.quaternion, alpha);
  }

  get agl(): number {
    return this.position.y - getHeight(this.position.x, this.position.z);
  }

  /** Heading-yaw * nose-down pitch * right-down roll. */
  private composeQuaternion(): void {
    this.quaternion.setFromEuler(this.euler.set(-this.pitch, -this.heading, -this.roll, "YXZ"));
  }

  /** Terrain normal averaged over the skid footprint. */
  private groundNormal(): THREE.Vector3 {
    const { x, z } = this.position;
    const e = 0.8;
    const dx = (getHeight(x + e, z) - getHeight(x - e, z)) / (2 * e);
    const dz = (getHeight(x, z + e) - getHeight(x, z - e)) / (2 * e);
    return this.tmp.n.set(-dx, 1, -dz).normalize();
  }

  /** [pitch, roll] that sit the skids flat on the ground at the current heading. */
  private groundTilt(): [number, number] {
    const n = this.groundNormal();
    // Into the heading frame: up = (sin roll, cos roll·cos pitch, −cos roll·sin pitch) there.
    n.applyQuaternion(this.tmp.q.setFromAxisAngle(UP, this.heading));
    return [-Math.atan2(n.z, n.y), Math.asin(THREE.MathUtils.clamp(n.x, -1, 1))];
  }
}
