import * as CANNON from "cannon-es";
import {
  DRIVETRAIN,
  ENGINE,
  SURFACES,
  TERRAIN,
  VEHICLE,
  clamp,
  lerp,
} from "./config.js";

const WHEEL_LAYOUT = [
  { label: "FL", front: true, side: -1 },
  { label: "FR", front: true, side: 1 },
  { label: "RL", front: false, side: -1 },
  { label: "RR", front: false, side: 1 },
];

const resistanceForce = new CANNON.Vec3();

function sampleTorqueCurve(points, speedRatio) {
  const t = clamp(speedRatio, 0, 1);
  for (let i = 1; i < points.length; i += 1) {
    const previous = points[i - 1];
    const current = points[i];
    if (t <= current.speed) {
      const span = Math.max(current.speed - previous.speed, 0.0001);
      const blend = (t - previous.speed) / span;
      return lerp(previous.torque, current.torque, clamp(blend, 0, 1));
    }
  }
  return points[points.length - 1].torque;
}

/**
 * Mechanical 2H / 4H / 4L transfer case, open-or-locked differentials, tyre
 * pressure, torque curve, and engine braking.
 *
 * The module only decides how much force each RaycastVehicle wheel should
 * receive; Cannon still owns suspension, ground contact, and tyre friction.
 * Engine force is in newtons, brake is a per-step impulse (N·s).
 */
export class Drivetrain {
  constructor() {
    this.mode = DRIVETRAIN.defaultMode;
    this.frontLocked = false;
    this.rearLocked = false;
    this.psi = DRIVETRAIN.psi.default;

    this.wheelForce = [0, 0, 0, 0];
    this.wheelTorque = [0, 0, 0, 0];
    this.wheelSlip = [false, false, false, false];
    this.axleForce = { front: 0, rear: 0 };

    this.steerScale = 1;
    this.frictionSlip = 1.6;
    this.rollingResistance = 0;
    this.engineBrake = 0;
    this.totalDriveForce = 0;
    this.serviceBrake = 0;
    this.handbrakeBrake = 0;
    this.handbrakeAmount = 0;
    this.reversing = false;
    this.lowRangeBraking = false;

    // Phase 5 instrument + audio source of truth.
    this.engineRpm = ENGINE.idleRpm;
    this.averageWheelSlip = 0;
    this.slippingWheels = 0;

    this.terrain = null;
    this.wheelSurface = [SURFACES.DIRT, SURFACES.DIRT, SURFACES.DIRT, SURFACES.DIRT];
    this.currentSurface = SURFACES.DIRT;
    this.centerSurface = SURFACES.DIRT;
    this.surfaceRollingDrag = 0;
    this.surfaceSink = 0;
    this.waterDepth = 0;
    this.hoodSubmerged = false;
    this.roofSubmerged = false;
    this.lastThrottle = 0;
  }

  setTerrain(terrain) {
    this.terrain = terrain;
  }

  // ------------------------------------------------------------------
  // Driver-selectable settings
  // ------------------------------------------------------------------
  setMode(mode) {
    if (!DRIVETRAIN.modes[mode] || mode === this.mode) return false;
    this.mode = mode;
    return true;
  }

  cycleMode() {
    const order = DRIVETRAIN.modeOrder;
    const index = order.indexOf(this.mode);
    return this.setMode(order[(index + 1) % order.length]);
  }

  toggleFrontLock() {
    this.frontLocked = !this.frontLocked;
    return this.frontLocked;
  }

  toggleRearLock() {
    this.rearLocked = !this.rearLocked;
    return this.rearLocked;
  }

  setPsi(value) {
    const psi = DRIVETRAIN.psi;
    const next = clamp(Math.round(value), psi.min, psi.max);
    if (next === this.psi) return false;
    this.psi = next;
    return true;
  }

  adjustPsi(delta) {
    return this.setPsi(this.psi + delta);
  }

  reset() {
    this.wheelForce.fill(0);
    this.wheelTorque.fill(0);
    this.wheelSlip.fill(false);
    this.axleForce.front = 0;
    this.axleForce.rear = 0;
    this.totalDriveForce = 0;
    this.serviceBrake = 0;
    this.handbrakeBrake = 0;
    this.handbrakeAmount = 0;
    this.engineBrake = 0;
    this.engineRpm = ENGINE.idleRpm;
    this.averageWheelSlip = 0;
    this.slippingWheels = 0;
  }

  // ------------------------------------------------------------------
  // Derived setup values
  // ------------------------------------------------------------------
  get modeConfig() {
    return DRIVETRAIN.modes[this.mode];
  }

