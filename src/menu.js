import {
  DEVICE,
  GRAPHICS_PRESETS,
  PAINT_PRESETS,
  createRunStats,
  getGraphicsPreset,
  getPaintPreset,
} from "./config.js";

const STORAGE = {
  paint: "lowrange.paint.v1",
  quality: "lowrange.graphics.v1",
};

function readPreference(key, fallback) {
  try {
    return window.localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function writePreference(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Private browsing / storage-disabled modes simply do not persist.
  }
}

export function formatRunTime(seconds) {
  const safe = Math.max(0, Math.floor(Number(seconds) || 0));
  const minutes = Math.floor(safe / 60);
  const remainder = safe % 60;
  return `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
}

/**
 * Phase 6 front-end shell: title/garage, graphics selector, controls guide and
 * Summit completion summary. It deliberately owns no Three.js objects or
 * physics bodies; everything here is DOM state plus run statistics, so
 * restarting a trail never leaks listeners or allocations.
 */
export class Menu extends EventTarget {
  constructor({ vehicle, audio, input = null }) {
    super();
    this.vehicle = vehicle;
    this.audio = audio;
    this.input = input;

    this.paint = this.#validPaint(readPreference(STORAGE.paint, "olive"));
    const storedQuality = String(
      readPreference(STORAGE.quality, "AUTO"),
    ).toUpperCase();
    this.quality = GRAPHICS_PRESETS[storedQuality] ? storedQuality : "AUTO";

    this.started = false;
    this.runActive = false;
    this.runComplete = false;
    this.titleOpen = true;
    this.summitOpen = false;
    this.guideOpen = false;
    this.graphicsOpen = false;
    this.tabHidden = Boolean(document.hidden);
    this.runStats = createRunStats();
    this.finalStats = null;

    this.el = {
      title: document.querySelector("#title-screen"),
      start: document.querySelector("#btn-start-trail"),
      paintButtons: [...document.querySelectorAll("[data-paint]")],
      qualityButtons: [...document.querySelectorAll("[data-quality]")],
      qualityNote: document.querySelector("#title-quality-note"),
      titleDevice: document.querySelector("#title-device"),

      summit: document.querySelector("#summit-modal"),
      summitTime: document.querySelector("#summit-time"),
      summitWinch: document.querySelector("#summit-winch"),
      summitFuel: document.querySelector("#summit-fuel"),
      summitHealth: document.querySelector("#summit-health"),
      freeRoam: document.querySelector("#btn-free-roam"),
      restart: document.querySelector("#btn-restart-trail"),

      guide: document.querySelector("#guide-modal"),
      guideClose: document.querySelector("#btn-close-guide"),
      graphics: document.querySelector("#graphics-modal"),
      graphicsClose: document.querySelector("#btn-close-graphics"),
      graphicsDevice: document.querySelector("#graphics-device"),
      graphicsNote: document.querySelector("#graphics-note"),
      hud: document.querySelector("#hud"),
    };

    this.#bindActions();
    this.#bindKeyboard();

    // Apply the persisted garage selection immediately. This happens before
    // the first frame is shown, so saved paint never flashes olive first.
    this.vehicle?.setBodyColor(getPaintPreset(this.paint).hex);
    this.#syncPaintButtons();
    this.#syncQualityButtons();
    this.#syncQualityCopy();
    this.#syncOverlays();

    if (this.el.titleDevice) {
      this.el.titleDevice.textContent = DEVICE.isTouch
        ? "TOUCH / GAMEPAD READY"
        : "KEYBOARD / GAMEPAD READY";
    }
  }

  get isBlocking() {
    return (
      this.titleOpen ||
      this.summitOpen ||
      this.guideOpen ||
      this.graphicsOpen
    );
  }

  get canDrive() {
    return this.started && !this.isBlocking && !this.tabHidden;
  }

  get elapsedTime() {
    return this.runStats.elapsedTime;
  }

  get winchCount() {
    return this.runStats.winchCount;
  }

  get checkpointReached() {
    return this.runStats.checkpointReached;
  }

  #bindActions() {
    this.el.start?.addEventListener("click", () => {
      this.startRun();
      this.el.start.blur();
    });

    for (const button of this.el.paintButtons) {
      button.addEventListener("click", () => {
        this.setPaint(button.dataset.paint);
        button.blur();
      });
    }

    for (const button of this.el.qualityButtons) {
      button.addEventListener("click", () => {
        this.setQuality(button.dataset.quality);
        button.blur();
      });
    }

    this.el.freeRoam?.addEventListener("click", () => {
      this.freeRoam();
      this.el.freeRoam.blur();
    });

    this.el.restart?.addEventListener("click", () => {
      this.restartRun();
      this.el.restart.blur();
    });

    this.el.guideClose?.addEventListener("click", () => {
      this.closeGuide();
      this.el.guideClose.blur();
    });

    this.el.graphicsClose?.addEventListener("click", () => {
      this.closeGraphics();
      this.el.graphicsClose.blur();
    });

    for (const button of document.querySelectorAll("[data-close-graphics]")) {
      button.addEventListener("click", () => {
        this.closeGraphics();
        button.blur();
      });
    }

    for (const overlay of [this.el.guide, this.el.graphics]) {
      overlay?.addEventListener("pointerdown", (event) => {
        if (event.target !== overlay) return;
        if (overlay === this.el.guide) this.closeGuide();
        else this.closeGraphics();
      });
    }

    this.input?.addEventListener("gamepadchange", (event) => {
      if (!this.el.titleDevice || !this.titleOpen) return;
      this.el.titleDevice.textContent = event.detail?.connected
        ? "GAMEPAD CONNECTED"
        : "KEYBOARD / TOUCH / GAMEPAD";
    });
  }

  #bindKeyboard() {
    this.onKeyDown = (event) => {
      if (event.repeat) return;
      if (event.key === "Escape") {
        if (this.graphicsOpen) {
          this.closeGraphics();
          event.preventDefault();
        } else if (this.guideOpen) {
          this.closeGuide();
          event.preventDefault();
        }
        return;
      }
      if (event.key === "?" && !this.titleOpen && !this.summitOpen) {
        this.toggleGuide();
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", this.onKeyDown);
  }

  #validPaint(id) {
    return PAINT_PRESETS.some((preset) => preset.id === id)
      ? id
      : PAINT_PRESETS[0].id;
  }

  setPaint(id) {
    const preset = getPaintPreset(id);
    if (!preset) return this.paint;
    this.paint = preset.id;
    this.vehicle?.setBodyColor(preset.hex);
    this.#syncPaintButtons();
    writePreference(STORAGE.paint, preset.id);
    this.dispatchEvent(
      new CustomEvent("paintchange", { detail: { ...preset } }),
    );
    return this.paint;
  }

  setQuality(tier) {
    const next = GRAPHICS_PRESETS[tier] ? tier : "AUTO";
    this.quality = next;
    this.#syncQualityButtons();
    this.#syncQualityCopy();
    writePreference(STORAGE.quality, next);
    this.dispatchEvent(
      new CustomEvent("qualitychange", {
        detail: { tier: next, preset: getGraphicsPreset(next) },
      }),
    );
    return next;
  }

  #syncPaintButtons() {
    for (const button of this.el.paintButtons) {
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.paint === this.paint),
      );
    }
  }

  #syncQualityButtons() {
    for (const button of this.el.qualityButtons) {
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.quality === this.quality),
      );
    }
  }

  #syncQualityCopy() {
    const preset = getGraphicsPreset(this.quality);
    if (this.el.qualityNote) this.el.qualityNote.textContent = preset.note;
    if (this.el.graphicsNote) {
      this.el.graphicsNote.textContent =
        `${preset.note}. Changes apply live and are saved for the next visit.`;
    }
    if (this.el.graphicsDevice) {
      this.el.graphicsDevice.textContent =
        `${DEVICE.profile.toUpperCase()} DEVICE · ${preset.shadows ? `${preset.shadowMapSize}PX SHADOWS` : "SOFT CONTACT SHADOW"} · ${preset.particles} PARTICLES`;
    }
  }

  #syncOverlays() {
    if (this.el.title) this.el.title.hidden = !this.titleOpen;
    if (this.el.summit) this.el.summit.hidden = !this.summitOpen;
    if (this.el.guide) this.el.guide.hidden = !this.guideOpen;
    if (this.el.graphics) this.el.graphics.hidden = !this.graphicsOpen;

    document.body.classList.toggle("title-open", this.titleOpen);
    if (this.el.hud) {
      this.el.hud.setAttribute("aria-hidden", String(this.titleOpen));
    }
  }

  #announceBlocking() {
    this.dispatchEvent(
      new CustomEvent("blockingchange", {
        detail: { blocking: this.isBlocking, canDrive: this.canDrive },
      }),
    );
  }

  startRun() {
    if (this.started) return;
    this.started = true;
    this.titleOpen = false;
    this.runComplete = false;
    this.runActive = true;
    this.summitOpen = false;
    this.guideOpen = false;
    this.graphicsOpen = false;
    this.runStats = createRunStats();
    this.finalStats = null;

    this.audio?.unlock();
    this.#syncOverlays();
    this.dispatchEvent(new CustomEvent("start"));
    this.#announceBlocking();
  }

  update(dt) {
    if (!this.runActive || this.tabHidden || this.isBlocking) return;
    this.runStats.elapsedTime += Math.min(Math.max(dt, 0), 0.25);
  }

  setCheckpoint(count) {
    this.runStats.checkpointReached = Math.max(
      this.runStats.checkpointReached,
      Math.min(Math.max(Math.round(count), 0), 5),
    );
  }

  noteWinchRecovery() {
    this.runStats.winchCount += 1;
    return this.runStats.winchCount;
  }

  finishRun({ fuel = 0, durability = 0 } = {}) {
    if (!this.started || this.runComplete) return;
    this.runActive = false;
    this.runComplete = true;
    this.runStats.checkpointReached = 5;
    this.finalStats = {
      ...this.runStats,
      fuel: Math.max(0, Math.min(100, Number(fuel) || 0)),
      durability: Math.max(0, Math.min(100, Number(durability) || 0)),
    };

    if (this.el.summitTime) {
      this.el.summitTime.textContent = formatRunTime(this.runStats.elapsedTime);
    }
    if (this.el.summitWinch) {
      this.el.summitWinch.textContent = String(this.runStats.winchCount);
    }
    if (this.el.summitFuel) {
      this.el.summitFuel.textContent = `${Math.round(this.finalStats.fuel)}%`;
    }
    if (this.el.summitHealth) {
      this.el.summitHealth.textContent =
        `${Math.round(this.finalStats.durability)}%`;
    }

    this.summitOpen = true;
    this.#syncOverlays();
    this.dispatchEvent(
      new CustomEvent("finish", { detail: { ...this.finalStats } }),
    );
    this.#announceBlocking();
  }

  freeRoam() {
    if (!this.summitOpen) return;
    this.summitOpen = false;
    this.#syncOverlays();
    this.dispatchEvent(new CustomEvent("freeroam"));
    this.#announceBlocking();
  }

  restartRun() {
    this.started = true;
    this.titleOpen = false;
    this.runActive = true;
    this.runComplete = false;
    this.summitOpen = false;
    this.guideOpen = false;
    this.graphicsOpen = false;
    this.runStats = createRunStats();
    this.finalStats = null;

    this.#syncOverlays();
    this.dispatchEvent(new CustomEvent("restart"));
    this.#announceBlocking();
  }

  openGuide() {
    if (this.titleOpen || this.guideOpen) return;
    this.guideOpen = true;
    this.graphicsOpen = false;
    this.#syncOverlays();
    this.#announceBlocking();
    this.el.guideClose?.focus({ preventScroll: true });
  }

  closeGuide() {
    if (!this.guideOpen) return;
    this.guideOpen = false;
    this.#syncOverlays();
    this.#announceBlocking();
  }

  toggleGuide() {
    if (this.guideOpen) this.closeGuide();
    else this.openGuide();
  }

  openGraphics() {
    if (this.titleOpen || this.graphicsOpen) return;
    this.graphicsOpen = true;
    this.guideOpen = false;
    this.#syncOverlays();
    this.#announceBlocking();
    this.el.graphicsClose?.focus({ preventScroll: true });
  }

  closeGraphics() {
    if (!this.graphicsOpen) return;
    this.graphicsOpen = false;
    this.#syncOverlays();
    this.#announceBlocking();
  }

  toggleGraphics() {
    if (this.graphicsOpen) this.closeGraphics();
    else this.openGraphics();
  }

  setTabHidden(hidden) {
    this.tabHidden = Boolean(hidden);
  }

  dispose() {
    window.removeEventListener("keydown", this.onKeyDown);
  }
}
