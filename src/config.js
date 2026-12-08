/**
 * Central tuning + device budget for the Phase 3 Munja Trail expedition.
 * Every gameplay module imports here instead of hard-coding magic numbers.
 */

const MAX_TOUCH_POINTS = navigator.maxTouchPoints ?? 0;
const SHORT_VIEWPORT = window.innerWidth < 900;
const COARSE_POINTER = window.matchMedia?.("(pointer: coarse)").matches ?? false;

export const DEVICE = {
  profile: MAX_TOUCH_POINTS > 0 || SHORT_VIEWPORT ? "mobile" : "desktop",
  isMobile: MAX_TOUCH_POINTS > 0 || SHORT_VIEWPORT,
  isTouch: MAX_TOUCH_POINTS > 0 || COARSE_POINTER,
};

export const GRAPHICS = {
  quality: "AUTO",
  maxPixelRatio: DEVICE.isMobile ? 1.5 : 2,
  antialias: !DEVICE.isMobile,
  shadows: true,
  shadowMapSize: DEVICE.isMobile ? 1024 : 2048,
  shadowExtent: 28,
  shadowNear: 1,
  shadowFar: 90,
  anisotropy: DEVICE.isMobile ? 4 : 8,
  wheelSegments: DEVICE.isMobile ? 12 : 18,
  fogColor: 0xc6b596,
  skyTop: 0x7294aa,
  skyHorizon: 0xe8cfab,
  sunColor: 0xffd7a0,
  groundColor: 0x8a7254,
  exposure: 1.12,
  // Procedural texture resolution per tier
  textureSize: DEVICE.isMobile ? 256 : 512,
  // Post-processing (HIGH only)
  bloomStrength: 0.25,
  bloomThreshold: 0.88,
  bloomRadius: 0.4,
  // Instanced grass density
  grassCount: DEVICE.isMobile ? 800 : 1200,
  grassEnabled: !DEVICE.isMobile || false, // AUTO enables on desktop only by default
  // IBL environment intensity
  envIntensity: 0.75,
  // Shadow map type (PCFSoftShadowMap removed in r158+, use VSMShadowMap or PCFShadowMap with radius)
  shadowType: "PCF",
};

/**
 * Phase 6 live render tiers. AUTO resolves against the detected device at
 * import time; LOW drops the directional shadow pass entirely in favour of a
 * contact blob, while HIGH asks for softer 2048px shadows and the full particle
 * pool. Every tier can be applied at runtime without rebuilding the scene.
 */
export const GRAPHICS_PRESETS = {
  LOW: {
    tier: "LOW",
    label: "LOW",
    note: "Battery saver · 1.0 DPR · contact shadow · 45 particles · no IBL · no grass",
    pixelRatio: 1,
    shadows: false,
    shadowMapSize: 1024,
    shadowExtent: 20,
    particles: 45,
    shadowRadius: 2,
    contactShadow: true,
    textureSize: 256,
    envIntensity: 0,
    grassEnabled: false,
    grassCount: 0,
    bloomEnabled: false,
  },
  AUTO: {
    tier: "AUTO",
    label: "AUTO",
    note: DEVICE.isMobile
      ? "Phone tuned · 1.5 DPR · 1024px shadows · 90–250 particles · IBL · wet mud"
      : "Desktop tuned · 2.0 DPR · 2048px shadows · 250 particles · IBL · grass",
    pixelRatio: DEVICE.isMobile ? 1.5 : 2,
    shadows: true,
    shadowMapSize: DEVICE.isMobile ? 1024 : 2048,
    shadowExtent: DEVICE.isMobile ? 22 : 28,
    particles: DEVICE.isMobile ? 90 : 250,
    shadowRadius: DEVICE.isMobile ? 2 : 3,
    contactShadow: false,
    textureSize: DEVICE.isMobile ? 256 : 512,
    envIntensity: 0.75,
    grassEnabled: !DEVICE.isMobile,
    grassCount: DEVICE.isMobile ? 0 : 1200,
    bloomEnabled: false,
  },
  HIGH: {
    tier: "HIGH",
    label: "HIGH",
    note: "Flagship · 2.0 DPR · soft 2048px shadows · 300 particles · IBL · grass · bloom",
    pixelRatio: 2,
    shadows: true,
    shadowMapSize: 2048,
    shadowExtent: 30,
    particles: 300,
    shadowRadius: 4,
    contactShadow: false,
    textureSize: 512,
    envIntensity: 0.75,
    grassEnabled: true,
    grassCount: 1200,
    bloomEnabled: true,
  },
};

