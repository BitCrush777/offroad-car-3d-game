import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import "./style.css";
import {
  GRAPHICS,
  DEVICE,
  CAMERA,
  RESOURCE,
  getGraphicsPreset,
} from "./config.js";
import { PhysicsWorld } from "./physics.js";
import { World } from "./world.js";
import { Vehicle } from "./vehicle.js";
import { InputManager } from "./input.js";
import { ChaseCamera } from "./camera.js";
import { GameUI } from "./ui.js";
import { Winch } from "./winch.js";
import { SoundEngine } from "./audio.js";
import { Menu } from "./menu.js";

function boot() {
  const app = document.querySelector("#app");

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      antialias: GRAPHICS.antialias,
      powerPreference: "high-performance",
      alpha: false,
      stencil: false,
    });
  } catch (error) {
    const loading = document.querySelector("#loading");
    loading.querySelector("p").textContent =
      "WebGL could not start. Please enable hardware acceleration and reload.";
    console.error("Unable to create WebGL renderer:", error);
    return;
  }

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, GRAPHICS.maxPixelRatio));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = GRAPHICS.exposure;
  renderer.shadowMap.enabled = GRAPHICS.shadows;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.domElement.id = "game-canvas";
  renderer.domElement.setAttribute("aria-label", "3D off-road 4x4 trail expedition");
  app.prepend(renderer.domElement);

  // Post-processing composer (only used on HIGH preset)
  let composer = null;
  let bloomPass = null;
  let outputPass = null;

  function createComposer() {
    if (composer) {
      composer.dispose();
    }
    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    bloomPass = new UnrealBloomPass(
      new THREE.Vector2(window.innerWidth, window.innerHeight),
      GRAPHICS.bloomStrength,
      GRAPHICS.bloomRadius,
      GRAPHICS.bloomThreshold
    );
    bloomPass.threshold = GRAPHICS.bloomThreshold;
    bloomPass.strength = GRAPHICS.bloomStrength;
    bloomPass.radius = GRAPHICS.bloomRadius;
    composer.addPass(bloomPass);
    outputPass = new OutputPass();
    composer.addPass(outputPass);
  }

  function disposeComposer() {
    if (composer) {
      composer.dispose();
      composer = null;
      bloomPass = null;
      outputPass = null;
    }
  }

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(
    CAMERA.fov,
    window.innerWidth / window.innerHeight,
    CAMERA.near,
    CAMERA.far,
  );

  const physics = new PhysicsWorld();
  const world = new World(scene, renderer, physics);
  const vehicle = new Vehicle(scene, physics);
  const drivetrain = vehicle.drivetrain;
  vehicle.terrain = world.terrain;
  drivetrain.setTerrain(world.terrain);
  const input = new InputManager(renderer.domElement, { drivetrain });
  const chaseCamera = new ChaseCamera(camera, vehicle, input);
  const audio = new SoundEngine();
  const ui = new GameUI(input, drivetrain, { audio });
  const menu = new Menu({ vehicle, audio, input });
  const winch = new Winch(
    scene,
    camera,
    vehicle,
    world.winchAnchors,
    renderer.domElement,
  );

  // The title screen owns the first interaction. Driving input stays gated
  // until DRIVE TRAIL is pressed, and the same gate pauses the rig behind the
  // summit, guide and graphics overlays.
  input.setActive(false);

  let renderPixelRatio = getGraphicsPreset(menu.quality).pixelRatio;
  world.applyGraphicsQuality(menu.quality);
  vehicle.applyGraphicsQuality(menu.quality);
  ui.setHeadlights(vehicle.headlightsOn);

  // Raw impact events are voiced by the synth; UI and damage logic stay
  // independent of the audio graph.
  vehicle.onImpact = (impact) => audio.playImpact(impact);

  // A keyboard PSI change is also a pneumatic event. The touch +/- buttons
  // call playAirHiss directly from the UI.
  input.addEventListener("drivetrainchange", (event) => {
    const code = event.detail?.code;
    if (
      code === "BracketLeft" ||
      code === "Minus" ||
      code === "NumpadSubtract"
    ) {
      audio.playAirHiss();
    }
  });

  input.addEventListener("winchtap", (event) => {
    winch.tryAttachFromScreen(event.detail.x, event.detail.y);
  });
  input.addEventListener("winchdetach", () => winch.detach());
  ui.addEventListener("winchdetach", () => winch.detach());
  input.addEventListener("toggleheadlights", () => {
    ui.setHeadlights(vehicle.toggleHeadlights());
  });

  let nextCheckpoint = 0;
  const spawnPose = () => {
    const respawn = world.checkpoints[0]?.respawn;
    return {
      x: respawn?.x ?? vehicle.body.position.x,
      z: respawn?.z ?? vehicle.body.position.z,
      dirX: respawn?.dirX ?? 0,
      dirZ: respawn?.dirZ ?? -1,
    };
  };
  let lastCheckpointPose = spawnPose();
  let wasWinchAttached = winch.attached;

  const resetChaseCamera = () => {
    chaseCamera.userPitch = CAMERA.pitch;
    chaseCamera.targetDistance = CAMERA.distance;
    chaseCamera.resetFraming();
    chaseCamera.snapToVehicle();
  };

  const respawnAtCheckpoint = () => {
    winch.detach();
    vehicle.resetUpright(false, lastCheckpointPose);
    chaseCamera.resetFraming();
  };
  ui.addEventListener("respawncheckpoint", respawnAtCheckpoint);

  const updateCheckpointState = () => {
    if (nextCheckpoint >= world.checkpoints.length) return;
    const checkpoint = world.checkpoints[nextCheckpoint];
    const distance = Math.hypot(
      vehicle.body.position.x - checkpoint.position.x,
      vehicle.body.position.z - checkpoint.position.z,
    );
    if (distance > checkpoint.radius) return;
    lastCheckpointPose = {
      x: checkpoint.respawn.x,
      z: checkpoint.respawn.z,
      dirX: checkpoint.respawn.dirX,
      dirZ: checkpoint.respawn.dirZ,
    };
    nextCheckpoint += 1;
    menu.setCheckpoint(nextCheckpoint);
    if (nextCheckpoint >= world.checkpoints.length) {
      menu.finishRun({
        fuel: vehicle.fuel,
        durability: vehicle.durability,
      });
    }
  };

  const isCheckpointServiceActive = () => {
    if (vehicle.getSpeedKmh() >= RESOURCE.serviceSpeedKmh) return false;
    const position = vehicle.body.position;
    return world.checkpoints.some((checkpoint) => {
      const distance = Math.hypot(
        position.x - checkpoint.position.x,
        position.z - checkpoint.position.z,
      );
      return distance <= checkpoint.radius + RESOURCE.serviceZonePadding;
    });
  };

  const getTrailState = (serviceActive) => {
    const total = world.checkpoints.length;
    const finished = nextCheckpoint >= total;
    const checkpoint = finished ? world.checkpoints[total - 1] : world.checkpoints[nextCheckpoint];
    const distance = finished
      ? 0
      : Math.hypot(
        vehicle.body.position.x - checkpoint.position.x,
        vehicle.body.position.z - checkpoint.position.z,
      );
    return {
      surface: drivetrain.currentSurface,
      rollingDrag: drivetrain.surfaceRollingDrag,
      waterDepth: drivetrain.waterDepth,
      hoodSubmerged: drivetrain.hoodSubmerged,
      roofSubmerged: drivetrain.roofSubmerged,
      serviceActive,
      checkpoint: {
        next: Math.min(nextCheckpoint + 1, total),
        total,
        distance,
        finished,
      },
    };
  };

  // Prime the camera at the actual truck pose rather than flying in from origin.
  vehicle.syncVisuals(0, input.state);
  chaseCamera.update(0);

  let lastFrameTime = performance.now();
  let titleOrbit = 0;
  let firstFrames = 0;
  let disposed = false;

  const syncInputGate = () => {
    const drive = menu.canDrive && !document.hidden;
    input.setActive(drive);
    if (drive) {
      physics.resetClock();
      lastFrameTime = performance.now();
    }
  };

  menu.addEventListener("start", () => {
    audio.unlock();
    nextCheckpoint = 0;
    lastCheckpointPose = spawnPose();
    wasWinchAttached = false;
    resetChaseCamera();
    physics.resetClock();
    lastFrameTime = performance.now();
  });

  menu.addEventListener("restart", () => {
    audio.unlock();
    winch.detach();
    vehicle.resetRunState();
    ui.setHeadlights(vehicle.headlightsOn);
    nextCheckpoint = 0;
    lastCheckpointPose = spawnPose();
    wasWinchAttached = false;
    ui.toggleSetup(false);
    resetChaseCamera();
    physics.resetClock();
    lastFrameTime = performance.now();
  });

  menu.addEventListener("freeroam", () => {
    physics.resetClock();
    lastFrameTime = performance.now();
  });

  menu.addEventListener("blockingchange", () => {
    syncInputGate();
  });

  menu.addEventListener("qualitychange", (event) => {
    const preset = world.applyGraphicsQuality(event.detail?.tier);
    vehicle.applyGraphicsQuality(preset.tier);
    renderPixelRatio = preset.pixelRatio;
    if (preset.bloomEnabled && !composer) {
      createComposer();
    } else if (!preset.bloomEnabled && composer) {
      disposeComposer();
    }
  });

  ui.addEventListener("openguide", () => menu.openGuide());
  ui.addEventListener("opengraphics", () => menu.openGraphics());

  const onResize = () => {
    const width = window.innerWidth;
    const height = window.innerHeight;
    renderer.setPixelRatio(
      Math.min(window.devicePixelRatio || 1, renderPixelRatio),
    );
    renderer.setSize(width, height);
    camera.aspect = width / Math.max(height, 1);
    camera.updateProjectionMatrix();
    if (composer) {
      composer.setSize(width, height);
      if (bloomPass) {
        bloomPass.setSize(width, height);
      }
    }
  };
  window.addEventListener("resize", onResize);

  const onVisibilityChange = () => {
    const hidden = Boolean(document.hidden);
    menu.setTabHidden(hidden);
    audio.setHidden(hidden);
    if (hidden) {
      input.setActive(false);
      physics.resetClock();
    } else {
      physics.resetClock();
      lastFrameTime = performance.now();
      syncInputGate();
    }
  };
  document.addEventListener("visibilitychange", onVisibilityChange);

  const handleReset = () => {
    winch.detach();
    vehicle.resetUpright();
    chaseCamera.resetFraming();
  };

  const animate = (now = performance.now()) => {
    if (disposed) return;
    requestAnimationFrame(animate);

    const rawDelta = Math.max(0, (now - lastFrameTime) / 1000);
    lastFrameTime = now;
    const dt = Math.min(rawDelta, 0.05);

    menu.update(rawDelta);
    const canDrive = menu.canDrive;
    let serviceActive = false;

    if (canDrive) {
      input.update(dt);
      if (input.consumeReset()) {
        handleReset();
      }

      physics.step(dt, (fixedDt) => {
        vehicle.fixedUpdate(fixedDt, input.state);
        winch.fixedUpdate(fixedDt, input.state);
      });

      updateCheckpointState();
      vehicle.syncVisuals(dt, input.state);

      serviceActive = isCheckpointServiceActive();
      vehicle.applyService(dt, serviceActive);
      winch.update(dt);
      if (winch.attached && !wasWinchAttached) {
        menu.noteWinchRecovery();
      }
      wasWinchAttached = winch.attached;
    } else if (!menu.started) {
      // Slow garage turntable around the parked rig. Once the run starts the
      // chase camera takes over and the title orbit is never applied again.
      titleOrbit += dt;
      chaseCamera.setOrbit(
        Math.sin(titleOrbit * 0.22) * 0.62 + 0.28,
        0.29,
      );
    }

    chaseCamera.update(dt);
    world.update(dt, vehicle.position, vehicle);

    ui.update(rawDelta, {
      vehicle,
      trail: getTrailState(serviceActive),
      winch,
      runTime: menu.elapsedTime,
    });
    audio.update(dt, {
      vehicle,
      drivetrain,
      input: input.state,
      winch,
    });
    if (composer) {
      composer.render();
    } else {
      renderer.render(scene, camera);
    }

    firstFrames += 1;
    if (firstFrames === 2) {
      ui.hideLoading();
    }
  };

  // Keep startup deterministic: one render before the loop's first timing read.
  if (composer) {
    composer.render();
  } else {
    renderer.render(scene, camera);
  }
  requestAnimationFrame(animate);

  // Useful for quick manual smoke testing in the browser console.
  if (import.meta.env.DEV) {
    window.__LOW_RANGE__ = {
      renderer,
      scene,
      camera,
      physics,
      world,
      vehicle,
      drivetrain,
      input,
      chaseCamera,
      ui,
      menu,
      winch,
      audio,
      device: DEVICE,
    };
  }

  window.addEventListener("beforeunload", () => {
    disposed = true;
    menu.dispose();
    input.dispose();
    audio.dispose();
    window.removeEventListener("resize", onResize);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    disposeComposer();
    renderer.dispose();
  });
}

boot();
