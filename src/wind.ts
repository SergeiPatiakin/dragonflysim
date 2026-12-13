import * as THREE from "three";

// Ambient wind:
// mean wind V plus turbulence u′ in m/s (absolute, not a fraction of V), with eddies treated as
// frozen turbulence swept past the drone, so the gust signal advances with the speed of the air
// relative to the drone, not with time.
//
// Huygens saw ~0.3 m/s near the surface; the tidal model in Lorenz 2006 gives ~0.5 m/s. The sim uses more,
// a GUESS chosen so a hovering drone visibly drifts (docs/writeup.md §8.4): mean wind and gusts are half
// strength at the ground and rise linearly to full strength at 6 m above it (a surface layer).
// Direction: from the west, matching the net eastward sand transport that builds the dunes. GUESS
// for any given moment.

/** Unit-RMS gust signal: three incommensurate sines. `phase` is in metres of air travelled. */
export const gust = (phase: number): number =>
  2.3 * (0.5 * Math.sin(phase * 0.37) + 0.3 * Math.sin(phase * 0.91 + 1) + 0.2 * Math.sin(phase * 2.3 + 2));

export class Wind {
  /** Mean wind speed from 6 m above the ground up, m/s. GUESS: well above the ~0.3 m/s Huygens measured. */
  speed = 2;
  /** RMS turbulence u′ from 6 m above the ground up, m/s. GUESS: scaled with the mean wind. */
  turbulence = 2;
  /** Mean wind and turbulence at the ground, as a fraction of the values above. GUESS. */
  surfaceFraction = 0.5;
  /** Height above the ground where they reach full strength, m. GUESS. */
  surfaceLayer = 6;
  /** Direction the wind blows FROM, degrees clockwise from north. */
  fromDeg = 270;
  /** Wind velocity at the drone right now, m/s (world frame). */
  readonly velocity = new THREE.Vector3();
  private phase = 0;
  private readonly along = new THREE.Vector3();
  private readonly across = new THREE.Vector3();

  /** Advance by dt seconds for a drone moving at `droneVelocity`, `agl` metres above the ground. */
  update(dt: number, droneVelocity: THREE.Vector3, agl: number): void {
    const a = THREE.MathUtils.degToRad(this.fromDeg);
    // Blowing toward (fromDeg + 180°); north is −z, east is +x.
    this.along.set(-Math.sin(a), 0, Math.cos(a));
    this.across.set(-this.along.z, 0, this.along.x);
    const flow = this.velocity.distanceTo(droneVelocity);
    this.phase += dt * Math.max(flow, 0.3);
    // Weaker near the ground: linear from surfaceFraction at the ground to 1 at surfaceLayer and above.
    const k = THREE.MathUtils.lerp(this.surfaceFraction, 1, THREE.MathUtils.clamp(agl / this.surfaceLayer, 0, 1));
    const u = this.turbulence * k;
    const ph = this.phase;
    // Three decorrelated components; vertical gusts weaker near the ground. GUESS.
    this.velocity
      .copy(this.along)
      .multiplyScalar(this.speed * k + u * gust(ph))
      .addScaledVector(this.across, u * gust(ph * 1.37 + 40))
      .setY(0.3 * u * gust(ph * 0.71 + 90));
  }
}
