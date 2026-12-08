import * as THREE from "three";
import { DEVICE, GRAPHICS } from "./config.js";

/**
 * Procedural PBR texture generator.
 * Creates tileable `map`, `bumpMap`, and `roughnessMap` textures on HTML5 canvases
 * at startup. All textures are resolution-scaled per graphics tier (256/512/512)
 * and assigned anisotropy = 4. Zero external assets required.
 */
export class TextureLibrary {
  constructor() {
    this.textures = new Map();
    this.resolution = GRAPHICS.maxPixelRatio >= 2 ? 512 : 256;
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
    for (const texture of this.textures.values()) {
      if (texture.map) texture.map.dispose();
      if (texture.bumpMap) texture.bumpMap.dispose();
      if (texture.roughnessMap) texture.roughnessMap.dispose();
      if (texture.envMap) texture.envMap.dispose();
    }
    this.textures.clear();
  }

  #generateAll() {
    this.textures.set("tire", this.#makeTireTexture());
    this.textures.set("terrain", this.#makeTerrainTexture());
    this.textures.set("brushedSteel", this.#makeBrushedSteelTexture());
    this.textures.set("diamondPlate", this.#makeDiamondPlateTexture());
    this.textures.set("mudSplatter", this.#makeMudSplatterTexture());
  }

  // ──────────────────────────────────────────────────────────────────────
  // Off-Road Mud-Terrain Tire: deep chevron tread + sidewall lugs
  // ──────────────────────────────────────────────────────────────────────
  #makeTireTexture() {
    const size = this.resolution;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");

    // ── Diffuse map (dark rubber with subtle tread variation) ──
    const mapCanvas = document.createElement("canvas");
    mapCanvas.width = size;
    mapCanvas.height = size;
    const mapCtx = mapCanvas.getContext("2d");
    const mapData = mapCtx.createImageData(size, size);

    // ── Normal/bump map (tangent-space normal encoded as RGB) ──
    const bumpCanvas = document.createElement("canvas");
    bumpCanvas.width = size;
    bumpCanvas.height = size;
    const bumpCtx = bumpCanvas.getContext("2d");
    const bumpData = bumpCtx.createImageData(size, size);

    // ── Roughness map (tread blocks rougher than sidewalls) ──
    const roughCanvas = document.createElement("canvas");
    roughCanvas.width = size;
    roughCanvas.height = size;
    const roughCtx = roughCanvas.getContext("2d");
    const roughData = roughCtx.createImageData(size, size);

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
        let normalX = 0, normalY = 0, normalZ = 1;
        let roughness = 0.92;

        if (inTire) {
          // Tread pattern: chevron blocks angled ~30° with staggered rows
          const treadSpacing = 14 * (size / 512);
          const blockWidth = 9 * (size / 512);
          const rowOffset = Math.floor(dist / treadSpacing) % 2 * blockWidth * 0.5;

          const u = (angle + Math.PI) * tireRadius;
          const v = (tireRadius - dist) * 1.2;

          const chevron = Math.sin(u * 0.02 + v * 0.015) > 0.3;
          const lateral = Math.sin(u * 0.04) > 0;
          const isBlock = chevron && lateral;

          // Sidewall lugs
          const sidewallLug = inSidewall &&
            Math.sin(angle * 12) > 0.6 &&
            Math.sin(dist * 0.5) > 0.4;

          if (isBlock || sidewallLug) {
            albedo = 0.045;
            normalZ = 0.7;
            normalX = Math.cos(angle) * 0.35;
            normalY = Math.sin(angle) * 0.35;
            roughness = 0.98;
          } else {
            albedo = 0.06;
            roughness = 0.88;
          }

          // Micro surface noise
          const noise = (Math.sin(x * 0.37 + y * 0.29) + Math.sin(x * 0.71 - y * 0.43)) * 0.015;
          albedo += noise;
          roughness += noise * 2;
        }

        albedo = Math.max(0, Math.min(1, albedo));
        roughness = Math.max(0.1, Math.min(1, roughness));

        const idx = (y * size + x) * 4;
        mapData.data[idx] = Math.round(albedo * 255);
        mapData.data[idx + 1] = Math.round(albedo * 250);
        mapData.data[idx + 2] = Math.round(albedo * 240);
        mapData.data[idx + 3] = 255;

        // Normal map: convert tangent-space normal to 0-255 RGB
        bumpData.data[idx] = Math.round((normalX * 0.5 + 0.5) * 255);
        bumpData.data[idx + 1] = Math.round((normalY * 0.5 + 0.5) * 255);
        bumpData.data[idx + 2] = Math.round((normalZ * 0.5 + 0.5) * 255);
        bumpData.data[idx + 3] = 255;

        roughData.data[idx] = Math.round(roughness * 255);
        roughData.data[idx + 1] = Math.round(roughness * 255);
        roughData.data[idx + 2] = Math.round(roughness * 255);
        roughData.data[idx + 3] = 255;
      }
    }

    mapCtx.putImageData(mapData, 0, 0);
    bumpCtx.putImageData(bumpData, 0, 0);
    roughCtx.putImageData(roughData, 0, 0);

    return this.#makeTextureTriplet(mapCanvas, bumpCanvas, roughCanvas, "tire");
  }

  // ──────────────────────────────────────────────────────────────────────
  // Terrain micro-detail: multi-octave fractal noise for bump + roughness
  // ──────────────────────────────────────────────────────────────────────
  #makeTerrainTexture() {
    const size = this.resolution;
    const mapCanvas = document.createElement("canvas");
    mapCanvas.width = size;
    mapCanvas.height = size;
    const mapCtx = mapCanvas.getContext("2d");
    const mapData = mapCtx.createImageData(size, size);

    const bumpCanvas = document.createElement("canvas");
    bumpCanvas.width = size;
    bumpCanvas.height = size;
    const bumpCtx = bumpCanvas.getContext("2d");
    const bumpData = bumpCtx.createImageData(size, size);

    const roughCanvas = document.createElement("canvas");
    roughCanvas.width = size;
    roughCanvas.height = size;
    const roughCtx = roughCanvas.getContext("2d");
    const roughData = roughCtx.createImageData(size, size);

    function hash(x, y, seed) {
      let n = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 1442695041);
      n = Math.imul(n ^ (n >>> 13), 1274126177);
      return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
    }

