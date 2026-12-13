import { DRONE } from "../drone/droneConstants.ts";
import { TITAN } from "../titanConstants.ts";
import { gust } from "../wind.ts";
import type { AudioEngine } from "./engine.ts";

// Wind noise at the listener (docs/writeup.md §10.2).
// One model for every listener: the noise depends only on the flow past it.
//
// The flow is the drone's velocity relative to the air from the flight model (`Drone.airVelocity`),
// and the air's velocity already carries the gusts (src/wind.ts, a frozen-turbulence model), so the gusts
// you hear are the ones pushing the drone around, and are not counted twice.

/** Pressure noise amplitude vs flow speed. Physically ∝ ½ρV²; compressed above ~2 m/s (windscreen, and our rendering range). */
const windLevel = (v: number): number => (0.3 * v * v) / (1 + (v / 2) ** 2);

/** Rotor-wake turbulence at the on-board microphone in hover, RMS m/s. GUESS. Scales as √(thrust / weight). */
const WAKE_TURBULENCE = 0.4;

/**
 * Rotor-induced velocity in hover, m/s: how fast wake eddies sweep past. Momentum theory:
 * v_i = √(W / (2ρA)), with A = four rotor disks (each coaxial pair shares one; GUESS): ≈ 3.1 m/s in
 * Titan's dense air.
 */
const INDUCED_VELOCITY = Math.sqrt(
  (DRONE.mass * TITAN.gravity) / (2 * TITAN.airDensity * (DRONE.rotorCount / 2) * Math.PI * DRONE.rotorRadius ** 2),
);

export class WindNoise {
  private readonly lp: BiquadFilterNode;
  private readonly bodyGain: GainNode;
  private readonly hissGain: GainNode;
  private wakePhase = 0;
  /** Effective flow speed last set, m/s (for the dev hook). */
  flow = 0;

  constructor(e: AudioEngine) {
    const ctx = e.ctx!;
    // Turbulence is red: brown noise under a low-pass that opens as the flow speeds up.
    this.lp = new BiquadFilterNode(ctx, { type: "lowpass", frequency: 200, Q: 0.7 });
    this.bodyGain = new GainNode(ctx, { gain: 0 });
    e.startNoise("brown").connect(this.lp).connect(this.bodyGain).connect(e.input);
    // A little mid-band turbulence around the capsule.
    const bp = new BiquadFilterNode(ctx, { type: "bandpass", frequency: 350, Q: 0.6 });
    this.hissGain = new GainNode(ctx, { gain: 0 });
    e.startNoise("pink").connect(bp).connect(this.hissGain).connect(e.input);
  }

  /**
   * @param airSpeed speed of the air relative to the drone (and its microphone), m/s, gusts included.
   * @param thrustToWeight sets the rotor wake (0 when disarmed).
   */
  update(airSpeed: number, thrustToWeight: number, dt: number, t: number): void {
    // Rotor wake on the on-board microphone (not modelled in the flight physics): u′ ∝ the induced velocity
    // ∝ √thrust, its eddies sweeping past at that velocity (frozen turbulence, as for the ambient gusts).
    const k = Math.sqrt(Math.max(thrustToWeight, 0));
    const wakeU = WAKE_TURBULENCE * k;
    this.wakePhase += dt * Math.max(INDUCED_VELOCITY * k, 0.3);
    // The wake fluctuation is an independent velocity component, so it adds as a vector. (Adding it to the
    // speed and clamping at 0 would make lulls exactly silent.)
    const v = Math.hypot(airSpeed, wakeU * gust(this.wakePhase));
    this.flow = v;
    this.bodyGain.gain.setTargetAtTime(windLevel(v) + 0.01 * v, t, 0.1);
    this.hissGain.gain.setTargetAtTime(0.2 * windLevel(v), t, 0.1);
    this.lp.frequency.setTargetAtTime(60 + 180 * v, t, 0.1);
  }
}