export const GRAPHICS_TIERS = Object.keys(GRAPHICS_PRESETS);

export function getGraphicsPreset(tier = GRAPHICS.quality) {
  return GRAPHICS_PRESETS[tier] ?? GRAPHICS_PRESETS.AUTO;
}

export const COLORS = {
  // Expedition wagon: olive drab clearcoat over satin charcoal trim.
  body: 0x3a4c32,
  bodyDark: 0x2b3a26,
  roof: 0x1c201e,
  trim: 0x1c201e,
  steel: 0x3b3d38,
  framework: 0x171915,
  glass: 0x091014,
  tire: 0x111111,
  rim: 0x26292c,
  hub: 0x3a3b34,
  light: 0xfff2d4,
  redLight: 0xc43a24,
  amberLight: 0xe0902f,
  canvas: 0x6f6a50,
  gearTan: 0x9b8a63,
  jerryRed: 0x913a29,
  jerryYellow: 0xc3a13d,
  // Trail materials.
  wood: 0x8f633c,
  concrete: 0xa69b87,
  speedBump: 0xdebf55,
  dirt: 0x807056,
  mud: 0x3d3327,
  granite: 0x76746b,
  moss: 0x5b6b3e,
  water: 0x355f63,
};

/** Phase 6 garage presets. The paint hex is the live truck body material. */
export const PAINT_PRESETS = [
  {
    id: "olive",
    label: "Olive Drab",
    swatch: "#3a4c32",
    hex: 0x3a4c32,
  },
  {
    id: "tan",
    label: "Desert Tan",
    swatch: "#a18458",
    hex: 0xa18458,
  },
  {
    id: "charcoal",
    label: "Slate Charcoal",
    swatch: "#41484d",
    hex: 0x41484d,
  },
];

export function getPaintPreset(id) {
  return PAINT_PRESETS.find((preset) => preset.id === id) ?? PAINT_PRESETS[0];
}

/**
 * Run statistics are initialised once per trail attempt and mutated by the
 * menu/main loop. Keeping the shape here stops HUD and summary code drifting.
 */
export const RUN_STATS_DEFAULTS = Object.freeze({
  elapsedTime: 0,
  winchCount: 0,
  checkpointReached: 0,
});

export function createRunStats() {
  return { ...RUN_STATS_DEFAULTS };
}

export const COLLISION_GROUP = {
  ENVIRONMENT: 1,
  VEHICLE: 2,
};

export const PHYSICS = {
  fixedStep: 1 / 60,
  maxSubSteps: 3,
  maxFrameDelta: 0.05,
  gravity: -19.62,
  solverIterations: 14,
  solverTolerance: 0.001,
  defaultFriction: 0.55,
  defaultRestitution: 0.03,
  // Wheel grip now comes from the RaycastVehicle friction model. The chassis
  // itself stays frictionless so body panels can scrape without wedging the
  // truck against a ramp like a four-wheeled brick.
  vehicleFriction: 0,
  vehicleRestitution: 0.02,
  contactEquationStiffness: 1e8,
  contactEquationRelaxation: 3,
};

