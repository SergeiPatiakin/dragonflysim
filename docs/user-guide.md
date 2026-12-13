# DragonFlySim user guide

Pilot NASA's Dragonfly rotorcraft over its landing site on Titan: an interdune in the Shangri-La linear dune
field near Selk crater, with dunes, a Huygens-style cobble field, orange haze and sky. Wind and rotor sound
follow the flight. It runs in a web browser on laptops and phones, with a keyboard or a touch screen.

## Starting

- The vehicle model downloads first (about 15 MB). Until it has arrived, the screen shows
  `LOADING DRAGONFLY n %`. If it fails, reload the page.
- The sim starts paused. Press **RESUME** (or P / Esc) to begin. On a phone, that tap also turns the sound on.
- On a phone, hold it in landscape; in portrait the sim asks you to turn it.
- You start on the ground at the edge of a dune, facing along it (heading 060), with the rotors idling.

## Controls

| Keys | Touch | Action |
|---|---|---|
| W / S | left stick up / down | Throttle: climb / descend (vertical speed). Throttle up arms the rotors |
| A / D | left stick left / right | Yaw left / right (rate) |
| ↑ / ↓ | right stick up / down | Pitch forward / back (tilt angle, self-levelling) |
| ← / → | right stick left / right | Roll left / right (tilt angle) |
| S held 1.5 s after landing | left stick held down 1.5 s after landing | Disarm (stop the rotors) |
| P / Esc | PAUSE / RESUME | Pause and resume. The sim also pauses when the window loses focus |
| C | CAM | Switch between the chase camera and the nose (cockpit) camera |
| F (Esc also exits) | FULL | Full screen on / off. Not available in any iPhone browser, where the button is hidden |
| | RESET (in the pause menu) | Back to the landing site. There is no key for it |
| H | HUD | Show or hide the readout: height above ground in m (AGL), ground speed in m/s (GS), heading in degrees (HDG), frame rate (FPS). On by default |
| | CONTROLS | Show the controls for the keyboard or touch, whichever you are using. Closes on resume |
| | CREDITS | Who made the simulator and the vehicle model. Closes on resume |

The touch sticks appear wherever your thumbs land: left half of the screen for the left stick, right half
for the right stick. The buttons other than PAUSE appear only while paused.

## Flying notes

- **Speed builds slowly.** In Titan's gravity (1.35 m/s²) a full 30° tilt accelerates at only ≈ 0.8 m/s², so
  speed builds over ~10 s toward ~9 m/s. That is the real physics, not lag.
- **Land gently.** Full-stick descent is 3 m/s. Anything over 2 m/s is reported as a `HARD` touchdown, so ease
  off near the ground. Each landing shows `TOUCHDOWN` or `HARD TOUCHDOWN` in the middle of the screen.
- **Centre stick hovers.** The autopilot keeps the vehicle level and holds its height when the sticks are
  centred; there is no other assistance.
- **Where to go:** the dune to the north is ~1.3 km away and ~94 m high.

## Sound

Wind and rotor noise are made live and follow the flight: rotor pitch and loudness follow the rotors' speed
(idle, hover, climbs, spin-down), and the wind follows your airspeed and the gusts. You hear what a
microphone on the vehicle would hear, in either camera. Sound starts with the first RESUME (or any key or
click on a computer) and pauses with the sim. Use headphones: the rotor tones sit near 55 Hz, too low for many
laptop and phone speakers.

## Credits

The vehicle model is ["NASA Dragonfly Octocopter"](https://sketchfab.com/3d-models/nasa-dragonfly-octocopter-fa2d23cbce6642598f5e6e6f65b8b312)
by **Emil van Dam**, licensed under [Creative Commons Attribution 4.0](http://creativecommons.org/licenses/by/4.0/).
It is shown with adjusted scale, antenna position and blade colour.
