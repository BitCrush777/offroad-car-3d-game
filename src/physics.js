import * as CANNON from "cannon-es";
import {
  PHYSICS,
  COLLISION_GROUP,
  VEHICLE,
} from "./config.js";

const UP = new CANNON.Vec3(0, 1, 0);

/**
 * Owns the Cannon world and the deterministic fixed-step accumulator.
 * Gameplay never advances physics directly; main calls physics.step(...)
 * and receives one callback per 1/60 s simulation tick.
 */
export class PhysicsWorld {
  constructor() {
    this.world = new CANNON.World({
      gravity: new CANNON.Vec3(0, PHYSICS.gravity, 0),
      allowSleep: false,
    });
    this.world.broadphase = new CANNON.SAPBroadphase(this.world);
    this.world.solver.iterations = PHYSICS.solverIterations;
    this.world.solver.tolerance = PHYSICS.solverTolerance;
    this.world.defaultContactMaterial.friction = PHYSICS.defaultFriction;
    this.world.defaultContactMaterial.restitution = PHYSICS.defaultRestitution;

    this.envMaterial = new CANNON.Material("environment");
    this.vehicleMaterial = new CANNON.Material("vehicle");

    this.world.addContactMaterial(
      new CANNON.ContactMaterial(this.vehicleMaterial, this.envMaterial, {
        friction: PHYSICS.vehicleFriction,
        restitution: PHYSICS.vehicleRestitution,
        contactEquationStiffness: PHYSICS.contactEquationStiffness,
        contactEquationRelaxation: PHYSICS.contactEquationRelaxation,
        frictionEquationStiffness: 1e8,
        frictionEquationRelaxation: 3,
      }),
    );

    this.accumulator = 0;
    this.fixedStep = PHYSICS.fixedStep;
    this.maxSubSteps = PHYSICS.maxSubSteps;
    this.maxFrameDelta = PHYSICS.maxFrameDelta;
    this.simulatedTime = 0;
    this.lastStepCount = 0;
  }

  /** Drop any accumulated sub-step debt after a pause, tab switch, or restart. */
  resetClock() {
    this.accumulator = 0;
    this.lastStepCount = 0;
  }

  /**
   * Fixed-timestep accumulator. Frame delta is clamped so a background tab,
   * breakpoint, or long frame can never inject a huge physics impulse.
   * `beforeStep(dt)` runs once for every simulated tick (vehicle + input logic).
   */
  step(frameDelta, beforeStep) {
    const safeDelta = Math.min(Math.max(frameDelta, 0), this.maxFrameDelta);
    this.accumulator += safeDelta;
    let steps = 0;

    while (this.accumulator >= this.fixedStep && steps < this.maxSubSteps) {
      beforeStep?.(this.fixedStep);
      // Cannon is advanced with an explicit fixed delta. Sub-stepping is
      // controlled above so the simulation deterministic at 60 Hz.
      this.world.step(this.fixedStep, this.fixedStep, 1);
      this.accumulator -= this.fixedStep;
      this.simulatedTime += this.fixedStep;
      steps += 1;
    }

    // Don't let a slow display accumulate a physics debt that needs a burst
    // of catch-up steps on the next frame.
    if (steps === this.maxSubSteps && this.accumulator >= this.fixedStep) {
      this.accumulator %= this.fixedStep;
    }

    this.lastStepCount = steps;
    return steps;
  }

