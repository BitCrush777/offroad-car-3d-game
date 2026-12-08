import * as THREE from "three";
import { DEVICE, GRAPHICS } from "./config.js";

/**
 * Procedural PBR Texture Synthesizer with Sobel Normal Maps.
 * Generates true Albedo + Tangent-Space Normal + Roughness + AO maps
 * on offscreen canvases. Zero external assets required.
 */

function mulberry32(seed) {
  let value = seed | 0;
  return () => {
    value = (value + 0x6d2b79f5) | 0;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(x, y, seed = 0) {
  let n = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 1442695041);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function valueNoise(x, y, seed = 0) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy, seed);
  const b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed);
  const d = hash2(ix + 1, iy + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function fbm(x, y, seed = 0, octaves = 5) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise(x * freq, y * freq, seed + i * 17) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

function lerp(a, b, t) { return a + (b - a) * t; }
function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }
function smoothstep(e0, e1, x) { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); }

/** Sobel gradient operator: converts heightfield to tangent-space normal map (RGB). */
function heightCanvasToNormalMap(heightData, size, strength = 1.0) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const imageData = ctx.createImageData(size, size);
  const data = imageData.data;

  const scale = strength * 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Sample height at 4 neighbors (with wrapping for tileability)
      const xl = (x - 1 + size) % size;
      const xr = (x + 1) % size;
      const yu = (y - 1 + size) % size;
      const yd = (y + 1) % size;

      const hl = heightData[y * size + xl];
      const hr = heightData[y * size + xr];
      const hu = heightData[yu * size + x];
      const hd = heightData[yd * size + x];

      // Sobel derivatives
      const dhdx = (hr - hl) * 0.5;
      const dhdy = (hd - hu) * 0.5;

      // Tangent-space normal: (-dhdx, -dhdy, 1/scale) normalized
      const nx = -dhdx * scale;
      const ny = -dhdy * scale;
      const nz = 1.0;
      const len = Math.hypot(nx, ny, nz);
      const nxl = nx / len;
      const nyl = ny / len;
      const nzl = nz / len;

      const idx = (y * size + x) * 4;
      data[idx] = Math.round((nxl * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((nyl * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round((nzl * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(imageData, 0, 0);
  return canvas;
}

/** Convert heightData to AO map (darkened crevices). */
function heightCanvasToAOMap(heightData, size, intensity = 1.0) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const imageData = ctx.createImageData(size, size);
  const data = imageData.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let occ = 0;
      const center = heightData[y * size + x];
      for (let ky = -1; ky <= 1; ky++) {
        for (let kx = -1; kx <= 1; kx++) {
          if (kx === 0 && ky === 0) continue;
          const nx = (x + kx + size) % size;
          const ny = (y + ky + size) % size;
          const neighbor = heightData[ny * size + nx];
          occ += clamp((neighbor - center) * 2.0, 0, 1);
        }
      }
      const ao = 1.0 - clamp(occ / 8.0 * intensity, 0, 1);
      const idx = (y * size + x) * 4;
      const v = Math.round(ao * 255);
      data[idx] = v;
      data[idx + 1] = v;
      data[idx + 2] = v;
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(imageData, 0, 0);
  return canvas;
}

/** Create a standard Three.js texture from canvas with repeat wrapping. */
function canvasToTexture(canvas, isNormal = false, isData = false) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  if (isNormal || isData) {
    tex.colorSpace = THREE.NoColorSpace;
  } else {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  tex.anisotropy = GRAPHICS.anisotropy;
  tex.needsUpdate = true;
  return tex;
}

/** Build a full PBR texture set (albedo, normal, roughness, AO). */
function makePBRSet(albedoCanvas, heightData, size, normalStrength = 1.0) {
  const normalCanvas = heightCanvasToNormalMap(heightData, size, normalStrength);
  const aoCanvas = heightCanvasToAOMap(heightData, size, 0.8);
  const roughnessCanvas = document.createElement("canvas");
  roughnessCanvas.width = size;
  roughnessCanvas.height = size;
  // Roughness is derived from height variation
  const rctx = roughnessCanvas.getContext("2d");
  const rdata = rctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const v = 1.0 - heightData[i] * 0.5; // placeholder, actual set per-material
    const val = Math.round(v * 255);
    const idx = i * 4;
    rdata.data[idx] = val;
    rdata.data[idx + 1] = val;
    rdata.data[idx + 2] = val;
    rdata.data[idx + 3] = 255;
  }
  rctx.putImageData(rdata, 0, 0);

  return {
    map: canvasToTexture(albedoCanvas),
    normalMap: canvasToTexture(normalCanvas, true),
    roughnessMap: canvasToTexture(roughnessCanvas, false, true),
    aoMap: canvasToTexture(aoCanvas, false, true),
  };
}

export class TextureLibrary {
  constructor() {
    this.textures = new Map();
    this.baseResolution = GRAPHICS.textureSize;
    this.highResolution = DEVICE.isMobile ? 512 : 1024;
    this.anisotropy = GRAPHICS.anisotropy;
    this.#generateAll();
  }

  get(name) {
    return this.textures.get(name);
  }

  has(name) {
    return this.textures.has(name);
  }

  dispose() {
    for (const set of this.textures.values()) {
      for (const tex of Object.values(set)) {
        if (tex) tex.dispose();
      }
    }
    this.textures.clear();
  }

  #generateAll() {
    // Vehicle textures
    this.textures.set("tire", this.#makeTireTexture());
    this.textures.set("brushedSteel", this.#makeBrushedSteelTexture());
    this.textures.set("diamondPlate", this.#makeDiamondPlateTexture());
    this.textures.set("mudSplatter", this.#makeMudSplatterTexture());

    // Terrain PBR sets (4 biomes)
    const terrainSets = this.#makeTerrainPBRTextures();
    this.textures.set("terrainDirt", terrainSets.dirt);
    this.textures.set("terrainMud", terrainSets.mud);
    this.textures.set("terrainRock", terrainSets.rock);
    this.textures.set("terrainMoss", terrainSets.moss);

    // Foliage atlas
    this.textures.set("foliageAtlas", this.#makeFoliageAtlas());
    this.textures.set("treeBark", this.#makeTreeBarkTexture());

    // Particle sprites
    this.textures.set("particleSoft", this.#makeSoftParticleTexture());
    this.textures.set("particleDust", this.#makeDustParticleTexture());
    this.textures.set("particleMud", this.#makeMudParticleTexture());
    this.textures.set("particleWater", this.#makeWaterParticleTexture());
    this.textures.set("particleSunMote", this.#makeSunMoteTexture());
  }

  // ──────────────────────────────────────────────────────────────────────
  // Vehicle: Mud-Terrain Tire
  // ──────────────────────────────────────────────────────────────────────
  #makeTireTexture() {
    const size = this.baseResolution;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    const heightData = new Float32Array(size * size);
    const mapData = ctx.createImageData(size, size);

    const cx = size / 2;
    const cy = size / 2;
    const tireRadius = size * 0.44;
    const treadDepth = 0.35;

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = x - cx;
        const dy = y - cy;
        const dist = Math.hypot(dx, dy);
        const angle = Math.atan2(dy, dx);

        const inTire = dist < tireRadius && dist > tireRadius * 0.28;
        const inSidewall = dist >= tireRadius * 0.88 && dist <= tireRadius;

        let albedo = 0.06;
        let height = 0;
        let roughness = 0.92;

        if (inTire) {
          const treadSpacing = 14 * (size / 512);
          const blockWidth = 9 * (size / 512);
          const rowOffset = Math.floor(dist / treadSpacing) % 2 * blockWidth * 0.5;

          const u = (angle + Math.PI) * tireRadius;
          const v = (tireRadius - dist) * 1.2;

          const chevron = Math.sin(u * 0.02 + v * 0.015) > 0.3;
          const lateral = Math.sin(u * 0.04) > 0;
          const isBlock = chevron && lateral;

          const sidewallLug = inSidewall &&
            Math.sin(angle * 12) > 0.6 &&
            Math.sin(dist * 0.5) > 0.4;

          if (isBlock || sidewallLug) {
            albedo = 0.045;
            height = 0.8;
            roughness = 0.98;
          } else {
            albedo = 0.06;
            height = 0.2;
            roughness = 0.88;
          }

          const noise = (Math.sin(x * 0.37 + y * 0.29) + Math.sin(x * 0.71 - y * 0.43)) * 0.015;
          albedo += noise;
          roughness += noise * 2;
        } else {
          height = 0;
        }

        albedo = clamp(albedo, 0, 1);
        roughness = clamp(roughness, 0.1, 1);
        heightData[y * size + x] = height;

        const idx = (y * size + x) * 4;
        mapData.data[idx] = Math.round(albedo * 255);
        mapData.data[idx + 1] = Math.round(albedo * 250);
        mapData.data[idx + 2] = Math.round(albedo * 240);
        mapData.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(mapData, 0, 0);

    // Override roughness with height-based
    const roughCanvas = document.createElement("canvas");
    roughCanvas.width = size;
    roughCanvas.height = size;
    const rctx = roughCanvas.getContext("2d");
    const rdata = rctx.createImageData(size, size);
    for (let i = 0; i < size * size; i++) {
      const h = heightData[i];
      const r = 0.88 + (1 - h) * 0.12;
      const val = Math.round(clamp(r, 0.1, 1) * 255);
      const idx = i * 4;
      rdata.data[idx] = val;
      rdata.data[idx + 1] = val;
      rdata.data[idx + 2] = val;
      rdata.data[idx + 3] = 255;
    }
    rctx.putImageData(rdata, 0, 0);

    return makePBRSet(canvas, heightData, size, 1.2);
  }

  // ──────────────────────────────────────────────────────────────────────
  // Terrain PBR: 4 Biomes (Dirt, Mud, Rock, Moss)
  // ──────────────────────────────────────────────────────────────────────
  #makeTerrainPBRTextures() {
    const size = this.highResolution;

    // ── 1. Packed Trail Dirt & Gravel ──
    const dirtAlbedo = document.createElement("canvas");
    dirtAlbedo.width = size;
    dirtAlbedo.height = size;
    const dctx = dirtAlbedo.getContext("2d");
    const dmapData = dctx.createImageData(size, size);
    const dirtHeight = new Float32Array(size * size);

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const nx = x / size * 12;
        const ny = y / size * 12;
        const h1 = fbm(nx, ny, 101, 5);
        const h2 = fbm(nx * 2.5, ny * 2.5, 202, 3);
        const h3 = fbm(nx * 6, ny * 6, 303, 2);
        const pebbles = fbm(nx * 15, ny * 15, 404, 2);
        const cracks = fbm(nx * 8, ny * 8, 505, 3);

        const height = h1 * 0.5 + h2 * 0.25 + h3 * 0.1 + pebbles * 0.12 + Math.max(0, cracks - 0.7) * 0.3;
        dirtHeight[y * size + x] = height;

        const colorVar = (h1 + h2 * 0.5) * 0.08;
        const albedo = 0.38 + colorVar;
        const r = albedo * (0.95 + pebbles * 0.05);
        const g = albedo * (0.9 + pebbles * 0.03);
        const b = albedo * (0.82 + pebbles * 0.02);

        const idx = (y * size + x) * 4;
        dmapData.data[idx] = Math.round(r * 255);
        dmapData.data[idx + 1] = Math.round(g * 255);
        dmapData.data[idx + 2] = Math.round(b * 255);
        dmapData.data[idx + 3] = 255;
      }
    }
    dctx.putImageData(dmapData, 0, 0);
    const dirt = makePBRSet(dirtAlbedo, dirtHeight, size, 0.8);
    dirt.roughnessMap = this.#makeRoughnessFromHeight(dirtHeight, size, 0.88, 0.96);

    // ── 2. Wet Boggy Mud ──
    const mudAlbedo = document.createElement("canvas");
    mudAlbedo.width = size;
    mudAlbedo.height = size;
    const mctx = mudAlbedo.getContext("2d");
    const mmapData = mctx.createImageData(size, size);
    const mudHeight = new Float32Array(size * size);

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const nx = x / size * 10;
        const ny = y / size * 10;
        const h1 = fbm(nx, ny, 601, 4);
        const h2 = fbm(nx * 3, ny * 3, 702, 3);
        const ruts = Math.max(0, fbm(nx * 4, ny * 4, 803, 2) - 0.6) * 0.5;
        const waterPockets = Math.max(0, fbm(nx * 12, ny * 12, 904, 2) - 0.8) * 0.8;

        const height = h1 * 0.45 + h2 * 0.2 + ruts + waterPockets;
        mudHeight[y * size + x] = height;

        // Dark rich organic clay
        const baseR = 0.18 + h1 * 0.06;
        const baseG = 0.14 + h1 * 0.05;
        const baseB = 0.10 + h1 * 0.04;
        const r = baseR * (1 - waterPockets * 0.3);
        const g = baseG * (1 - waterPockets * 0.25);
        const b = baseB * (1 - waterPockets * 0.2);

        const idx = (y * size + x) * 4;
        mmapData.data[idx] = Math.round(r * 255);
        mmapData.data[idx + 1] = Math.round(g * 255);
        mmapData.data[idx + 2] = Math.round(b * 255);
        mmapData.data[idx + 3] = 255;
      }
    }
    mctx.putImageData(mmapData, 0, 0);
    const mud = makePBRSet(mudAlbedo, mudHeight, size, 1.0);
    mud.roughnessMap = this.#makeRoughnessFromHeight(mudHeight, size, 0.08, 0.22); // glossy puddles

    // ── 3. Stratified Granite Rock ──
    const rockAlbedo = document.createElement("canvas");
    rockAlbedo.width = size;
    rockAlbedo.height = size;
    const rctx2 = rockAlbedo.getContext("2d");
    const rmapData = rctx2.createImageData(size, size);
    const rockHeight = new Float32Array(size * size);

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const nx = x / size * 14;
        const ny = y / size * 14;
        const strata = fbm(nx, ny * 0.3, 201, 5); // horizontal stratification
        const fractures = fbm(nx * 0.5, ny, 302, 4);
        const lichen = Math.max(0, fbm(nx * 8, ny * 8, 403, 2) - 0.85);
        const crevices = Math.max(0, fbm(nx * 20, ny * 20, 504, 2) - 0.75);

        const height = strata * 0.6 + fractures * 0.3 + lichen * 0.2 + crevices * 0.5;
        rockHeight[y * size + x] = height;

        // Mineral tones with lichen specks
        const baseR = 0.42 + strata * 0.06;
        const baseG = 0.40 + strata * 0.05;
        const baseB = 0.38 + strata * 0.04;
        const r = baseR * (1 - lichen * 0.3) + lichen * 0.55;
        const g = baseG * (1 - lichen * 0.2) + lichen * 0.6;
        const b = baseB * (1 - lichen * 0.4) + lichen * 0.45;

        const idx = (y * size + x) * 4;
        rmapData.data[idx] = Math.round(r * 255);
        rmapData.data[idx + 1] = Math.round(g * 255);
        rmapData.data[idx + 2] = Math.round(b * 255);
        rmapData.data[idx + 3] = 255;
      }
    }
    rctx2.putImageData(rmapData, 0, 0);
    const rock = makePBRSet(rockAlbedo, rockHeight, size, 1.4);
    rock.roughnessMap = this.#makeRoughnessFromHeight(rockHeight, size, 0.65, 0.90);

    // ── 4. Forest Floor Moss & Pine Needles ──
    const mossAlbedo = document.createElement("canvas");
    mossAlbedo.width = size;
    mossAlbedo.height = size;
    const mosctx = mossAlbedo.getContext("2d");
    const mosmapData = mosctx.createImageData(size, size);
    const mossHeight = new Float32Array(size * size);

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const nx = x / size * 8;
        const ny = y / size * 8;
        const humus = fbm(nx, ny, 1001, 4);
        const needles = fbm(nx * 6, ny * 6, 1102, 3);
        const clumps = Math.max(0, fbm(nx * 3, ny * 3, 1203, 2) - 0.65);

        const height = humus * 0.4 + needles * 0.25 + clumps * 0.35;
        mossHeight[y * size + x] = height;

        // Rich damp undergrowth
        const baseR = 0.22 + humus * 0.06;
        const baseG = 0.32 + humus * 0.08;
        const baseB = 0.16 + humus * 0.04;
        const r = baseR * (1 - needles * 0.2) + needles * 0.18;
        const g = baseG * (1 - needles * 0.15) + needles * 0.28;
        const b = baseB * (1 - needles * 0.3) + needles * 0.12;

        const idx = (y * size + x) * 4;
        mosmapData.data[idx] = Math.round(r * 255);
        mosmapData.data[idx + 1] = Math.round(g * 255);
        mosmapData.data[idx + 2] = Math.round(b * 255);
        mosmapData.data[idx + 3] = 255;
      }
    }
    mosctx.putImageData(mosmapData, 0, 0);
    const moss = makePBRSet(mossAlbedo, mossHeight, size, 0.7);
    moss.roughnessMap = this.#makeRoughnessFromHeight(mossHeight, size, 0.85, 0.95);

    return { dirt, mud, rock, moss };
  }

  /** Create roughness map from height data with specific min/max range. */
  #makeRoughnessFromHeight(heightData, size, minRough, maxRough) {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    const data = ctx.createImageData(size, size);
    for (let i = 0; i < size * size; i++) {
      const h = heightData[i];
      const r = minRough + (1 - h) * (maxRough - minRough);
      const val = Math.round(clamp(r, minRough, maxRough) * 255);
      const idx = i * 4;
      data.data[idx] = val;
      data.data[idx + 1] = val;
      data.data[idx + 2] = val;
      data.data[idx + 3] = 255;
    }
    ctx.putImageData(data, 0, 0);
    return canvasToTexture(canvas, false, true);
  }

  // ──────────────────────────────────────────────────────────────────────
  // Vehicle: Brushed Steel (bullbar, roof rack, snorkel)
  // ──────────────────────────────────────────────────────────────────────
  #makeBrushedSteelTexture() {
    const size = this.baseResolution;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    const mapData = ctx.createImageData(size, size);
    const heightData = new Float32Array(size * size);

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const grain = (Math.sin(y * 0.12) * 0.5 + Math.sin(y * 0.06 + x * 0.02) * 0.3 + mulberry32(x * size + y)() * 0.2) * 0.04;
        const albedo = 0.58 + grain;
        const height = Math.abs(grain) * 0.5;
        heightData[y * size + x] = height;

        const idx = (y * size + x) * 4;
        mapData.data[idx] = Math.round(albedo * 255);
        mapData.data[idx + 1] = Math.round(albedo * 255);
        mapData.data[idx + 2] = Math.round(albedo * 252);
        mapData.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(mapData, 0, 0);
    return makePBRSet(canvas, heightData, size, 0.6);
  }

  // ──────────────────────────────────────────────────────────────────────
  // Vehicle: Diamond Plate (bumpers, steps)
  // ──────────────────────────────────────────────────────────────────────
  #makeDiamondPlateTexture() {
    const size = this.baseResolution;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    const mapData = ctx.createImageData(size, size);
    const heightData = new Float32Array(size * size);

    const diamondSize = Math.max(8, size / 48);

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const gx = Math.floor(x / diamondSize);
        const gy = Math.floor(y / diamondSize);
        const lx = (x % diamondSize) / diamondSize;
        const ly = (y % diamondSize) / diamondSize;
        const rowOffset = (gy % 2) * 0.5;
        const dx = Math.abs(lx - 0.5 - rowOffset);
        const dy = Math.abs(ly - 0.5);
        const diamondDist = Math.max(dx, dy);

        const isRaised = diamondDist < 0.35;
        const isEdge = diamondDist < 0.45 && diamondDist >= 0.35;

        let albedo = 0.52;
        let height = 0;

        if (isRaised) {
          albedo = 0.58;
          height = 1.0;
        } else if (isEdge) {
          albedo = 0.48;
          height = 0.3;
        } else {
          albedo = 0.46;
          height = 0;
        }

        const noise = mulberry32(x * size + y)() * 0.015;
        albedo += noise;
        heightData[y * size + x] = height;

        const idx = (y * size + x) * 4;
        mapData.data[idx] = Math.round(albedo * 255);
        mapData.data[idx + 1] = Math.round(albedo * 255);
        mapData.data[idx + 2] = Math.round(albedo * 252);
        mapData.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(mapData, 0, 0);
    return makePBRSet(canvas, heightData, size, 0.8);
  }

  // ──────────────────────────────────────────────────────────────────────
  // Vehicle: Mud Splatter (dynamic tire/lower-body coating)
  // ──────────────────────────────────────────────────────────────────────
  #makeMudSplatterTexture() {
    const size = this.baseResolution;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    const mapData = ctx.createImageData(size, size);
    const heightData = new Float32Array(size * size);

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const nx = x / size * 12;
        const ny = y / size * 12;

        const blob1 = hash2(Math.floor(nx * 0.5), Math.floor(ny * 0.5));
        const blob2 = hash2(Math.floor(nx * 0.5) + 100, Math.floor(ny * 0.5) + 100);
        const splatter = Math.max(blob1, blob2) * 0.7;
        const droplets = hash2(Math.floor(nx * 2), Math.floor(ny * 2)) * 0.3;

        const coverage = Math.min(1, splatter + droplets);
        const albedo = 0.18 + coverage * 0.08;
        const height = coverage * 0.4;
        heightData[y * size + x] = height;

        const idx = (y * size + x) * 4;
        mapData.data[idx] = Math.round(albedo * 255);
        mapData.data[idx + 1] = Math.round((albedo * 0.88) * 255);
        mapData.data[idx + 2] = Math.round((albedo * 0.8) * 255);
        mapData.data[idx + 3] = Math.round(coverage * 255);
      }
    }
    ctx.putImageData(mapData, 0, 0);
    return makePBRSet(canvas, heightData, size, 0.5);
  }

  // ──────────────────────────────────────────────────────────────────────
  // Foliage: Alpha-tested Leaf Cluster Atlas
  // ──────────────────────────────────────────────────────────────────────
  #makeFoliageAtlas() {
    const size = 512;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "rgba(0,0,0,0)";
    ctx.fillRect(0, 0, size, size);

    const clusterCount = 8; // 2x4 grid of distinct leaf clusters
    const clusterSize = size / 4;
    const rand = mulberry32(99182);

    for (let clusterY = 0; clusterY < 2; clusterY++) {
      for (let clusterX = 0; clusterX < 4; clusterX++) {
        const cx = clusterX * clusterSize + clusterSize / 2;
        const cy = clusterY * clusterSize + clusterSize / 2;
        const leafCount = 45 + Math.floor(rand() * 30);

        for (let i = 0; i < leafCount; i++) {
          const angle = rand() * Math.PI * 2;
          const radius = rand() * (clusterSize * 0.42);
          const lx = cx + Math.cos(angle) * radius;
          const ly = cy + Math.sin(angle) * radius;
          const leafWidth = 6 + rand() * 10;
          const leafHeight = 14 + rand() * 22;
          const rotation = rand() * Math.PI * 2;

          // Leaf color variation
          const hueShift = (rand() - 0.5) * 0.15;
          const sat = 0.35 + rand() * 0.25;
          const light = 0.22 + rand() * 0.18;
          // Convert HSV to RGB
          const h = 0.25 + hueShift; // green base
          const c = (1 - Math.abs(2 * light - 1)) * sat;
          const x = c * (1 - Math.abs((h * 6) % 2 - 1));
          const m = light - c / 2;
          let r, g, b;
          const sector = Math.floor(h * 6);
          if (sector === 0) { r = c; g = x; b = 0; }
          else if (sector === 1) { r = x; g = c; b = 0; }
          else if (sector === 2) { r = 0; g = c; b = x; }
          else if (sector === 3) { r = 0; g = x; b = c; }
          else if (sector === 4) { r = x; g = 0; b = c; }
          else { r = c; g = 0; b = x; }
          r = Math.round((r + m) * 255);
          g = Math.round((g + m) * 255);
          b = Math.round((b + m) * 255);

          ctx.save();
          ctx.translate(lx, ly);
          ctx.rotate(rotation);
          ctx.beginPath();
          // Leaf shape: pointed oval
          ctx.moveTo(-leafWidth * 0.5, -leafHeight * 0.5);
          ctx.quadraticCurveTo(0, -leafHeight * 0.3, leafWidth * 0.5, -leafHeight * 0.5);
          ctx.quadraticCurveTo(leafWidth * 0.7, 0, leafWidth * 0.5, leafHeight * 0.5);
          ctx.quadraticCurveTo(0, leafHeight * 0.3, -leafWidth * 0.5, leafHeight * 0.5);
          ctx.quadraticCurveTo(-leafWidth * 0.7, 0, -leafWidth * 0.5, -leafHeight * 0.5);
          ctx.fillStyle = `rgba(${r},${g},${b},0.95)`;
          ctx.fill();
          ctx.restore();
        }
      }
    }

    // Create normal map from alpha
    const alphaData = ctx.getImageData(0, 0, size, size).data;
    const heightData = new Float32Array(size * size);
    for (let i = 0; i < size * size; i++) {
      heightData[i] = alphaData[i * 4 + 3] / 255;
    }
    const normalCanvas = heightCanvasToNormalMap(heightData, size, 0.5);

    return {
      map: canvasToTexture(canvas),
      normalMap: canvasToTexture(normalCanvas, true),
      // Roughness: leaves are slightly waxy
      roughnessMap: (() => {
        const c = document.createElement("canvas");
        c.width = size; c.height = size;
        const cctx = c.getContext("2d");
        const d = cctx.createImageData(size, size);
        for (let i = 0; i < size * size; i++) {
          const a = alphaData[i * 4 + 3] / 255;
          const r = a > 0 ? 0.45 : 1.0;
          const v = Math.round(r * 255);
          const idx = i * 4;
          d.data[idx] = v; d.data[idx+1] = v; d.data[idx+2] = v; d.data[idx+3] = 255;
        }
        cctx.putImageData(d, 0, 0);
        return canvasToTexture(c, false, true);
      })(),
    };
  }

  // ──────────────────────────────────────────────────────────────────────
  // Foliage: Tree Bark Albedo + Normal
  // ──────────────────────────────────────────────────────────────────────
  #makeTreeBarkTexture() {
    const size = this.baseResolution;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    const mapData = ctx.createImageData(size, size);
    const heightData = new Float32Array(size * size);

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const nx = x / size * 8;
        const ny = y / size * 32; // vertically stretched for bark grain
        const grain = fbm(nx, ny, 5001, 4);
        const fissures = Math.max(0, fbm(nx * 0.5, ny * 0.2, 5102, 3) - 0.7) * 0.8;
        const knots = Math.max(0, fbm(nx * 3, ny * 3, 5203, 2) - 0.9) * 0.5;

        const height = grain * 0.3 + fissures + knots;
        heightData[y * size + x] = height;

        const baseR = 0.32 + grain * 0.06;
        const baseG = 0.28 + grain * 0.05;
        const baseB = 0.22 + grain * 0.04;
        const r = baseR * (1 - fissures * 0.3) * (1 - knots * 0.2);
        const g = baseG * (1 - fissures * 0.25) * (1 - knots * 0.15);
        const b = baseB * (1 - fissures * 0.35) * (1 - knots * 0.25);

        const idx = (y * size + x) * 4;
        mapData.data[idx] = Math.round(r * 255);
        mapData.data[idx + 1] = Math.round(g * 255);
        mapData.data[idx + 2] = Math.round(b * 255);
        mapData.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(mapData, 0, 0);
    return makePBRSet(canvas, heightData, size, 1.2);
  }

  // ──────────────────────────────────────────────────────────────────────
  // Particles: Soft alpha sprites (no geometric triangles)
  // ──────────────────────────────────────────────────────────────────────
  #makeSoftParticleTexture() {
    const size = 64;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    const grad = ctx.createRadialGradient(size/2, size/2, 0, size/2, size/2, size/2);
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(0.35, "rgba(255,255,255,0.85)");
    grad.addColorStop(0.7, "rgba(255,255,255,0.3)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    return { map: canvasToTexture(canvas) };
  }

  #makeDustParticleTexture() {
    const size = 64;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    // Slightly grittier than base soft
    const grad = ctx.createRadialGradient(size/2, size/2, 0, size/2, size/2, size/2);
    grad.addColorStop(0, "rgba(220,200,180,1)");
    grad.addColorStop(0.4, "rgba(200,180,160,0.7)");
    grad.addColorStop(0.8, "rgba(180,160,140,0.2)");
    grad.addColorStop(1, "rgba(160,140,120,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    // Add subtle noise
    const data = ctx.getImageData(0, 0, size, size);
    for (let i = 0; i < data.data.length; i += 4) {
      const n = (Math.random() - 0.5) * 0.1;
      data.data[i] = Math.round((data.data[i]/255 + n) * 255);
      data.data[i+1] = Math.round((data.data[i+1]/255 + n) * 255);
      data.data[i+2] = Math.round((data.data[i+2]/255 + n) * 255);
    }
    ctx.putImageData(data, 0, 0);
    return { map: canvasToTexture(canvas) };
  }

  #makeMudParticleTexture() {
    const size = 64;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    const grad = ctx.createRadialGradient(size/2, size/2, 0, size/2, size/2, size/2);
    grad.addColorStop(0, "rgba(90,70,50,1)");
    grad.addColorStop(0.4, "rgba(80,60,40,0.8)");
    grad.addColorStop(0.8, "rgba(60,45,30,0.3)");
    grad.addColorStop(1, "rgba(40,30,20,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    return { map: canvasToTexture(canvas) };
  }

  #makeWaterParticleTexture() {
    const size = 64;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    const grad = ctx.createRadialGradient(size/2, size/2, 0, size/2, size/2, size/2);
    grad.addColorStop(0, "rgba(200,220,230,1)");
    grad.addColorStop(0.4, "rgba(170,200,220,0.7)");
    grad.addColorStop(0.8, "rgba(140,180,210,0.3)");
    grad.addColorStop(1, "rgba(100,150,180,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    return { map: canvasToTexture(canvas) };
  }

  #makeSunMoteTexture() {
    const size = 32;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    const grad = ctx.createRadialGradient(size/2, size/2, 0, size/2, size/2, size/2);
    grad.addColorStop(0, "rgba(255,245,220,1)");
    grad.addColorStop(0.5, "rgba(255,235,200,0.5)");
    grad.addColorStop(1, "rgba(255,220,180,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    return { map: canvasToTexture(canvas) };
  }
}

let _textureLibrary = null;
export function getTextureLibrary() {
  if (!_textureLibrary) _textureLibrary = new TextureLibrary();
  return _textureLibrary;
}