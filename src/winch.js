import * as THREE from "three";
import * as CANNON from "cannon-es";
import { WINCH, VEHICLE, clamp } from "./config.js";

const FORWARD = new CANNON.Vec3(0, 0, -1);

/**
 * Phase 4 electric winch.
 *
 * The winch owns three things:
 *  - camera-facing target rings on every trail anchor within reach,
 *  - a single batched cable mesh between the front fairlead and the anchor,
 *  - a tension-clamped velocity servo that pulls the chassis while reeled in.
 *
 * It deliberately knows nothing about DOM or audio; InputManager forwards tap
 * and hold state, while main wires the result into the HUD.
 */
export class Winch {
  constructor(scene, camera, vehicle, anchors, canvas = null) {
    this.scene = scene;
    this.camera = camera;
    this.vehicle = vehicle;
    this.canvas = canvas;
    this.anchors = anchors ?? [];

    this.attached = false;
    this.reeling = false;
    this.anchor = null;
    this.cableLength = 0;
    this.tension = 0;
    this.nearestDistance = Infinity;
    this.nearestAnchor = null;

    this.hud = {
      attached: false,
      reeling: false,
      cableLength: 0,
      anchorDistance: Infinity,
      nearestDistance: Infinity,
      anchorType: null,
      inRange: false,
      tension: 0,
      tensionNormalized: 0,
    };

    this.raycaster = new THREE.Raycaster();
    this._origin = new THREE.Vector3();
    this._toAnchor = new THREE.Vector3();
    this._direction = new THREE.Vector3();
    this._midpoint = new THREE.Vector3();
    this._scale = new THREE.Vector3(1, 1, 1);
    this._matrix = new THREE.Matrix4();
    this._quaternion = new THREE.Quaternion();
    this._color = new THREE.Color();
    this._force = new CANNON.Vec3();
    this._relativePoint = new CANNON.Vec3();
    this._forward = new CANNON.Vec3();
    this._pulse = 0;

    this.#buildTargetRings();
    this.#buildCable();
  }