  addStaticBox({
    position,
    halfExtents,
    quaternion,
    name = "obstacle",
    friction = PHYSICS.defaultFriction,
    restitution = PHYSICS.defaultRestitution,
  }) {
    const body = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.STATIC,
      material: this.envMaterial,
      collisionFilterGroup: COLLISION_GROUP.ENVIRONMENT,
      collisionFilterMask: COLLISION_GROUP.VEHICLE,
    });
    body.addShape(new CANNON.Box(new CANNON.Vec3(...halfExtents)));
    body.position.set(position.x, position.y, position.z);
    if (quaternion) {
      body.quaternion.set(quaternion.x, quaternion.y, quaternion.z, quaternion.w);
    }
    body.name = name;
    // Each static obstacle may have slightly different surface grip.
    body.material = this.envMaterial;
    this.world.addBody(body);
    body.userData = { friction, restitution };
    return body;
  }

  /**
   * Low trapezoidal mound with vertical sides and a flat top. Used by the
   * cross-axle articulation course so each wheel climbs a short, consistent
   * ramp instead of a vertical box edge.
   */
  addStaticMound({
    position,
    width,
    length,
    height,
    topLength = length * 0.38,
    name = "mound",
  }) {
    const w = width / 2;
    const l = length / 2;
    const t = Math.min(topLength / 2, l * 0.9);
    const h = height / 2;
    const vertices = [
      new CANNON.Vec3(-w, -h, l),
      new CANNON.Vec3(w, -h, l),
      new CANNON.Vec3(w, -h, -l),
      new CANNON.Vec3(-w, -h, -l),
      new CANNON.Vec3(-w, h, t),
      new CANNON.Vec3(w, h, t),
      new CANNON.Vec3(w, h, -t),
      new CANNON.Vec3(-w, h, -t),
    ];
    const faces = [
      [0, 3, 2, 1], // underside
      [0, 1, 5, 4], // approach slope
      [2, 3, 7, 6], // departure slope
      [4, 5, 6, 7], // flat crest
      [0, 4, 7, 3], // left side
      [1, 2, 6, 5], // right side
    ];
    const body = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.STATIC,
      material: this.envMaterial,
      collisionFilterGroup: COLLISION_GROUP.ENVIRONMENT,
      collisionFilterMask: COLLISION_GROUP.VEHICLE,
    });
    body.addShape(new CANNON.ConvexPolyhedron({ vertices, faces }));
    body.position.set(position.x, position.y + h, position.z);
    body.name = name;
    body.userData = { friction: 0.9, restitution: 0 };
    this.world.addBody(body);
    return body;
  }

  addStaticSphere({
    position,
    radius,
    name = "boulder",
    friction = PHYSICS.defaultFriction,
  }) {
    const body = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.STATIC,
      material: this.envMaterial,
      collisionFilterGroup: COLLISION_GROUP.ENVIRONMENT,
      collisionFilterMask: COLLISION_GROUP.VEHICLE,
    });
    body.addShape(new CANNON.Sphere(radius));
    body.position.set(position.x, position.y, position.z);
    body.name = name;
    body.userData = { friction, restitution: 0 };
    this.world.addBody(body);
    return body;
  }

  addStaticCylinder({
    position,
    radius,
    height,
    rotation,
    name = "obstacle",
  }) {
    const body = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.STATIC,
      material: this.envMaterial,
      collisionFilterGroup: COLLISION_GROUP.ENVIRONMENT,
      collisionFilterMask: COLLISION_GROUP.VEHICLE,
    });
    // cannon-es cylinders are built around the local Y axis.
    body.addShape(new CANNON.Cylinder(radius, radius, height, 12));
    body.position.set(position.x, position.y, position.z);
    if (rotation) body.quaternion.copy(rotation);
    body.name = name;
    this.world.addBody(body);
    return body;
  }

  /**
   * Solid triangular wedge with the deck rising toward local -Z, matching the
   * timber ramps. Modelling the whole ramp as one convex body gives the deck,
   * its side faces and the retaining wall real collision instead of a thin,
   * pass-through board.
   */
  addStaticWedge({ position, width, run, height, name = "ramp" }) {
    const w = width / 2;
    const h = height / 3;
    // Vertices are relative to the wedge centroid, not the bounding-box
    // centre. Cannon expects the shape origin to sit inside the hull; the
    // bounding-box centre lies exactly on the sloped face.
    const vertices = [
      new CANNON.Vec3(-w, -h, (2 * run) / 3), // 0 front bottom left
      new CANNON.Vec3(w, -h, (2 * run) / 3), // 1 front bottom right
      new CANNON.Vec3(w, -h, -run / 3), // 2 back bottom right
      new CANNON.Vec3(-w, -h, -run / 3), // 3 back bottom left
      new CANNON.Vec3(-w, 2 * h, -run / 3), // 4 back top left
      new CANNON.Vec3(w, 2 * h, -run / 3), // 5 back top right
    ];
    const faces = [
      [0, 3, 2, 1], // underside
      [0, 1, 5, 4], // sloped deck
      [4, 5, 2, 3], // retaining wall
      [0, 4, 3], // left side
      [1, 2, 5], // right side
    ];
    const body = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.STATIC,
      material: this.envMaterial,
      collisionFilterGroup: COLLISION_GROUP.ENVIRONMENT,
      collisionFilterMask: COLLISION_GROUP.VEHICLE,
    });
    body.addShape(new CANNON.ConvexPolyhedron({ vertices, faces }));
    body.position.set(position.x, position.y + height / 3, position.z - run / 6);
    body.name = name;
    body.userData = { friction: 0.85, restitution: 0 };
    this.world.addBody(body);
    return body;
  }

  createVehicleBody() {
    const body = new CANNON.Body({
      mass: VEHICLE.mass,
      material: this.vehicleMaterial,
      linearDamping: VEHICLE.linearDamping,
      angularDamping: VEHICLE.angularDamping,
      allowSleep: false,
      collisionFilterGroup: COLLISION_GROUP.VEHICLE,
      collisionFilterMask: COLLISION_GROUP.ENVIRONMENT,
    });
    body.updateMassProperties();
    return body;
  }

  raycastGround(from, to, result) {
    return this.world.raycastClosest(
      from,
      to,
      {
        collisionFilterMask: COLLISION_GROUP.ENVIRONMENT,
        collisionFilterGroup: COLLISION_GROUP.VEHICLE,
        skipBackfaces: true,
      },
      result,
    );
  }

  get isReady() {
    return Boolean(this.world);
  }
}

export { CANNON, UP };
