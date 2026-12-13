# DragonFlySim write-up: Dragonfly flying over Titan

This document describes this repository, a browser simulator of NASA's Dragonfly rotorcraft flying over its first
landing site on Titan. It covers what the simulator shows and why: the science of the site, how the terrain,
rocks, lighting, sky and haze are made, the vehicle, the flight controls and flight model, the cameras and UI,
the sound, how it is tested and measured, and what is still open.

## 1. Goals and overview

### 1.1 Design goals that drove the decisions

- **Realism first, then looks.** Every value is sourced from Huygens or Cassini results, or from Dragonfly
  mission papers, where possible. Where it isn't, it is a marked GUESS. Check the physics before
  compensating by eye: the physically motivated Huygens light balance looked better than expected (§5.2).
- **It should feel like piloting.** This is a gameplay choice. The real Dragonfly flies autonomously,
  because the one-way light delay from Titan is about 70–90 minutes, so no real pilot exists. The sim uses
  Mode 2 multirotor controls, with no flight assists beyond the stabilisation that a real Dragonfly autopilot
  would always do (attitude and vertical-speed hold).
- **The Titan landscape is the point.** The UI is close to invisible in flight: no buttons in the middle of
  the screen, and touch-stick hints that fade out.
- **One scene from the lander's feet to the horizon seen from 4 km.** Dragonfly's planned flight profiles
  reach 500 m–4 km (Lorenz 2018), or up to 3.5 km (Barnes 2021).
- **It should run on about 80% of laptops and phones.** Controls work on touch and on keyboards without
  anti-ghosting (§7), distant rocks use few triangles (§4.10), and sub-pixel detail is skipped (§4.4).
  Performance on phones is untested (§16).
- **Generated content.** The world's surface detail comes from noise, so it is resolution-free, and the
  sound is synthesised live with no samples. Generated textures are allowed as long as the code that
  generates them is in the repo. The one bought-in asset is the vehicle model (§6.1), a CC BY 4.0 GLB.

### 1.2 Architecture and frame loop

```
keyboard ─┐                                  ┌─ arm/disarm
          ├─ u ─▶ slew (per source) ─▶ x ─▶ expo ─▶ y ─▶ command layer ─┤─ attitude ─▶ forces ─▶ integrate ─▶ ground contact
touch    ─┘        merge: x = clamp(xk + xt)                         └─ thrust                       ▲ wind
```

- **Fixed-step physics** at 120 Hz with an accumulator. `dt` per frame is capped at 0.1 s. Rendering
  interpolates position (lerp) and attitude (slerp) between the last two physics states. The cameras follow
  the *interpolated* model, not the raw physics state.
- **Order inside one physics step:** `input.update` → `wind.update` → `drone.update`.
- **Once per frame:** interpolate, animate the rotors, move the vehicle's shadow camera, update the camera,
  then update the world around the camera (terrain re-centring, rock picks, occlusion map: §3.2, §4.9), the
  HUD and the audio (§10), and render.
- **Pause:** the frame `dt` becomes 0 and the accumulator is reset, so time spent paused is never replayed.
  Rendering continues, and audio is suspended.
- **Axes:** in metres, x east, z south (north is −z), y up. The landing site is the origin. Heading is
  measured clockwise from north.
- **One ground.** `getHeight(x, z)` in `src/heightfield.ts` is the only definition of the ground. The terrain
  mesh, rock placement, the flight model's ground contact and the cameras' ground clamp all read it, so the
  skids sit on exactly the surface that is drawn (§3.1).

## 2. Titan and the landing site

### 2.1 Surface conditions

| Quantity | Value | Source |
|---|---|---|
| Mean radius | 2574.7 km | standard value |
| Surface gravity g | 1.354 m/s² | Fulchignoni 2005 |
| Surface pressure | 1467 ± 1 hPa (~1.45 × Earth) | Fulchignoni 2005 |
| Surface temperature | 93.65 ± 0.25 K | Fulchignoni 2005 |
| Surface air density ρ | 5.4 kg/m³ | Lorenz 2018 |
| Speed of sound | ~194 m/s | Lorenz 2018 |
| Surface methane relative humidity | ~50% (not used yet) | Tomasko 2005 |

These live in `TITAN` in `src/titanConstants.ts`.

### 2.2 The site: what the papers say

Dragonfly's first landing is on an interdune flat in the Shangri-La linear dune field, near Selk crater
(Lorenz 2021). The science campaign then traverses from the dunes toward Selk (Barnes 2021).

- **Interdunes** are flat, brighter, coarser and icier than the dunes. They may expose water-ice bedrock,
  and sand may mantle gullies and rocks, which makes them ideal landing sites (Lorenz 2021; Bonnefoy 2022;
  Barnes 2021). The terrestrial analogue (terminal linear dunes in northern Egypt) has wide, shallow dune
  plinths over "rolling gravel" (Lorenz 2021).
- **Dunes** are linear (longitudinal) and run roughly west–east, built by net eastward sand transport. They
  deflect around topography (Radebaugh 2008).
  - Width 1–2 km, spacing 1–4 km (Radebaugh 2008), about 3 km in Shangri-La. They are typically a third as
    wide as their crest spacing (Lorenz 2006).
  - In the big sand seas they are about 100 m high, or 60–160 m (Lorenz 2006). They are near-parallel over
    areas up to ~1500 × 200 km, with spacing and height like the Namib's.
  - **At the site** they are likely **lower**: the analogue is "a few tens of metres". The supply of sand
    is weak, so the dunes "peter out" into slender dark triangles, and some sand-free patches are likely
    (Lorenz 2021).
  - Titan's measured dune flanks are 6–10° (Lorenz 2006).
- **Dune sand** is smooth, low-dielectric organic sand (Bonnefoy 2022). It matches Cassini's VIMS "dark
  brown" unit, so it is darker than the interdunes (Rodriguez 2014), and is probably dominated by
  atmospheric organics.
- **The surface at the Huygens site** (the only ground truth): rounded stones, probably water ice, on a
  darker, finer-grained substrate. Cobbles of 5–15 cm dominate, and pebbles under 5 cm are "quickly
  removed" (Tomasko 2005). We **GUESS** that the Dragonfly interdune looks similar.
- **Reflectance at the Huygens site:** dark, peaking at ~0.18 near 830 nm and falling toward both shorter
  and longer wavelengths (Tomasko 2005). The red slope in the visible is consistent with organics (Tomasko
  2005; Schröder 2008). A reconstruction from the lamp data gave a much higher reflectance, but its
  authors accept that the low value holds (Schröder 2008).
- **Selk crater:** rim slopes reach only ~2° over kilometres (Lorenz 2021). The rim is under 300 m high
  along one radar profile and up to ~600 m elsewhere (Bonnefoy 2022). Not rendered yet.
- **Landing constraints:** a safe site has slopes under about 10° (Lorenz 2018) to 15° and few rocks at
  the scale of the lander, ~1 m (Lorenz 2021).

### 2.3 What is rendered

