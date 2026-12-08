import {
  DRIVETRAIN,
  GAMEPAD,
  WINCH,
  clamp,
  damp,
} from "./config.js";

const KEY_CODES = {
  forward: ["KeyW", "ArrowUp"],
  backward: ["KeyS", "ArrowDown"],
  left: ["KeyA", "ArrowLeft"],
  right: ["KeyD", "ArrowRight"],
};

/**
 * One source of truth for driving. Keyboard, mouse and multi-touch all
 * collapse into { throttle, brake, steer, handbrake, reset }. Transfer case,
 * diff locks, and tyre pressure are forwarded to the Drivetrain and announced
 * through the `drivetrainchange` event for the setup UI. Camera orbit gestures
 * are streamed separately so vehicle logic never needs to know about pointers.
 */
export class InputManager extends EventTarget {
  constructor(canvas, options = {}) {
    super();
    this.canvas = canvas;
    this.options = options;
    this.drivetrain = options.drivetrain ?? null;
    this.state = {
      throttle: 0,
      brake: 0,
      steer: 0,
      handbrake: 0,
      reset: false,
      winchReel: false,
    };

    this.targets = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };
    this.keys = new Set();
    this.winchHeld = false;
    this.winchButton = null;
    this.handbrakeHeld = false;
    this.handbrakeButton = null;

    // Standard-layout controller state, polled every frame. Analogue triggers
    // and the stick are merged with keyboard/touch rather than replacing them.
    this.gamepad = null;
    this.gamepadConnected = false;
    this.gamepadThrottle = 0;
    this.gamepadBrake = 0;
    this.gamepadSteer = 0;
    this.gamepadReel = false;
    this.gamepadHandbrake = false;
    this.gamepadModePressed = false;
    this.gamepadActivity = false;

    this.touchPedals = new Map();
    this.steerPointers = new Map();
    this.touchSteerDirection = 0;

    this.cameraInput = {
      orbitX: 0,
      orbitY: 0,
      zoom: 0,
      dragging: false,
    };

    this.pointerGestures = new Map();
    this.lastPinchDistance = 0;