export const VEHICLE = {
  mass: 1800,
  wheelRadius: 0.48,
  wheelWidth: 0.38,
  wheelBase: 2.68,
  trackWidth: 2.02,
  // Visual wheel centres in the body/accessory model. The suspension mounts
  // sit near the frame so the static ride height lands the tyres in the arches.
  wheelLocalY: -0.35,
  wheelConnectionY: -0.045,
  chassisSpawnLift: 0.86,
  // Linear damping acts as aero drag. Keep it low so the transfer-case top
  // speeds are governed by gearing, not by the chassis body damping.
  linearDamping: 0.05,
  angularDamping: 0.62,
  maxSteerAngle: 0.56,
  highSpeedSteerFactor: 0.58,
  visualSteer: 0.34,
  visualLean: 0.036,
  visualPitch: 0.022,
  resetClearance: 0.12,
  spawn: { x: 0, z: 104 },
};

/**
 * Exact long-travel coil tuning for the four independent RaycastVehicle wheels.
 * Cannon treats stiffness and damping as per-chassis-mass coefficients, so the
 * values are intentionally large relative to a physical spring rate.
 */
export const SUSPENSION = {
  restLength: 0.48,
  travel: 0.42,
  stiffness: 28,
  dampingCompression: 3.8,
  dampingRelaxation: 4.5,
  rollInfluence: 0.18,
};

/**
 * Mechanical transfer case, diff locks, tyre pressure, and torque curve.
 * Speeds are the practical wide-open-throttle caps for each gear.
 */
export const DRIVETRAIN = {
  defaultMode: "4H",
  modeOrder: ["2H", "4H", "4L"],
  modes: {
    "2H": {
      label: "2H",
      note: "REAR DRIVE",
      torqueMultiplier: 1.0,
      topSpeedKmh: 55,
      reverseSpeedKmh: 22,
      // Engine rpm added per km/h of wheel speed. Each range reaches redline at
      // its rated cap, so 4L sounds busy at a crawl and 2H is lazy on the road.
      rpmPerKmh: 68.18,
      frontDrive: false,
      engineBrake: 0.45,
    },
    "4H": {
      label: "4H",
      note: "50 / 50",
      torqueMultiplier: 1.35,
      topSpeedKmh: 38,
      reverseSpeedKmh: 14,
      rpmPerKmh: 98.68,
      frontDrive: true,
      engineBrake: 1.0,
    },
    "4L": {
      label: "4L",
      note: "50 / 50 CRAWL",
      torqueMultiplier: 2.8,
      topSpeedKmh: 16,
      reverseSpeedKmh: 7,
      rpmPerKmh: 234.38,
      frontDrive: true,
      engineBrake: 3.2,
    },
  },
  baseAcceleration: 6.2,
  reverseAcceleration: 4.6,
  brakeDeceleration: 8.5,
  // Rear-axle parking brake. Stronger than the service brake and applied only
  // to the rear wheels, so holding it at speed locks the tail and lets the rig
  // rotate instead of stopping dead like a four-wheel brake pedal.
  handbrakeDeceleration: 17.5,
  handbrakeDriveCut: 0.9,
  // Fraction of a gear's top speed used by the throttle governor to fade
  // engine force to zero at the rated cap.
  governorBand: 0.06,
  // Normalised engine torque against wheel-speed / gear-cap. The top-speed
  // governor supplies the hard cap; this curve shapes the mid-range pull.
  torqueCurve: [
    { speed: 0, torque: 0.86 },
    { speed: 0.18, torque: 1.0 },
    { speed: 0.45, torque: 0.96 },
    { speed: 0.72, torque: 0.82 },
    { speed: 0.9, torque: 0.58 },
    { speed: 1, torque: 0.34 },
  ],
  engineBrakeThrottleThreshold: 0.05,
  openDiffUnloadedShare: 0.9,
  frontLockSteerPenalty: 0.12,
  psi: {
    min: 10,
    max: 32,
    default: 28,
    step: 4,
    gripAtMin: 3.1,
    gripAtMax: 1.6,
    steeringPenalty: 0.25,
    rollingResistanceAtMax: 0.1,
    rollingResistanceRange: 0.45,
  },
};

