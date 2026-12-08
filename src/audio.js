import { AUDIO, ENGINE, WINCH, clamp, lerp } from "./config.js";

/**
 * Phase 5 zero-asset soundscape.
 *
 * Everything is synthesised from oscillators and one pooled noise buffer:
 *  - a saw + triangle engine with a low-pass and warm waveshaper,
 *  - looping tyre noise whose band-pass follows the surface and slip,
 *  - a tension-pitched winch motor,
 *  - short pneumatic and impact one-shots.
 *
 * The AudioContext is created lazily from the first pointerdown or keydown so
 * Chrome and iOS Safari never log an autoplay warning. Every gain change uses
 * `setTargetAtTime` (or a short exponential envelope for one-shots) to avoid
 * clicks and pops.
 */
export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.ready = false;
    this.supported = true;
    this.muted = false;
    this.hidden = Boolean(document.hidden);
    this.noiseBuffer = null;
    this._suspendTimer = null;

    this.engine = null;
    this.tire = null;
    this.winch = null;
    this.master = null;

    this.lastSurfaceType = "";
    this.lastAirHissTime = -Infinity;
    this.lastImpactTime = -Infinity;

    this._unlockHandler = () => this.#unlock();
    this._visibilityHandler = () => this.setHidden(document.hidden);

    window.addEventListener("pointerdown", this._unlockHandler, {
      capture: true,
      passive: true,
    });
    window.addEventListener("keydown", this._unlockHandler, {
      capture: true,
      passive: true,
    });
    document.addEventListener("visibilitychange", this._visibilityHandler);
  }

  // ------------------------------------------------------------------
  // Autoplay unlock + graph construction
  // ------------------------------------------------------------------
  #unlock() {
    if (!this.supported) return;
    try {
      if (!this.ctx) this.#createContext();
      if (!this.ctx) return;
      if (this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {
          // A locked context simply stays silent until the next gesture.
        });
      }
    } catch {
      this.supported = false;
    }
  }

  #createContext() {
    const AudioContextClass =
      window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) {
      this.supported = false;
      return;
    }

    try {
      this.ctx = new AudioContextClass({ latencyHint: "interactive" });
    } catch {
      try {
        this.ctx = new AudioContextClass();
      } catch {
        this.supported = false;
        this.ctx = null;
        return;
      }
    }

    const ctx = this.ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0.0001;

    // A gentle limiter keeps four simultaneous layers from clipping.
    if (typeof ctx.createDynamicsCompressor === "function") {
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -18;
      compressor.knee.value = 22;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.004;
      compressor.release.value = 0.22;
      this.master.connect(compressor).connect(ctx.destination);
    } else {
      this.master.connect(ctx.destination);
    }

    this.noiseBuffer = this.#createNoiseBuffer();
    this.#buildEngine();
    this.#buildTireNoise();
    this.#buildWinch();
    this.ready = true;

    const now = ctx.currentTime;
    this.master.gain.setTargetAtTime(
      this.muted || this.hidden ? 0.0001 : AUDIO.masterGain,
      now + 0.02,
      0.12,
    );
  }

  #createNoiseBuffer() {
    const ctx = this.ctx;
    const seconds = 2;
    const length = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);

    // A lightly smoothed white-noise bed. The one-pole mix keeps the file tiny
    // while still leaving plenty of high-frequency energy for water splash.
    let previous = 0;
    for (let i = 0; i < length; i += 1) {
      const white = Math.random() * 2 - 1;
      previous = white * 0.86 + previous * 0.14;
      data[i] = previous;
    }

    // Crossfade the loop seam so the 2 s repeat does not tick.
    const fadeLength = Math.min(256, Math.floor(length / 8));
    for (let i = 0; i < fadeLength; i += 1) {
      const t = i / fadeLength;
      const lastIndex = length - fadeLength + i;
      data[lastIndex] = data[lastIndex] * (1 - t) + data[i] * t;
    }

    return buffer;
  }

  #buildEngine() {
    const ctx = this.ctx;

    const saw = ctx.createOscillator();
    saw.type = "sawtooth";
    saw.frequency.value = AUDIO.engineIdleHz;

    const sub = ctx.createOscillator();
    sub.type = "triangle";
    sub.frequency.value = AUDIO.engineIdleHz * 0.5;

    const sawGain = ctx.createGain();
    sawGain.gain.value = 0.58;
    const subGain = ctx.createGain();
    subGain.gain.value = 0.92;

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = AUDIO.engineCutoffIdle;
    filter.Q.value = 1.05;

    const shaper = ctx.createWaveShaper();
    shaper.curve = makeSaturationCurve(2.1);
    shaper.oversample = "2x";

    const bus = ctx.createGain();
    bus.gain.value = 0;

    saw.connect(sawGain).connect(filter);
    sub.connect(subGain).connect(filter);
    filter.connect(shaper).connect(bus).connect(this.master);

    saw.start();
    sub.start();

    this.engine = { saw, sub, sawGain, subGain, filter, shaper, bus };
  }

  #buildTireNoise() {
    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    source.buffer = this.noiseBuffer;
    source.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = 900;
    filter.Q.value = 0.8;

    const gain = ctx.createGain();
    gain.gain.value = 0;

    source.connect(filter).connect(gain).connect(this.master);
    source.start();

    this.tire = { source, filter, gain };
  }

  #buildWinch() {
    const ctx = this.ctx;

    const oscillator = ctx.createOscillator();
    oscillator.type = "sawtooth";
    oscillator.frequency.value = AUDIO.winchBaseHz;

    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = 1_000;
    filter.Q.value = 2.4;

    const gain = ctx.createGain();
    gain.gain.value = 0;

    const lfo = ctx.createOscillator();
    lfo.type = "sine";
    lfo.frequency.value = AUDIO.winchLfoHz;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = AUDIO.winchLfoDepth;
    lfo.connect(lfoGain).connect(oscillator.frequency);

    oscillator.connect(filter).connect(gain).connect(this.master);
    oscillator.start();
    lfo.start();

    this.winch = { oscillator, filter, gain, lfo, lfoGain };
  }

  // ------------------------------------------------------------------
  // Per-frame sound control
  // ------------------------------------------------------------------
  update(dt, { vehicle, drivetrain, input, winch } = {}) {
    if (!this.ready || !this.ctx || !vehicle || !drivetrain) return;

    const now = this.ctx.currentTime;
    const smoothing = AUDIO.smoothing;

    const rpm = vehicle.outOfFuel ? 0 : drivetrain.engineRpm;
    const rpmRange = ENGINE.redlineRpm - ENGINE.idleRpm;
    const rpmNormalized = clamp(
      (rpm - ENGINE.idleRpm) / rpmRange,
      0,
      1,
    );
    const throttle = clamp(input?.throttle ?? 0, 0, 1);
    const mode = drivetrain.modeConfig;
    const load = clamp((mode.torqueMultiplier - 1) / 1.8, 0, 1);

    // Engine: firing frequency follows the tachometer, while the filter and
    // gain open with throttle so a loaded 4L climb has real weight.
    const engineHz = lerp(
      AUDIO.engineIdleHz,
      AUDIO.engineRedlineHz,
      rpmNormalized,
    );
    this.engine.saw.frequency.setTargetAtTime(engineHz, now, smoothing);
    // Low-range torque leans on the triangle sub and a slightly longer throw,
    // which reads as a deeper, heavier idle under 4L load without changing the
    // tachometer-derived firing frequency.
    this.engine.sub.frequency.setTargetAtTime(
      engineHz * (0.5 - load * 0.02),
      now,
      0.09,
    );
    this.engine.sawGain.gain.setTargetAtTime(
      0.58 - load * 0.14,
      now,
      smoothing,
    );
    this.engine.subGain.gain.setTargetAtTime(
      0.92 + load * 0.14,
      now,
      smoothing,
    );

    const cutoff = clamp(
      AUDIO.engineCutoffIdle +
        throttle * AUDIO.engineCutoffThrottle +
        rpmNormalized * 620 +
        load * throttle * 240,
      220,
      3_400,
    );
    this.engine.filter.frequency.setTargetAtTime(cutoff, now, smoothing);

    const engineGain = vehicle.outOfFuel
      ? 0
      : AUDIO.engineGainIdle +
        throttle * AUDIO.engineGainThrottle +
        load * throttle * AUDIO.engineGainLoad;
    this.engine.bus.gain.setTargetAtTime(engineGain, now, smoothing);

    // Tyres: filter shape changes with the dominant surface, volume with speed
    // and the average contact slip reported by the drivetrain.
    const surfaceType = drivetrain.currentSurface?.surfaceType ?? "DIRT";
    const speed = Math.abs(vehicle.forwardSpeed ?? 0);
    const speedNormalized = clamp(speed / 13, 0, 1);
    const slip = clamp(drivetrain.averageWheelSlip ?? 0, 0, 1);

    let tireHz = 950;
    let tireQ = 0.8;
    let tireType = "bandpass";
    let tireGain = 0;
    switch (surfaceType) {
      case "MUD":
        tireHz = 280 + speedNormalized * 90;
        tireQ = 1.15;
        tireGain =
          speedNormalized * 0.09 + slip * 0.075;
        break;
      case "WATER":
        tireHz = 1_500 + speedNormalized * 550;
        tireQ = 0.72;
        tireType = "highpass";
        tireGain =
          speedNormalized * 0.105 + slip * 0.04;
        break;
      case "ROCK":
        tireHz = 2_500 + speedNormalized * 600;
        tireQ = 2.2;
        tireType = "highpass";
        // Rubber chirp only when the contact actually breaks traction.
        tireGain = slip > 0.2 ? slip * 0.085 : 0;
        break;
      case "DIRT":
      default:
        tireHz = 900 + speedNormalized * 260;
        tireQ = 0.78;
        tireGain =
          speedNormalized * 0.075 + slip * 0.045;
        break;
    }

    if (this.tire.filter.type !== tireType) {
      this.tire.filter.type = tireType;
    }
    this.tire.filter.frequency.setTargetAtTime(tireHz, now, 0.1);
    this.tire.filter.Q.setTargetAtTime(tireQ, now, 0.1);
    const grounded = vehicle.isGrounded ? 1 : 0.16;
    this.tire.gain.gain.setTargetAtTime(
      clamp(tireGain, 0, AUDIO.tireGainMax) * grounded,
      now,
      0.08,
    );
    this.lastSurfaceType = surfaceType;

    // Winch: an electric whine that rises with cable tension.
    const reeling = Boolean(winch?.reeling);
    const tensionNormalized = clamp(
      winch?.hud?.tensionNormalized ??
        (winch?.tension ?? 0) / WINCH.maxTension,
      0,
      1,
    );
    const winchHz = lerp(
      AUDIO.winchBaseHz,
      AUDIO.winchTensionHz,
      tensionNormalized,
    );
    this.winch.oscillator.frequency.setTargetAtTime(winchHz, now, 0.05);
    this.winch.filter.frequency.setTargetAtTime(
      760 + tensionNormalized * 900,
      now,
      0.08,
    );
    this.winch.lfoGain.gain.setTargetAtTime(
      AUDIO.winchLfoDepth + tensionNormalized * 5,
      now,
      0.1,
    );
    this.winch.gain.gain.setTargetAtTime(
      reeling ? AUDIO.winchGain : 0,
      now,
      0.045,
    );
  }

  // ------------------------------------------------------------------
  // One-shots
  // ------------------------------------------------------------------
  playAirHiss() {
    if (!this.ready || !this.ctx || this.muted || this.hidden) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    if (now - this.lastAirHissTime < 0.08) return;
    this.lastAirHissTime = now;

    const source = ctx.createBufferSource();
    source.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = "highpass";
    filter.frequency.value = AUDIO.airHissHighpass;
    filter.Q.value = 0.65;

    const gain = ctx.createGain();
    const duration = AUDIO.airHissDuration;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(
      AUDIO.airHissGain,
      now + 0.018,
    );
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    source.connect(filter).connect(gain).connect(this.master);
    const offset = Math.random() * (this.noiseBuffer.duration - 0.5);
    source.start(now, offset, duration + 0.02);
    source.onended = () => {
      source.disconnect();
      filter.disconnect();
      gain.disconnect();
    };
  }

  playImpact(impact) {
    if (!this.ready || !this.ctx || this.muted || this.hidden) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    if (now - this.lastImpactTime < 0.07) return;
    this.lastImpactTime = now;

    const level = clamp((impact - 5.5) / 24, 0.08, 1);

    // Pitch-dropping sine thump for the chassis.
    const thump = ctx.createOscillator();
    thump.type = "sine";
    thump.frequency.setValueAtTime(110, now);
    thump.frequency.exponentialRampToValueAtTime(38, now + 0.28);

    const thumpGain = ctx.createGain();
    thumpGain.gain.setValueAtTime(0.0001, now);
    thumpGain.gain.exponentialRampToValueAtTime(
      AUDIO.impactGain * level,
      now + 0.012,
    );
    thumpGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.33);

    thump.connect(thumpGain).connect(this.master);
    thump.start(now);
    thump.stop(now + 0.35);
    thump.onended = () => {
      thump.disconnect();
      thumpGain.disconnect();
    };

    // Damped noise burst for the body panels and loose trail debris.
    const noise = ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(900, now);
    filter.frequency.exponentialRampToValueAtTime(260, now + 0.18);
    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.0001, now);
    noiseGain.gain.exponentialRampToValueAtTime(
      AUDIO.impactNoiseGain * level,
      now + 0.008,
    );
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.2);

    noise.connect(filter).connect(noiseGain).connect(this.master);
    const offset = Math.random() * (this.noiseBuffer.duration - 0.4);
    noise.start(now, offset, 0.22);
    noise.onended = () => {
      noise.disconnect();
      filter.disconnect();
      noiseGain.disconnect();
    };
  }

  // ------------------------------------------------------------------
  // Mute + lifecycle
  // ------------------------------------------------------------------
  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.ctx && this.master && !this.hidden) {
      this.#rampMasterGain();
    }
    return this.muted;
  }

  /**
   * Tab-switch / phone screen-lock guard. The master fades over ~60 ms before
   * the context is suspended, so locking the phone can never leave the engine
   * note ringing in the background. Returning restores the last mute state.
   */
  setHidden(hidden) {
    const next = Boolean(hidden);
    if (next === this.hidden && this.ctx) return;
    this.hidden = next;
    if (!this.ctx || !this.master) return;

    if (this._suspendTimer) {
      window.clearTimeout(this._suspendTimer);
      this._suspendTimer = null;
    }

    if (this.hidden) {
      const now = this.ctx.currentTime;
      this.master.gain.cancelScheduledValues(now);
      this.master.gain.setTargetAtTime(0.0001, now, 0.055);
      this._suspendTimer = window.setTimeout(() => {
        this._suspendTimer = null;
        if (this.hidden && this.ctx?.state === "running") {
          this.ctx.suspend().catch(() => {});
        }
      }, 320);
      return;
    }

    const resume = this.ctx.state === "suspended"
      ? this.ctx.resume().catch(() => {})
      : Promise.resolve();
    resume.then(() => this.#rampMasterGain());
  }

  #rampMasterGain() {
    if (!this.ctx || !this.master) return;
    const now = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(now);
    this.master.gain.setTargetAtTime(
      this.muted || this.hidden ? 0.0001 : AUDIO.masterGain,
      now,
      0.06,
    );
  }

  toggleMuted() {
    return this.setMuted(!this.muted);
  }

  unlock() {
    this.#unlock();
  }

  dispose() {
    this.ready = false;
    if (this._suspendTimer) {
      window.clearTimeout(this._suspendTimer);
      this._suspendTimer = null;
    }
    window.removeEventListener("pointerdown", this._unlockHandler, {
      capture: true,
    });
    window.removeEventListener("keydown", this._unlockHandler, {
      capture: true,
    });
    document.removeEventListener("visibilitychange", this._visibilityHandler);
    if (this.ctx && this.ctx.state !== "closed") {
      this.ctx.close().catch(() => {});
    }
    this.ctx = null;
  }
}

/**
 * Normalised tanh curve for the exhaust waveshaper. Keeping the curve inside
 * ±1 prevents clipping when the engine bus opens fully in low range.
 */
function makeSaturationCurve(amount) {
  const samples = 1_024;
  const curve = new Float32Array(samples);
  const normaliser = Math.tanh(amount);
  for (let i = 0; i < samples; i += 1) {
    const x = (i * 2) / (samples - 1) - 1;
    curve[i] = Math.tanh(x * amount) / normaliser;
  }
  return curve;
}