  get topSpeedKmh() {
    return this.modeConfig.topSpeedKmh;
  }

  get psiNormalized() {
    const psi = DRIVETRAIN.psi;
    return clamp((this.psi - psi.min) / (psi.max - psi.min), 0, 1);
  }

  get gripScale() {
    const psi = DRIVETRAIN.psi;
    return lerp(psi.gripAtMin, psi.gripAtMax, this.psiNormalized);
  }

  get gripLabel() {
    return this.gripScale.toFixed(2);
  }

  get modeSummary() {
    return `${this.modeConfig.label} · ${this.modeConfig.note} · ${this.topSpeedKmh} KM/H`;
  }

  get diffSummary() {
    if (this.frontLocked && this.rearLocked) return "F+R LOCKED";
    if (this.frontLocked) return "FRONT LOCKED";
    if (this.rearLocked) return "REAR LOCKED";
    return "OPEN DIFFS";
  }

  // ------------------------------------------------------------------
  // Per-fixed-step force model
  // ------------------------------------------------------------------
  update(dt, input, vehicle, planeForward) {
    const wheels = vehicle.raycastVehicle?.wheelInfos;
    const body = vehicle.body;
    if (!wheels || !body) return;

    const mode = this.modeConfig;
    const psi = DRIVETRAIN.psi;
    this.frictionSlip = this.gripScale;
    this.steerScale = clamp(
      1 -
        psi.steeringPenalty * (1 - this.psiNormalized) -
        (this.frontLocked ? DRIVETRAIN.frontLockSteerPenalty : 0),
      0.55,
      1,
    );
    this.rollingResistance = lerp(
      psi.rollingResistanceAtMax,
      psi.rollingResistanceAtMax + psi.rollingResistanceRange,
      1 - this.psiNormalized,
    );
    this.lastThrottle = input.throttle;

    // Per-wheel surface sampling drives grip, sinkage and rolling drag. Water
    // is sampled at the tyre contact point, so a wheel only feels the river
    // once it actually reaches the submerged bed.
    let contactCount = 0;
    let dragSum = 0;
    let sinkSum = 0;
    let waterDepth = 0;
    let mudCount = 0;
    let rockCount = 0;
    let waterCount = 0;
    for (let index = 0; index < wheels.length; index += 1) {
      const wheel = wheels[index];
      const hit = wheel.raycastResult?.hitPointWorld;
      let surface = SURFACES.DIRT;
      if (this.terrain && wheel.isInContact && hit) {
        surface = this.terrain.getSurfaceAt(hit.x, hit.z, this.psi);
      }
      this.wheelSurface[index] = surface;
      wheel.frictionSlip = this.frictionSlip * surface.gripFactor;
      if (!wheel.isInContact) continue;
      contactCount += 1;
      dragSum += surface.rollingDrag;
      sinkSum += surface.sinkOffset;
      if (surface.surfaceType === "WATER") {
        waterCount += 1;
        waterDepth = Math.max(waterDepth, surface.waterDepth);
      } else if (surface.surfaceType === "MUD") {
        mudCount += 1;
      } else if (surface.surfaceType === "ROCK") {
        rockCount += 1;
      }
    }

    const centerSurface = this.terrain
      ? this.terrain.getSurfaceAt(vehicle.body.position.x, vehicle.body.position.z, this.psi)
      : SURFACES.DIRT;
    this.centerSurface = centerSurface;
    if (centerSurface.surfaceType === "WATER") {
      waterDepth = Math.max(waterDepth, centerSurface.waterDepth);
    }
    this.currentSurface = waterCount > 0
      ? SURFACES.WATER
      : mudCount > 0
        ? SURFACES.MUD
        : rockCount > 0
          ? SURFACES.ROCK
          : SURFACES.DIRT;
    this.surfaceRollingDrag = contactCount > 0
      ? dragSum / contactCount
      : this.currentSurface.rollingDrag;
    this.surfaceSink = contactCount > 0 ? sinkSum / contactCount : 0;
    this.waterDepth = waterDepth;

    if (this.terrain && waterDepth > 0.01) {
      const waterline = this.terrain.waterLevel;
      this.hoodSubmerged = waterline > vehicle.body.position.y + TERRAIN.hoodHeight;
      this.roofSubmerged = waterline > vehicle.body.position.y + TERRAIN.roofHeight;
      const mass = VEHICLE.mass;

      // Hydrodynamic drag is proportional to depth and acts on the whole hull.
      const drag = 0.22 * waterDepth;
      body.applyForce(
        new CANNON.Vec3(
          -body.velocity.x * mass * drag,
          0,
          -body.velocity.z * mass * drag,
        ),
      );

      // Displacement never exceeds roughly half the vehicle weight, so a deep
      // ford lightens the truck and slows the sink rate without letting it
      // float away downstream.
      const displacement = clamp(waterDepth / 2.4, 0, 0.95);
      body.applyForce(
        new CANNON.Vec3(
          0,
          mass * 9.81 * 0.55 * displacement - body.velocity.y * mass * drag * 0.8,
          0,
        ),
      );
    } else {
      this.hoodSubmerged = false;
      this.roofSubmerged = false;
    }

    const speed = vehicle.forwardSpeed;
    const speedAbs = Math.abs(speed);
    const handbrakeAmount = clamp(input.handbrake ?? 0, 0, 1);
    const serviceBrake = input.brake > 0.01 && speed > 0.45;
    const reversing =
      input.brake > 0.01 &&
      !serviceBrake &&
      input.throttle < DRIVETRAIN.engineBrakeThrottleThreshold;

    let totalForce = 0;
    if (!serviceBrake) {
      if (reversing) {
        const reverseCap = mode.reverseSpeedKmh / 3.6;
        const reverseFade = clamp(
          1 - Math.pow(speedAbs / Math.max(reverseCap, 0.5), 3),
          0,
          1,
        );
        totalForce =
          -VEHICLE.mass *
          DRIVETRAIN.reverseAcceleration *
          mode.torqueMultiplier *
          reverseFade *
          input.brake;
      } else if (input.throttle > 0.001) {
        const cap = mode.topSpeedKmh / 3.6;
        const speedRatio = clamp(Math.max(speed, 0) / cap, 0, 1);
        const torque = sampleTorqueCurve(DRIVETRAIN.torqueCurve, speedRatio);
        // A narrow governor closes the last few percent of the gear's speed
        // range. Unlike a cubic engine fade it overcomes chassis damping and
        // tyre rolling resistance, so each range actually reaches its cap.
        const governor = clamp(
          (cap - Math.max(speed, 0)) / (cap * DRIVETRAIN.governorBand),
          0,
          1,
        );
        totalForce =
          VEHICLE.mass *
          DRIVETRAIN.baseAcceleration *
          mode.torqueMultiplier *
          torque *
          governor *
          input.throttle;
      }
    }

    // Fuel starvation, body damage and limp mode scale the engine's available
    // torque without touching the winch, which is separately electric. A
    // handbrake also cuts most drive torque so the locked rear axle cannot
    // simply drag the truck through its own brake.
    totalForce *= vehicle.torqueScale ?? 1;
    totalForce *= 1 - handbrakeAmount * DRIVETRAIN.handbrakeDriveCut;

    this.totalDriveForce = totalForce;
    this.reversing = reversing;
    this.handbrakeAmount = handbrakeAmount;

    const frontForce = mode.frontDrive ? totalForce * 0.5 : 0;
    const rearForce = totalForce - frontForce;
    this.axleForce.front = frontForce;
    this.axleForce.rear = rearForce;

    this.#distributeAxle(wheels, 0, 1, frontForce, this.frontLocked);
    this.#distributeAxle(wheels, 2, 3, rearForce, this.rearLocked);

    // Service brake: convert the desired deceleration into a per-wheel impulse.
    // The handbrake adds a stronger impulse to the rear axle only; using max()
    // rather than addition keeps a foot+hand brake application from locking the
    // simulation with an excessive combined impulse.
    const brakeImpulse = serviceBrake
      ? (VEHICLE.mass * DRIVETRAIN.brakeDeceleration * dt * input.brake) / 4
      : 0;
    const handbrakeImpulse =
      (VEHICLE.mass *
        DRIVETRAIN.handbrakeDeceleration *
        dt *
        handbrakeAmount) /
      2;
    this.serviceBrake = brakeImpulse;
    this.handbrakeBrake = handbrakeImpulse;

    for (let i = 0; i < wheels.length; i += 1) {
      const wheel = wheels[i];
      wheel.brake =
        i >= 2 ? Math.max(brakeImpulse, handbrakeImpulse) : brakeImpulse;
      wheel.engineForce = serviceBrake ? 0 : this.wheelForce[i];
      this.wheelTorque[i] = wheel.engineForce * VEHICLE.wheelRadius;
      this.wheelSlip[i] = Boolean(wheel.sliding);
    }

    // Average tyre slip drives the surface-noise layer. Cannon exposes
    // `skidInfo` as 1 when the contact is gripping and lower as the tyre
    // breaks traction, so the inverse is a handy 0–1 slip amount.
    let slipSum = 0;
    let slipCount = 0;
    let slippingWheels = 0;
    for (const wheel of wheels) {
      if (!wheel.isInContact) continue;
      const skid = Number.isFinite(wheel.skidInfo)
        ? clamp(wheel.skidInfo, 0, 1)
        : 1;
      const slip = 1 - skid;
      slipSum += slip;
      slipCount += 1;
      if (slip > 0.22 || wheel.sliding) slippingWheels += 1;
    }
    this.averageWheelSlip = slipCount > 0 ? slipSum / slipCount : 0;
    this.slippingWheels = slippingWheels;

    // Simulated tachometer: wheel speed times the selected range's rpm-per-km/h,
    // plus a little free revving under throttle. A stalled tank drops to zero.
    const engineInput = Math.max(
      input.throttle,
      reversing ? input.brake : 0,
    );
    const speedKmh = Math.abs(vehicle.forwardSpeed) * 3.6;
    const speedFraction = clamp(
      speedKmh / Math.max(mode.topSpeedKmh, 1),
      0,
      1,
    );
    const freeRev =
      ENGINE.freeRevRpm * engineInput * (1 - speedFraction);
    const targetRpm = vehicle.outOfFuel
      ? 0
      : clamp(
        ENGINE.idleRpm + speedKmh * mode.rpmPerKmh + freeRev,
        ENGINE.idleRpm,
        ENGINE.redlineRpm,
      );
    this.engineRpm = lerp(
      this.engineRpm,
      targetRpm,
      clamp(ENGINE.smoothing * dt, 0, 1),
    );

    // Engine braking only bites off-throttle. In 4L it is deliberately strong
    // enough to hold a crawl on a descent without touching the brake pedal.
    const offThrottle =
      input.throttle < DRIVETRAIN.engineBrakeThrottleThreshold &&
      input.brake < 0.01;
    const engineBrakeDecel =
      offThrottle && speedAbs > 0.35 ? mode.engineBrake : 0;
    this.engineBrake = engineBrakeDecel;
    this.lowRangeBraking =
      this.mode === "4L" && engineBrakeDecel > 0 && offThrottle;

    if (vehicle.isGrounded && speedAbs > 0.04) {
      const resistance =
        this.rollingResistance + this.surfaceRollingDrag + engineBrakeDecel;
      if (resistance > 0.001) {
        const magnitude = VEHICLE.mass * resistance;
        const direction = speed >= 0 ? -1 : 1;
        resistanceForce.set(
          planeForward.x * magnitude * direction,
          0,
          planeForward.z * magnitude * direction,
        );
        body.applyForce(resistanceForce);
      }
    }
  }

