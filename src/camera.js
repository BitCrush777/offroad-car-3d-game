import * as THREE from "three";
import {
  CAMERA,
  clamp,
  damp,
} from "./config.js";

const BACK = new THREE.Vector3(0, 0, 1);
const UP = new THREE.Vector3(0, 1, 0);

function shortestAngle(angle) {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

/**
 * Spring-damped third-person chase camera with full 360° orbit, pinch/scroll
 * zoom, and a gentle auto-recenter while the truck is moving forward.
 */
export class ChaseCamera {
  constructor(camera, vehicle, input) {
    this.camera = camera;
    this.vehicle = vehicle;
    this.input = input;

    this.userYaw = 0;
    this.userPitch = CAMERA.pitch;
    this.targetDistance = CAMERA.distance;
    this.distance = CAMERA.distance;

    this.baseFov = CAMERA.fov;
    this.lookTarget = new THREE.Vector3();
    this.desiredTarget = new THREE.Vector3();
    this.desiredPosition = new THREE.Vector3();
    this.back = new THREE.Vector3();
    this.temp = new THREE.Vector3();

    camera.fov = CAMERA.fov;
    camera.near = CAMERA.near;
    camera.far = CAMERA.far;
    camera.updateProjectionMatrix();

    this.#calculateDesired();
    this.camera.position.copy(this.desiredPosition);
    this.lookTarget.copy(this.desiredTarget);
    camera.lookAt(this.lookTarget);
  }

  #calculateDesired() {
    const body = this.vehicle.body;
    if (!body) return;

    // Truck-local +Z is the rear, so it gives us the camera's natural shoulder.
    this.back.copy(BACK).applyQuaternion(this.vehicle.root.quaternion);
    const baseAngle = Math.atan2(this.back.x, this.back.z);
    const angle = baseAngle + this.userYaw;

    this.desiredTarget.set(
      body.position.x,
      body.position.y + 0.24,
      body.position.z,
    );

    const horizontal = Math.cos(this.userPitch) * this.distance;
    this.desiredPosition.set(
      this.desiredTarget.x + Math.sin(angle) * horizontal,
      this.desiredTarget.y + Math.sin(this.userPitch) * this.distance,
      this.desiredTarget.z + Math.cos(angle) * horizontal,
    );
    this.desiredPosition.y = Math.max(this.desiredPosition.y, 0.55);
  }

  update(dt) {
    const cameraInput = this.input.consumeCameraInput();

    if (Math.abs(cameraInput.orbitX) > 0.01 || Math.abs(cameraInput.orbitY) > 0.01) {
      this.userYaw += cameraInput.orbitX * CAMERA.orbitSensitivity;
      this.userPitch = clamp(
        this.userPitch + cameraInput.orbitY * CAMERA.pitchSensitivity,
        CAMERA.minPitch,
        CAMERA.maxPitch,
      );
    }
    if (Math.abs(cameraInput.zoom) > 0.0001) {
      this.targetDistance = clamp(
        this.targetDistance + cameraInput.zoom * 0.9,
        CAMERA.minDistance,
        CAMERA.maxDistance,
      );
    }

    this.userYaw = shortestAngle(this.userYaw);

    // Drift back behind the truck only once rolling forward and not actively
    // held by the player. This leaves free-look intact while stationary.
    const speed = Math.abs(this.vehicle.forwardSpeed);
    if (
      !cameraInput.dragging &&
      speed > CAMERA.orbitReturnSpeed &&
      Math.abs(this.userYaw) > 0.002
    ) {
      this.userYaw = shortestAngle(
        this.userYaw - this.userYaw * (1 - Math.exp(-CAMERA.orbitReturnLambda * dt)),
      );
    }

    this.distance = damp(this.distance, this.targetDistance, 9, dt);
    this.#calculateDesired();

    const positionBlend = 1 - Math.exp(-CAMERA.positionLambda * dt);
    this.camera.position.lerp(this.desiredPosition, positionBlend);

    const lookBlend = 1 - Math.exp(-CAMERA.lookLambda * dt);
    this.lookTarget.lerp(this.desiredTarget, lookBlend);

    // Softly pull the horizon back when looking nearly straight down.
    if (this.userPitch > 0.9) {
      this.userPitch = damp(this.userPitch, 0.9, 2.4, dt);
    }

    this.camera.lookAt(this.lookTarget);

    // A tiny speed-based FOV stretch adds momentum without destabilizing aim.
    const speedRatio = clamp(speed / 20, 0, 1);
    const targetFov = this.baseFov + speedRatio * 3.2;
    if (Math.abs(this.camera.fov - targetFov) > 0.01) {
      this.camera.fov = damp(this.camera.fov, targetFov, 3.2, dt);
      this.camera.updateProjectionMatrix();
    }

    // Keep the camera from clipping through the arena floor on extreme flips.
    if (this.camera.position.y < 0.45) {
      this.camera.position.y = 0.45;
    }
  }

  /** Snap current framing back to the default chase angle. */
  resetFraming() {
    this.userYaw = 0;
    // Preserve the current elevation, but restore the standard chase pitch.
    this.userPitch = Math.min(this.userPitch, CAMERA.pitch);
    this.targetDistance = CAMERA.distance;
  }

  /**
   * Cut straight to the chase framing. Used when the title/garage orbit hands
   * control back to the player so the camera does not sweep across the map.
   */
  snapToVehicle() {
    this.distance = this.targetDistance;
    this.#calculateDesired();
    this.camera.position.copy(this.desiredPosition);
    this.lookTarget.copy(this.desiredTarget);
    this.camera.lookAt(this.lookTarget);
  }

  setOrbit(yaw, pitch) {
    this.userYaw = yaw;
    this.userPitch = clamp(pitch, CAMERA.minPitch, CAMERA.maxPitch);
  }

  get isUserOrbiting() {
    return this.input.cameraInput.dragging;
  }
}
