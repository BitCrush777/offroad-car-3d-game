import {
  DEVICE,
  DRIVETRAIN,
  ENGINE,
  HUD,
  INCLINOMETER,
  TIME_OF_DAY_ORDER,
  clamp,
  damp,
} from "./config.js";

function formatRunTime(seconds) {
  const safe = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${String(Math.floor(safe / 60)).padStart(2, "0")}:${String(
    safe % 60,
  ).padStart(2, "0")}`;
}

/**
 * DOM HUD: telemetry, 4x4 setup, recovery, touch-panel visibility, and
 * portrait guard. All values are read from the shared InputState, Drivetrain,
 * and vehicle telemetry.
 */
export class GameUI extends EventTarget {
  constructor(input, drivetrain, options = {}) {
    super();
    this.input = input;
    this.drivetrain = drivetrain;
    this.audio = options.audio ?? null;
    this.displaySpeed = 0;
    this.fpsFrames = 0;
    this.fpsTime = 0;
    this.displayedFps = 60;
    this.telemetryVisible = false;
    this.hintDismissed = false;
    this.portraitDismissed = false;
    this.lastSurfaceType = "";
    this.lastCheckpointText = "";
    this.lastRunTimeText = "";
    this.waterWarningVisible = false;
    this.recoveryVisible = false;
    this.fuelWarningVisible = false;
    this.serviceVisible = false;
    this.lastWinchMode = "";
    this.lastWinchDistance = "";
    this.lastFuelBand = "";
    this.lastHealthBand = "";
    this.lastFuelText = "";
    this.lastHealthText = "";
    this.lastFuelWidth = "";
    this.lastHealthWidth = "";
    this.audioMuted = false;

    // Inclinometer + tachometer display state. Values are smoothed for the
    // gauges, but warnings use the live body attitude every frame.
    this.displayPitch = 0;
    this.displayRoll = 0;
    this.lastInclineLevel = "";
    this.lastRollText = "";
    this.lastPitchText = "";
    this.lastInclineAria = "";
    this.lastRpmText = "";
    this.lastRpmWidth = -1;
    this.lastRpmRedline = false;
    this.lastGearMode = "";
    this.lastGaugeRoll = null;
    this.lastGaugePitch = null;

    this.el = {
      loading: document.querySelector("#loading"),
      fps: document.querySelector("#fps-value"),
      speed: document.querySelector("#speed-value"),
      gear: document.querySelector("#gear-readout"),
      tachometer: document.querySelector("#tachometer"),
      rpmBar: document.querySelector("#rpm-bar"),
      rpmValue: document.querySelector("#rpm-value"),
      inclinometer: document.querySelector("#inclinometer"),
      rollValue: document.querySelector("#roll-value"),
      pitchValue: document.querySelector("#pitch-value"),
      inclineState: document.querySelector("#incline-state"),
      rollTruck: document.querySelector("#roll-truck"),
      pitchTruck: document.querySelector("#pitch-truck"),
      audio: document.querySelector("#btn-audio"),
      audioLabel: document.querySelector("#audio-label"),
      device: document.querySelector("#device-badge"),
      reset: document.querySelector("#btn-reset"),
      checkpoint: document.querySelector("#btn-checkpoint"),
      surfacePill: document.querySelector("#surface-pill"),
      surfaceLabel: document.querySelector("#surface-label"),
      checkpointReadout: document.querySelector("#checkpoint-readout"),
      runTimer: document.querySelector("#run-timer"),
      graphicsButton: document.querySelector("#btn-graphics"),
      guideButton: document.querySelector("#btn-guide"),
      lightsButton: document.querySelector("#btn-lights"),
      waterWarning: document.querySelector("#water-warning"),
      waterRecovery: document.querySelector("#water-recovery"),
      recover: document.querySelector("#btn-recover"),
      fuelGauge: document.querySelector("#fuel-gauge"),
      fuelBar: document.querySelector("#fuel-bar"),
      fuelValue: document.querySelector("#fuel-value"),
      healthGauge: document.querySelector("#health-gauge"),
      healthBar: document.querySelector("#health-bar"),
      healthValue: document.querySelector("#health-value"),
      fuelWarning: document.querySelector("#fuel-warning"),
      serviceBanner: document.querySelector("#service-banner"),
      winchPill: document.querySelector("#winch-pill"),
      winchTitle: document.querySelector("#winch-title"),
      winchHint: document.querySelector("#winch-hint"),
      winchDistance: document.querySelector("#winch-distance"),
      winchActions: document.querySelector("#winch-actions"),
      winchDetach: document.querySelector("#btn-winch-detach"),
      telemetrySurface: document.querySelector("#telemetry-surface"),
      telemetryWater: document.querySelector("#telemetry-water"),
      telemetryDrag: document.querySelector("#telemetry-drag"),
      telemetryWinch: document.querySelector("#telemetry-winch"),
      telemetryAnchor: document.querySelector("#telemetry-anchor"),
      telemetryFuel: document.querySelector("#telemetry-fuel"),
      telemetryDurability: document.querySelector("#telemetry-durability"),
      telemetryRpm: document.querySelector("#telemetry-rpm"),
      telemetryIncline: document.querySelector("#telemetry-incline"),
      touch: document.querySelector("#btn-touch"),
      telemetry: document.querySelector("#btn-telemetry"),
      telemetryPanel: document.querySelector("#telemetry-panel"),
      throttleBar: document.querySelector("#throttle-bar"),
      brakeBar: document.querySelector("#brake-bar"),
      steerBar: document.querySelector("#steer-bar"),
      throttleOut: document.querySelector("#throttle-out"),
      brakeOut: document.querySelector("#brake-out"),
      steerOut: document.querySelector("#steer-out"),
      physicsState: document.querySelector("#physics-state"),
      telemetryDrivetrain: document.querySelector("#telemetry-drivetrain"),
      orientation: document.querySelector("#orientation-guard"),
      portraitContinue: document.querySelector("#btn-continue-portrait"),
      driveHint: document.querySelector("#drive-hint"),
      setupPanel: document.querySelector("#setup-panel"),
      setupToggle: document.querySelector("#setup-toggle"),
      setupBadge: document.querySelector("#setup-badge"),
      modeButtons: [...document.querySelectorAll("[data-mode]")],
      modeCaption: document.querySelector("#mode-caption"),
      frontDiff: document.querySelector("#front-diff"),
      rearDiff: document.querySelector("#rear-diff"),
      diffSummary: document.querySelector("#diff-summary"),
      psiDown: document.querySelector("#psi-down"),
      psiUp: document.querySelector("#psi-up"),
      psiValue: document.querySelector("#psi-value"),
      psiBar: document.querySelector("#psi-bar"),
      gripCaption: document.querySelector("#grip-caption"),
      wheelRows: [...document.querySelectorAll(".wheel-row[data-wheel]")],
    };

    this.el.device.textContent = DEVICE.profile.toUpperCase();
    document.body.dataset.deviceProfile = DEVICE.profile;

    const autoTouch = DEVICE.isMobile || DEVICE.isTouch;
    this.setTouchUI(autoTouch, false);
    this.setAudioMuted(this.audio?.muted ?? false);
    this.toggleSetup(false);
    this.#bindActions();
    this.#bindSetup();
    this.#bindOrientation();
    this.#scheduleHint();
    this.#refreshSetup();

    this.orientationMedia = window.matchMedia("(orientation: portrait)");
    this.orientationListener = () => this.#updateOrientationGuard();
    if (this.orientationMedia.addEventListener) {
      this.orientationMedia.addEventListener("change", this.orientationListener);
    } else {
      window.addEventListener("orientationchange", this.orientationListener);
    }
    this.#updateOrientationGuard();
  }

  #bindActions() {
    this.el.reset.addEventListener("click", () => {
      this.input.requestReset();
      this.#dismissHint();
      this.el.reset.blur();
    });

    this.el.checkpoint.addEventListener("click", () => {
      this.dispatchEvent(new CustomEvent("respawncheckpoint"));
      this.#dismissHint();
      this.el.checkpoint.blur();
    });

    this.el.recover.addEventListener("click", () => {
      this.dispatchEvent(new CustomEvent("respawncheckpoint"));
      this.el.recover.blur();
    });

    this.el.winchDetach.addEventListener("click", () => {
      this.dispatchEvent(new CustomEvent("winchdetach"));
      this.el.winchDetach.blur();
    });

    this.el.touch.addEventListener("click", () => {
      const active = !document.body.classList.contains("touch-ui-enabled");
      this.setTouchUI(active, true);
      this.el.touch.blur();
    });

    this.el.telemetry.addEventListener("click", () => {
      this.toggleTelemetry();
      this.el.telemetry.blur();
    });

    this.el.audio?.addEventListener("click", () => {
      this.toggleAudio();
      this.el.audio.blur();
    });

    this.el.graphicsButton?.addEventListener("click", () => {
      this.dispatchEvent(new CustomEvent("opengraphics"));
      this.el.graphicsButton.blur();
    });

    this.el.guideButton?.addEventListener("click", () => {
      this.dispatchEvent(new CustomEvent("openguide"));
      this.el.guideButton.blur();
    });

    // Time-of-Day buttons in graphics modal
    const todButtons = [...document.querySelectorAll("[data-tod]")];
    for (const button of todButtons) {
      button.addEventListener("click", () => {
        this.dispatchEvent(new CustomEvent("todchange", { detail: { preset: button.dataset.tod } }));
        this.#refreshTodButtons();
        button.blur();
      });
    }

    this.el.lightsButton?.addEventListener("click", () => {
      this.input.toggleHeadlights?.();
      this.el.lightsButton.blur();
    });

    this.input.addEventListener("toggletelemetry", () => {
      this.toggleTelemetry();
      this.#dismissHint();
    });

    this.input.addEventListener("togglemute", () => this.toggleAudio());

    this.input.addEventListener("gamepadchange", (event) => {
      const connected = Boolean(event.detail?.connected);
      this.el.device.textContent = connected
        ? "GAMEPAD"
        : DEVICE.profile.toUpperCase();
      this.el.device.classList.toggle("is-gamepad", connected);
      this.el.device.title = connected
        ? event.detail?.name || "Gamepad connected"
        : "No gamepad connected";
    });

    this.input.addEventListener("activity", () => this.#dismissHint());

    this.el.portraitContinue.addEventListener("click", () => {
      this.portraitDismissed = true;
      this.#updateOrientationGuard();
      this.#dismissHint();
    });
  }

  #bindSetup() {
    this.el.setupToggle.addEventListener("click", () => {
      this.toggleSetup();
      this.el.setupToggle.blur();
    });

    for (const button of this.el.modeButtons) {
      button.addEventListener("click", () => {
        this.drivetrain.setMode(button.dataset.mode);
        this.#refreshSetup();
        button.blur();
      });
    }

    this.el.frontDiff.addEventListener("click", () => {
      this.drivetrain.toggleFrontLock();
      this.#refreshSetup();
      this.el.frontDiff.blur();
    });

    this.el.rearDiff.addEventListener("click", () => {
      this.drivetrain.toggleRearLock();
      this.#refreshSetup();
      this.el.rearDiff.blur();
    });

    this.el.psiDown.addEventListener("click", () => {
      const changed = this.drivetrain.adjustPsi(-DRIVETRAIN.psi.step);
      if (changed) this.audio?.playAirHiss();
      this.#refreshSetup();
      this.el.psiDown.blur();
    });

    this.el.psiUp.addEventListener("click", () => {
      this.drivetrain.adjustPsi(DRIVETRAIN.psi.step);
      this.#refreshSetup();
      this.el.psiUp.blur();
    });

    this.input.addEventListener("drivetrainchange", () => this.#refreshSetup());
  }

  toggleSetup(force) {
    const open =
      typeof force === "boolean"
        ? force
        : !this.el.setupPanel.classList.contains("is-open");
    this.el.setupPanel.classList.toggle("is-open", open);
    this.el.setupToggle.setAttribute("aria-expanded", String(open));
  }

  #refreshSetup() {
    const drivetrain = this.drivetrain;
    const mode = drivetrain.modeConfig;

    this.el.setupBadge.textContent = mode.label;
    this.el.modeCaption.textContent = `${mode.note} · ${mode.topSpeedKmh} KM/H`;
    for (const button of this.el.modeButtons) {
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.mode === drivetrain.mode),
      );
    }

    this.#refreshDiffButton(
      this.el.frontDiff,
      drivetrain.frontLocked,
    );
    this.#refreshDiffButton(
      this.el.rearDiff,
      drivetrain.rearLocked,
    );
    this.el.diffSummary.textContent = drivetrain.diffSummary;

    this.el.psiValue.textContent = String(drivetrain.psi);
    const psiRange = DRIVETRAIN.psi.max - DRIVETRAIN.psi.min;
    const psiRatio = (drivetrain.psi - DRIVETRAIN.psi.min) / psiRange;
    this.el.psiBar.style.width = `${(psiRatio * 100).toFixed(1)}%`;
    this.el.gripCaption.textContent = `${drivetrain.gripLabel} μ`;
    this.el.telemetryDrivetrain.textContent =
      `${drivetrain.mode} · ${drivetrain.diffSummary}`;
  }

  #refreshDiffButton(button, locked) {
    button.setAttribute("aria-pressed", String(locked));
    button.classList.toggle("is-locked", locked);
    const state = button.querySelector(".diff-state");
    if (state) state.textContent = locked ? "LOCKED" : "OPEN";
  }

  #refreshTodButtons() {
    const todButtons = [...document.querySelectorAll("[data-tod]")];
    for (const button of todButtons) {
      const pressed = button.dataset.tod === this.currentTod;
      button.setAttribute("aria-pressed", String(pressed));
    }
  }

  updateTimeOfDayLabel(tod) {
    this.currentTod = tod;
    this.#refreshTodButtons();
  }

  setTouchUI(active, fromUser = false) {
    document.body.classList.toggle("touch-ui-enabled", active);
    this.el.touch.setAttribute("aria-pressed", String(active));
    if (!active) {
      this.input.resetTouchInputs();
    }
    if (fromUser) {
      this.#scheduleHint(4200);
    }
  }

  toggleTelemetry(force) {
    this.telemetryVisible =
      typeof force === "boolean" ? force : !this.telemetryVisible;
    this.el.telemetryPanel.hidden = !this.telemetryVisible;
    this.el.telemetry.setAttribute("aria-pressed", String(this.telemetryVisible));
    // On short screens the full telemetry list lives over the winch/systems
    // banners. Suppress those overlays while it is open so nothing stacks.
    document.body.classList.toggle("telemetry-open", this.telemetryVisible);
  }

  toggleAudio() {
    const muted = this.audio
      ? this.audio.toggleMuted()
      : !this.audioMuted;
    this.setAudioMuted(muted);
  }

  setAudioMuted(muted) {
    this.audioMuted = Boolean(muted);
    if (!this.el.audio) return;
    this.el.audio.setAttribute("aria-pressed", String(this.audioMuted));
    this.el.audio.setAttribute(
      "aria-label",
      this.audioMuted ? "Unmute sound" : "Mute sound",
    );
    this.el.audio.title = this.audioMuted
      ? "Sound muted (M)"
      : "Sound on (M)";
    if (this.el.audioLabel) {
      this.el.audioLabel.textContent = this.audioMuted ? "Muted" : "Sound";
    }
  }

  setHeadlights(on) {
    const lightsOn = Boolean(on);
    if (!this.el.lightsButton) return;
    this.el.lightsButton.setAttribute("aria-pressed", String(lightsOn));
    this.el.lightsButton.setAttribute(
      "aria-label",
      lightsOn ? "Turn headlights off" : "Turn headlights on",
    );
    this.el.lightsButton.title = lightsOn
      ? "Headlights on (L)"
      : "Headlights off (L)";
  }

  #bindOrientation() {
    this.resizeListener = () => this.#updateOrientationGuard();
    window.addEventListener("resize", this.resizeListener);
  }

  #updateOrientationGuard() {
    const portrait = window.innerHeight > window.innerWidth;
    const shouldShow = DEVICE.isTouch && portrait && !this.portraitDismissed;
    if (!portrait) this.portraitDismissed = false;
    if (!shouldShow) {
      document.body.classList.remove("show-orientation-guard");
      this.el.orientation.setAttribute("aria-hidden", "true");
      return;
    }
    document.body.classList.add("show-orientation-guard");
    this.el.orientation.setAttribute("aria-hidden", "false");
    this.input.resetTouchInputs();
  }

  #scheduleHint(delay = 11000) {
    if (this.hintTimer) window.clearTimeout(this.hintTimer);
    this.hintTimer = window.setTimeout(() => this.#dismissHint(), delay);
  }

  #dismissHint() {
    if (this.hintDismissed) return;
    this.hintDismissed = true;
    this.el.driveHint.classList.add("is-hidden");
    if (this.hintTimer) window.clearTimeout(this.hintTimer);
  }

  hideLoading() {
    this.el.loading.classList.add("is-hidden");
  }

  setRunTime(seconds) {
    if (!this.el.runTimer) return;
    const text = formatRunTime(seconds);
    if (text === this.lastRunTimeText) return;
    this.lastRunTimeText = text;
    this.el.runTimer.textContent = text;
    const minutes = Math.floor(Math.max(0, Number(seconds) || 0) / 60);
    this.el.runTimer.setAttribute(
      "aria-label",
      `Run time ${minutes} minutes ${Math.floor(Math.max(0, Number(seconds) || 0)) % 60} seconds`,
    );
  }

  update(dt, { vehicle, trail = null, winch = null, runTime = null }) {
    if (runTime !== null) this.setRunTime(runTime);
    // Smoothed speed readout.
    const speed = vehicle.getSpeedKmh();
    this.displaySpeed = damp(this.displaySpeed, speed, 8, dt);
    const roundedSpeed = Math.round(this.displaySpeed);
    if (this.el.speed.textContent !== String(roundedSpeed)) {
      this.el.speed.textContent = String(roundedSpeed);
    }

    this.#refreshResources(vehicle);
    this.#refreshInstruments(dt, vehicle);
    this.#refreshWinch(winch);
    if (trail) {
      this.#refreshTrailStatus(trail);
      this.#refreshSystemBanners(vehicle, trail);
    }

    // FPS is sampled, not updated every frame, to avoid needless DOM churn.
    this.fpsTime += dt;
    this.fpsFrames += 1;
    if (this.fpsTime >= HUD.fpsIntervalMs / 1000) {
      this.displayedFps = Math.round(this.fpsFrames / this.fpsTime);
      this.el.fps.textContent = String(this.displayedFps);
      this.fpsFrames = 0;
      this.fpsTime = 0;
    }

    if (!this.telemetryVisible) return;
    const { throttle, brake, steer } = this.input.state;
    this.el.throttleBar.style.width = `${(throttle * 100).toFixed(1)}%`;
    this.el.brakeBar.style.width = `${(brake * 100).toFixed(1)}%`;
    this.el.throttleOut.textContent = `${Math.round(throttle * 100)}%`;
    this.el.brakeOut.textContent = `${Math.round(brake * 100)}%`;
    this.el.steerOut.textContent = steer.toFixed(2);

    const steerWidth = Math.abs(steer) * 50;
    this.el.steerBar.style.width = `${steerWidth.toFixed(1)}%`;
    this.el.steerBar.style.left = `${(50 + Math.min(steer, 0) * 50).toFixed(1)}%`;
    this.el.physicsState.textContent = vehicle.groundStateLabel;
    this.el.telemetrySurface.textContent = trail?.surface?.label ?? "PACKED DIRT";
    this.el.telemetryWater.textContent = `${(trail?.waterDepth ?? 0).toFixed(2)} m`;
    this.el.telemetryDrag.textContent = (trail?.rollingDrag ?? 0).toFixed(2);

    const winchState = winch?.hud;
    this.el.telemetryWinch.textContent = winchState?.attached
      ? winchState.reeling
        ? "ATTACHED · REELING"
        : "ATTACHED"
      : "DETACHED";
    this.el.telemetryAnchor.textContent = Number.isFinite(
      winchState?.anchorDistance,
    )
      ? `${winchState.anchorDistance.toFixed(1)} m`
      : "—";
    this.el.telemetryFuel.textContent = `${Math.round(vehicle.fuel)}%`;
    this.el.telemetryDurability.textContent =
      `${Math.round(vehicle.durability)}%`;
    this.el.telemetryRpm.textContent = `${Math.round(
      vehicle.outOfFuel ? 0 : this.drivetrain.engineRpm,
    )} RPM`;
    this.el.telemetryIncline.textContent =
      `R ${Math.round(this.displayRoll)}° · P ${Math.round(this.displayPitch)}°`;

    this.#refreshWheelTelemetry(vehicle.wheelTelemetry);
  }

  /**
   * Cockpit instruments. Attitude is derived directly from the chassis
   * quaternion to avoid Euler-order ambiguity: forward.y gives nose-up pitch,
   * and the right vector's vertical component gives right-side-down roll.
   */
  #refreshInstruments(dt, vehicle) {
    const body = vehicle.body;
    if (!body) return;

    const { x, y, z, w } = body.quaternion;
    const forwardY = 2 * (w * x - y * z);
    const rightY = 2 * (x * y + w * z);
    const upY = 1 - 2 * (x * x + z * z);
    const radiansToDegrees = 180 / Math.PI;
    const pitch = Math.asin(clamp(forwardY, -1, 1)) * radiansToDegrees;
    const roll = Math.atan2(-rightY, upY) * radiansToDegrees;

    const step = Math.min(Math.max(dt, 0), 0.05);
    this.displayPitch = damp(
      this.displayPitch,
      pitch,
      INCLINOMETER.smoothing,
      step,
    );
    this.displayRoll = damp(
      this.displayRoll,
      roll,
      INCLINOMETER.smoothing,
      step,
    );

    const gaugeRoll = clamp(
      this.displayRoll,
      -INCLINOMETER.maxGaugeDeg,
      INCLINOMETER.maxGaugeDeg,
    );
    const gaugePitch = clamp(
      this.displayPitch,
      -INCLINOMETER.maxGaugeDeg,
      INCLINOMETER.maxGaugeDeg,
    );
    if (
      this.lastGaugeRoll === null ||
      Math.abs(gaugeRoll - this.lastGaugeRoll) >= 0.15
    ) {
      this.lastGaugeRoll = gaugeRoll;
      this.el.rollTruck?.setAttribute(
        "transform",
        `rotate(${gaugeRoll.toFixed(1)} 23 21.5)`,
      );
    }
    if (
      this.lastGaugePitch === null ||
      Math.abs(gaugePitch - this.lastGaugePitch) >= 0.15
    ) {
      this.lastGaugePitch = gaugePitch;
      this.el.pitchTruck?.setAttribute(
        "transform",
        `rotate(${(-gaugePitch).toFixed(1)} 23 21.5)`,
      );
    }

    const tilt = Math.max(Math.abs(pitch), Math.abs(roll));
    const thresholdEpsilon = 1e-4;
    const level =
      tilt >= INCLINOMETER.redDeg - thresholdEpsilon
        ? "critical"
        : tilt >= INCLINOMETER.amberDeg - thresholdEpsilon
          ? "warning"
          : "normal";
    if (level !== this.lastInclineLevel) {
      this.lastInclineLevel = level;
      this.el.inclinometer.dataset.level = level;
    }

    const rollText = `${Math.round(this.displayRoll)}°`;
    if (rollText !== this.lastRollText) {
      this.lastRollText = rollText;
      this.el.rollValue.textContent = rollText;
    }
    const pitchText = `${Math.round(this.displayPitch)}°`;
    if (pitchText !== this.lastPitchText) {
      this.lastPitchText = pitchText;
      this.el.pitchValue.textContent = pitchText;
    }

    const stateText =
      level === "critical"
        ? "ROLLOVER"
        : level === "warning"
          ? "TILT"
          : "LEVEL";
    if (this.el.inclineState.textContent !== stateText) {
      this.el.inclineState.textContent = stateText;
    }
    const ariaText =
      `Roll ${Math.round(this.displayRoll)} degrees, ` +
      `pitch ${Math.round(this.displayPitch)} degrees, ${stateText}`;
    if (ariaText !== this.lastInclineAria) {
      this.lastInclineAria = ariaText;
      this.el.inclinometer.setAttribute("aria-label", ariaText);
    }

    // Tachometer: 750 rpm is the empty end, 4500 rpm the redline.
    const rpm = vehicle.outOfFuel ? 0 : this.drivetrain.engineRpm;
    const rpmRatio = clamp(
      (rpm - ENGINE.idleRpm) / (ENGINE.redlineRpm - ENGINE.idleRpm),
      0,
      1,
    );
    const rpmWidth = rpmRatio * 100;
    if (Math.abs(rpmWidth - this.lastRpmWidth) >= 0.4) {
      this.lastRpmWidth = rpmWidth;
      this.el.rpmBar.style.width = `${rpmWidth.toFixed(1)}%`;
    }
    const rpmText = String(Math.round(rpm));
    if (rpmText !== this.lastRpmText) {
      this.lastRpmText = rpmText;
      this.el.rpmValue.textContent = rpmText;
      this.el.tachometer.setAttribute(
        "aria-label",
        `Engine speed ${rpmText} rpm`,
      );
    }
    const redline = rpm >= ENGINE.redlineRpm * 0.9;
    if (redline !== this.lastRpmRedline) {
      this.lastRpmRedline = redline;
      this.el.tachometer.classList.toggle("is-redline", redline);
    }

    const mode = this.drivetrain.mode;
    if (mode !== this.lastGearMode) {
      this.lastGearMode = mode;
      this.el.gear.textContent = mode;
      this.el.gear.dataset.mode = mode;
    }
  }

  #refreshResources(vehicle) {
    const fuel = Math.max(0, Math.min(100, vehicle.fuel));
    const durability = Math.max(0, Math.min(100, vehicle.durability));
    const fuelRounded = Math.round(fuel);
    const healthRounded = Math.round(durability);

    const fuelWidth = `${fuel.toFixed(1)}%`;
    if (fuelWidth !== this.lastFuelWidth) {
      this.lastFuelWidth = fuelWidth;
      this.el.fuelBar.style.width = fuelWidth;
    }
    const healthWidth = `${durability.toFixed(1)}%`;
    if (healthWidth !== this.lastHealthWidth) {
      this.lastHealthWidth = healthWidth;
      this.el.healthBar.style.width = healthWidth;
    }

    const fuelBand = fuel < 20 ? "low" : "normal";
    if (fuelBand !== this.lastFuelBand) {
      this.lastFuelBand = fuelBand;
      this.el.fuelGauge.classList.toggle("is-low", fuelBand === "low");
    }
    const healthBand = vehicle.conditionBand;
    if (healthBand !== this.lastHealthBand) {
      this.lastHealthBand = healthBand;
      this.el.healthGauge.classList.toggle(
        "is-damaged",
        healthBand === "damaged",
      );
      this.el.healthGauge.classList.toggle(
        "is-critical",
        healthBand === "critical",
      );
    }

    const fuelText = `${fuelRounded}%`;
    if (fuelText !== this.lastFuelText) {
      this.lastFuelText = fuelText;
      this.el.fuelValue.textContent = fuelText;
    }
    const healthText = `${healthRounded}%`;
    if (healthText !== this.lastHealthText) {
      this.lastHealthText = healthText;
      this.el.healthValue.textContent = healthText;
    }
  }

  #refreshSystemBanners(vehicle, trail) {
    const service = Boolean(trail.serviceActive);
    if (service !== this.serviceVisible) {
      this.serviceVisible = service;
      this.el.serviceBanner.hidden = !service;
    }

    // The service banner also explains why the engine is coming back to life;
    // keep the empty-tank warning for the case where no checkpoint is active.
    const fuelWarning = vehicle.outOfFuel && !service;
    if (fuelWarning !== this.fuelWarningVisible) {
      this.fuelWarningVisible = fuelWarning;
      this.el.fuelWarning.hidden = !fuelWarning;
    }
  }

  #refreshWinch(winch) {
    const state = winch?.hud;
    if (!state) {
      this.el.winchPill.hidden = true;
      return;
    }
    this.el.winchPill.hidden = false;

    const mode = state.attached
      ? state.reeling
        ? "reeling"
        : "attached"
      : state.inRange
        ? "ready"
        : "searching";

    if (mode !== this.lastWinchMode) {
      this.lastWinchMode = mode;
      if (state.attached) {
        this.el.winchTitle.textContent = "WINCH ATTACHED";
        this.el.winchHint.textContent =
          state.anchorType === "rock"
            ? state.reeling
              ? "ROCK ANCHOR · REELING IN"
              : "ROCK ANCHOR · CABLE READY"
            : state.reeling
              ? "TREE ANCHOR · REELING IN"
              : "TREE ANCHOR · CABLE READY";
        this.el.winchDistance.hidden = false;
        this.el.winchActions.hidden = false;
      } else {
        this.el.winchTitle.textContent = "WINCH READY";
        this.el.winchHint.textContent = state.inRange
          ? "Tap/Click a marked tree or rock within 25m to attach winch"
          : "NO ANCHOR IN RANGE — DRIVE CLOSER TO A MARKED TREE OR ROCK";
        this.el.winchDistance.hidden = true;
        this.el.winchActions.hidden = true;
      }
    }

    if (state.attached) {
      const distanceText = `${state.cableLength.toFixed(1)} m`;
      if (distanceText !== this.lastWinchDistance) {
        this.lastWinchDistance = distanceText;
        this.el.winchDistance.textContent = distanceText;
      }
    }
  }

  #refreshTrailStatus(trail) {
    const surface = trail.surface ?? { surfaceType: "DIRT", label: "PACKED DIRT" };
    if (surface.surfaceType !== this.lastSurfaceType) {
      this.lastSurfaceType = surface.surfaceType;
      this.el.surfacePill.dataset.surface = surface.surfaceType;
      this.el.surfaceLabel.textContent = surface.label;
    }

    const checkpoint = trail.checkpoint;
    let checkpointText = "";
    if (checkpoint) {
      checkpointText = checkpoint.finished
        ? `CP ${checkpoint.total}/${checkpoint.total} · CLEARED`
        : `CP ${checkpoint.next}/${checkpoint.total} · ${Math.round(checkpoint.distance)} m`;
    }
    if (checkpointText && checkpointText !== this.lastCheckpointText) {
      this.lastCheckpointText = checkpointText;
      this.el.checkpointReadout.textContent = checkpointText;
    }

    const showWarning = Boolean(trail.hoodSubmerged) && !trail.roofSubmerged;
    if (showWarning !== this.waterWarningVisible) {
      this.waterWarningVisible = showWarning;
      this.el.waterWarning.hidden = !showWarning;
    }
    const showRecovery = Boolean(trail.roofSubmerged);
    if (showRecovery !== this.recoveryVisible) {
      this.recoveryVisible = showRecovery;
      this.el.waterRecovery.hidden = !showRecovery;
    }
  }

  #refreshWheelTelemetry(wheels) {
    for (const row of this.el.wheelRows) {
      const index = Number(row.dataset.wheel);
      const wheel = wheels[index];
      if (!wheel) continue;
      const contact = row.querySelector(".wheel-contact");
      const compression = row.querySelector(".wheel-comp");
      const torque = row.querySelector(".wheel-torque");
      contact.textContent = wheel.contact ? "●" : "○";
      compression.textContent = `${Math.round(wheel.compression * 100)}%`;
      torque.textContent = String(Math.round(wheel.torque));
      row.classList.toggle("is-airborne", !wheel.contact);
      row.classList.toggle("is-slipping", wheel.slip);
    }
  }

  get currentFps() {
    return this.displayedFps;
  }
}