/**
 * Phase 2 crawler course dimensions. Each obstacle sits beside the timber
 * ramps rather than interrupting their approach lines.
 */
export const CRAWLER = {
  articulation: {
    x: -27,
    z: 3.2,
    width: 6.4,
    padWidth: 3.2,
    padLength: 2.15,
    height: 0.45,
    spacing: 2.4,
    count: 4,
  },
  granite: {
    x: 29.5,
    z: 7.4,
    width: 5.2,
    ledgeHeight: 0.25,
    ledgeRun: 0.357,
    steps: 7,
    topDepth: 3.4,
  },
  camber: {
    x: 9.5,
    z: 22,
    width: 6.0,
    depth: 11,
    angleDegrees: 25,
  },
};

/**
 * Phase 3 heightfield and trail dimensions. The heightfield uses 128 samples
 * per side (127 cells), so the collider element size and the render mesh
 * spacing share exactly the same 1.8898 m grid.
 */
export const TERRAIN = {
  size: 240,
  resolution: 128,
  elementSize: 240 / 127,
  waterLevel: -0.95,
  riverCenterZ: -8,
  riverHalfWidth: 10,
  riverBed: -2.95,
  deepChannel: { x: -6, z: -8, radius: 7.5, extraDepth: 1.15 },
  hoodHeight: 0.9,
  roofHeight: 1.45,
  trailStartZ: 106,
};

/** Surface handling returned by Terrain.getSurfaceAt(). */
export const SURFACES = {
  DIRT: {
    surfaceType: "DIRT",
    label: "PACKED DIRT",
    gripFactor: 1,
    rollingDrag: 0.04,
    sinkOffset: 0,
  },
  ROCK: {
    surfaceType: "ROCK",
    label: "GRANITE ROCK",
    gripFactor: 1,
    rollingDrag: 0.02,
    sinkOffset: 0,
  },
  MUD: {
    surfaceType: "MUD",
    label: "DEEP MUD",
    gripFactor: 0.65,
    rollingDrag: 0.38,
    sinkOffset: 0.14,
  },
  WATER: {
    surfaceType: "WATER",
    label: "RIVER CROSSING",
    gripFactor: 0.62,
    rollingDrag: 0.22,
    sinkOffset: 0,
  },
};

/** Pooled tyre-spray particle budget. Mobile keeps a much smaller pool. */
export const PARTICLES = {
  desktopCap: 250,
  mobileCap: 90,
  lowCap: 45,
  highCap: 300,
  dustColor: 0xb89a72,
  mudColor: 0x3d3126,
  waterColor: 0xa9c7c6,
};

export const CAMERA = {
  fov: DEVICE.isMobile ? 67 : 60,
  near: 0.1,
  far: 520,
  distance: DEVICE.isMobile ? 9.2 : 8.4,
  minDistance: 5.2,
  maxDistance: 18,
  pitch: 0.34,
  minPitch: 0.11,
  maxPitch: 1.02,
  orbitSensitivity: 0.0052,
  pitchSensitivity: 0.0036,
  zoomSensitivity: 0.0022,
  positionLambda: 7.5,
  lookLambda: 11,
  orbitReturnLambda: 1.9,
  orbitReturnSpeed: 2.2,
  collisionClearance: 0.55,
};

/**
 * Phase 4 winch recovery. The cable is a velocity-servo with a hard tension
 * clamp so it can drag the truck out of a ford without behaving like a rocket.
 */