    function valueNoise(x, y, seed) {
      const ix = Math.floor(x);
      const iy = Math.floor(y);
      const fx = x - ix;
      const fy = y - iy;
      const u = fx * fx * (3 - 2 * fx);
      const v = fy * fy * (3 - 2 * fy);
      const a = hash(ix, iy, seed);
      const b = hash(ix + 1, iy, seed);
      const c = hash(ix, iy + 1, seed);
      const d = hash(ix + 1, iy + 1, seed);
      return lerp(lerp(a, b, u), lerp(c, d, u), v);
    }

    function fbm(x, y, seed, octaves = 5) {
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

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const nx = x / size * 8;
        const ny = y / size * 8;

        // Multi-octave height detail
        const h1 = fbm(nx, ny, 101, 5);
        const h2 = fbm(nx * 2.5, ny * 2.5, 202, 3);
        const h3 = fbm(nx * 6, ny * 6, 303, 2);

        const height = h1 * 0.62 + h2 * 0.28 + h3 * 0.1;
        const slopeX = fbm(nx + 0.01, ny, 401) - fbm(nx - 0.01, ny, 401);
        const slopeY = fbm(nx, ny + 0.01, 501) - fbm(nx, ny - 0.01, 501);

        // Normal from height derivatives
        const normalX = -slopeX * 0.15;
        const normalY = -slopeY * 0.15;
        const normalZ = 1 - Math.abs(slopeX) * 0.05 - Math.abs(slopeY) * 0.05;

        // Diffuse: subtle color variation
        const colorVar = (h1 + h2 * 0.5) * 0.06;
        const albedo = 0.42 + colorVar;

        // Roughness: high on flat, lower on steep (loose gravel vs packed)
        const roughness = 0.88 + (1 - Math.abs(normalZ)) * 0.12;

        const idx = (y * size + x) * 4;
        mapData.data[idx] = Math.round(albedo * 255);
        mapData.data[idx + 1] = Math.round((albedo * 0.98) * 255);
        mapData.data[idx + 2] = Math.round((albedo * 0.92) * 255);
        mapData.data[idx + 3] = 255;

        bumpData.data[idx] = Math.round((normalX * 0.5 + 0.5) * 255);
        bumpData.data[idx + 1] = Math.round((normalY * 0.5 + 0.5) * 255);
        bumpData.data[idx + 2] = Math.round((normalZ * 0.5 + 0.5) * 255);
        bumpData.data[idx + 3] = 255;

        roughData.data[idx] = Math.round(roughness * 255);
        roughData.data[idx + 1] = Math.round(roughness * 255);
        roughData.data[idx + 2] = Math.round(roughness * 255);
        roughData.data[idx + 3] = 255;
      }
    }

    mapCtx.putImageData(mapData, 0, 0);
    bumpCtx.putImageData(bumpData, 0, 0);
    roughCtx.putImageData(roughData, 0, 0);

    return this.#makeTextureTriplet(mapCanvas, bumpCanvas, roughCanvas, "terrain");
  }

  // ──────────────────────────────────────────────────────────────────────
  // Brushed Steel: anisotropic directional grain for bullbar/roof rack
  // ──────────────────────────────────────────────────────────────────────
  #makeBrushedSteelTexture() {
    const size = this.resolution;
    const mapCanvas = document.createElement("canvas");
    mapCanvas.width = size;
    mapCanvas.height = size;
    const mapCtx = mapCanvas.getContext("2d");
    const mapData = mapCtx.createImageData(size, size);

    const bumpCanvas = document.createElement("canvas");
    bumpCanvas.width = size;
    bumpCanvas.height = size;
    const bumpCtx = bumpCanvas.getContext("2d");
    const bumpData = bumpCtx.createImageData(size, size);

    const roughCanvas = document.createElement("canvas");
    roughCanvas.width = size;
    roughCanvas.height = size;
    const roughCtx = roughCanvas.getContext("2d");
    const roughData = roughCtx.createImageData(size, size);

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        // Horizontal brushed grain
        const grain = (Math.sin(y * 0.12) * 0.5 + Math.sin(y * 0.06 + x * 0.02) * 0.3 + Math.random() * 0.2) * 0.04;
        const albedo = 0.58 + grain;
        const roughness = 0.38 + Math.abs(grain) * 0.12;

        // Normal slightly perturbed along Y (brush direction)
        const normalX = 0;
        const normalY = grain * 0.3;
        const normalZ = 1 - Math.abs(grain) * 0.1;

        const idx = (y * size + x) * 4;
        mapData.data[idx] = Math.round(albedo * 255);
        mapData.data[idx + 1] = Math.round(albedo * 255);
        mapData.data[idx + 2] = Math.round(albedo * 252);
        mapData.data[idx + 3] = 255;

        bumpData.data[idx] = Math.round((normalX * 0.5 + 0.5) * 255);
        bumpData.data[idx + 1] = Math.round((normalY * 0.5 + 0.5) * 255);
        bumpData.data[idx + 2] = Math.round((normalZ * 0.5 + 0.5) * 255);
        bumpData.data[idx + 3] = 255;

        roughData.data[idx] = Math.round(roughness * 255);
        roughData.data[idx + 1] = Math.round(roughness * 255);
        roughData.data[idx + 2] = Math.round(roughness * 255);
        roughData.data[idx + 3] = 255;
      }
    }

    mapCtx.putImageData(mapData, 0, 0);
    bumpCtx.putImageData(bumpData, 0, 0);
    roughCtx.putImageData(roughData, 0, 0);

    return this.#makeTextureTriplet(mapCanvas, bumpCanvas, roughCanvas, "brushedSteel");
  }

  // ──────────────────────────────────────────────────────────────────────
  // Diamond Plate: raised diamond pattern for bumpers/recovery points
  // ──────────────────────────────────────────────────────────────────────
  #makeDiamondPlateTexture() {
    const size = this.resolution;
    const mapCanvas = document.createElement("canvas");
    mapCanvas.width = size;
    mapCanvas.height = size;
    const mapCtx = mapCanvas.getContext("2d");
    const mapData = mapCtx.createImageData(size, size);

    const bumpCanvas = document.createElement("canvas");
    bumpCanvas.width = size;
    bumpCanvas.height = size;
    const bumpCtx = bumpCanvas.getContext("2d");
    const bumpData = bumpCtx.createImageData(size, size);

    const roughCanvas = document.createElement("canvas");
    roughCanvas.width = size;
    roughCanvas.height = size;
    const roughCtx = roughCanvas.getContext("2d");
    const roughData = roughCtx.createImageData(size, size);

    const diamondSize = Math.max(8, size / 48);

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const gx = Math.floor(x / diamondSize);
        const gy = Math.floor(y / diamondSize);
        const lx = (x % diamondSize) / diamondSize;
        const ly = (y % diamondSize) / diamondSize;

        // Diamond pattern with offset rows
        const rowOffset = (gy % 2) * 0.5;
        const dx = Math.abs(lx - 0.5 - rowOffset);
        const dy = Math.abs(ly - 0.5);
        const diamondDist = Math.max(dx, dy);

        const isRaised = diamondDist < 0.35;
        const isEdge = diamondDist < 0.45 && diamondDist >= 0.35;

        let albedo = 0.52;
        let normalX = 0, normalY = 0, normalZ = 1;
        let roughness = 0.45;

        if (isRaised) {
          albedo = 0.58;
          normalZ = 0.7;
          const cx = lx - 0.5 - rowOffset;
          const cy = ly - 0.5;
          const len = Math.hypot(cx, cy) || 1;
          normalX = (cx / len) * 0.35;
          normalY = (cy / len) * 0.35;
          roughness = 0.35;
        } else if (isEdge) {
          albedo = 0.48;
          roughness = 0.55;
        } else {
          albedo = 0.46;
          roughness = 0.6;
        }

        // Micro grain
        const noise = (Math.sin(x * 0.5 + y * 0.3) * 0.015);
        albedo += noise;
        roughness += Math.abs(noise) * 2;

        const idx = (y * size + x) * 4;
        mapData.data[idx] = Math.round(albedo * 255);
        mapData.data[idx + 1] = Math.round(albedo * 255);
        mapData.data[idx + 2] = Math.round(albedo * 252);
        mapData.data[idx + 3] = 255;

        bumpData.data[idx] = Math.round((normalX * 0.5 + 0.5) * 255);
        bumpData.data[idx + 1] = Math.round((normalY * 0.5 + 0.5) * 255);
        bumpData.data[idx + 2] = Math.round((normalZ * 0.5 + 0.5) * 255);
        bumpData.data[idx + 3] = 255;

        roughData.data[idx] = Math.round(roughness * 255);
        roughData.data[idx + 1] = Math.round(roughness * 255);
        roughData.data[idx + 2] = Math.round(roughness * 255);
        roughData.data[idx + 3] = 255;
      }
    }

    mapCtx.putImageData(mapData, 0, 0);
    bumpCtx.putImageData(bumpData, 0, 0);
    roughCtx.putImageData(roughData, 0, 0);

    return this.#makeTextureTriplet(mapCanvas, bumpCanvas, roughCanvas, "diamondPlate");
  }

  // ──────────────────────────────────────────────────────────────────────
  // Mud splatter: for dynamic tire/lower-body coating
  // ──────────────────────────────────────────────────────────────────────
  #makeMudSplatterTexture() {
    const size = this.resolution;
    const mapCanvas = document.createElement("canvas");
    mapCanvas.width = size;
    mapCanvas.height = size;
    const mapCtx = mapCanvas.getContext("2d");
    const mapData = mapCtx.createImageData(size, size);

    const bumpCanvas = document.createElement("canvas");
    bumpCanvas.width = size;
    bumpCanvas.height = size;
    const bumpCtx = bumpCanvas.getContext("2d");
    const bumpData = bumpCtx.createImageData(size, size);

    const roughCanvas = document.createElement("canvas");
    roughCanvas.width = size;
    roughCanvas.height = size;
    const roughCtx = roughCanvas.getContext("2d");
    const roughData = roughCtx.createImageData(size, size);

    // Generate splatter pattern using seeded noise
    function hash(x, y) {
      let n = Math.imul(x, 374761393) ^ Math.imul(y, 668265263);
      n = Math.imul(n ^ (n >>> 13), 1274126177);
      return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
    }

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const nx = x / size * 12;
        const ny = y / size * 12;

        // Large splatter blobs
        const blob1 = hash(Math.floor(nx * 0.5), Math.floor(ny * 0.5));
        const blob2 = hash(Math.floor(nx * 0.5) + 100, Math.floor(ny * 0.5) + 100);
        const splatter = Math.max(blob1, blob2) * 0.7;

        // Fine droplets
        const droplets = hash(Math.floor(nx * 2), Math.floor(ny * 2)) * 0.3;

        const coverage = Math.min(1, splatter + droplets);
        const albedo = 0.18 + coverage * 0.08; // dark mud
        const roughness = 0.95; // wet mud is very rough
        const normalZ = 1 - coverage * 0.15;

        const idx = (y * size + x) * 4;
        mapData.data[idx] = Math.round(albedo * 255);
        mapData.data[idx + 1] = Math.round((albedo * 0.88) * 255);
        mapData.data[idx + 2] = Math.round((albedo * 0.8) * 255);
        mapData.data[idx + 3] = Math.round(coverage * 255);

        bumpData.data[idx] = 128;
        bumpData.data[idx + 1] = 128;
        bumpData.data[idx + 2] = Math.round((normalZ * 0.5 + 0.5) * 255);
        bumpData.data[idx + 3] = 255;

        roughData.data[idx] = Math.round(roughness * 255);
        roughData.data[idx + 1] = Math.round(roughness * 255);
        roughData.data[idx + 2] = Math.round(roughness * 255);
        roughData.data[idx + 3] = 255;
      }
    }

    mapCtx.putImageData(mapData, 0, 0);
    bumpCtx.putImageData(bumpData, 0, 0);
    roughCtx.putImageData(roughData, 0, 0);

    return this.#makeTextureTriplet(mapCanvas, bumpCanvas, roughCanvas, "mudSplatter");
  }

  #makeTextureTriplet(mapCanvas, bumpCanvas, roughCanvas, name) {
    const makeTex = (canvas) => {
      const tex = new THREE.CanvasTexture(canvas);
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = this.anisotropy;
      tex.needsUpdate = true;
      return tex;
    };

    return {
      map: makeTex(mapCanvas),
      bumpMap: makeTex(bumpCanvas),
      roughnessMap: makeTex(roughCanvas),
    };
  }
}

// Singleton getter
let _textureLibrary = null;
export function getTextureLibrary() {
  if (!_textureLibrary) _textureLibrary = new TextureLibrary();
  return _textureLibrary;
}