  #distributeAxle(wheels, a, b, axleForce, locked) {
    const wheelA = wheels[a];
    const wheelB = wheels[b];

    if (locked || Math.abs(axleForce) < 0.001) {
      this.wheelForce[a] = axleForce * 0.5;
      this.wheelForce[b] = axleForce * 0.5;
      return;
    }

    const loadA = wheelA.isInContact ? Math.max(wheelA.suspensionForce, 0) : 0;
    const loadB = wheelB.isInContact ? Math.max(wheelB.suspensionForce, 0) : 0;
    const totalLoad = loadA + loadB;

    if (totalLoad < 1) {
      this.wheelForce[a] = axleForce * 0.5;
      this.wheelForce[b] = axleForce * 0.5;
      return;
    }

    // Caricatured open diff: the lighter (or airborne) wheel receives up to
    // 90% of the axle torque, while the loaded wheel gets the remaining 10%.
    const bias = Math.abs(loadA - loadB) / totalLoad;
    const lighterShare =
      0.5 + (DRIVETRAIN.openDiffUnloadedShare - 0.5) * bias;
    const aShare = loadA <= loadB ? lighterShare : 1 - lighterShare;
    this.wheelForce[a] = axleForce * aShare;
    this.wheelForce[b] = axleForce * (1 - aShare);
  }

  getWheelTelemetry(vehicle) {
    const wheels = vehicle.raycastVehicle?.wheelInfos ?? [];
    return WHEEL_LAYOUT.map((layout, index) => {
      const wheel = wheels[index];
      if (!wheel) {
        return {
          ...layout,
          contact: false,
          compression: 0,
          torque: 0,
          slip: false,
        };
      }
      const compression = clamp(
        (wheel.suspensionRestLength - wheel.suspensionLength) /
          Math.max(wheel.maxSuspensionTravel, 0.001),
        0,
        1,
      );
      return {
        ...layout,
        contact: wheel.isInContact,
        compression,
        torque: this.wheelTorque[index],
        slip: Boolean(wheel.sliding),
      };
    });
  }
}

export { WHEEL_LAYOUT };
