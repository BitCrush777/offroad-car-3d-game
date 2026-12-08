import * as THREE from "three";
import {
  PARTICLES,
  clamp,
  getGraphicsPreset,
} from "./config.js";

const UP = new THREE.Vector3(0, 1, 0);
const LOCAL_FORWARD = new THREE.Vector3(0, 0, -1);

const KIND = {
  DUST: 0,
  MUD: 1,
  WATER: 2,
};

const PRESET = {
  [KIND.DUST]: {
    color: PARTICLES.dustColor,
    size: 0.44,
    growth: 0.55,
    gravity: -0.55,
    drag: 1.8,
    life: [0.9, 1.9],
    lift: [0.7, 2.0],
    spread: 0.9,
    speedBias: 0.28,
  },
  [KIND.MUD]: {
    color: PARTICLES.mudColor,
    size: 0.15,
    growth: 0.02,
    gravity: -9.8,
    drag: 0.55,
    life: [0.55, 1.05],
    lift: [1.3, 2.8],
    spread: 1.4,
    speedBias: 0.48,
  },
  [KIND.WATER]: {
    color: PARTICLES.waterColor,
    size: 0.22,
    growth: 0.3,
    gravity: -7.4,
    drag: 0.9,
    life: [0.45, 0.95],
    lift: [2.1, 4.1],
    spread: 1.6,
    speedBias: 0.55,
  },
};

function makeSpriteTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, "rgba(255,255,255,1)");
  gradient.addColorStop(0.42, "rgba(255,255,255,0.8)");
  gradient.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function srgbColor(hex) {
  return new THREE.Color(hex).convertLinearToSRGB();
}

/**
 * Pooled tyre spray: one Points draw call, per-particle size/alpha/colour.
 * Dust, mud clods and water splashes share the pool so the cap is exact.
 */
