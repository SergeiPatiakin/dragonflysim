// Web Audio engine (docs/writeup.md §10.1):
// one AudioContext, a shared noise bank, the on-board microphone (the only listener, whatever the camera:
// docs/writeup.md §10.4), an analyser for tests, and a safety limiter. No look-ahead scheduler: the
// sounds have no random events, so the frame loop sets their parameters.
// Browsers only allow audio after a user gesture, so start() is called from key and pointer handlers.

export type NoiseKind = "pink" | "brown";

export class AudioEngine {
  ctx?: AudioContext;
  /** Every sound connects here. */
  input!: GainNode;
  /**
   * 0.5: in the cockpit at cruise the mix peaks near 0.4 RMS (wind ~+7 dB over the rotors),
   * and the limiter should be a safety net, not part of the sound (docs/writeup.md §10.1).
   */
  masterLevel = 0.5;
  paused = false;
  private analyser!: AnalyserNode;
  private master!: GainNode;
  private noises = {} as Record<NoiseKind, AudioBuffer>;
  private td?: Float32Array<ArrayBuffer>;
  /** Called once, right after the context is created, to build the sounds. */
  onStart?: () => void;

  get state(): AudioContextState | "uninitialized" {
    return this.ctx?.state ?? "uninitialized";
  }

  /** Create (or resume) the audio graph. Safe to call repeatedly. */
  start(): void {
    if (this.ctx) {
      if (!this.paused && this.ctx.state === "suspended") void this.ctx.resume();
      return;
    }
    const ctx = new AudioContext({ latencyHint: "interactive" });
    this.ctx = ctx;
    this.input = new GainNode(ctx);

    // The on-board microphone: band-limited (a small capsule). GUESS: the Dragonfly capsule's real response
    // is not public; this is a plausible 15 Hz – 9 kHz window. No self-noise hiss: accurate, but heard as a
    // fault (docs/writeup.md §10.1).
    const hp = new BiquadFilterNode(ctx, { type: "highpass", frequency: 15, Q: 0.7 });
    const lp = new BiquadFilterNode(ctx, { type: "lowpass", frequency: 9000, Q: 0.7 });
    const post = new GainNode(ctx);
    this.input.connect(hp).connect(lp).connect(post);
    this.makeNoises(ctx);
    // The analyser taps before the master fader, so tests do not depend on the volume.
    this.analyser = new AnalyserNode(ctx, { fftSize: 2048 });
    post.connect(this.analyser);
    this.master = new GainNode(ctx, { gain: this.masterLevel });
    // Safety limiter for loud moments (full-thrust climbs at cruise speed), not part of the sound design.
    const limiter = new DynamicsCompressorNode(ctx, { threshold: -10, knee: 6, ratio: 12, attack: 0.003, release: 0.2 });
    post.connect(this.master).connect(limiter).connect(ctx.destination);

    this.onStart?.();
    if (this.paused) void ctx.suspend();
  }

  private makeNoises(ctx: AudioContext): void {
    const len = ctx.sampleRate * 4;
    const make = (fill: (d: Float32Array) => void) => {
      const b = new AudioBuffer({ length: len, sampleRate: ctx.sampleRate, numberOfChannels: 1 });
      const d = b.getChannelData(0);
      fill(d);
      let peak = 0;
      for (const v of d) peak = Math.max(peak, Math.abs(v));
      for (let i = 0; i < d.length; i++) d[i] /= peak || 1;
      return b;
    };
    // Pink: Paul Kellet's economical filter. Brown: leaky integrated white noise. Both normalised to a peak
    // of 1, which leaves brown noise quiet in RMS terms: set its gains by measuring.
    this.noises.pink = make((d) => {
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < d.length; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + w * 0.0555179;
        b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.969 * b2 + w * 0.153852;
        b3 = 0.8665 * b3 + w * 0.3104856;
        b4 = 0.55 * b4 + w * 0.5329522;
        b5 = -0.7616 * b5 - w * 0.016898;
        d[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
        b6 = w * 0.115926;
      }
    });
    this.noises.brown = make((d) => {
      let y = 0;
      for (let i = 0; i < d.length; i++) d[i] = y = (y + 0.02 * (Math.random() * 2 - 1)) / 1.0004;
    });
  }

  /** A looping noise source, started at a random point of its buffer so two uses never phase-lock. */
  startNoise(kind: NoiseKind): AudioBufferSourceNode {
    const src = new AudioBufferSourceNode(this.ctx!, { buffer: this.noises[kind], loop: true });
    src.start(this.ctx!.currentTime, Math.random() * (src.buffer!.duration - 0.01));
    return src;
  }

  setMaster(v: number): void {
    this.masterLevel = v;
    if (this.ctx) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
  }

  /** Suspend the whole graph while the sim is paused, so sound stops with the picture. */
  setPaused(paused: boolean): void {
    this.paused = paused;
    if (this.ctx) void (paused ? this.ctx.suspend() : this.ctx.resume());
  }

  /** RMS of the mix before the master fader, linear. For tests and level balancing. */
  rms(): number {
    if (!this.ctx) return 0;
    this.td ??= new Float32Array(2048);
    this.analyser.getFloatTimeDomainData(this.td);
    let s = 0;
    for (const v of this.td) s += v * v;
    return Math.sqrt(s / this.td.length);
  }
}
