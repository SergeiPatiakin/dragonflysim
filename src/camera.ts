import * as THREE from "three";
import { getHeight } from "./heightfield.ts";
import type { Drone } from "./drone/drone.ts";

// Chase / cockpit camera (docs/writeup.md §9.1).
// Chase: behind and above, following the heading only, so the view does not swing with every tilt.
// Cockpit: the nose camera, rigidly attached, so the horizon tilts as the drone does.
// Switching between them blends position and orientation over SWITCH_TIME, in both directions.

export type CameraMode = "chase" | "cockpit";

/** Seconds to blend from one camera to the other, in either direction. */
const SWITCH_TIME = 0.6;
/** Blend (0 chase … 1 cockpit) beyond which the drone is hidden: the eye is then at or near the nose. */
const HIDE_DRONE_ABOVE = 0.8;

export class ChaseCamera {
  /** The camera switched to; the view blends toward it over SWITCH_TIME. */
  mode: CameraMode = "chase";
  /** 0 = chase, 1 = cockpit; moves toward the mode at 1/SWITCH_TIME per second. */
  private blend = 0;
  /** The chase camera's smoothed position, kept up to date in both modes so switching back starts from it. */
  private readonly chasePos = new THREE.Vector3();
  private readonly desired = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private readonly fwd = new THREE.Vector3();
  private readonly yawQ = new THREE.Quaternion();
  private readonly cockpitPos = new THREE.Vector3();
  private readonly cockpitUp = new THREE.Vector3();
  private readonly chaseQ = new THREE.Quaternion();
  private readonly cockpitQ = new THREE.Quaternion();
  private readonly m = new THREE.Matrix4();
  private readonly offsetChase = new THREE.Vector3(0, 3, 10);
  private readonly offsetCockpit = new THREE.Vector3(0, 0.75, -1.45);

  /** Debug only (scripts/remote-control.ts --view): fixed world-space offset from the drone. */
  debugOffset: THREE.Vector3 | null = null;

  constructor(private readonly camera: THREE.PerspectiveCamera) {}

  toggle(): void {
    this.mode = this.mode === "chase" ? "cockpit" : "chase";
  }

  /** Jump straight to the current mode's view (start, reset, or a switch while paused, when dt is 0). */
  snap(v: Drone): void {
    this.update(v, 1, true);
  }

  update(v: Drone, dt: number, snap = false): void {
    // Follow the drawn (interpolated) model, not the raw physics state, so camera and model agree.
    const q = v.mesh.quaternion;
    const pos = v.mesh.position;
    if (this.debugOffset && this.mode === "chase") {
      v.setDrawn(true);
      this.camera.position.copy(pos).add(this.debugOffset);
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(this.look.set(0, 0.8, 0).add(pos));
      return;
    }

    // Chase pose: behind and above in a heading-only frame, smoothed.
    this.fwd.set(0, 0, -1).applyQuaternion(q).setY(0);
    if (this.fwd.lengthSq() < 1e-6) this.fwd.set(0, 0, -1);
    this.yawQ.setFromUnitVectors(new THREE.Vector3(0, 0, -1), this.fwd.normalize());
    this.desired.copy(this.offsetChase).applyQuaternion(this.yawQ).add(pos);
    const ground = getHeight(this.desired.x, this.desired.z) + 0.6;
    if (this.desired.y < ground) this.desired.y = ground;
    this.chasePos.lerp(this.desired, snap ? 1 : 1 - Math.exp(-dt * 4));
    this.look.set(0, 1.2, -6).applyQuaternion(this.yawQ).add(pos);
    this.chaseQ.setFromRotationMatrix(this.m.lookAt(this.chasePos, this.look, THREE.Object3D.DEFAULT_UP));

    // Cockpit pose: rigidly at the nose camera, looking ahead and a little down, toward the ground it
    // will land on, with the drone's roll.
    this.cockpitPos.copy(this.offsetCockpit).applyQuaternion(q).add(pos);
    this.cockpitUp.set(0, 1, 0).applyQuaternion(q);
    this.look.set(0, -4, -20).applyQuaternion(q).add(this.cockpitPos);
    this.cockpitQ.setFromRotationMatrix(this.m.lookAt(this.cockpitPos, this.look, this.cockpitUp));

    // Blend between them, eased, so switching is animated both ways.
    const target = this.mode === "cockpit" ? 1 : 0;
    if (snap) this.blend = target;
    else {
      const step = dt / SWITCH_TIME;
      this.blend = target > this.blend ? Math.min(target, this.blend + step) : Math.max(target, this.blend - step);
    }
    const w = this.blend * this.blend * (3 - 2 * this.blend);
    this.camera.position.lerpVectors(this.chasePos, this.cockpitPos, w);
    this.camera.quaternion.slerpQuaternions(this.chaseQ, this.cockpitQ, w);
    v.setDrawn(w <= HIDE_DRONE_ABOVE);
  }
}