| Feature | Rendered as | Status |
|---|---|---|
| Dune type | linear, running west–east (along x) | sourced |
| Dune spacing | 2.8 km crest to crest | sourced range |
| Dune width | body ~0.93 km (⅓ of the spacing), on a sand plinth ~2 km wide; ~0.8 km of bare interdune between plinth toes | body width sourced (Lorenz 2006; Radebaugh 2008); plinth width a GUESS |
| Dune height | crests 105 m | **Known error:** too tall for the site (should be a few tens of metres, Lorenz 2021) |
| Dune shape | sharp-crested body with concave flanks on a wide, ~3° plinth; one flank steeper, the side switching every few km; a row of peaks and saddles along the crest; meandering; about a third of the dune length missing, the ends tapering to points | partly sourced (plinths, peaks and tapering ends: Lorenz 2021's terminal-dune analogue). Amounts are GUESSES; no Y-junctions |
| Dune sand | dark brown, smooth | sourced |
| Interdune | brighter, mottled, gravelly, with thin sand sheets | partly sourced; the texture is a GUESS |
| Cobbles | 1–15 cm across, none larger; most are small, but 5–15 cm cobbles hold most of the 13% ground cover; clustered; rounded, partly buried, paler than the ground; drawn out to 60 m from the eye, where big enough to see; beyond, as a tint of the ground | size mix and cover sourced (Tomasko 2005 Fig. 8); assuming the Huygens site's values hold for Dragonfly's is a GUESS |
| Boulders | none: nothing over 15 cm | follows Huygens |
| Regional relief | ±30 m over 25 km, plus ±6 m over 4 km | GUESS |
| Curvature | baked into the height field | geometry: the horizon is ~3.2 km away from 2 m eye height |

### 2.4 Where the vehicle starts, and what is around it

The vehicle starts 516 m north of the origin (`START` in `src/heightfield.ts`), at the northern edge of the
interdune, on heading 060, armed, with its rotors idling. RESET returns it there. The origin itself, the landing
site of the rest of this document, is in the middle of the interdune, where the real Dragonfly would more
likely land; the start was moved for the view.

- **On the left:** the dune, receding into the distance. Sand starts to show ~11 m to the north and covers
  half the ground at 20 m; the crest is ~800 m north and ~90 m up.
- **On the right:** the open interdune.
- **The dunes are too tall** (the known error above). With the 105 m height their body flanks average
  12–15° (§3.3), steeper than Titan's measured 6–10° and than Dragonfly's ~10° landing limit. The flight
  model lets you land on any slope (§8.3), so this does not show in play.

## 3. Terrain geometry (`src/heightfield.ts`, `src/terrain/terrain.ts`)

### 3.1 One height field

```
getHeight = regional + DUNES.height · duneShape(x, z) + micro − (x² + z²) / 2R
```

- **Regional:** `30·noise(x/25 km) + 6·noise(x/4 km)`.
- **Micro-relief:** `0.6·noise(/40 m) + 0.2·noise(/9 m) + 0.05·noise(/2 m)`. Only the dense mesh near the
  camera resolves it.
- **Curvature:** each height drops by (x² + z²)/2R, with R = 2574.7 km, so the horizon falls away as it
  should from altitude.
- **Cost:** a call is about ten `ImprovedNoise` evaluations, and `heightfield.ts` has no three.js scene
  objects, so the physics can call it cheaply: once per 120 Hz step in the air, five times on the ground
  (four more for the skids' ground normal).

### 3.2 Warped grid that follows the camera

A single 512 × 512 plane spans ±120 km around its centre. Its vertices are spread by
`x = H·sinh(k·u)/sinh(k)` (H = 120 km, k = 9.05, u ∈ [−1, 1]). That gives cells of ~1 m at the centre and
~4 km at the edge, about 263k vertices in all.

- Detail goes where the camera is, with no level-of-detail system and no seams.
- The terrain is large enough that the haze hides its edge from 4 km up.
- **Re-centring:** the centre snaps to the camera's x, z rounded to 4 m. When that changes, a worker
  (`src/terrain/terrainWorker.ts`) re-samples the whole grid around the new centre (~140 ms on an M-series Mac;
  untested on phones) into spare buffers, which are transferred, not copied, and swapped in. One rebuild
  runs at a time; while it runs the old mesh stays up. Without re-centring, a camera 670 m from the origin
  sat over ~24 m cells, which lose all the micro-relief.
- **It follows the camera, not the vehicle.** The terrain, the rock field (§4.9) and the rock occlusion map
  (§4.11) are updated each frame after the camera has moved, so detail always surrounds the eye: the chase
  camera ~3 m above and 10 m behind the vehicle, or the nose camera. Rocks are picked by what that eye can
  resolve, so the cockpit view gets the finest pebbles.
- The first grid is built on the main thread, so the ground exists on the first frame.
- Positions are stored relative to the centre (the mesh sits at it), so they keep float32 precision.
  Normals come from central differences of the grid, not `computeVertexNormals`.
- **Popping:** the samples away from the centre move with each step, but at ground level a re-centre
  changed the image no more than a 4 cm camera move does (mean grey difference 7.55 vs 7.57 in a band
  across the middle of the screen, eye 2 m up, looking slightly down). Not yet judged from altitude, where
  the far dune facets are most visible.
- `getHeight` still has the origin as its special point: the curvature drop and the dune fade are centred
  on the landing site (§16).

### 3.3 Linear dunes (`duneShape`)

Constants are in `DUNES` in `src/heightfield.ts` (S = spacing 2800 m, height 105 m).

- **Cross-section = body + plinth.** `shape = 0.8·body + 0.2·plinth`:
  - **Body:** ⅓ of the spacing wide (~0.93 km), the typical linear-dune ratio on Earth and Titan
    (Lorenz 2006; Radebaugh 2008: mean 1 km wide at 3 km spacing). Each flank is
    `0.55·smoothstep(p) + 0.45·p²`, p from 0 at the body edge to 1 at the crest: concave lower flanks and a
    sharp crest.
  - **Plinth:** a wide, shallow sand apron (Lorenz 2021: the terminal linear dunes of Quattaniya, Egypt,
    the analogue for the site, have "wide, shallow dune plinths"). It is `q²`, q from 0 at its toe 0.36·S
    (~1 km) from the centre line to 1 there, and carries 20% of the height. **GUESS:** its width and share.
    It leaves ~0.8 km of bare, flat interdune between plinth toes, so the landing site is flat out to
    ~±500 m.
- **Asymmetry:** within the body, the crest shifts toward one flank by up to 0.35 × the body half-width, so
  that flank is steeper; the body edges stay put. Which flank changes along the dune (noise at 2.2 km). This
  copies seif-type linear dunes: two seasonal winds strike the dune obliquely from either side, and sand settles
  on the lee flank, unevenly along the dune because it meanders (Tsoar 1983, on a dune in the Sinai).
  **GUESS:** the amount and the wavelength; Titan radar resolution cannot show it, and
  Lorenz 2006 calls Titan's dunes broadly symmetric across.
- **Variation along each dune:**
  - it meanders sideways (noise at 9–11 km and 1.7 km);
  - height varies by `0.9 + 0.3·noise(x/3 km)`, times `1 + 0.15·noise(x/1.5 km)` for a row of peaks and
    saddles (the analogue's "saw-toothed sand peaks", Lorenz 2021; **GUESS:** amount);
  - width varies by ±12% with noise at 5 km.
- **Ending dunes:** a presence noise (11 km scale) ends dunes, which joins the neighbouring interdunes.
  Width and height both scale with presence, so a dune narrows to a point with its slopes unchanged: the
  "slender dark triangles" of dunes that "peter out" at the site (Lorenz 2021). About two thirds of the dune
  length is present, in segments averaging ~14 km (Radebaugh 2008: mean 16 km, 1–79 km, in sparse dune
  fields), with tapers several km long.
- **Measured** (on the dune north of the site, every 200 m over 40 km): mean body-flank slope (top 75% of
  the height) 14.6° on the steeper side and 11.6° on the gentler, median; the steeper side switches 16
  times; plinth ~2.8°. Titan's measured flanks are 6–10° (Lorenz 2006), so the 105 m height makes the body
  too steep.
- **Seeding:** the presence noise is seeded so that both dunes flanking the landing site exist there, and
  the next dune north ends in a taper ~5 km east of the site.
- **Far field:** dunes fade out between 45 and 70 km from the origin, where the coarse mesh could only
  sample them with aliasing.

### 3.4 Per-vertex sand cover

Two vertex attributes describe the sand. `aSand` is the dune shape (0 to ~1), which sets the sand's tone.
`aCover` is the sand cover (0–1) from `sandCover()` in `src/heightfield.ts`. The height field is the
interdune floor (regional + micro-relief) plus the dunes, and all of the dune relief is sand on that floor,
so `DUNES.height · aSand` is the sand's thickness in metres, and the cover follows it (§4.9). Rock placement
calls the same `sandCover()`, so rocks lie only where the floor shows (§4.9).

## 4. Surface: material and rocks

### 4.1 Patching three's material (`src/terrain/terrainMaterial.ts`, `src/shaderHelpers.ts`)

The terrain is an ordinary `MeshStandardMaterial` (roughness 0.97, metalness 0). Lighting, logarithmic
depth, shadow reception and tone mapping therefore stay three's own. In `onBeforeCompile` we insert GLSL:

- after `#include <map_fragment>`: the base colour, `terrainColor()`;
- after `#include <normal_fragment_maps>`: the bump-mapped normal (§4.7);
- after `#include <aomap_fragment>`: the rock sky occlusion (§4.11);
- before `opaque_fragment`: the haze (§5.4).

Use non-metallic materials for anything without an environment map: metallic surfaces render near-black
without one. (The vehicle has its own environment map, §5.6.)

### 4.2 Colours are albedos under white light

The orange cast comes from the light (§5), not from the surface.

| Surface | Colours (`SURFACE_COLORS`) | Basis |
|---|---|---|
| Interdune | `#8c7a66` / dark `#6a5c4f` (mean albedo ~0.16) | brighter, icier ground (Bonnefoy 2022; Barnes 2021) |
| Dune | `#4c3d31` / light `#5e4c3c` on the upper flanks | darker "dark brown" unit (Rodriguez 2014) |

The values are a GUESS within the constraints: a peak reflectance of ~0.18 at the Huygens site (Tomasko
2005), and redder toward longer wavelengths across the visible (Tomasko 2005; Schröder 2008).

### 4.3 Noise without visible grids

All detail is value noise. Three problems had to be solved before it looked natural:

- **Grid alignment.** Value noise sits on an axis-aligned lattice, which shows as blocks or straight lines.
  Every fine-scale octave and grain layer is rotated (by 20°–65°) and offset. The large-scale fBm (`rFbm`)
  rotates its domain between octaves.
- **Float precision.** The usual float hash multiplies cell coordinates by a few hundred, so beyond a few
  thousand cells (about 1.4 km from the origin at 17 cm cells) too few significant bits are left, and the
  noise collapses into a regular grid. No shader noise uses one:
  - The colour mottling and the fine relief read their lattice values from a texture (§4.5), which has no
    hash at all.
  - Everything else (the grains, the 3 m to 2.5 km patterns and the rocks) uses one integer multiply-xor hash
    on `uvec2` (`uHash` in `src/shaderHelpers.ts`), which has no such limit.
- **Creases in the lighting.** The cubic blend `3f² − 2f³` has a continuous gradient but discontinuous
  curvature. Bump mapping takes the gradient of the height, so the cell edges show as creases. `qNoise` and
  `texNoise` use the quintic blend `6f⁵ − 15f⁴ + 10f³` (Perlin 2002, also called "smootherstep"), whose
  curvature is continuous.

### 4.4 Anti-aliasing by pixel footprint

Noise with cells smaller than a pixel aliases: it shimmers and crawls when the view moves. Every octave is
therefore filtered by the pixel's **footprint**, the patch of ground one pixel covers.

- **The footprint is an ellipse.** Its axes come from the screen derivatives `dFdx(xz)` and `dFdy(xz)`. On
  the ground at an angle δ below the horizon, its **major axis** (along the view) is 1/sin δ times its
  **minor axis** (across the view): ~7× at 8°, ~19× at 3° from 2 m.
- **Octave fading (isotropic filtering)**, for the grains (§4.6), the 3 m dune-sand variation and the
  regional `rFbm` patterns. Each octave fades to its mean as its cells approach the major axis,
  `w = max(|dFdx(xz)|, |dFdy(xz)|)`, over `smoothstep(0.3–0.35, 1.0, w/s)` for cell size s. This is the
  procedural equivalent of plain mipmapping. It never shimmers, but at grazing angles it also throws away
  detail across the view that a pixel could still resolve, so the ground blurs toward the horizon. Do not
  use `length(fwidth(xz))`: it overstates the footprint 1.5–2× and fades detail even sooner.
- **Hardware texture filtering (anisotropic)**, for the colour mottling and the fine relief, the detail that
  matters near the horizon: §4.5.
- **Derivatives outside branches:** they are undefined inside non-uniform control flow, so they are taken
  once per fragment, outside any branch, and passed down (`gDx`, `gDy`, `gPixelW`). Loops that stop at the
  first averaged-away octave (`break`) take no derivatives inside.
- **Skipping faded work:** octaves that are fully faded are not evaluated, which keeps aerial views fast.
- **Flat ground loses contrast at grazing angles, however it is filtered.** One pixel averages ~1/sin δ
  texture features along the view, so the contrast of fine random texture falls to about √(sin δ): ×0.38
  at 8°, ×0.23 at 3°. Filtering can only choose between that soft, stable image and a sharp, aliased one
  (§14). Only detail that stands up (rocks, parallax) keeps full contrast near the horizon.

**Continuous octave ladders.** A gap in the range of scales shows up as a visible line: everything finer
than the gap vanishes at one distance, with nothing to take over. This happened three times (fine sand at
~45° from nadir seen from 2 m, colour patches at ~45° from nadir seen from 120 m, and relief ~8–15° below
the horizon from 2 m, which stopped at 8 cm while the mesh's finest relief is 2 m). The fix each time was
one continuous ladder of octaves, so detail thins out one octave at a time with distance:

| Ladder | Scales | Octaves | Amplitude | Used for |
|---|---|---|---|---|
| `mottle()` | 17 cm → 10.9 m, ×2 | 7 | equal | colour patches: ±15% interdune, ±3% dune |
| `microRelief()` | 2 m → 1.7 mm, ÷1.9 | 12 | height 0.25 × cell size; shade 0.16 per octave; both × (s / 8 cm)^−0.5 above 8 cm | bump height and darker hollows |
| `rFbm` (`big`, `mid`) | 1800 m and 70 m bases | 4 each | halving | regional brightness; dune edges |

Up to 8 cm the relief amplitude is proportional to cell size, so slopes are the same at every scale
(self-similar roughness) and each octave adds about as much shading as the next. **GUESS**, tuned against
the Huygens surface image (Tomasko 2005). From 15 cm to 2 m the amplitude is tapered, so slopes fall from
~10% at 8 cm to ~2% at 2 m, where the mesh's micro-relief takes over (±2 cm at 2 m, §3.1). Untapered
octaves up to ~1 m made the near ground lumpy. **GUESS**, by eye.

### 4.5 Texture-filtered value noise (`texNoise`)

The colour mottling and the fine relief are value noise whose lattice values come from a texture, so the
GPU's texture unit filters them. Hardware **anisotropic filtering (AF)** chooses the mip level from the
footprint's minor axis and takes up to 16 samples along its major axis. Detail across the view survives at
grazing angles, and averaging along the view keeps it from aliasing. Procedural noise evaluated at a point
cannot get this from the hardware, so the noise had to become a texture.

- **Lattice texture:** 256 × 256 single-channel (R8), one random value per texel from a seeded PRNG
  (`NOISE_SEED`), generated at load. Repeat wrapping; each octave's own rotation and offset hide the tiling
  (none visible from 60 m).
- **Filtering:** trilinear mipmapping (`LinearMipmapLinearFilter`) with the GPU's maximum anisotropy, 16× in
  desktop Chrome.
- **Smooth interpolation through bilinear filtering:** the sample point is moved from `i + f` to
  `i + quintic(f)`, so at mip 0 the hardware's bilinear blend reproduces the quintic blend and the bump
  mapping shows no creases (§4.3).
- **Explicit gradients:** `textureGrad` is given the true screen derivatives of the lattice coordinates,
  rotated with each octave. The remapped coordinates would give the hardware the wrong footprint, and
  explicit gradients also allow the reads inside the octave loops' branches.
- **No mip LOD bias.** Scaling the gradients by 2^bias would shift the mip level by `bias` levels. In tests
  (the control is since removed), +1 and +1.6 cut the shimmer by ~40% and ~55%, but looked about as soft as
  octave fading; 0 looked best in motion.
- **Frequency clamping:** an octave fades out, and its texture read is skipped, once even the footprint's
  minor axis spans 2–4 lattice cells (`octaveClamp`). By then the mip chain has averaged it close to its
  mean.
- **Cost and benefit** (measured in the terrain prototype at 1758 × 1198 px, against the octave-fading
  version it replaced): ~1.6 ms more per frame at ground level and about twice the shimmer, in exchange for
  clearly sharper ground toward the horizon, which looked better in motion. Anisotropy is the main cost
  knob: 8× instead of 16× saved ~1.7 ms with almost no visible change.

### 4.6 Grains

Light and dark grains are round dots at random positions:

- **Two layers:** 3 mm cells (16% light, 10% dark) and 1.6 mm cells (14% / 10%, weight 0.7), on rotated
  grids. Each layer fades out as a whole once it is sub-pixel.
- **One dot per cell:** each cell holds at most one dot, of radius 0.18–0.38 cell, placed so it stays inside
  its cell. That avoids a neighbour search: one hash per cell, not nine.
- **Edges:** anti-aliased over one pixel.

### 4.7 Bump mapping without tangents

The fine relief tilts the normal using only screen-space derivatives of the view position and of the height
(`bumpNormal`, after Mikkelsen 2010, the method three.js uses for `bumpMap`; the rocks use it too). The terrain needs no UVs or
tangents, and the bump stays correct on the curved, warped mesh.

### 4.8 Dune sand vs. interdune (`terrainColor()`)

- **Interdune:** regional bright and dark substrate (`big`, `mid`), colour patches, relief shading
  `× (1 + shade)` and grains (× 0.35).
- **Dune sand: wind streaks and ripples.** Sand shaped by wind has a direction; the interdune's isotropic
  mottling, used here at first, made dunes look like soil. All of it is shading, with no extra triangles.
  - **Ripples** (`ripples()`), crests across the westerly wind (roughly north–south), 16 cm and 2.6 m apart.
    Three waves slightly apart in direction and wavelength are summed as phasors, and the sum's phase is the
    pattern, so crests fork and end as real ones do. The profile has a gentle upwind side, a sharp crest and
    a steep lee. It fades as a ripple shrinks toward a pixel, measured across the crests. It tints the
    sand by height and by which side faces the sun, because bump mapping alone barely shows under 90% skylight.
  - **Streaks:** noise stretched ~12:1 along the wind.
  - **GUESSES:** every size and strength. No Titan ripple measurements or predictions were found.
  - **Cost:** 1.5–2 ms per frame on a dune, 2560 × 1426 px. It also runs off the dunes, where it is not seen.
  - The interdune's layers remain at low strength (patches 3%, relief shading ×0.25, grains × 0.25), plus a ±6%
    variation at 3 m.
- **Sand sheets:** thin sheets on the interdunes, from fBm stretched ~10:1 along the east–west wind
  (**GUESS**). Shader only.
- **Mixing by sand thickness:** wherever the dunes raise the ground it is dune sand, because that relief
  *is* sand (§3.4). The cover (`aCover`, computed per vertex on the CPU by `sandCover()`) rises from 0 to 1
  as the thickness goes from `0.3 m + 0.3·noise(/70 m) + 0.12·noise(/23 m)` (at least 5 cm) to 25 cm more
  (`SAND_EDGE`); the noise makes the edge ragged. It is computed on the CPU so that rock placement can use
  exactly the same function. The edge sits ~100–200 m inside the plinth's toe, where the sand thins to a few
  decimetres; lower dunes would move it only a little further in. **GUESS:** the numbers, by eye.
- **Easy mistake:** mixing by a smoothstep of the dune shape painted the lowest few metres of every dune as
  gravel, so a band of gravel-coloured ground rose toward each crest although all of it was sand.

### 4.9 Rock placement (`src/rocks/rocks.ts`, `src/rocks/rockField.ts`, `src/rocks/rockWorker.ts`)

The size mix and the mean cover follow Tomasko 2005 Fig. 8, which plots the R value of the rocks counted in
the Huygens surface images. Per its caption, the fraction of the ground covered by rocks in each size bin is
about R/3. Read off the figure (by eye, ±15%):

| Sample | Mean rock cover | Cover from rocks ≥ 5 cm | Count share under ~6 cm |
|---|---|---|---|
| within 0.73 m of the probe | ~42% | 97% | ~35% |
| within 1.61 m | ~13% | 90% | ~65% |

The near sample holds few rocks, so one or two large ones swing it. "Cobbles of 5–15 cm dominate" means
they hold most of the covered *area*. By count, most rocks are smaller.

- **Size:** the longest horizontal diameter D, as measured in the Huygens image. No rock is larger than
  15 cm (Tomasko 2005).
  - D runs from 1 to 15 cm. Anything finer is drawn by the grains (§4.6).
  - Count per log-diameter ∝ D^−0.5, so cover per log-diameter ∝ D^1.5: a fit between the slopes of the two
    samples. About 75% of the rocks are under 5 cm, and 5–15 cm cobbles hold ~80% of the cover.
  - **Easy mistake:** the rock mesh is a unit sphere, so its scale is a *radius*. The papers give diameters.
- **Cover:** a mean of 13% of bare interdune (`COVER`), the Huygens value within 1.61 m. Using it for the
  Dragonfly interdune is a **GUESS**.
- **Rocks only where the floor shows:** a rock's chance to exist falls linearly from 1 on bare ground to 0
  where the sand cover reaches 0.5 (`SAND_LIMIT`), using the same `sandCover()` that paints the terrain. So
  the cover is 13% on bare interdune, thins across the outer half of the ragged sand edge, and is zero
  wherever the ground is mostly dark sand. **GUESS:** 0.5, by eye (with zero only at full cover, rocks lay on
  nearly dark ground and looked out of place). The sand sheets are shader-only, so rocks show through them.
- **Part of the world, generated per cell:** each 2 m cell of ground, for each of 8 size classes (log bins
  of D), has its own random sequence, seeded from the cell's coordinates and `ROCK_SEED`. A cell holds a
  Poisson number of candidates at the density that gives 13% cover after clustering, each drawing a fixed
  set of random numbers whether kept or not. So every rock is always in the same place, whichever way the
  camera came. Generated cells are cached and dropped once far behind.
  - The candidate density is computed at load: `COVER / (mean ellipse area × mean cluster keep)`, the latter
    averaged over a 200 × 200 grid of the cluster noise. Measured: 13.0% cover, 78.6 rocks/m².
- **Drawn where visible, around the camera:** a rock of diameter D is drawn out to 400 D from the eye, in 3D
  (`REACH`: 4 m for a 1 cm pebble, 60 m for a 15 cm cobble; it would span ~1.5 CSS px there).
  - **It shrinks away, never pops:** from 240 D (`SHRINK_START`) the vertex shader scales it smoothly to
    nothing at 400 D. Earlier versions dropped rocks whole at 2–3 px, which showed as rocks popping in by
    the hundred and as a ring where the field ended, most obvious from 6–20 m up.
  - **Picking is ahead of drawing:** a worker re-picks the rocks each time the eye moves 2 m sideways, or 5%
    of its height (at least 25 cm), and sends them back as instance buffers (transferred, not copied). It
    picks 3 m past each rock's reach (`PICK_MARGIN`), so a rock enters the buffers while still shrunk to
    nothing. ~123k rocks near the ground; a pick takes 15–50 ms in the browser's worker.
  - **Beyond, the ground takes their colour** (§4.12).
  - **Easy mistake:** drawing each rock's size from the distribution and then scattering it over a disc as
    wide as that size is visible makes the density on the ground go as D^−3.5 instead of D^−1.5 (far too
    many pebbles, too few cobbles). Per-cell generation, then a visibility cut, keeps the documented mix.
- **Clusters:** a noise mask with features at 6 m and 1.5 m sets the local density to 25–100% of the
  clusters' density. Rocks cluster, but no ground is bare, as in the Huygens image ("variable spatial
  distribution", Tomasko 2005). The shape of the mask is a **GUESS**.
- **Shape and setting:** long horizontal semi-axis D/2, short 0.65–1 × that, height 0.5–0.77 × that; tilted
  up to ±0.2 rad; partly sunk, with the centre 0.1–0.5 of the rock's height above the ground.
- **Colour:** pale ice stained to varying degrees by organics (HSL lightness 0.74 down to 0.52). The stones
  are "probably water ice" (Tomasko 2005).
- **Repeatable:** every random draw comes from seeded mulberry32 generators, so the rock field is identical
  on every load and screenshots can be compared.
- **Not collided:** at ≤ 15 cm they would not upset a vehicle on skids, but the skids visibly pass through
  those they land on.

### 4.10 Rock geometry, detail levels and shader (`src/rocks/rockMaterial.ts`)

- **Mesh:** an icosphere with its seams welded (`mergeVertices`, so normals are smooth and no facets show),
  displaced by 3D noise. All rocks share it through `InstancedMesh`.
- **Four detail levels,** chosen by the angle a rock spans from the eye (semi-axis ÷ distance): 500
  triangles above 0.04 rad (~50 px across), 180 above 0.012 (~16 px), 80 above 0.005 (~7 px), otherwise a
  7-triangle **dome**. The whole field takes 4 draw calls.
  - **Dome:** an octahedron lying on one face, without that (buried) face: a hexagon from above, a trapezoid
    from the side, shaded with a sphere's normals. One triangle would be cheaper still, but reads as a shard.
  - Counts from a ~3 m eye: 0 / 547 / 5534 / 117k. The field is ~1.4M triangles, against 3.6M when the
    smallest level had 80.
  - `IcosahedronGeometry(1, d)` in three 0.187 has 20·(d+1)² triangles, not 20·4^d.
  - Each level holds up to 2k / 8k / 24k / 180k instances; only the instances in use are uploaded. The meshes
    sit at the pick's centre, with instance positions relative to it.
- **Drawn before the terrain** (`renderOrder = −1`), so the depth test skips ground shading hidden behind
  rocks: ~0.2 ms near the ground.
- **Rock shader:** noise in each rock's own unit coordinates, three 2D projections averaged, so the pattern
  stays fixed to the rock and scales with it. Broad staining plus fine speckle for colour; pits for bump,
  scaled to metres by the rock's size read from the instance matrix.
- **Not hazed:** within 60 m the haze is negligible.

### 4.11 Rocks darken the ground beside them (`src/rocks/rockOcclusion.ts`)

About 90% of the light at the surface comes from the sky (Tomasko 2005), and rocks cast no shadows (§5.5).
So the cue that a rock rests on the ground is the darker sand beside it, where the rock hides part of the
sky.

- **Per-rock model:** seen from a ground point, the rock's outline is treated as a block of azimuth width φ
  up to elevation θ. It hides **(φ/2π)·sin²θ** of the cosine-weighted sky, which is the exact integral for
  such a block.
  - θ is the elevation of the tangent from that point to the rock's vertical section toward it, an ellipse
    of half-width a and half-height b centred c above the ground:
    tan θ = (d·c + √(b²(d² − a²) + a²c²)) / (d² − a²). The undercut of a rock whose widest point sits above
    the ground is included.
  - φ = 2·asin(r/d), with r the rock's half-width in that direction and d its distance.
- **Corrections, both GUESSES:** × 0.75 because a dome is not a block, and 30% of the hidden sky is returned
  as light reflected off the pale rock.
- **Baking:** from each rock's real size, squash, yaw and burial, out to 3.5× its largest semi-axis (beyond,
  under one 8-bit step), into a 2048² single-channel texture covering ±20.48 m around the camera (2 cm
  texels, mipmapped, ~5 MB). Overlapping rocks combine multiplicatively.
  - **It follows the camera** as a wrap-around (toroidal) map: world texel (I, J) is stored at
    (I mod 2048, J mod 2048), so a 2 m move bakes only the 2 m strip it uncovers (~50 ms in the browser's
    worker) and the window's edge is masked off in the shader. A jump bakes the whole window (the first full
    bake takes ~1 s in the browser). The worker bakes in slices so picks are never held up, and sends the
    map once the window is complete.
  - **From every rock, drawn or not:** pebbles too small to draw still darken the ground a little, which the
    mipmaps average into a faint tone, as real gravel would.
  - **Beyond the window, the mean:** bare interdune under the rock field averages a sky visibility of 0.933.
    Far off, the ground gets that mean darkening, thinned by sand as the rocks are, and the map blends into
    it between 7 and 17 m from the camera. Without that, the darkening stopped at the window's edge and
    showed as a line across the ground ~4% brighter beyond it. The blend follows the camera, not the window:
    tied to the window, it jumped 2 m with every bake, a wave moving over the ground with the vehicle.
  - From 60 m up no rocks are picked, so the map stops following; a ±20 m patch stays where the camera was
    last low. It differs from the mean around it only by the local clustering of rocks.
- **Applying:** the result multiplies `reflectedLight.indirectDiffuse` (the hemisphere light) only, so the
  sun is not darkened twice. The texture read happens outside any branch.

### 4.12 Distant ground takes on the rocks' colour (`ROCK_TINT_GLSL` in `src/rocks/rockOcclusion.ts`)

The rocks are paler than the ground and cover 13% of it, so ground where they are too small to draw must be
tinted, or the drawn field ends in a visible ring however far it reaches. The terrain shader mixes in the
rocks' mean colour (`tintByRocks`):

- **By the cover no longer drawn:** rocks drop out smallest first, and cover per diameter goes as √D, so with
  t = distance ÷ 60 m the missing share of the cover is ∝ t^1.5 until the largest rocks start to shrink (36 m),
  then follows the same integral with their shrinking. It is exact for the size mix, apart from ignoring the
  1 cm lower limit. Pebbles therefore barely tint the ground; cobbles do.
- **More at low angles:** a standing rock hides the ground behind it. A half-ellipsoid seen at angle δ covers
  ½(1 + √(1 + (h/a)²·cot²δ)) times its own area, with h/a = 0.83; overlaps give 1 − e^−cover. So the ground
  toward the horizon looks mostly rock-coloured, as a real cobble field does.
- **Thinned by sand** exactly as the rocks are; like them it shows through the thin sand sheets, which mutes
  the sheets seen at low angles.
- **GUESSES:** the rocks' side-on darkening (×0.85 at the horizon to ×0.95 from above), and clumping by the
  ground's own colour patches.

## 5. Lighting, sky and haze (`src/main.ts`, `src/atmosphere.ts`)

### 5.1 What Huygens saw

Sunlight at Saturn is ~1% of Earth's, and the haze passes only ~10% of it, so the surface gets ~0.1% of
terrestrial daylight: about 1000× dimmer, like 10 minutes after sunset. The haze absorbs blue, so the light
is orange. Haze particle density rises only a few-fold from 150 km to the surface, with no clear layer below
the tropopause, so haze is present all the way down. It scatters strongly forward, and ~90% of the light at
the surface comes from the sky. Shadows are sharp but of low contrast. Distant contrast drops quickly
(Tomasko 2005). Below 70 km, at wavelengths under 830 nm, the light is dominated by diffuse light scattered
through small angles rather than by the direct beam (Tomasko 2008).

### 5.2 Light balance (`applySun()`)

- **Model:** a `HemisphereLight` for the sky (colour `#ffb46a`) and a `DirectionalLight` for the sun
  (`#ffd8a8`).
- **Calibration:** on flat ground at the reference sun elevation of 40°, the sun supplies 10% of the light
  (`DIRECT_SHARE`). The paper gives no sun elevation for its 90/10 split, so the 40° anchor is a **GUESS**.
- **Total kept constant:** the total irradiance on flat ground at the reference elevation is fixed
  (`TOTAL_IRRADIANCE` = 1.58, tuned by eye). The hemisphere and sun intensities are derived from it and the
  direct share, so exposure does not change when the balance does.
- **No strong-sun mode.** A 48% direct share was tried so the dunes would read as relief. They read nearly
  as well under the Huygens balance, because most of their contrast comes from dark sand and sky shading.
- **Eye adaptation:** rendered as if the eye or camera is fully adapted to the light level (tone-mapping
  exposure 1). The true 1000× dimming would be near-black on screen.
- **Sun position in play:** fixed at elevation 40°, azimuth 155° (clockwise from north), across the
  east–west dunes so their two flanks differ. Facing north at the start, the sun is behind and to the
  right, so the lighting is flatter than when looking across the sun. Other sun positions are reachable
  through `window.__sim.setSun` and `scripts/remote-control.ts --sun`.

### 5.3 Direct sun and daylight vs. elevation

- **Transmission:** the beam is dimmed along its slant path, relative to the reference:
  `exp(−τ·(1/sin el − 1/sin 40°))`, and 0 at or below the horizon.
- **Optical depth:** τ = 2 is a **GUESS**, chosen so the sun and its direct light vanish below ~15–20°.
  Huygens: "if the Sun is low in the sky, it is not visible" (Tomasko 2005). Tomasko 2008 gives aerosol
  optical depth above 2 below 70 km at wavelengths under 830 nm.
- **Resulting direct share:** 34% at 90°, 25% at 60°, 10% at 40°, 1.6% at 25°, ~0 below 15°.
- **Daylight:** `daylight()` scales all sky light from 1.5% at −12° sun elevation (night) to full at 35°, via
  smoothstep. **GUESS**, shape only.
- **Ground bounce:** a matte surface under a diffuse sky looks about as bright as its albedo times the sky.
  So the hemisphere light's ground colour is the sky colour × the mean interdune albedo (~0.16), not
  near-black. Rock undersides, steep slopes and the vehicle's underside are lit accordingly. (A ground
  colour of 0.048 × sky was 5–10× too dark.)

### 5.4 Sky, haze and the sun disc (`src/atmosphere.ts`)

- **One sky function for both sky and haze.** `skyRadiance(dir)` is shared GLSL used by the sky dome and by
  the aerial-perspective haze, so distant terrain fades into exactly the sky colour behind it.
  - **Gradient:** horizon `#e0a35c` to zenith `#a0662e`, blended by √elevation. Consistent with Huygens DISR
    colour composites (**GUESS**, by eye).
  - **Aureole:** the haze scatters strongly forward, so there is a glow (`#ffd59a`) around the sun, made of
    three exponentials in angle: `0.8·e^(−a/0.09) + 0.35·e^(−a/0.5) + 0.12·e^(−a/1.4)` (Tomasko 2005, 2008).
    The shape is a **GUESS**. It fades out as the sun sets.
  - **Below the horizon:** down to 0.85× brightness, looking into haze over the ground.
  - **Dome:** a back-faced sphere drawn first, on the far plane, with no depth test.
  - Everything is multiplied by `daylight()`.
- **Haze (aerial perspective):** terrain colour is blended toward `skyRadiance(view direction)` by
  `1 − exp(−d / 30 km)`.
  - **Applied before tone mapping,** in linear light, replacing three's fog. three's built-in fog blends
    after tone mapping, so it can never match a tone-mapped sky.
  - **30 km is a GUESS.** Huygens saw the surface from altitude at much reduced contrast, but no extinction
    value is used yet.
- **Sun disc.** When the sun is high it "is visible as a small, bright spot, ten times smaller than the
  solar disk seen from Earth, comparable in size and brightness to a car headlight seen from about 150 m
  away" (Tomasko 2005).
  - **Size:** angular radius = Earth's 0.2666° ÷ 9.54 AU = 0.028° (`SUN_ANGULAR_RADIUS` in `src/atmosphere.ts`).
  - **Brightness:** ~30× the surrounding sky at 40° (`SUN_DISC_RADIANCE`, **GUESS** for "a car headlight"),
    dimmed with the direct beam, so it disappears when the sun is low.
  - **On screen:** about one pixel across, so it is drawn at least ~4 px wide with its total light
    conserved, and anti-aliased over one pixel.
  - **Precision:** the angle comes from the chord length `|dir − sunDir|`. `acos(dot)` has no precision left
    at a few tenths of a milliradian.
  - **Sky dome only,** so it cannot leak into the haze on the terrain. There is no bloom, so it reads as a
    small white dot.

### 5.5 Shadows: only the vehicle casts one

- **The vehicle's shadow:** a 2048² PCF shadow map over a 50 m box that follows the vehicle, lit along the
  current sun direction, cast onto the terrain. It is off when the sun is below the horizon. At the default
  sun it carries the sun's ~10% share, so it is faint, but it is a cue for height above the ground when
  landing.
- **Rocks cast none.** With rocks casting into a shadow map, their shadows never showed: the depth bias
  (−0.0003 over a ~400 m depth range, ~12 cm) was taller than most rocks, and a map texel was 2.4 cm against
  shadows a few cm long. Even with the sun's share raised to 90% as a test, switching them off changed at
  most 0.3% of pixels. Removing them saved 0.5–0.9 ms per frame and 1.4M triangles. Done properly, they
  would darken the ground behind each rock by at most the sun's share, in one direction; the sky occlusion
  (§4.11) already grounds the rocks. A vehicle ~3.9 m across, with rotors ~1.5 m up, is much larger than
  that bias, which is why its shadow does show.
- **Rocks do not receive the shadow.** Under the hovering vehicle the cobbles stay lit while the ground
  between them darkens. Hard to see at 10% direct light, but worth fixing if the shadow is kept (§16).

### 5.6 Vehicle reflections

Most of the vehicle model's materials are metallic, and metals reflect only their surroundings: without an
environment map they render near-black. The vehicle therefore gets its own environment map, built from the
hemisphere light's sky and ground colours; the terrain does not use one. The hemisphere light dims with
`daylight()`, so the environment map's intensity (`envMapIntensity`) follows the same factor; otherwise the
metal parts would stay day-bright at dusk.

### 5.7 Renderer and camera lens

`ACESFilmicToneMapping` and a logarithmic depth buffer, so a 5 cm near plane (pebbles beside the nose
camera) and a 300 km far plane coexist. Antialiasing shades an edge pixel at its centre, which on ground seen
edge-on can lie far outside the triangle: the extrapolated depth let hidden ground show through as bright
dashes along the skyline of near sand (first seen on an iPhone). So the depth, the world position and the sand
cover are `centroid` varyings, read inside the triangle; keep new ground varyings so too. Field of view 65°.

### 5.8 The vehicle hides the sky from the ground (`src/drone/droneOcclusion.ts`)

The sun's shadow takes away only the sun's ~10% of the light. Near the ground the hull also hides much of the
sky, which gives the other 90%, so the ground under it gets a soft dark patch: about half the skylight
gone when landed, a fifth with the skids 1 m up, almost nothing above 5 m. Skipped over 10 m away. It grounds the landed vehicle and cues the
last metres of a descent.

- **Model:** the hull (0.7 × 2.9 m in the model, underside 0.53 m above the skids' soles) as three horizontal
  discs in a row, each of which hides an exact fraction of a level surface's sky:
  ½(1 − (h² + d² − r²) / √((h² + d² + r²)² − 4r²d²)), at height h and sideways distance d from a disc of
  radius r. Nothing is baked. The rotors are left out: their blades hide little sky, spread widely.
- **Applying:** it multiplies the indirect (hemisphere) light of the ground and of the rocks, which would
  otherwise stay bright inside the patch.

## 6. The vehicle

### 6.1 Model (`src/drone/droneModel.ts`, `public/models/dragonfly.glb`)

The model is "NASA Dragonfly Octocopter" by Emil van Dam (Sketchfab), licensed CC BY 4.0, which requires
attribution wherever it is distributed: the CREDITS panel (§9.2) and the user guide carry it. It is an artist's
model from public imagery, not NASA CAD. The file is unmodified; all changes are made at load time:

- **Scale:** scaled so the blades match 1.35 m rotors (**GUESS**, §6.2), giving a ≈ 3.9 m span between rotor tips. At that scale its body is ≈ 2.4 × 0.7 m, smaller
  than the real body (≈ 4 m, a **GUESS**). Accepted for now.
- **Origin:** the bottom of the skids, so `position.y = getHeight()` means standing on the ground. Faces −z.
- **High-gain antenna:** folded aft from upright to 78°, 12° short of flat, because a flat fold would cut
  into the dome-topped unit on the aft deck.
- **Rotor blades:** the eight blade nodes spin; coaxial pairs counter-rotate. The blades' material in the
  file is polished metal (metalness 1, roughness ~0), which mirrored the orange sky and ground bounce and
  blended into the terrain. At load they get a non-metallic dark grey (`#3a3b3d`, roughness 0.55).
  Composite blades make that the more plausible look too (**GUESS**: Dragonfly's blade finish is
  unpublished).
- **Rotor drawing:** blade spin rate is capped at 22 rad/s, because real hover rpm would alias at 60 fps. A
  blur disc per rotor, with opacity `0.45·smoothstep(spin, 0.1, 0.5)`, conveys speed.
- **Size:** 51k triangles, but 15 MB of PNG textures. Shrink them before shipping to phones (§16).
- **No stand-in while loading.** On a phone the 15 MB download takes many seconds, and a rough box model
  shown meanwhile was what players saw first. Now, while the model loads, the vehicle is not drawn, the
  physics does not run, and the warning line reads `LOADING DRAGONFLY 42 %`. If loading fails it reads
  `DRAGONFLY FAILED TO LOAD · RELOAD THE PAGE`. Scripts wait for `state().model === "ready"`.

### 6.2 Vehicle constants (`DRONE` in `src/drone/droneConstants.ts`)

| Quantity | Value | Source |
|---|---|---|
| Mass m | 450 kg | **GUESS** (recalled from the Lorenz 2018 concept, not re-checked) |
| Max thrust / weight | 2 | **GUESS** (generous; dense air makes lift cheap) |
| Drag area Cd·A | 1.5 m², every direction | **GUESS**, tuned so 30° tilt gives ≈ 9 m/s, near the ~10 m/s cruise quoted for Dragonfly |
| Rotors | 8 × r = 0.675 m, four coaxial pairs | layout: Lorenz 2018; radius a **GUESS** (Lorenz 2018 says only "~1 m rotors") |
| Blades per rotor | 2 | **GUESS** |
| Hover tip Mach | 0.6 → tip speed 116 m/s, 27.4 rev/s, blade-passing frequency 55 Hz | **GUESS** |

The last two drive only the sound (§10.3). They conflict with the thrust margin: see §16.

## 7. Input (`src/input/`)

Every source produces a **target** `u ∈ [−1, 1]` per axis. The axes are `throttle` (+ up), `yaw` (+ right),
`pitch` (+ forward) and `roll` (+ right).

### 7.1 Slew, then expo (`src/input/stick.ts`, `src/input/input.ts`)

- **Slew (ramp) limiter:** `dx/dt = k · sgn(u − x)`.
  - `k = a_in` while `x` moves away from centre, and `k = a_out` toward centre (release or reversal).
  - The step is clamped so that `x` lands exactly on `u` without chattering.
- **Expo:** `y = (1 − e)·x + e·x³`. This gives a slope of `1 − e` at centre and keeps `y(±1) = ±1`. ("Expo"
  is the RC hobby name; the curve is a cubic.)
- **Values** (placeholders, but they felt right in testing):

  | Parameter | Value | Note |
  |---|---|---|
  | keyboard `a_in` | 4 /s | full deflection in 0.25 s |
  | keyboard `a_out` | 8 /s | |
  | touch `a_in` | 1000 /s | effectively instant |
  | touch `a_out` | 8 /s | eases the stick back on release |
  | `e` | 0.4 | |

### 7.2 Merging sources (no input-device detection)

- **Both producers are always live.** Each one slews its own `u` into its own `x`. Then
  `x = clamp1(x_keys + x_touch)`, then expo. The command layer only ever sees `y`.
- **`body[data-input]` follows the last-used input** (`keys` or `touch`). It controls only presentation:
  stick hints, the controls-panel column and the portrait warning. The first guess comes from
  `(pointer: coarse)` or `maxTouchPoints > 0`, and the first real input corrects it.

### 7.3 Keyboard, Mode 2 (`src/input/keyboard.ts`)

| Axis | + key | − key |
|---|---|---|
| throttle | W | S |
| yaw | D | A |
| pitch | ↑ | ↓ |
| roll | → | ← |

- **Event handling:**
  - Use `event.code`, not `event.key`, so keys map by physical position on AZERTY, Dvorak and other layouts.
  - Ignore key repeats.
  - Opposite keys on one axis cancel to 0.
  - Clear all held keys on window `blur` and on `visibilitychange` to hidden. This is also the safety net for
    macOS, which can swallow keyup events while Cmd is held.
  - Never use Shift as a control: five presses trigger Sticky Keys on Windows.
- **Leave browser shortcuts alone:** ignore events with Meta, Ctrl or Alt held. Only call `preventDefault`
  on keys the sim handles (blocking Cmd+R once broke reload).
- **Never `preventDefault` Escape.** It is the browser's full-screen exit.
- **Bindings live in one table** (`KEY_BINDINGS`). There is no rebinding UI.
- **Other keys:** P / Esc pause, C camera, F full screen, H HUD. Esc does *not* toggle pause while in full screen,
  so leaving full screen doesn't also pause. There is no reset key: X was too easy to press by accident, so
  RESET is only a button in the pause menu.
- **Ghosting:** only one key per axis is ever legal, so four keys at once is the worst case. A MacBook
  built-in keyboard passes every legal combination (tested with a ghosting test page in the flight
  prototype, `poc3/ghosting-test.html`, since removed; see git history).

### 7.4 Touch: two floating virtual sticks (`src/input/touch.ts`)

- **Hard split at the screen midline.** The half where a touch *starts* owns it.
  - On `pointerdown`, claim the `pointerId` if that side's stick is free, and call `setPointerCapture`. A
    thumb that drifts across the midline keeps its stick.
  - Only `pointerType === "touch"` starts a stick; mouse and pen never do.
- **The base appears under the thumb.** Stick value = offset ÷ R, clamped per axis (a square range, like a
  gimbal, so full diagonals reach 1 on both axes). +y is screen-up.
  - `R = clamp(0.12 · min(innerWidth, innerHeight), 50, 90)` CSS px.
  - Deadzone 0.08 with rescale: output is 0 inside the deadzone and still reaches ±1 at full deflection.
  - No drag-follow: past R the value saturates and the base stays put.
  - Don't depend on pressure or force values.
- **Mapping:** left stick = throttle (vertical) and yaw (horizontal); right stick = pitch and roll.
- **Release:** `pointerup`, `pointercancel` and `lostpointercapture` all release the stick. `blur` and
  `visibilitychange` clear both sticks.
- **No browser gestures over the view:** canvas `touch-action: none`, a non-passive `touchmove`
  `preventDefault`, and a suppressed `contextmenu`.
- **Idle hint rings** show the real stick size. They sit in the bottom corners, `EDGE_GAP` = 12 px from the
  edges (plus safe-area insets), so thumbs rest at the edges and cover little of the view. They fade 4 s
  after the first touch.
- **Portrait warning:** on touch, portrait orientation shows a "Turn your device to landscape" overlay.

## 8. Commands and flight physics (`src/drone/drone.ts`, `src/wind.ts`)

### 8.1 Command layer and arm/disarm

Commands are what a stabilised multirotor's autopilot accepts. The fast inner loops (motor mixing, rate
control) are **not** modelled: each commanded quantity follows its command with a first-order lag.

| Stick | Command | Full stick | Response |
|---|---|---|---|
| throttle | vertical speed | +3 m/s climb / −3 m/s descent | P loop, gain 1.5 /s |
| yaw | yaw rate | 60°/s | lag τ = 0.4 s |
| pitch | tilt angle (self-levelling) | 30° | lag τ = 0.35 s |
| roll | tilt angle (self-levelling) | 30° | lag τ = 0.35 s |

The 30° limits the **total** tilt: if pitch and roll together exceed full stick, both are scaled down to fit.
Limited separately, they would add up to 41° and make diagonal flight ~24% faster.

All are placeholders. The time constants are a **GUESS** (large rotors respond slowly).

- **No assists** by deliberate decision: no altitude hold beyond the spring-centred vertical-speed command,
  no ground-proximity descent limit, and no terrain following. Landing is fully manual.
  - At centre stick the vehicle holds its vertical speed at 0, so it hovers.
  - Full descent (3 m/s) lands HARD (§8.3). The pilot must ease off near the ground.
- **Arm / disarm** state machine:
  - **Start and RESET:** ARMED, on the ground, with rotors at idle. (A still, disarmed vehicle made a fresh
    start look paused.)
  - **ARMED → DISARMED:** on the ground with throttle `y ≤ −0.8` held for 1.5 s. The warning line shows
    `DISARMING…` while it's held. Never disarms in the air.
  - **DISARMED → ARMED:** throttle `y > 0.1`.
  - **While DISARMED:** rotors spin down and all other input is ignored.
  - **ARMED on the ground** with throttle ≤ 0: idle thrust (5% of weight) and idle rotor speed (25% of full).

### 8.2 One physics step (`Drone.update`)

1. **Attitude.**
   - **Airborne and armed:** pitch and roll lag toward `y·30°`, and the yaw rate lags toward `y·60°/s`, each
     with `x += (cmd − x)(1 − e^(−dt/τ))`.
   - **On the ground (or disarmed):** tilt follows the terrain normal under the skids (time constant
     1/12 s), and the yaw rate is 0.
   - Heading integrates the yaw rate, plus the gust yaw offset (§8.4).
   - Orientation = `Euler(−pitch, −heading, −roll, "YXZ")`: heading yaw, then nose-down pitch, then
     right-down roll.
2. **Thrust (vertical-speed loop).**
   - `vz_cmd = y_throttle · maxClimb` for `y ≥ 0`, else `· maxDescent` (both 3 m/s; kept separate so they
     can be tuned apart).
   - `a = 1.5 · (vz_cmd − v_y)`.
   - `T = m(g + a) / max(up_y, 0.5)`, clamped to `[0, 2·m·g]`.
   - The division by `up_y` (the body's up axis projected on the vertical) keeps altitude while
     translating. The 0.5 floor caps the compensation at 60° tilt.
   - Armed on the ground with `vz_cmd ≤ 0`: `T = 0.05·m·g` (idle). Disarmed: `T = 0`.
3. **Forces.**
   - `F = T·up_body − m·g·ŷ − ½·ρ·CdA·|v_air|·v_air`, where `v_air = v − v_wind` (`Drone.airVelocity`).
   - Thrust is only along the body's up axis. Horizontal motion comes **only** from tilting.
4. **Integrate:** semi-implicit Euler, velocity first and then position.
5. **Ground contact** against `getHeight()`. The vehicle origin is the bottom of the skids.
   - Below the ground: snap to the ground and zero any downward velocity.
   - On the transition to the ground, record `touchdownSpeed = −v_y`.
   - Horizontal velocity decays as `e^(−6·dt)` (skid friction).
   - The vehicle counts as airborne again only once it is more than 5 cm above the ground (hysteresis).
6. **Rotor speed** (`rotorSpin`, 0–1 of full; drives the drawn blades and the sound).
   - Target `max(0.25, √(T/T_max))` when armed (thrust ∝ rpm²), 0 when disarmed.
   - Lag τ = 0.4 s spinning up and 1.5 s spinning down (rotor inertia).
   - Full rpm gives 2× weight, so hover is `rotorSpin = 1/√2`, and idle (0.25) is 35% of hover rpm.

### 8.3 Behaviour that follows, and is correct

- **Translation is slow.** On Titan a 30° tilt gives only `g·tan30° ≈ 0.78 m/s²`. Speed follows
  `v ≈ v_max·tanh(a·t/v_max)` toward ≈ 9.3 m/s: about 2 m/s after 3 s, 3.5 m/s after 5 s and 6 m/s after
  10 s. Measured in the sim, this matches the analytic curve. This is physics, not a bug. Don't "fix" it
  by raising the tilt limit or lowering the mass without deciding to depart from realism.
- **HARD touchdown threshold = 2 m/s** (**GUESS**: Dragonfly's landing-gear limit is unpublished).
  - Earth helicopter landing gear must survive a drop test of 8–13 in, which is ≈ 2.0–2.5 m/s
    (**GUESS**: from memory).
  - A hard touchdown is only *reported*: there are no crashes or damage.
- **Slopes:** the model lets you land and take off on any slope; it has no sliding or tipping. This was
  reviewed and kept. Estimated physical limits, if ever needed: sliding at about 25–30°, tipping at about
  37°.
- **Stopping a climb** drops thrust to 0 for up to ~2 s: the vertical-speed loop can decelerate at most at
  −g. The rotors visibly and audibly sag before settling at hover (§10.3).

### 8.4 Wind (`src/wind.ts`)

- **Mean wind:** 2 m/s from the west (270°) from 6 m above the ground up, a **GUESS** chosen for gameplay. Huygens measured about 0.3 m/s
  near the surface (Lorenz 2006, from the DISR drift), and the tidal model there gives ~0.5 m/s; at 0.3 m/s a
  hands-off hover drifted only ~2.7 m in a minute, too little to notice. 2 m/s is also above the 0.1–0.7 m/s
  that moves Titan's sand (Lorenz 2006), which the real wind exceeds only a small fraction of the time. The
  westerly direction matches the dunes' net eastward sand transport; the direction at any given moment is a
  **GUESS**.
- **Turbulence:** u′ = 2 m/s RMS from 6 m up, as an absolute value, not a fraction of the mean (**GUESS**:
  0.3 m/s, scaled by the same ×6.7 as the mean wind when that was raised from 0.3 to 2 m/s).
- **Surface layer:** both are half strength at the ground (1 m/s mean, 1 m/s RMS) and rise linearly with
  height above the ground (AGL) to full strength at 6 m (**GUESS**: real winds weaken toward the ground).
- **Gust signal:** a unit-RMS sum of three incommensurate sines,
  `gust(p) = 2.3·(0.5 sin 0.37p + 0.3 sin(0.91p+1) + 0.2 sin(2.3p+2))`.
- **Frozen turbulence:** eddies of fixed size are carried past the vehicle, so the phase `p` advances by
  `dt · max(|v_wind − v_vehicle|, 0.3)`. It is measured in metres of air swept past, so gusts come faster
  as the vehicle flies faster.
- **Wind vector:**
  - along-wind: `V + u′·gust(p)`
  - cross-wind: `u′·gust(1.37p + 40)`
  - vertical: `0.3·u′·gust(0.71p + 90)` (**GUESS**: weaker near the ground)
- **Gusts tip the vehicle:** a sudden change of wind (relative to its average over 0.7 s) tips it 1.5° downwind
  per m/s, on top of the commanded tilt and through the same lag, as uneven airflow over the rotors tips a
  real drone until its autopilot levels it. Measured: a median wobble of 1.7° hovering at 20 m, 1.1° at 2 m,
  2.1° at cruise, peaks ~4°. A steady wind tips nothing: the vehicle does not lean to hold its position, which
  would be an assist (§8.1). **GUESS:** both numbers.
- **Gusts turn the nose:** a sudden cross-wind change (the same gust, across the heading) turns the nose
  2° per m/s into it, through the yaw lag (τ = 0.4 s). The offset returns to 0 as the gust fades, as a real
  autopilot's heading hold pulls back a drone that weathervanes. A steady wind turns nothing: the loop trims
  it out. Measured over 40 s with the wind across the heading: a median wobble of 1.2° hovering at 20 m, 1.3° at 2 m,
  2.5° at cruise (peaks 4.5°, 4.3°, 6.6°).
  - **Why:** before this, nothing disturbed the yaw, so the heading held exactly for minutes. A real
    stabilised drone also holds its heading with the stick centred, but it wobbles by a degree or few in
    gusty air.
  - **GUESS:** the size and the sign. Weathervaning into the wind assumes the side area is centred aft of the
    centre of mass, and Dragonfly's is unpublished. The offset does not grow with airspeed, although the
    real torque does: faster flight already meets faster gusts (frozen turbulence above).
  - **Not modelled:** yaw twitches from hard throttle or tilt changes (motor mismatch) and gyroscopic coupling.
    Dragonfly's coaxial pairs counter-rotate, so their angular momentum almost cancels.
- Otherwise the wind acts only through drag on the air-relative velocity, so a hovering vehicle drifts slightly
  and visibly. The same air-relative velocity drives the wind noise (§10.2).

## 9. Cameras and UI (`src/camera.ts`, `src/ui.ts`, `src/fullscreen.ts`, `src/style.css`)

### 9.1 Cameras

- **Chase:**
  - Offset (0, 3, 10) m in a **heading-only** frame, so the view doesn't swing with every tilt.
  - Looks at (0, 1.2, −6) in that frame.
  - Position smoothing `1 − e^(−4·dt)`.
  - Clamped to at least 0.6 m above `getHeight()`.
- **Cockpit (nose camera):**
  - Rigidly attached at (0, 0.75, −1.45) in the body frame. The horizon tilts with the vehicle.
  - Looks along (0, −4, −20) in the body frame (slightly down, toward the landing ground).
  - The vehicle model is hidden from the camera but still casts its shadow (`Drone.setDrawn`: an object with
    `visible = false` would cast none).
- **Toggle:** C or the CAM button. The view blends from one camera to the other over 0.6 s, eased, in both
  directions (position lerped, orientation slerped); the vehicle is hidden over the last part of the blend
  into the cockpit, when the eye reaches the nose. While paused the smoothing `dt` is 0, so the camera **snaps** on toggle;
  otherwise nothing would visibly happen until resume.

### 9.2 UI elements

The same UI on desktop and touch. Everything sits in the top-right corner or along the edges.

| Element | Content | Default |
|---|---|---|
| **PAUSE / RESUME** button | top-right; in flight, the only UI | visible |
| **Pause menu** | below RESUME while paused: RESUME, FULL, CAM, HUD, CONTROLS, CREDITS, RESET | paused only |
| **HUD** (`#hud-line1`) | top centre, icy pale cyan (`#dcfdff`) with a glow of the same colour and no background, 24 px (less on phones): `AGL 00.0 · GS 00.0 · HDG 000 · FPS 060` (m, m/s, degrees; no units shown, to keep it short). Fixed-width, zero-padded fields: GS `XX.X`, AGL `XX.X` below 100 m and `XXXX` from 100 m, FPS `XXX` (capped at 999) | **on**; H or the HUD button toggles it, and the setting persists across resume |
| **Warning line** (`#hud-line2`) | top centre, just below the HUD: `PAUSED`, `TOUCHDOWN` or, over 2 m/s, `HARD TOUCHDOWN` (shown for 3 s), `DISARMING…`, `LOADING DRAGONFLY n %`; every message in the HUD's icy pale cyan and glow | shown when relevant |
| **Controls panel** (`#help`) | centred; one row per control, showing the keyboard *or* the touch column depending on `data-input`. Static markup in `index.html` | **off**; the CONTROLS button toggles it, and resuming closes it |
| **Credits panel** | centred, like the controls panel (one of the two at a time): the simulator's author, and the vehicle model's author and CC BY 4.0 licence | **off**; resuming closes it |
| **Stick hints** | bottom-corner rings (touch only) | fade 4 s after the first touch |

- **HUD:** height above ground (AGL), ground speed (GS), heading (HDG), and the rendered frame rate (FPS)
  averaged over 0.5 s, for judging performance on real devices. Arm state, vertical speed and wind were
  left out as clutter: the arm state shows in the rotors and `DISARMING…`, and a hard landing in the
  warning line.
- **Pause menu order:** RESET, the one destructive action, is last, furthest from RESUME.
- **Controls panel:** no rows for arming ("throttle up arms"), disarming (throttle held down after landing)
  or RESET. The first two are intuitive and the last is a button in the same menu.

### 9.3 Pause, and starting paused

- **Ways to pause:** the PAUSE button, P, Esc (except in full screen), or the window losing focus
  (auto-pause; input state is cleared too).
- **Paused state:** the button reads **RESUME** and the pause menu appears beneath it. RESET keeps the sim
  paused. CAM snaps the camera to the new view.
- **The sim starts paused,** with RESUME and the pause menu showing; the player starts with RESUME (or P /
  Esc). The reason is audio on touch screens: browsers unlock audio only during a user activation, and for
  touch that is a finger *lifting* (`pointerup` / `touchend`), not landing. A sim that started running stayed
  silent while the thumbs held the sticks, until a finger came up. The RESUME tap is such a release.
  `touchend` is also listened for, because older iOS WebKit unlocked audio only there. (Desktop Chrome
  could not reproduce the silence: it lets frequently used sites play audio without a gesture, and
  automation counts as activation.) The vehicle is still armed with rotors idling underneath; they start
  turning on RESUME.
- **Styling:**
  - Every button has a translucent background (alpha 0.45) and a 1 px border in the UI's icy pale cyan
    (`#dcfdff`), the colour of its text (no glow).
  - PAUSE has the same background as the other buttons; RESUME is tinted green (`rgba(28,90,30,.45)`).
  - PAUSE/RESUME is at least 76 × 44 CSS px (Apple's 44 pt minimum touch target). The other buttons are
    smaller.
  - No underlined shortcut letters: tried and rejected as ugly.

### 9.4 Full screen

- F or the FULL button (its label stays FULL; pressing it again leaves full screen): `requestFullscreen({navigationUI: "hide"})` on `<html>`, with `webkit*`
  fallbacks.
- It then tries `screen.orientation.lock("landscape")`, which works on Android Chrome; failures are ignored.
- Esc exits through the browser's own handling.
- **No iPhone browser** (Safari, Chrome, Firefox, all WebKit) supports element full screen. The button is
  hidden where `fullscreenEnabled` is false. The only full-screen route on iPhone is a home-screen web app
  (not done).

### 9.5 Mobile lessons (each one caused a real bug)

- **Buttons must fire on `pointerup`, not `click`.** Browsers do not synthesise a `click` for a tap made
  while another finger is down, so PAUSE was dead while a thumb held a stick. `onTap()` in `src/ui.ts`
  handles this. Touch `pointerup` still counts as a user gesture, which full screen and audio require. The
  smoke test checks this case.
- **Keep tap targets off the top and bottom screen edges on iPhone.** In landscape, iPhone browsers keep
  taps near those edges for their toolbars and system gestures. A PAUSE button flush with the top edge
  stopped receiving taps.
  - The buttons keep a 10 px top margin (plus `safe-area-inset-top`).
  - They can be flush with the *right* edge, padded by `safe-area-inset-right`.
  - The stick hints are 12 px above the bottom safe area. Watch for the same problem there.
- Use `viewport-fit=cover` and `env(safe-area-inset-*)` everywhere near an edge.
- Prevent text selection and the iOS long-press callout on the page (`user-select: none`,
  `-webkit-touch-callout: none`).

## 10. Sound (`src/audio/`)

Everything is Web Audio, synthesised live with no samples. There are two sounds, wind and rotors, both
driven by the flight model. `SimAudio.update()` in `src/audio/audio.ts` reads the flight state once per frame
and sets the continuous parameters with `setTargetAtTime` smoothing. Audio can only start during a user
activation (the browsers' autoplay rule: a key press, a mouse press or a finger lifting); the first RESUME
provides it (§9.3). Audio is suspended whenever the sim is paused, including the auto-pause when the window
loses focus.

### 10.1 Titan as an acoustic medium, and the engine (`src/audio/engine.ts`)

| Quantity | Titan surface | Earth | Effect on sound |
|---|---|---|---|
| Sound speed | ~194 m/s | ~343 m/s | delays ×1.8, Doppler shifts ~1.8× larger (Lorenz 2018) |
| Density | 5.4 kg/m³ | 1.2 kg/m³ | impedance ρc ≈ 1050 vs 413 Pa·s/m: the same source gives ~9–10 dB more pressure |
| Absorption | lowest of Venus, Mars, Titan and Earth at every frequency | | classical viscous and thermal absorption only (∝ f²); high frequencies survive over distance (Petculescu 2007) |

Nothing in the current mix travels far (the microphone rides on the vehicle, §10.4), so the delay, Doppler
and absorption are not applied; the sim is Titan-only, so the impedance is the reference and its gain is 1.

Dragonfly's DraGMet package records ambient sound (Barnes 2021). We have no source for its microphones'
bandwidth.

The engine graph:

```
sources → microphone band-limit (high-pass 15 Hz → low-pass 9 kHz) → post ─┬→ analyser (tests)
                                                                          └→ master (0.5) → limiter → destination
```

- **Noise bank:** 4 s mono buffers generated at start, each normalised to a peak of 1: pink (Paul Kellet's
  economical 7-term filter on white noise) and brown (leaky-integrated white noise,
  `y = (y + 0.02·w) / 1.0004`). Each use starts at a random offset so two sources sharing a buffer never
  phase-lock. Brown noise normalised to its peak is quiet in RMS terms (its energy sits in slow wanders):
  set its gains by measuring, not by feel.
- **Microphone:** a 15 Hz–9 kHz band-limit (**GUESS**). A constant self-noise hiss was tried and removed: an
  "accurate" noise floor is heard as a fault when idle.
- **Analyser before the master fader,** so the smoke test can set the master to 0 and still read real RMS.
- **Output limiter:** `DynamicsCompressorNode`, threshold −10 dB, knee 6, ratio 12, attack 3 ms, release
  0.2 s. A safety net for stacked sounds, not part of the sound design. The master is 0.5 so the limiter
  stays a safety net at cruise, where the wind peaks.
- **No look-ahead scheduler.** It is only needed for random events (sand grain clicks), which neither sound
  has; continuous parameters are set once per frame.

### 10.2 Wind noise (`src/audio/windNoise.ts`)

One model for every listener: wind noise at a microphone depends only on the flow past it.

- **Flow speed V** is the length of the flight model's air-relative velocity (`Drone.airVelocity`, §8.2),
  so the gusts you hear are the ones pushing the vehicle, counted once.
- **Rotor wake on the microphone** (not part of the flight physics): 0.4 m/s RMS in hover (**GUESS**),
  scaled by √(thrust/weight), because the induced velocity ∝ √thrust; it vanishes when the rotors stop. Its
  eddies sweep past at the hover induced velocity times that factor (frozen turbulence, using the same
  `gust()` signal as §8.4). By momentum theory the induced velocity is `v_i = √(W / (2ρA))`, with W the
  weight (450 kg × 1.354 m/s²) and A four rotor disks (coaxial pairs share one; **GUESS**): ≈ 3.1 m/s. The
  wake adds to the airspeed as an independent velocity component, `V = hypot(airspeed, wake·gust)`, so lulls
  are quiet, never exactly silent. (Adding it to the speed and clamping at 0 made true silences.)
- **Level:** pressure ∝ dynamic pressure ½ρV² ∝ V². We use `0.3·V²/(1 + (V/2)²) + 0.01·V`: quadratic below
  ~2 m/s, compressed above (a windscreen, and the limited range we can render: 10 m/s is 100× the pressure of
  1 m/s).
- **Spectrum:** brown noise through a low-pass at `60 + 180·V` Hz (turbulence is red; the cutoff rises with
  V), plus a band-passed pink layer (350 Hz, Q 0.6) at 0.2× the level for turbulence around the capsule.

### 10.3 Rotor noise (`src/audio/rotorNoise.ts`)

Periodic loading noise as additive harmonics of the blade-passing frequency (BPF), plus a pulsing broadband
part. The harmonics follow the additive synthesis described in Krishnamurthy 2020, with guessed instead of
computed magnitudes. That paper replaces the method with a direct calculation from the blade loads, to avoid
artifacts as the listening angle changes; here the microphone is fixed to the vehicle, so it does not change.

- **Geometry:** eight rotors (Lorenz 2018), two blades each and hover tip Mach 0.6 (**GUESSES**). Tip speed =
  0.6 × 194 m/s = 116 m/s; rotation = 116 / 0.675 m / 2π = 27.4 Hz; BPF = 54.9 Hz.
- **Harmonic stack:** each rotor is one `OscillatorNode` with a `PeriodicWave` of 24 harmonics: magnitude
  `n^−1.2 · U(0.6, 1)`, random phase per harmonic. Eight oscillators are cheap enough for phones.
- **Beating:** each rotor's frequency is multiplied by `1 + d`, d uniform in ±1.5% (**GUESS**: the flight
  controller trims rotors separately). The slow interference between nearly equal tones is the "multirotor
  warble".
- **Broadband:** pink noise → band-pass 700 Hz (Q 0.5) → a gain amplitude-modulated by a sine at the BPF,
  so the hiss pulses once per blade passage.
- **Shaping:** a low-pass at `min(8 kHz, 900 + 40·BPF)` Hz, so a faster rotor is brighter. Level ∝
  (rpm)^2.5, since loading noise rises steeply with tip Mach (the exponent is a **GUESS**). Frequency
  changes glide (`setTargetAtTime`, τ 0.05 s).
- **Rotor speed comes from the flight model's `rotorSpin`** (§8.2), the same state that spins the drawn
  blades. The sound therefore follows physics the pilot can hear:
  - idle on the ground: 35% of hover rpm (BPF 19 Hz);
  - hover: 100% (55 Hz);
  - a full-stick climb: up to 141%;
  - stopping a climb: thrust drops to 0 for up to ~2 s, so the rotors audibly sag before settling at hover;
  - disarmed: they wind down over seconds.
- **All eight rotors share one speed.** The flight model has no differential thrust, so yaw and tilt do not
  change the mix of rotor speeds.

### 10.4 One listener: the on-board microphone, in every camera

The listener is always the on-board microphone, ~2 m from the rotor hubs (**GUESS**: the nose camera is
1.6–3 m from them). It hears the vehicle's airspeed with the gusts, the rotor wake, and the rotors at a fixed
level for their speed; there is no propagation path.

- **Why the chase view uses it too:** it is more varied. Speed, gusts, thrust and the rotor wake all change
  what it hears. A free ear at the chase camera was built and removed: ~10 m from the rotors, hearing only
  the ambient wind (a virtual ear has no body for the flow to roar over), with a propagation delay
  (Doppler), 1/r around its usual distance, a fixed gain like the eye's adaptation, and a 20 Hz high-pass.
  In flight it heard mostly the steady rotors. Its code is in commit `8b59192` (`src/audio/`) if a free
  listener is wanted again, for example for an orbiting camera.

### 10.5 Measured mix (peak RMS before the fader, 2026-12-06)

| State | Wind | Rotors | Both |
|---|---|---|---|
| Idle on the ground | 0.005 | 0.013 | 0.022 |
| Hover at 20 m | 0.040 | 0.216 | 0.136 |
| Full forward stick for 10 s (~8 m/s) | 0.333 | 0.145 | 0.406 |

Peaks vary by ~±30% between runs, because the rotors beat and the wind gusts. At cruise the wind is ~7 dB
over the rotors. Being read before the master fader, the figures do not depend on the master level.

## 11. Tooling (`scripts/`)

- **Real GPU, locked-down browser.** Playwright attaches over CDP to a visible Chrome on the real GPU
  (`scripts/chrome-cdp.sh`), with a throwaway profile and DevTools bound to 127.0.0.1. Every request not to
  `localhost:$APP_PORT` is aborted.
- **`window.__sim`** is the development hook: state (vehicle, camera, light balance, rock counts per detail
  level, model status), placement (`place()`, which moves the drawn model too), the sun (`setSun`), the rocks
  (`setRocks`), noise filtering (`setNoiseAnisotropy`), volume (`setVolume`), `bench` and
  `flicker`.
- **`npm run smoke-test`:**
  - Start: the rock field is picked and its occlusion map baked (waits up to 10 s).
  - Keyboard circuit: climb, forward flight, cockpit camera, yaw, descend, touch down, disarm. Checks that the
    terrain mesh re-centred under the moving camera.
  - Touch: two-thumb sticks, and PAUSE while a thumb holds a stick.
  - Audio: a real click starts it, the master is set to 0 so the test is silent (RMS is read before the
    fader), and the checks follow the flight: idle rotor speed on the ground, spun up climbing, back to hover
    speed, the airspeed heard in both cameras, spin-down after disarming, and the context suspended on pause.
    It prints the mix's peak RMS at each stage.
  - Altitude: a 600 m hover over the site.
- **`scripts/remote-control.ts`:** hold keys, press buttons and take screenshots, plus `--agl x,agl,z` (hover
  at a height above the ground), `--sun elev,az`, `--no-rocks` and `--view` (a debug camera at a world offset
  from the vehicle). Prints the state.
- **`scripts/gpu-bench.ts`:** the vehicle hovers, paused, at 2 km, 60 m and 0 m above the site with the chase
  camera; the script reports the GPU time per frame there, then shimmer at 0 m. It uses:
  - `bench(n)`: renders n frames, forcing each to finish (`readPixels`) before the next, so it measures
    rendering, not the browser's frame-rate cap.
  - `flicker(deg, yTop, yBottom, pitch)`: mean absolute grey difference (0–255) in a screen band between two
    frames, before and after a sub-pixel turn or tilt of the view. Well-filtered detail changes little;
    aliased detail changes a lot. Tilting (moving samples along the view) is the worst case near the horizon.
    It is a comparison metric, not a perceptual one.

## 12. Measurements (2026-12-05, development Mac, Chrome 158, 1280 × 713 CSS px at 1×)

- **Smoke test:** all checks pass. 37k rocks at the start view, 4.3M triangles, 95 draw calls. The dev
  Chrome was capped at 30 fps, so speed is measured as GPU time instead.
- **GPU time per frame** (`gpu-bench.ts`, one run):

  | Vehicle height | Rocks on | Rocks off |
  |---|---|---|
  | 0 m (camera ~3 m) | 14.3 ms | 10.5 ms |
  | 60 m | 10.3 ms | 4.2 ms |
  | 2 km | 7.8 ms | 7.0 ms |

  Shimmer at 0 m: horizon band 1.11 (tilt) / 0.26 (turn), near ground 2.45 / 1.55.
- **Treat these numbers as rough.** Repeated runs with identical settings differed by up to ±6 ms, with
  another dev page open in the same Chrome; ±10% run-to-run is normal even when quiet. An attempt to price
  the vehicle's shadow (map on vs. off) was lost in that noise: it looked like 1–2 ms at most, unconfirmed.
  Re-measure on a quiet machine with one tab before optimising, and compare builds back to back.
- **Reference: the world without the vehicle.** The terrain alone, from a 2 m eye at 2560 × 1426 px (four
  times the pixels), took 14.0 ms, of which the rocks ~4.2 ms and the occlusion map nothing measurable. That
  is 4.1M triangles near the ground (terrain 0.5M, rocks 3.6M), and only the terrain's 0.5M from 45 m up.
  The ground-level cost in the sim is the same order at a quarter of the pixels. Candidates: the vehicle (51k
  triangles, metallic PBR with 15 MB of textures), the shadow pass and its sampling in the terrain shader,
  and the chase camera's 3 m eye seeing more rocks than a 2 m one. Not yet investigated.

## 13. Development history worth knowing

- **`Drone.place()`** (dev and test placement) once did not move the drawn model. The chase camera then
  snapped to the old position and flew 600 m to the vehicle, and the free ear of the time heard a
  Doppler-shifted, 2 s-delayed rotor sound. It now updates the drawn model too.
- **The terrain prototype's inspection tools are gone:** a ladder of viewpoint heights (2 m to 4 km), named
  locations, a look-around camera, lens zoom, a forward-drift key for judging shimmer in motion, and sun and
  rock keys. Flying replaces all of them; the sun and rocks remain reachable through `window.__sim`.

## 14. Decisions and rejected alternatives

The reasons behind the current design. Before changing any of these, first decide that the reason no longer
holds.

### 14.1 World and rendering

- **Huygens light balance (90% sky),** not a strong sun for drama. The dunes still read, and it is what
  Huygens measured.
- **Render as an adapted eye,** not at true brightness, which would be near-black.
- **Albedo colours under white light, orange light.** Don't paint the orange into the surface: the colour
  must come from the light, so that a physically based sky can later replace the tuned colours.
- **One warped mesh instead of LOD tiles or a clipmap,** re-sampled around the camera every 4 m in a worker.
  It is simple and has no seams, and the re-centring did not pop measurably.
- **Procedural shading, plus one generated noise texture.** Resolution-free and nothing to download. The
  texture exists only to get hardware anisotropic filtering for the detail that matters near the horizon.
- **Texture-filtered noise with 16× AF and no LOD bias** for the colour mottling and the fine relief: clearly
  sharper ground toward the horizon, judged in motion, for ~1.6 ms per frame and about twice the shimmer of
  octave fading.
- **Custom haze before tone mapping,** not three's fog, which cannot match a tone-mapped sky.
- **Sky occlusion around rocks, and no rock shadows:** with 90% skylight, shadows alone leave rocks looking
  pasted on, and the rock shadows that were there never showed (§5.5).
- **The world follows the camera, not the vehicle,** so detail always surrounds the eye.
- **Rejected:** a band of sand lapping onto each rock's base (a flat colour looked uniform; the ground's own
  pattern streaked on the steep surface); a dark rim at each rock's base; square grain cells (blocks);
  `length(fwidth())` footprints (too blurry); cubic noise blending under bump mapping (creases); float hashes
  at fine scales (grids far from the origin); fading octaves by a smaller footprint measure (the minor axis
  looked sharpest in stills but shimmered 4–7× more); a positive mip LOD bias (steadier but soft); shading the
  distant gravel as flat dots in the ground shader (at grazing angles flat dots are squashed by sin δ, to a
  tenth of a pixel tall at 3° below the horizon).

### 14.2 Input

- **Keyboard: Mode 2 entirely on keys (WASD + arrows), not mouse + keyboard.** Rejected: mouse or trackpad as
  a stick through pointer lock. All-keys keeps both hands' Mode 2 mapping symmetric and works the same on
  every laptop. Analog feel comes from the slew limiter instead.
- **Ghosting is a "runnable" requirement.** The USB 6KRO limit is not the issue: the boot report holds six
  regular keys and play needs at most four. The risk is matrix ghosting on cheap built-in laptop keyboards,
  which is hardware-specific and cannot be detected from the browser. Fallbacks if common laptops fail: other
  keys, a rebinding option, touch or gamepad.
- **Touch: two floating sticks with a hard split at the midline.** Rejected: a centre gutter or centre
  buttons, which would clutter the landscape view. The base floats to wherever the thumb lands, so there's no
  fixed target to find without looking.
- **No input-device detection or manual mode toggle.** A wrong first guess is cosmetic and lasts only until
  the first input. Laptops with touch screens just work.
- **Expo on every axis:** near-universal in RC transmitters and drone sims; fine control near centre without
  losing full authority.
- **Sum-and-clamp merge.** In practice only one source is active at a time; the rule only has to be safe.
- **Rejected: Shift for fine control.** Built, then removed as unnecessary; Shift also triggers Sticky Keys.
- **Rejected: a reset key** (X): too easy to press by accident.

### 14.3 Commands and assists

- **Stabilised ("angle") mode,** which is what an autonomous multirotor's autopilot provides anyway.
  Rejected: rate (acro) mode, too hard for most players and not how Dragonfly flies. Rejected: a thrust-offset
  throttle (stick relative to hover thrust), where holding height needs constant correction.
- **The vertical-speed command damps vertical velocity; it doesn't hold an absolute altitude.** A strict
  altitude hold would fight the pilot during landing, which is the core skill.
- **No assists, by deliberate decision:** no ground-proximity descent limit, no touchdown assist, no
  terrain-relative altitude. They are the first fallback if manual landing proves too hard on touch or keys.
- **Arm/disarm is consumer-drone style.** Dragonfly's real ground operations are unresearched. Idle spin
  exists because sensorless brushless motors start unreliably from a standstill, control at low throttle is
  more responsive from idle, and spinning rotors show that the vehicle is armed (general knowledge, not
  checked against Dragonfly's design).

### 14.4 UI and sound

- **In flight, only one button (PAUSE).** Everything else waits in the pause menu. The panels are
  off by default.
- **The same UI on desktop and touch.** Keyboard shortcuts are extras, not a separate UI.
- **Start paused,** so the first RESUME tap unlocks audio on touch screens (§9.3).
- **No stand-in vehicle while loading:** a crude model as the first impression was worse than a short wait
  with a progress line.
- **One listener, the on-board microphone, in every camera** (§10.4).

## 15. Lessons

- **Scale gaps:** any gap in the range of detail scales becomes a visible line at the distance where the
  finer scales fade. Use continuous ladders of octaves.
- **Distance from the origin:** float hashes of large coordinates degrade into grids. Test views far from
  the origin, and use integer hashes for fine scales.
- **Bump-mapped noise** needs continuous curvature (quintic blend).
- **Pixel footprint:** estimate it along the stretched axis, not as `length(fwidth())`.
- **Grazing angles:** isotropic filtering blurs the ground toward the horizon; anisotropic filtering keeps
  detail across the view. Procedural noise gets hardware AF only by reading its lattice from a texture.
- **Sharpness and shimmer trade off on one curve.** Every filter lands somewhere on it; a sharp still that
  comes from point sampling will shimmer. Flat ground's contrast near the horizon is limited by physics
  (√(sin δ)), not by the filter.
- **Judge shimmer in motion, and not only by turning.** Turning moves sample points across the view, where
  pixels are small; tilting and moving forward move them along it, where pixels are long, so shimmer near
  the horizon is far worse.
- **Mostly-sky light:** with ~90% skylight, sky occlusion grounds objects far more than shadows do.
- **Physics before taste:** the Huygens light balance looked better than expected.
- **Mobile input:** fire buttons on `pointerup`; keep tap targets off the top and bottom edges on iPhone;
  audio unlocks only on a finger lifting.
- **Sound:** a clamp at zero on a modulated level makes true silences, so check the minimum of every
  modulation. Realism that the user perceives as a defect (a constant mic hiss) is not realism. Pure tones
  with small pitch glides read as chirps; real impact and friction sounds are broadband. Balance levels by
  RMS, then by ear.

## 16. Open questions and known limits

1. **Performance on phones:** untested, and the measurements in §12 are rough. The knobs: rock count,
   terrain segments, 8× instead of 16× anisotropy, the shadow map (size, or off) and the GLB's 15 MB of
   textures (which also set the loading wait).
2. **Flying away from the origin.** The world was designed around a camera near the landing site, and flight
   breaks that assumption. At ~9 m/s, ten minutes covers ~5 km.
   - The curvature drop is centred on the origin, which is right only for the site's own horizon.
   - The dunes fade out between 45 and 70 km from the origin.
3. **Dune height:** lower to a few tens of metres with wide, shallow plinths, and let more of them peter out
   (Lorenz 2021). This also brings flank slopes near Titan's measured 6–10° and Dragonfly's landing limit.
   Check the interdune width at the site against Lorenz 2021 and Bonnefoy 2022.
4. **Vehicle shadow:** keep it or not, once its cost is measured cleanly. Make the rocks receive it if kept.
5. **Landing feel** over the real micro-relief and cobbles, without assists, with players other than the
   developer, on both touch and keys.
6. **Rotor tip speed vs. thrust margin.** Hover tip Mach 0.6 and a maximum thrust of 2× weight are both
   **GUESSES**, and they disagree. Thrust ∝ rpm², so full thrust needs √2× the rpm: tip Mach 0.85, near
   compressibility. One is probably too high: Lorenz 2018 mentions a tip Mach of 0.4. The blade
   count is also unsourced.
7. **Sound:**
   - No one has listened to it critically. Every level was set by reasoning and RMS measurement; a listening
     review comes first.
   - No volume or mute control in the UI yet: only `__sim.setVolume`.
   - Not built: blowing sand (it could use the real rotor downwash and height: momentum theory gives ≈ 3 m/s
     under a hovering Dragonfly, well over the 0.1–0.7 m/s saltation threshold for ~0.2 mm grains, Lorenz
     2006), touchdown (the flight model already records the touchdown speed), and lander systems (fans, hum).
   - iOS: the ring/silent switch mutes Web Audio in Safari. Untested on phones.
8. **Rock cover at the Dragonfly site:** the Huygens values are used as they are. Interdunes may be
   sand-mantled (Lorenz 2021), which would argue for less cover.
9. **Physically based sky:** compute surface radiance (direct vs. diffuse, colour) from the Tomasko 2008
   aerosol model instead of tuned colours. Its inputs are aerosol optical depths, single-scattering albedos
   (~0.92–0.975 below 30 km in the visible) and phase functions for three altitude bands. This would replace
   the GUESSES for τ, the 40° anchor, the aureole and the sky colours, and say how faint shadows really are.
10. **Horizontal visibility near the surface** in visible light: a real number for the haze distance.
11. **Contrast near the horizon.** Filtering cannot restore it; only detail that stands up can. Options:
    drawing rocks beyond today's 60 m, since a 15 cm cobble stays
    ≥ 1 px to ~150 m from 2 m eye height; and turning the bump detail that filtering averages away into
    roughness.
12. **Selk crater rim on the horizon** (slopes ~2°, height 300–600 m) for longer views.
13. **Input:** ghosting on other keyboards, especially budget Windows laptops; right-hand alternate keys
    (IJKL) for laptops with cramped arrows; the touch strip near the bottom edge on iPhone; tuning every
    placeholder in §7.1 and §8.1 (the Titan-specific ones need research as well as feel testing).

### Not modelled

- Rotor dynamics and motor mixing, differential thrust, downwash and ground effect.
- Sliding or tipping on slopes, crashes and damage, collisions other than with the height field (cobbles
  included).
- A sourced vehicle mass, drag and gear limit (the GUESS rows in §6.2 and §8.3).
- Terrain-induced wind, or any variation with height above the 6 m surface layer (§8.4).
- Dune slip faces, ripples that follow the dune's shape, deflection of dunes around topography; Selk crater and any
  terrain other than dunes and interdunes.
- Individual rocks beyond the rock field: rocks under ~1.5 px are only a tint of the ground, so the interdune
  has no pale speckle past ~60 m.
- Bloom, so the sun disc glows; haze on rocks; colour-dependent (spectral) extinction.
- Rain, clouds, surface liquids, time-of-day animation.
- Sound propagation over distance, rotor–rotor
  interaction tones, blade-vortex interaction and tip-Mach effects.
- Gamepad input (the input layer would take it as a third producer of `u`), an input-tuning UI (tune slew and
  expo in `src/input/input.ts`).
- Testing beyond one Mac in desktop Chrome, one MacBook keyboard and one iPhone.

## 17. Sources

- **Barnes, J. W. et al. (2021).** Science Goals and Objectives for the Dragonfly Titan Rotorcraft Relocatable
  Lander. *Planetary Science Journal* 2:130.
- **Bonnefoy, L. E. et al. (2022).** Composition, Roughness, and Topography from Radar Backscatter at Selk
  Crater, the Dragonfly Landing Site. *Planetary Science Journal* 3:201.
- **Fulchignoni, M. et al. (2005).** In situ measurements of the physical characteristics of Titan's
  environment. *Nature* 438.
- **Krishnamurthy, S., Tuttle, B. C. & Rizzi, S. A. (2020).** A Synthesis Plug-in for Steady and Unsteady Loading and
  Thickness Noise Auralization. *AIAA Aviation 2020 Forum*.
- **Lorenz, R. D. et al. (2006).** The Sand Seas of Titan. *Science* 312.
- **Lorenz, R. D. et al. (2018).** Dragonfly: A Rotorcraft Lander Concept for Scientific Exploration at Titan.
  *JHU/APL Tech. Digest* 34(3).
- **Lorenz, R. D. et al. (2021).** Selection and Characteristics of the Dragonfly Landing Site near Selk
  Crater, Titan. *Planetary Science Journal* 2:24.
- **Mikkelsen, M. S. (2010).** Bump Mapping Unparametrized Surfaces on the GPU. Derivative-based bump mapping.
- **mulberry32:** a public-domain 32-bit PRNG by Tommy Ettinger.
- **Perlin, K. (2002).** Improving Noise. *ACM Transactions on Graphics* 21(3). Quintic blend.
- **Petculescu, A. & Lueptow, R. M. (2007).** Atmospheric acoustics of Titan, Mars, Venus, and Earth. *Icarus*.
- **Radebaugh, J. et al. (2008).** Dunes on Titan observed by Cassini Radar. *Icarus* 194.
- **Rodriguez, S. et al. (2014).** Global mapping and characterization of Titan's dune fields with Cassini:
  Correlation between RADAR and VIMS observations. *Icarus* 230.
- **Schröder, S. E. & Keller, H. U. (2008).** The reflectance spectrum of Titan's surface at the Huygens
  landing site determined by the Descent Imager/Spectral Radiometer. *Planet. Space Sci.*
- **Tomasko, M. G. et al. (2005).** Rain, winds and haze during the Huygens probe's descent to Titan's
  surface. *Nature* 438.
- **Tomasko, M. G. et al. (2008).** A model of Titan's aerosols based on measurements made inside the
  atmosphere. *Planet. Space Sci.* 56.
- **Tsoar, H. (1983).** Dynamic processes acting on a longitudinal (seif) sand dune. *Sedimentology* 30.