    this.active = true;
    this.#bindKeyboard();
    this.#bindCameraGestures();
    this.#bindTouchControls();
    this.#bindWinchControls();
    this.#bindHandbrake();
    this.#bindVisibility();
  }

  // ------------------------------------------------------------------
  // Per-frame normalization
  // ------------------------------------------------------------------
  update(dt) {
    if (!this.active) return this.state;
    const step = Math.min(Math.max(dt, 0), 0.05);

    this.#pollGamepad();

    const gasTouch = this.#pedalAmount("throttle");
    const brakeTouch = this.#pedalAmount("brake");
    const gasHeld = this.keys.has("KeyW") || this.keys.has("ArrowUp");
    const brakeHeld = this.keys.has("KeyS") || this.keys.has("ArrowDown");

    this.targets.throttle = Math.max(
      gasHeld ? 1 : 0,
      gasTouch,
      this.gamepadThrottle,
    );
    this.targets.brake = Math.max(
      brakeHeld ? 1 : 0,
      brakeTouch,
      this.gamepadBrake,
    );

    const keySteer =
      (this.keys.has("KeyD") || this.keys.has("ArrowRight") ? 1 : 0) -
      (this.keys.has("KeyA") || this.keys.has("ArrowLeft") ? 1 : 0);
    const steerTarget = clamp(
      keySteer + this.touchSteerDirection + this.gamepadSteer,
      -1,
      1,
    );
    this.targets.steer = steerTarget;

    const throttleLambda = this.targets.throttle > this.state.throttle ? 5.5 : 8.5;
    const brakeLambda = this.targets.brake > this.state.brake ? 7 : 10;
    this.state.throttle = damp(
      this.state.throttle,
      this.targets.throttle,
      throttleLambda,
      step,
    );
    this.state.brake = damp(this.state.brake, this.targets.brake, brakeLambda, step);

    // Handbrake is a binary lock, but a very quick ramp avoids an instantaneous
    // brake-impulse spike when Space is tapped while the rig is rolling.
    this.targets.handbrake =
      this.keys.has("Space") ||
      this.handbrakeHeld ||
      this.gamepadHandbrake
        ? 1
        : 0;
    this.state.handbrake = damp(
      this.state.handbrake,
      this.targets.handbrake,
      this.targets.handbrake ? 18 : 12,
      step,
    );
    if (this.state.handbrake < 0.001) this.state.handbrake = 0;

    // Slightly faster when unwinding for predictable, snappy self-centering.
    const steerLambda = Math.abs(steerTarget) > 0.01 ? 8.5 : 11;
    this.state.steer = damp(this.state.steer, steerTarget, steerLambda, step);
    if (Math.abs(this.state.steer) < 0.001) this.state.steer = 0;

    this.state.throttle =
      this.state.throttle < 0.001 ? 0 : clamp(this.state.throttle, 0, 1);
    this.state.brake = this.state.brake < 0.001 ? 0 : clamp(this.state.brake, 0, 1);
    this.state.winchReel =
      this.keys.has("KeyE") || this.winchHeld || this.gamepadReel;

    return this.state;
  }

  // ------------------------------------------------------------------
  // HTML5 Gamepad API
  // ------------------------------------------------------------------
  #pollGamepad() {
    let pads = null;
    try {
      pads = navigator.getGamepads?.() ?? null;
    } catch {
      pads = null;
    }

    let pad = null;
    if (pads) {
      for (const candidate of pads) {
        if (candidate?.connected) {
          pad = candidate;
          break;
        }
      }
    }

    if (!pad) {
      if (this.gamepadConnected) {
        this.gamepadConnected = false;
        this.gamepad = null;
        this.dispatchEvent(
          new CustomEvent("gamepadchange", {
            detail: { connected: false, id: "", name: "" },
          }),
        );
      }
      this.gamepadThrottle = 0;
      this.gamepadBrake = 0;
      this.gamepadSteer = 0;
      this.gamepadReel = false;
      this.gamepadHandbrake = false;
      this.gamepadModePressed = false;
      this.gamepadActivity = false;
      return;
    }

    if (!this.gamepadConnected || pad !== this.gamepad) {
      this.gamepadConnected = true;
      this.gamepad = pad;
      this.dispatchEvent(
        new CustomEvent("gamepadchange", {
          detail: { connected: true, id: pad.id, name: pad.id },
        }),
      );
    }

    const steerDeadzone = GAMEPAD.steerDeadzone;
    const rawSteer = pad.axes[0] ?? 0;
    const steerMagnitude = Math.abs(rawSteer);
    this.gamepadSteer =
      steerMagnitude <= steerDeadzone
        ? 0
        : Math.sign(rawSteer) *
          ((steerMagnitude - steerDeadzone) / (1 - steerDeadzone));

    const trigger = (index) => {
      const button = pad.buttons[index];
      if (!button) return 0;
      const value =
        typeof button.value === "number"
          ? button.value
          : button.pressed
            ? 1
            : 0;
      const deadzone = GAMEPAD.triggerDeadzone;
      return clamp((value - deadzone) / (1 - deadzone), 0, 1);
    };

    this.gamepadThrottle = trigger(7); // RT
    this.gamepadBrake = trigger(6); // LT
    this.gamepadReel = Boolean(pad.buttons[GAMEPAD.winchButton]?.pressed);
    this.gamepadHandbrake = Boolean(
      pad.buttons[GAMEPAD.handbrakeButton]?.pressed,
    );

    const cyclePressed = Boolean(
      pad.buttons[GAMEPAD.cycleModeButton]?.pressed,
    );
    if (cyclePressed && !this.gamepadModePressed && this.drivetrain) {
      const changed = this.drivetrain.cycleMode();
      if (changed) {
        this.dispatchEvent(
          new CustomEvent("drivetrainchange", {
            detail: { source: "gamepad", code: "GamepadY" },
          }),
        );
      }
    }
    this.gamepadModePressed = cyclePressed;

    const active =
      this.gamepadThrottle > 0.03 ||
      this.gamepadBrake > 0.03 ||
      Math.abs(this.gamepadSteer) > 0.03 ||
      this.gamepadReel ||
      this.gamepadHandbrake ||
      cyclePressed;
    if (active && !this.gamepadActivity) this.#signalActivity();
    this.gamepadActivity = active;
  }

  #pedalAmount(type) {
    let value = 0;
    for (const pedal of this.touchPedals.values()) {
      if (pedal.type === type) value = Math.max(value, pedal.amount);
    }
    return value;
  }

  // ------------------------------------------------------------------
  // Keyboard
  // ------------------------------------------------------------------
  #bindKeyboard() {
    this.onKeyDown = (event) => {
      if (!this.active) return;
      if (event.repeat) {
        if (
          this.#isDriveKey(event.code) ||
          event.code === "KeyE" ||
          event.code === "Space"
        ) {
          event.preventDefault();
        }
        return;
      }
      if (event.code === "Space") {
        this.keys.add("Space");
        event.preventDefault();
        this.#signalActivity();
        return;
      }
      if (event.code === "KeyH") {
        this.dispatchEvent(new CustomEvent("toggletelemetry"));
        this.#signalActivity();
        return;
      }
      if (event.code === "KeyL") {
        this.dispatchEvent(new CustomEvent("toggleheadlights"));
        this.#signalActivity();
        return;
      }
      if (event.code === "KeyM") {
        this.dispatchEvent(new CustomEvent("togglemute"));
        event.preventDefault();
        this.#signalActivity();
        return;
      }
      if (event.code === "KeyR") {
        this.requestReset();
        event.preventDefault();
        this.#signalActivity();
        return;
      }
      if (event.code === "KeyX") {
        this.dispatchEvent(new CustomEvent("winchdetach"));
        event.preventDefault();
        this.#signalActivity();
        return;
      }
      if (event.code === "KeyE") {
        this.keys.add(event.code);
        event.preventDefault();
        this.#signalActivity();
        return;
      }
      if (this.#handleDrivetrainKey(event.code)) {
        event.preventDefault();
        this.#signalActivity();
        return;
      }
      if (!this.#isDriveKey(event.code)) return;
      event.preventDefault();
      this.keys.add(event.code);
      this.#signalActivity();
    };

    this.onKeyUp = (event) => {
      if (!this.active) return;
      if (event.code === "Space") {
        event.preventDefault();
        this.keys.delete(event.code);
        return;
      }
      if (event.code === "KeyE") {        event.preventDefault();
        this.keys.delete(event.code);
        return;
      }
      if (this.#isDriveKey(event.code)) {
        event.preventDefault();
        this.keys.delete(event.code);
      }
    };

    window.addEventListener("keydown", this.onKeyDown, { passive: false });
    window.addEventListener("keyup", this.onKeyUp, { passive: false });
    window.addEventListener("blur", this.clearKeys);
  }

  #handleDrivetrainKey(code) {
    const drivetrain = this.drivetrain;
    if (!drivetrain) return false;

    let changed = false;
    switch (code) {
      case "KeyG":
        changed = drivetrain.cycleMode();
        break;
      case "Digit1":
        changed = drivetrain.setMode("2H");
        break;
      case "Digit2":
        changed = drivetrain.setMode("4H");
        break;
      case "Digit3":
        changed = drivetrain.setMode("4L");
        break;
      case "KeyF":
        drivetrain.toggleFrontLock();
        changed = true;
        break;
      case "KeyV":
        drivetrain.toggleRearLock();
        changed = true;
        break;
      case "BracketLeft":
      case "Minus":
      case "NumpadSubtract":
        changed = drivetrain.adjustPsi(-DRIVETRAIN.psi.step);
        break;
      case "BracketRight":
      case "Equal":
      case "NumpadAdd":
        changed = drivetrain.adjustPsi(DRIVETRAIN.psi.step);
        break;
      default:
        return false;
    }

    if (changed) {
      this.dispatchEvent(
        new CustomEvent("drivetrainchange", {
          detail: { source: "keyboard", code },
        }),
      );
    }
    // Claim the key even when a setting is already at its limit so the browser
    // never scrolls or types while the player is driving.
    return true;
  }

  #isDriveKey(code) {
    return (
      KEY_CODES.forward.includes(code) ||
      KEY_CODES.backward.includes(code) ||
      KEY_CODES.left.includes(code) ||
      KEY_CODES.right.includes(code)
    );
  }

  clearKeys = () => {
    this.keys.clear();
    this.state.winchReel = this.winchHeld;
    this.state.handbrake = 0;
  };

  requestReset() {
    this.state.reset = true;
  }

  consumeReset() {
    if (!this.state.reset) return false;
    this.state.reset = false;
    return true;
  }

  // ------------------------------------------------------------------
  // Mouse + single finger orbit, two finger pinch
  // ------------------------------------------------------------------
  #bindCameraGestures() {
    const canvas = this.canvas;

    this.onCanvasPointerDown = (event) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      if (event.target !== canvas) return;
      event.preventDefault();
      this.pointerGestures.set(event.pointerId, {
        x: event.clientX,
        y: event.clientY,
        startX: event.clientX,
        startY: event.clientY,
        startTime: performance.now(),
        travel: 0,
        type: event.pointerType,
        pinch: false,
      });
      // A second finger always means pinch-zoom; neither finger may then fire
      // a winch tap when it lifts, even if it barely moved.
      if (this.pointerGestures.size >= 2) {
        for (const pointer of this.pointerGestures.values()) {
          pointer.pinch = true;
        }
      }
      try {
        canvas.setPointerCapture(event.pointerId);
      } catch {
        // Pointer capture can fail when the pointer was already released.
      }
      this.cameraInput.dragging = true;
      canvas.classList.add("is-dragging");
      this.#syncPinchBaseline();
      this.#signalActivity();
    };

    this.onCanvasPointerMove = (event) => {
      const pointer = this.pointerGestures.get(event.pointerId);
      if (!pointer) return;
      event.preventDefault();

      pointer.travel = Math.hypot(
        event.clientX - pointer.startX,
        event.clientY - pointer.startY,
      );
      const dx = event.clientX - pointer.x;
      const dy = event.clientY - pointer.y;
      pointer.x = event.clientX;
      pointer.y = event.clientY;

      if (this.pointerGestures.size >= 2) {
        const points = [...this.pointerGestures.values()];
        const dx2 = points[0].x - points[1].x;
        const dy2 = points[0].y - points[1].y;
        const distance = Math.hypot(dx2, dy2);
        if (this.lastPinchDistance > 0) {
          // Positive `zoom` = zoom out (increase chase distance).
          this.cameraInput.zoom += (this.lastPinchDistance - distance) * 0.018;
        }
        this.lastPinchDistance = distance;
        this.cameraInput.orbitX = 0;
        this.cameraInput.orbitY = 0;
        return;
      }

      this.cameraInput.orbitX += dx;
      this.cameraInput.orbitY += dy;
    };

    this.onCanvasPointerUp = (event) => {
      const pointer = this.pointerGestures.get(event.pointerId);
      if (!pointer) return;

      // Winch targeting fires only for a deliberate, short tap. A drag of any
      // meaningful distance keeps its camera-orbit meaning and never switches
      // or releases the cable.
      const isTap =
        event.type === "pointerup" &&
        this.pointerGestures.size === 1 &&
        !pointer.pinch &&
        pointer.travel < WINCH.tapMaxTravel &&
        performance.now() - pointer.startTime < WINCH.tapMaxDuration;

      this.pointerGestures.delete(event.pointerId);
      if (isTap) {
        this.dispatchEvent(
          new CustomEvent("winchtap", {
            detail: { x: event.clientX, y: event.clientY },
          }),
        );
      }

      if (this.pointerGestures.size === 0) {
        this.cameraInput.dragging = false;
        this.lastPinchDistance = 0;
        canvas.classList.remove("is-dragging");
      } else {
        // Continue smoothly with the remaining finger without a jump.
        this.lastPinchDistance = 0;
        this.#syncPinchBaseline();
      }
    };

    this.onWheel = (event) => {
      event.preventDefault();
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      this.cameraInput.zoom += Math.sign(event.deltaY) * Math.max(1, Math.abs(event.deltaY) * 0.012) * scale;
      this.#signalActivity();
    };

    this.onContextMenu = (event) => event.preventDefault();

    canvas.addEventListener("pointerdown", this.onCanvasPointerDown, { passive: false });
    canvas.addEventListener("pointermove", this.onCanvasPointerMove, { passive: false });
    canvas.addEventListener("pointerup", this.onCanvasPointerUp);
    canvas.addEventListener("pointercancel", this.onCanvasPointerUp);
    canvas.addEventListener("lostpointercapture", this.onCanvasPointerUp);
    canvas.addEventListener("wheel", this.onWheel, { passive: false });
    canvas.addEventListener("contextmenu", this.onContextMenu);
  }

  #syncPinchBaseline() {
    if (this.pointerGestures.size < 2) {
      this.lastPinchDistance = 0;
      return;
    }
    const points = [...this.pointerGestures.values()];
    this.lastPinchDistance = Math.hypot(
      points[0].x - points[1].x,
      points[0].y - points[1].y,
    );
  }

  consumeCameraInput() {
    const out = {
      orbitX: this.cameraInput.orbitX,
      orbitY: this.cameraInput.orbitY,
      zoom: this.cameraInput.zoom,
      dragging: this.cameraInput.dragging,
    };
    this.cameraInput.orbitX = 0;
    this.cameraInput.orbitY = 0;
    this.cameraInput.zoom = 0;
    return out;
  }

  // ------------------------------------------------------------------
  // Touch UI: steering pads + progressive vertical pedals
  // ------------------------------------------------------------------
  #bindTouchControls() {
    this.steerButtons = [...document.querySelectorAll("[data-steer]")];
    this.pedalButtons = [...document.querySelectorAll("[data-pedal]")];

    for (const button of this.steerButtons) {
      const direction = Number(button.dataset.steer);
      const down = (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.steerPointers.set(event.pointerId, { direction, button });
        button.classList.add("is-active");
        button.setAttribute("aria-pressed", "true");
        try {
          button.setPointerCapture(event.pointerId);
        } catch {
          // Ignore capture errors for synthetic pointers.
        }
        this.#updateTouchSteer();
        this.#signalActivity();
      };
      const up = (event) => {
        const active = this.steerPointers.get(event.pointerId);
        if (!active) return;
        this.steerPointers.delete(event.pointerId);
        active.button.classList.remove("is-active");
        active.button.setAttribute("aria-pressed", "false");
        this.#updateTouchSteer();
      };

      button.addEventListener("pointerdown", down, { passive: false });
      button.addEventListener("pointerup", up);
      button.addEventListener("pointercancel", up);
      button.addEventListener("lostpointercapture", up);
      button.addEventListener("contextmenu", (event) => event.preventDefault());
    }

    for (const button of this.pedalButtons) {
      const type = button.dataset.pedal;
      const fill = button.querySelector(".pedal-fill");
      const update = (event) => {
        const rect = button.getBoundingClientRect();
        const relative = clamp((event.clientY - rect.top) / rect.height, 0, 1);
        // Sliding up = more throttle/brake. Gas bottoms out at a 10% crawl.
        const amount =
          type === "throttle" ? 0.1 + (1 - relative) * 0.9 : 1 - relative;
        this.touchPedals.set(event.pointerId, { type, amount, button });
        button.classList.add("is-active");
        if (fill) fill.style.height = `${(amount * 100).toFixed(1)}%`;
        return amount;
      };

      const down = (event) => {
        event.preventDefault();
        event.stopPropagation();
        try {
          button.setPointerCapture(event.pointerId);
        } catch {
          // Ignore capture errors.
        }
        update(event);
        this.#signalActivity();
      };
      const move = (event) => {
        if (!this.touchPedals.has(event.pointerId)) return;
        event.preventDefault();
        update(event);
      };
      const up = (event) => {
        if (!this.touchPedals.has(event.pointerId)) return;
        this.touchPedals.delete(event.pointerId);
        const remaining = [...this.touchPedals.values()].filter(
          (pedal) => pedal.type === type,
        );
        if (remaining.length === 0) {
          button.classList.remove("is-active");
          if (fill) fill.style.height = "0%";
        } else {
          const top = remaining[remaining.length - 1];
          if (fill) fill.style.height = `${(top.amount * 100).toFixed(1)}%`;
        }
      };

      button.addEventListener("pointerdown", down, { passive: false });
      button.addEventListener("pointermove", move, { passive: false });
      button.addEventListener("pointerup", up);
      button.addEventListener("pointercancel", up);
      button.addEventListener("lostpointercapture", up);
      button.addEventListener("contextmenu", (event) => event.preventDefault());
    }
  }

  #updateTouchSteer() {
    let last = 0;
    for (const entry of this.steerPointers.values()) last = entry.direction;
    this.touchSteerDirection = last;
  }

  // ------------------------------------------------------------------
  // Winch hold button: pointer down/up only, and aggressively isolated so
  // holding the cable never starts a camera orbit or selects an anchor.
  // ------------------------------------------------------------------
  #bindWinchControls() {
    const button = document.querySelector("#btn-winch-reel");
    if (!button) return;
    this.winchButton = button;

    const setHeld = (held) => {
      this.winchHeld = held;
      this.state.winchReel = held || this.keys.has("KeyE");
      button.classList.toggle("is-active", held);
      button.setAttribute("aria-pressed", String(held));
    };

    const down = (event) => {
      event.preventDefault();
      event.stopPropagation();
      try {
        button.setPointerCapture(event.pointerId);
      } catch {
        // Ignore capture errors for synthetic pointers.
      }
      setHeld(true);
      this.#signalActivity();
    };

    const up = (event) => {
      if (!this.winchHeld) return;
      event.preventDefault();
      event.stopPropagation();
      setHeld(false);
    };

    button.addEventListener("pointerdown", down, { passive: false });
    button.addEventListener("pointerup", up, { passive: false });
    button.addEventListener("pointercancel", up, { passive: false });
    button.addEventListener("lostpointercapture", up);
    button.addEventListener("contextmenu", (event) => event.preventDefault());
  }

  // ------------------------------------------------------------------
  // Touch handbrake: latching hold button, safe for multi-touch alongside
  // steering and throttle.
  // ------------------------------------------------------------------
  #bindHandbrake() {
    const button = document.querySelector("#btn-handbrake");
    if (!button) return;
    this.handbrakeButton = button;

    const setHeld = (held) => {
      this.handbrakeHeld = held;
      button.classList.toggle("is-active", held);
      button.setAttribute("aria-pressed", String(held));
    };

    const down = (event) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      try {
        button.setPointerCapture(event.pointerId);
      } catch {
        // Ignore capture errors for synthetic pointers.
      }
      setHeld(true);
      this.#signalActivity();
    };

    const up = (event) => {
      if (!this.handbrakeHeld) return;
      event.preventDefault();
      event.stopPropagation();
      setHeld(false);
    };

    button.addEventListener("pointerdown", down, { passive: false });
    button.addEventListener("pointerup", up, { passive: false });
    button.addEventListener("pointercancel", up, { passive: false });
    button.addEventListener("lostpointercapture", up);
    button.addEventListener("contextmenu", (event) => event.preventDefault());
  }

  resetTouchInputs() {
    this.steerPointers.clear();
    this.touchPedals.clear();
    this.touchSteerDirection = 0;
    this.winchHeld = false;
    this.state.winchReel = false;
    this.handbrakeHeld = false;
    this.state.handbrake = 0;
    for (const button of this.steerButtons ?? []) {
      button.classList.remove("is-active");
      button.setAttribute("aria-pressed", "false");
    }
    for (const button of this.pedalButtons ?? []) {
      button.classList.remove("is-active");
      const fill = button.querySelector(".pedal-fill");
      if (fill) fill.style.height = "0%";
    }
    if (this.winchButton) {
      this.winchButton.classList.remove("is-active");
      this.winchButton.setAttribute("aria-pressed", "false");
    }
    if (this.handbrakeButton) {
      this.handbrakeButton.classList.remove("is-active");
      this.handbrakeButton.setAttribute("aria-pressed", "false");
    }
    this.cameraInput.dragging = false;
    this.pointerGestures.clear();
    this.canvas.classList.remove("is-dragging");
  }

  get isTouching() {
    return (
      this.steerPointers.size > 0 ||
      this.touchPedals.size > 0 ||
      this.handbrakeHeld
    );
  }

  #bindVisibility() {
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        this.clearKeys();
        this.resetTouchInputs();
      }
    });
  }

  #signalActivity() {
    this.dispatchEvent(new CustomEvent("activity"));
  }

  setActive(active) {
    this.active = active;
    if (!active) {
      this.clearKeys();
      this.resetTouchInputs();
      this.state.throttle = 0;
      this.state.brake = 0;
      this.state.steer = 0;
      this.state.handbrake = 0;
      this.state.winchReel = false;
    }
  }

  toggleHeadlights() {
    this.dispatchEvent(new CustomEvent("toggleheadlights"));
  }

  dispose() {
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.clearKeys);
  }
}