  #buildTargetRings() {
    const count = Math.max(this.anchors.length, 1);
    const geometry = new THREE.RingGeometry(
      WINCH.ringInner,
      WINCH.ringOuter,
      22,
    );
    const material = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: WINCH.ringOpacity,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      // Three otherwise draws transparent double-sided meshes in two passes.
      // One instanced pass keeps the whole ring batch at a single draw call.
      forceSinglePass: true,
    });

    this.rings = new THREE.InstancedMesh(geometry, material, count);
    this.rings.name = "WinchAnchorRings";
    this.rings.count = 0;
    this.rings.frustumCulled = false;
    this.rings.castShadow = false;
    this.rings.receiveShadow = false;
    this.rings.renderOrder = 3;
    this.rings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    // Allocate the per-instance colour buffer up front; the nearest ring is
    // tinted brighter while every other reachable anchor stays subtle amber.
    this._color.setHex(0xffbc5c);
    for (let i = 0; i < count; i += 1) this.rings.setColorAt(i, this._color);
    this.rings.instanceColor.needsUpdate = true;
    this.scene.add(this.rings);
  }

  #buildCable() {
    const geometry = new THREE.CylinderGeometry(
      WINCH.cableRadius,
      WINCH.cableRadius,
      1,
      WINCH.cableSegments,
      1,
      true,
    );
    const material = new THREE.MeshStandardMaterial({
      color: 0x24261f,
      roughness: 0.38,
      metalness: 0.82,
    });
    this.cable = new THREE.Mesh(geometry, material);
    this.cable.name = "WinchCable";
    this.cable.visible = false;
    this.cable.castShadow = false;
    this.cable.receiveShadow = false;
    this.cable.frustumCulled = false;
    this.scene.add(this.cable);
  }

  /**
   * Attach to the nearest 1.4 m target sphere under a pointer. Called only
   * after InputManager has confirmed a short, stationary tap.
   */
  tryAttachFromScreen(clientX, clientY) {
    if (this.attached || this.anchors.length === 0) return false;

    const rect = this.canvas?.getBoundingClientRect();
    const width = rect?.width || window.innerWidth;
    const height = rect?.height || window.innerHeight;
    if (width <= 0 || height <= 0) return false;

    const ndcX = ((clientX - (rect?.left ?? 0)) / width) * 2 - 1;
    const ndcY = -((clientY - (rect?.top ?? 0)) / height) * 2 + 1;
    this.raycaster.setFromCamera({ x: ndcX, y: ndcY }, this.camera);

    const origin = this.vehicle.getWinchOriginWorld(this._origin);
    const ray = this.raycaster.ray;
    let best = null;
    let bestRayDistance = Infinity;

    for (const anchor of this.anchors) {
      const cableDistance = origin.distanceTo(anchor.position);
      if (cableDistance > WINCH.range) continue;

      // `distanceToPoint` is the closest approach of the infinite ray. Reject
      // anchors behind the camera before comparing the forgiving hit sphere.
      const along = this._toAnchor
        .subVectors(anchor.position, ray.origin)
        .dot(ray.direction);
      if (along < 0) continue;
      const rayDistance = ray.distanceToPoint(anchor.position);
      if (rayDistance > WINCH.hitRadius) continue;
      if (rayDistance < bestRayDistance) {
        bestRayDistance = rayDistance;
        best = anchor;
      }
    }

    if (!best) return false;
    this.attach(best);
    return true;
  }

  attach(anchor) {
    if (!anchor) return;
    this.attached = true;
    this.anchor = anchor;
    this.reeling = false;
    this.tension = 0;
    this.cableLength = this.vehicle
      .getWinchOriginWorld(this._origin)
      .distanceTo(anchor.position);
    this.cable.visible = true;
    this.rings.visible = false;
  }

  detach() {
    this.attached = false;
    this.reeling = false;
    this.anchor = null;
    this.cableLength = 0;
    this.tension = 0;
    this.cable.visible = false;
    this.rings.visible = true;
  }

  /**
   * Physics-side winch force. Runs once per fixed 60 Hz tick, after the
   * vehicle has applied its engine and tyre forces.
   */
  fixedUpdate(dt, inputState) {
    this.reeling = Boolean(this.attached && inputState?.winchReel);
    if (!this.attached) {
      this.tension = 0;
      return;
    }

    const body = this.vehicle.body;
    if (!body) return;

    const origin = this.vehicle.getWinchOriginWorld(this._origin);
    const target = this.anchor.position;
    this._toAnchor.subVectors(target, origin);
    const distance = this._toAnchor.length();

    if (distance > WINCH.autoDetachDistance) {
      this.detach();
      return;
    }
    if (distance < 0.001) {
      this.tension = 0;
      this.cableLength = distance;
      return;
    }

    this._direction.copy(this._toAnchor).multiplyScalar(1 / distance);
    const closingSpeed =
      body.velocity.x * this._direction.x +
      body.velocity.y * this._direction.y +
      body.velocity.z * this._direction.z;

    // Taper the last couple of metres to a crawl. If the truck is already
    // closing faster than the taper allows, the cable acts as a brake rather
    // than pulling it into the tree at full reel speed.
    const targetSpeed = clamp(
      (distance - WINCH.stopDistance) * WINCH.stopApproachGain,
      0,
      WINCH.reelSpeed,
    );
    const onApproach =
      distance <= WINCH.stopDistance + WINCH.stopApproachWindow;
    if (this.reeling && onApproach) {
      const excess = closingSpeed - targetSpeed;
      if (excess > 0.01) {
        const brake = Math.min(
          WINCH.stopBrakeForce,
          excess * VEHICLE.mass * 8,
        );
        this._force.set(
          -this._direction.x * brake,
          0,
          -this._direction.z * brake,
        );
        body.applyForce(this._force);
      }
    }

    if (!this.reeling || distance <= WINCH.stopDistance) {
      this.tension = 0;
      this.cableLength = distance;
      return;
    }

    // Velocity servo: pull hardest when stationary, relax as the truck reaches
    // the reel speed (or the tapered approach speed), then clamp the tension
    // so a downhill run cannot slingshot it.
    const demand = (targetSpeed - closingSpeed) * VEHICLE.mass;
    const tension = clamp(demand * WINCH.tensionGain, 0, WINCH.maxTension);
    this.tension = tension;
    if (tension <= 0) {
      this.cableLength = distance;
      return;
    }

    const lift = WINCH.liftForce * (tension / WINCH.maxTension);
    this._force.set(
      this._direction.x * tension,
      this._direction.y * tension + lift,
      this._direction.z * tension,
    );
    // Pull from the fairlead rather than the centre of mass, so an off-angle
    // anchor naturally slews the nose toward the cable and the front tyres can
    // roll instead of scrubbing sideways against a locked contact patch.
    this._relativePoint.set(
      origin.x - body.position.x,
      origin.y - body.position.y,
      origin.z - body.position.z,
    );
    body.applyForce(this._force, this._relativePoint);

    // Let the line caster the front wheels toward the anchor when the driver
    // is not actively steering. Vehicle.fixedUpdate() has already written the
    // player's steering this tick, so this override only lasts while reeling.
    if (Math.abs(inputState?.steer ?? 0) < WINCH.autoSteerInputCutoff) {
      const horizontal = Math.hypot(this._direction.x, this._direction.z);
      if (horizontal > 0.05) {
        body.quaternion.vmult(FORWARD, this._forward);
        const angle = Math.atan2(
          this._forward.z * this._direction.x -
            this._forward.x * this._direction.z,
          this._forward.x * this._direction.x +
            this._forward.z * this._direction.z,
        );
        const steer = clamp(
          angle,
          -WINCH.autoSteerMaxAngle,
          WINCH.autoSteerMaxAngle,
        );
        this.vehicle.raycastVehicle?.setSteeringValue(steer, 0);
        this.vehicle.raycastVehicle?.setSteeringValue(steer, 1);
      }
    }

    this.cableLength = distance;
  }

  /**
   * Render-side update: rebuild the reachable ring batch, refresh the nearest
   * target, and stretch/orient the cable to the exact current distance.
   */
  update(dt) {
    const origin = this.vehicle.getWinchOriginWorld(this._origin);
    this._pulse += dt;

    let nearest = Infinity;
    let nearestAnchor = null;
    if (!this.attached) {
      for (const anchor of this.anchors) {
        const distance = origin.distanceTo(anchor.position);
        if (distance < nearest) {
          nearest = distance;
          nearestAnchor = anchor;
        }
      }
    }

    this.nearestDistance = nearest;
    this.nearestAnchor = nearestAnchor;

    if (!this.attached) {
      this.#updateRings(origin, nearestAnchor);
    } else {
      this.#updateCable(origin);
    }

    this.hud.attached = this.attached;
    this.hud.reeling = this.reeling;
    this.hud.cableLength = this.attached ? this.cableLength : 0;
    this.hud.anchorDistance = this.attached
      ? this.cableLength
      : nearest;
    this.hud.nearestDistance = nearest;
    this.hud.anchorType = this.anchor?.type ?? null;
    this.hud.inRange = this.attached || nearest <= WINCH.range;
    this.hud.tension = this.attached ? this.tension : 0;
    this.hud.tensionNormalized = this.attached
      ? clamp(this.tension / WINCH.maxTension, 0, 1)
      : 0;
  }

  #updateRings(origin, nearestAnchor) {
    const pulse = 0.94 + Math.sin(this._pulse * 3.1) * 0.06;
    this.rings.material.opacity = WINCH.ringOpacity * pulse;
    this._quaternion.copy(this.camera.quaternion);

    let visible = 0;
    for (const anchor of this.anchors) {
      if (origin.distanceTo(anchor.position) > WINCH.range) continue;
      const isNearest = anchor === nearestAnchor;
      const scale = (isNearest ? WINCH.nearestRingScale : 0.82) * pulse;
      this._scale.set(scale, scale, scale);
      this._matrix.compose(anchor.position, this._quaternion, this._scale);
      this.rings.setMatrixAt(visible, this._matrix);
      this._color.setHex(isNearest ? 0xffe6ad : 0xffb24a);
      this.rings.setColorAt(visible, this._color);
      visible += 1;
    }

    this.rings.count = visible;
    this.rings.visible = visible > 0;
    if (visible > 0) {
      this.rings.instanceMatrix.needsUpdate = true;
      if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
    }
  }

  #updateCable(origin) {
    if (!this.attached || !this.anchor) {
      this.cable.visible = false;
      return;
    }

    const target = this.anchor.position;
    const distance = origin.distanceTo(target);
    this.cableLength = distance;

    if (distance > WINCH.autoDetachDistance) {
      this.detach();
      return;
    }
    if (distance < 0.001) {
      this.cable.visible = false;
      return;
    }

    this._midpoint.addVectors(origin, target).multiplyScalar(0.5);
    this.cable.position.copy(this._midpoint);
    this.cable.lookAt(target);
    // CylinderGeometry runs along +Y; lookAt aims the mesh's +Z at the anchor.
    this.cable.rotateX(Math.PI / 2);
    this.cable.scale.set(1, distance, 1);
    this.cable.visible = true;
  }
}
