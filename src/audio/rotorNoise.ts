import { DRONE } from "../drone/droneConstants.ts";
import { TITAN } from "../titanConstants.ts";
import type { AudioEngine } from "./engine.ts";

// Dragonfly's eight rotors (docs/writeup.md §10.3):
// additive synthesis of blade-passing (loading) noise (the method is described in Krishnamurthy 2020),
// with guessed rather than computed harmonic magnitudes, plus broadband noise
// amplitude-modulated at the blade-passing frequency (BPF).
//
// The rotor speed comes from the flight model (RotorNoise below). The listener is always the on-board microphone, at a fixed distance, so there is no propagation path
// (a chase-camera ear with delay, Doppler and 1/r existed in commit 8b59192; docs/writeup.md §10.4).

const HARMONICS = 24;
const rand = (a: number, b: number): number => a + Math.random() * (b - a);

/** Rotation rate at hover rpm, Hz: tip speed = Mach · c, Ω = tip speed / R. ≈ 27.4 Hz. */
const HOVER_REV_HZ = (DRONE.hoverTipMach * TITAN.soundSpeed) / DRONE.rotorRadius / (2 * Math.PI);
/** Blade-passing frequency per rotor at hover rpm, Hz. ≈ 55 Hz. */
const HOVER_BPF = HOVER_REV_HZ * DRONE.bladesPerRotor;

/** Rotor level vs rpm (% of hover) at the on-board microphone, ~2 m from the hubs (GUESS). Loading noise rises steeply with tip Mach; ~r^2.5 (GUESS). */
const rotorLevel = (rpmPct: number): number => 0.75 * Math.pow(rpmPct / 100, 2.5);

/** Rotor speed as a fraction of hover rpm, from the flight model's rotor speed (fraction of full rpm). */
function rpmOfHover(rotorSpin: number): number {
  // Thrust ∝ rpm², and full rpm gives maxThrustToWeight × weight, so hover (thrust = weight) is at
  // rotorSpin = √(1 / maxThrustToWeight) of full rpm.
  return rotorSpin / Math.sqrt(1 / DRONE.maxThrustToWeight);
}

/** Eight detuned harmonic oscillators + modulated broadband noise. */
export class RotorNoise {
  /** Last values set, for the dev hook. */
  readonly state = { rpmPct: 0, bpf: 0 };
  private readonly output: GainNode;
  private readonly oscs: OscillatorNode[] = [];
  private readonly detune: number[] = [];
  private readonly lp: BiquadFilterNode;
  private readonly am: OscillatorNode;

  constructor(e: AudioEngine) {
    const ctx = e.ctx!;
    this.output = new GainNode(ctx, { gain: 0 });
    this.lp = new BiquadFilterNode(ctx, { type: "lowpass", frequency: 2500, Q: 0.5 });
    this.lp.connect(this.output).connect(e.input);

    // Harmonic magnitudes fall as n^-1.2 (loading noise of a subsonic-tip rotor); random phases per rotor.
    for (let r = 0; r < DRONE.rotorCount; r++) {
      const real = new Float32Array(HARMONICS + 1);
      const imag = new Float32Array(HARMONICS + 1);
      for (let n = 1; n <= HARMONICS; n++) {
        const a = Math.pow(n, -1.2) * rand(0.6, 1);
        const ph = rand(0, 2 * Math.PI);
        real[n] = a * Math.cos(ph);
        imag[n] = a * Math.sin(ph);
      }
      // 8 rotors share one nominal speed but are never exactly locked: ±1.5 % gives the slow beating
      // heard in multirotor drones. GUESS: the flight controller trims each rotor separately.
      const d = rand(-0.015, 0.015);
      const osc = new OscillatorNode(ctx, { frequency: HOVER_BPF * (1 + d) });
      osc.setPeriodicWave(new PeriodicWave(ctx, { real, imag }));
      const g = new GainNode(ctx, { gain: 1 / DRONE.rotorCount });
      osc.connect(g).connect(this.lp);
      osc.start();
      this.oscs.push(osc);
      this.detune.push(d);
    }

    // Broadband: blade self-noise / turbulence ingestion, pulsing once per blade passage.
    const bp = new BiquadFilterNode(ctx, { type: "bandpass", frequency: 700, Q: 0.5 });
    const bb = new GainNode(ctx, { gain: 0.05 });
    this.am = new OscillatorNode(ctx, { frequency: HOVER_BPF });
    const amDepth = new GainNode(ctx, { gain: 0.04 });
    this.am.connect(amDepth).connect(bb.gain);
    e.startNoise("pink").connect(bp).connect(bb).connect(this.lp);
    this.am.start();
  }

  /** @param rotorSpin the flight model's rotor speed, 0..1 of full rpm (it already lags thrust like rotor inertia). */
  update(rotorSpin: number, t: number): void {
    const rpmPct = 100 * rpmOfHover(rotorSpin);
    const bpf = (HOVER_BPF * rpmPct) / 100;
    Object.assign(this.state, { rpmPct, bpf });
    // A stopped rotor makes no sound; keep the oscillators at a low frequency rather than 0 Hz.
    const f = Math.max(bpf, 1);
    for (let i = 0; i < this.oscs.length; i++) this.oscs[i].frequency.setTargetAtTime(f * (1 + this.detune[i]), t, 0.05);
    this.am.frequency.setTargetAtTime(f, t, 0.05);
    this.lp.frequency.setTargetAtTime(Math.min(8000, 900 + f * 40), t, 0.05);
    this.output.gain.setTargetAtTime(rotorLevel(rpmPct), t, 0.06);
  }
}