export class ParticleSystem {
  constructor(parent) {
    // Buffers are sized for the highest tier once; changing quality only
    // moves the active pool cap, so presets can switch live with no allocation
    // hitch and no leaked geometry on restart.
    this.maxCap = Math.max(
      PARTICLES.desktopCap,
      PARTICLES.mobileCap,
      PARTICLES.lowCap,
      PARTICLES.highCap,
    );
    this.cap = getGraphicsPreset("AUTO").particles;
    this.quality = "AUTO";
    this.pool = Array.from({ length: this.maxCap }, () => ({
      x: 0, y: 0, z: 0,
      vx: 0, vy: 0, vz: 0,
      life: 0, maxLife: 1,
      size: 0.1, growth: 0,
      gravity: 0, drag: 0,
      r: 1, g: 1, b: 1,
    }));
    this.count = 0;
    this.emitAccumulator = [0, 0, 0, 0];

    this.positions = new Float32Array(this.maxCap * 3);
    this.sizes = new Float32Array(this.maxCap);
    this.alphas = new Float32Array(this.maxCap);
    this.colors = new Float32Array(this.maxCap * 3);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute("aSize", new THREE.BufferAttribute(this.sizes, 1).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute("aAlpha", new THREE.BufferAttribute(this.alphas, 1).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute("aColor", new THREE.BufferAttribute(this.colors, 3).setUsage(THREE.DynamicDrawUsage));

    const material = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: makeSpriteTexture() },
      },
      transparent: true,
      depthWrite: false,
      toneMapped: false,
      vertexShader: /* glsl */ `
        attribute float aSize;
        attribute float aAlpha;
        attribute vec3 aColor;
        varying float vAlpha;
        varying vec3 vColor;
        void main() {
          vAlpha = aAlpha;
          vColor = aColor;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize * (330.0 / max(1.0, -mv.z));
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        varying float vAlpha;
        varying vec3 vColor;
        void main() {
          vec4 sprite = texture2D(uMap, gl_PointCoord);
          if (sprite.a < 0.015) discard;
          gl_FragColor = vec4(vColor, sprite.a * vAlpha);
        }
      `,
    });

    this.points = new THREE.Points(geometry, material);
    this.points.name = "TyreSpray";
    this.points.frustumCulled = false;
    this.points.renderOrder = 4;
    parent.add(this.points);
    this.geometry = geometry;
    this.material = material;
    this.scratch = {
      forward: new THREE.Vector3(),
      backward: new THREE.Vector3(),
      position: new THREE.Vector3(),
      color: new THREE.Color(),
    };
  }

  clear() {
    this.count = 0;
    this.emitAccumulator.fill(0);
    this.geometry.setDrawRange(0, 0);
  }

  /** Move the active pool cap without reallocating its typed buffers. */
  setCap(cap) {
    const next = clamp(Math.round(cap), 0, this.maxCap);
    if (next === this.cap) return this.cap;
    this.cap = next;
    if (this.count > next) {
      this.count = next;
      this.geometry.setDrawRange(0, next);
    }
    return this.cap;
  }

  applyGraphicsQuality(tier) {
    this.quality = tier;
    const preset = getGraphicsPreset(tier);
    this.setCap(preset.particles);
    return this.cap;
  }

  update(dt, vehicle) {
    this.#spawnFromWheels(dt, vehicle);
    this.#integrate(dt);
    this.#writeBuffers();
  }

  #spawnFromWheels(dt, vehicle) {
    const wheels = vehicle.raycastVehicle?.wheelInfos;
    const drivetrain = vehicle.drivetrain;
    if (!wheels || !drivetrain) return;

    const body = vehicle.body;
    const speed = Math.hypot(body.velocity.x, body.velocity.z);
    const throttle = vehicle.forwardSpeed >= 0 ? drivetrain.lastThrottle ?? 0 : 0;
    const forward = this.scratch.forward
      .copy(LOCAL_FORWARD)
      .applyQuaternion(vehicle.root.quaternion);
    this.scratch.backward.copy(forward).multiplyScalar(-1);

    for (let index = 0; index < wheels.length; index += 1) {
      const wheel = wheels[index];
      const surface = drivetrain.wheelSurface?.[index];
      if (!wheel.isInContact || !surface) continue;
      const hit = wheel.raycastResult?.hitPointWorld;
      if (!hit) continue;

      const kind = surface.surfaceType === "WATER"
        ? KIND.WATER
        : surface.surfaceType === "MUD"
          ? KIND.MUD
          : surface.surfaceType === "ROCK"
            ? KIND.DUST
            : KIND.DUST;

      const slip = Boolean(wheel.sliding);
      const waterDepth = surface.waterDepth ?? 0;
      const activity = kind === KIND.WATER
        ? (speed > 0.8 && waterDepth > 0.08 ? clamp(speed / 5, 0.25, 1.4) : 0)
        : kind === KIND.MUD
          ? clamp((speed - 0.6) / 7, 0, 1) * 0.8 + (slip ? 0.5 : 0) + (throttle > 0.2 ? 0.22 : 0)
          : (speed > 2.4 ? clamp((speed - 2.4) / 10, 0, 0.75) : 0) + (slip ? 0.7 : 0);
      if (activity <= 0.02) {
        this.emitAccumulator[index] = 0;
        continue;
      }

      const preset = PRESET[kind];
      const rate = kind === KIND.WATER
        ? 34 * activity
        : kind === KIND.MUD
          ? 20 * activity
          : 11 * activity;
      this.emitAccumulator[index] += rate * dt;
      let emitCount = Math.floor(this.emitAccumulator[index]);
      if (emitCount <= 0) continue;
      this.emitAccumulator[index] -= emitCount;
      emitCount = Math.min(emitCount, 8);
      if (speed < 0.45 && !slip) continue;

      for (let n = 0; n < emitCount; n += 1) {
        if (this.count >= this.cap) break;
        this.#spawn(
          kind,
          preset,
          hit.x,
          hit.y,
          hit.z,
          this.scratch.backward,
          forward,
          body,
          speed,
        );
      }
    }
  }

  #spawn(kind, preset, x, y, z, backward, forward, body, speed) {
    const particle = this.pool[this.count];
    this.count += 1;

    const jitter = 0.26;
    particle.x = x + backward.x * 0.34 + (Math.random() - 0.5) * jitter;
    particle.y = y + 0.12 + Math.random() * 0.12;
    particle.z = z + backward.z * 0.34 + (Math.random() - 0.5) * jitter;

    const spread = preset.spread;
    const lateral = (Math.random() - 0.5) * spread * 2.2;
    const behind = preset.speedBias * speed * (0.4 + Math.random() * 0.8);
    particle.vx = body.velocity.x * 0.18 + backward.x * behind - forward.x * lateral;
    particle.vz = body.velocity.z * 0.18 + backward.z * behind - forward.z * lateral;
    particle.vy = preset.lift[0] + Math.random() * (preset.lift[1] - preset.lift[0]);
    if (kind === KIND.DUST) particle.vy += speed * 0.03;

    particle.maxLife = preset.life[0] + Math.random() * (preset.life[1] - preset.life[0]);
    particle.life = particle.maxLife;
    particle.size = preset.size * (0.7 + Math.random() * 0.75);
    particle.growth = preset.growth;
    particle.gravity = preset.gravity;
    particle.drag = preset.drag;

    const color = this.scratch.color.copy(presetColor(preset)).multiplyScalar(0.82 + Math.random() * 0.32);
    particle.r = color.r;
    particle.g = color.g;
    particle.b = color.b;
  }

  #integrate(dt) {
    for (let i = this.count - 1; i >= 0; i -= 1) {
      const particle = this.pool[i];
      particle.life -= dt;
      if (particle.life <= 0) {
        this.count -= 1;
        this.pool[i] = this.pool[this.count];
        this.pool[this.count] = particle;
        continue;
      }
      const damping = 1 / (1 + particle.drag * dt);
      particle.vx *= damping;
      particle.vz *= damping;
      particle.vy = particle.vy * damping + particle.gravity * dt;
      particle.x += particle.vx * dt;
      particle.y += particle.vy * dt;
      particle.z += particle.vz * dt;
      particle.size += particle.growth * dt;
    }
  }

  #writeBuffers() {
    const count = this.count;
    const positions = this.positions;
    const sizes = this.sizes;
    const alphas = this.alphas;
    const colors = this.colors;

    for (let i = 0; i < count; i += 1) {
      const particle = this.pool[i];
      const offset = i * 3;
      positions[offset] = particle.x;
      positions[offset + 1] = particle.y;
      positions[offset + 2] = particle.z;
      sizes[i] = particle.size;
      const lifeRatio = clamp(particle.life / particle.maxLife, 0, 1);
      alphas[i] = Math.pow(lifeRatio, 0.7) * 0.82;
      colors[offset] = particle.r;
      colors[offset + 1] = particle.g;
      colors[offset + 2] = particle.b;
    }

    this.geometry.setDrawRange(0, count);
    if (count > 0) {
      this.geometry.attributes.position.needsUpdate = true;
      this.geometry.attributes.aSize.needsUpdate = true;
      this.geometry.attributes.aAlpha.needsUpdate = true;
      this.geometry.attributes.aColor.needsUpdate = true;
    }
  }
}

const PRESET_COLORS = {
  [KIND.DUST]: srgbColor(PARTICLES.dustColor),
  [KIND.MUD]: srgbColor(PARTICLES.mudColor),
  [KIND.WATER]: srgbColor(PARTICLES.waterColor),
};

function presetColor(preset) {
  if (preset === PRESET[KIND.DUST]) return PRESET_COLORS[KIND.DUST];
  if (preset === PRESET[KIND.MUD]) return PRESET_COLORS[KIND.MUD];
  return PRESET_COLORS[KIND.WATER];
}