export const WINCH = {
  range: 25,
  hitRadius: 1.4,
  tapMaxTravel: 12,
  tapMaxDuration: 220,
  stopDistance: 2.5,
  // The last few metres are a controlled approach: the reel speed tapers with
  // remaining cable, and a cable-axis brake bleeds momentum so the truck noses
  // up to the anchor instead of coasting into it.
  stopApproachWindow: 2.2,
  stopApproachGain: 1.6,
  stopBrakeForce: 30_000,
  autoDetachDistance: 28,
  cableRadius: 0.018,
  cableSegments: 6,
  reelSpeed: 3,
  tensionGain: 6,
  maxTension: 26_000,
  liftForce: 2_600,
  ringInner: 0.44,
  ringOuter: 0.58,
  ringOpacity: 0.68,
  nearestRingScale: 1.22,
  // While reeling with no driver steering input, the cable is allowed to pull
  // the front wheels toward the anchor, just as a real line would caster the
  // steering when the wheel is not held. Without this a pure sideways pull
  // stalls against four loaded tyres instead of dragging the truck free.
  autoSteerInputCutoff: 0.16,
  autoSteerMaxAngle: 0.5,
};

/**
 * Phase 4 endurance systems. Fuel is a percentage tank, durability is a
 * percentage health pool; both are deliberately readable rather than a
 * hardcore simulation. A heavy-throttle 4L pull burns ~1.4x the same pull in
 * 2H, matching the transfer case's load feel without draining in seconds.
 */
export const RESOURCE = {
  max: 100,
  idleFuelBurnPerSecond: 0.008,
  throttleFuelBurnPerSecond: 0.24,
  drivetrainLoadScale: 0.2,
  serviceRatePerSecond: 25,
  serviceSpeedKmh: 3,
  serviceZonePadding: 1,
  roofDamagePerSecond: 1.6,
  impactVelocityThreshold: 5.5,
  impactDamageScale: 2,
  impactDamageMax: 32,
  damagedThreshold: 50,
  limpThreshold: 15,
  damagedTorqueScale: 0.8,
  limpTorqueScale: 0.4,
  steeringPull: 0.045,
  lowFuelThreshold: 20,
};

export const HUD = {
  fpsIntervalMs: 280,
  speedSmoothing: 0.22,
};

/**
 * Phase 5 simulated engine. The tachometer and procedural audio share this one
 * idle/redline pair: the drivetrain maps wheel speed + transfer-case ratio into
 * rpm, while audio maps the same normalised value into its firing frequency.
 */
export const ENGINE = {
  idleRpm: 750,
  redlineRpm: 4500,
  // Free revving at a standstill; fades out as wheel speed approaches the
  // selected range's cap so the tachometer tracks road speed under load.
  freeRevRpm: 850,
  smoothing: 7.5,
};

export const INCLINOMETER = {
  amberDeg: 25,
  redDeg: 35,
  smoothing: 9,
  // The little truck silhouette stops at 60° so it never flips inside the
  // compact gauge; the numeric readout still shows the true angle.
  maxGaugeDeg: 60,
};

/**
 * Zero-asset Web Audio tuning. Levels are deliberately low-headroom because
 * engine, tyres, winch, and one-shots share the same master compressor.
 */
export const AUDIO = {
  masterGain: 0.85,
  engineIdleHz: 32,
  engineRedlineHz: 135,
  engineCutoffIdle: 320,
  engineCutoffThrottle: 1_500,
  engineGainIdle: 0.052,
  engineGainThrottle: 0.12,
  engineGainLoad: 0.045,
  tireGainMax: 0.12,
  winchGain: 0.052,
  winchBaseHz: 165,
  winchTensionHz: 445,
  winchLfoHz: 7,
  winchLfoDepth: 7,
  airHissGain: 0.085,
  airHissDuration: 0.35,
  airHissHighpass: 2_350,
  impactGain: 0.34,
  impactNoiseGain: 0.2,
  smoothing: 0.07,
};

/** HTML5 Gamepad API mapping (standard layout). */
export const GAMEPAD = {
  steerDeadzone: 0.12,
  triggerDeadzone: 0.04,
  winchButton: 0,
  handbrakeButton: 1,
  cycleModeButton: 3,
};


export const ARENA = {
  size: TERRAIN.size,
  spawn: VEHICLE.spawn,
};

/** Utility used by input + camera for deterministic, frame-rate independent easing. */
export function damp(current, target, lambda, dt) {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}
