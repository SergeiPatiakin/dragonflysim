// Physical facts about Titan that several modules share, with sources (see docs/writeup.md §2). The
// dunes and the start are in heightfield.ts, the sun's size in atmosphere.ts, the drone in
// droneConstants.ts.

export const TITAN = {
  /** Mean radius, m. */
  radius: 2_574_700,
  /** Surface gravity, m/s² (Fulchignoni 2005). */
  gravity: 1.354,
  /** Surface pressure, Pa (Fulchignoni 2005). */
  surfacePressure: 146_700,
  /** Surface temperature, K (Fulchignoni 2005). */
  surfaceTemperature: 93.65,
  /** Surface air density, kg/m³ (Lorenz 2018). */
  airDensity: 5.4,
  /** Speed of sound at the surface, m/s (Lorenz 2018). */
  soundSpeed: 194,
};
