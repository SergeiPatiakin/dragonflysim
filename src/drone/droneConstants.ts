// The drone's physical constants that several modules share, with sources (see docs/writeup.md §6.2).
// Values marked GUESS are our own estimates where the literature gives no direct number.

/** The drone, as far as the flight model needs it. */
export const DRONE = {
  /** kg. GUESS: ~450 kg (from memory of the Lorenz 2018 concept, not re-read). */
  mass: 450,
  /** Maximum total thrust / weight. GUESS: generous margin; the dense air makes lift cheap. */
  maxThrustToWeight: 2,
  /**
   * Drag area Cd·A, m², used in every direction. GUESS: ~1.5 m² gives ~9 m/s at 30° tilt,
   * near the ~10 m/s cruise usually quoted for Dragonfly.
   */
  dragArea: 1.5,
  /** Rotor radius, m. GUESS (Lorenz 2018 says "~1 m rotors", in four coaxial pairs). */
  rotorRadius: 0.675,
  rotorCount: 8,
  /** Blades per rotor. GUESS. */
  bladesPerRotor: 2,
  /**
   * Blade-tip Mach number in hover. GUESS: 0.6 → 27.4 rev/s, a 55 Hz blade-passing frequency.
   * With maxThrustToWeight 2 and thrust ∝ rpm², full thrust spins the rotors √2 faster: tip Mach 0.85,
   * near compressibility. One of the two guesses is probably too high (docs/writeup.md §16).
   */
  hoverTipMach: 0.6,
};
