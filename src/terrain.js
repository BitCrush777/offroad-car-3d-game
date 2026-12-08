import * as THREE from "three";
import * as CANNON from "cannon-es";
import {
  COLLISION_GROUP,
  GRAPHICS,
  TERRAIN,
  clamp,
  lerp,
} from "./config.js";
import { getTextureLibrary } from "./textures.js";

const HALF = TERRAIN.size / 2;
const N = TERRAIN.resolution;
const E = TERRAIN.elementSize;
const WATER_LEVEL = TERRAIN.waterLevel;

/**
 * Ordered trail control points. The trail starts at the dirt-camp apron in
 * the south, drops through the bog, fords the Munja river, then climbs the
 * granite ridge to the lookout. Heights are deliberately authored per point
 * so the collider and render mesh share the same grade profile.
 */
const TRAIL_POINTS = [
  [0, 106, 0.0],
  [0, 96, 0.0],
  [-4, 86, 0.0],
  [-14, 76, -0.12],
  [-22, 64, -0.35],
  [-26, 52, -0.85],
  [-25, 40, -1.10],
  [-19, 29, -0.90],
  [-9, 22, -0.55],
  [3, 16, -0.35],
  [13, 8, -0.65],
  [19, 0, -1.15],
  [21, -8, -2.95],
  [22, -13, -2.90],
  [24, -16, -1.90],
  [24, -20, -0.80],
  [29, -27, -0.10],
  [35, -38, 1.0],
  [40, -44, 2.4],
  [45, -49, 5.2],
  [49, -54, 9.0],
  [52, -60, 13.4],
  [51, -67, 16.0],
  [46, -76, 17.0],
  [36, -85, 17.5],
  [24, -92, 17.8],
  [10, -99, 18.0],
  [-2, -104, 18.1],
];

const CHECKPOINT_ANCHORS = [
  {
    x: 0,
    z: 96,
    number: 1,
    name: "Trailhead Dirt Camp",
    banner: "TRAILHEAD",
    subtitle: "DIRT CAMP · STAGE 1",
    accent: "#f0a53c",
  },
  {
    x: -26,
    z: 52,
    number: 2,
    name: "Boggy Basin",
    banner: "BOGGY BASIN",
    subtitle: "35 m RUTTED MUD · STAGE 2",
    accent: "#b8844d",
  },
  {
    x: 16,
    z: 5,
    number: 3,
    name: "Munja River Crossing",
    banner: "MUNJA RIVER",
    subtitle: "CROSSING · STAGE 3",
    accent: "#7fb4b4",
  },
  {
    x: 35,
    z: -38,
    number: 4,
    name: "Billy Goat Granite Ridge",
    banner: "BILLY GOAT",
    subtitle: "GRANITE RIDGE · STAGE 4",
    accent: "#c98a5f",
  },
  {
    x: 10,
    z: -99,
    number: 5,
    name: "Lookout Summit",
    banner: "LOOKOUT",
    subtitle: "SUMMIT · STAGE 5",
    accent: "#f0d27a",
  },
];

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / Math.max(edge1 - edge0, 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
}

function hash2(ix, iz, seed = 0) {
  let n = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263) ^ Math.imul(seed, 1442695041);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function valueNoise(x, z, seed = 0) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const u = fx * fx * (3 - 2 * fx);
  const v = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz, seed);
  const b = hash2(ix + 1, iz, seed);
  const c = hash2(ix, iz + 1, seed);
  const d = hash2(ix + 1, iz + 1, seed);
  return lerp(lerp(a, b, u), lerp(c, d, u), v);
}

function fbm(x, z, seed = 0, octaves = 4) {
  let sum = 0;
  let amplitude = 0.5;
  let frequency = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i += 1) {
    sum += valueNoise(x * frequency, z * frequency, seed + i * 17) * amplitude;
    norm += amplitude;
    amplitude *= 0.5;
    frequency *= 2.03;
  }
  return sum / norm;
}

function gaussian(distance, width) {
  const t = distance / width;
  return Math.exp(-t * t);
}

function mudGrip(psi) {
  if (psi <= 14) return 0.95;
  if (psi >= 26) return 0.65;
  return lerp(0.95, 0.65, (psi - 14) / 12);
}

function rockGrip(psi) {
  if (psi <= 16) return 1.25;
  if (psi >= 26) return 0.85;
  return lerp(1.25, 0.85, (psi - 16) / 10);
}

function makeSurface(surfaceType, label, gripFactor, rollingDrag, sinkOffset, waterDepth, extra = {}) {
  return {
    surfaceType,
    label,
    gripFactor,
    rollingDrag,
    sinkOffset,
    waterDepth,
    ...extra,
  };
}

const COLOR_DIRT = new THREE.Color(0x826a4d);
const COLOR_DIRT_LIGHT = new THREE.Color(0x99825e);
const COLOR_MUD = new THREE.Color(0x352c21);
const COLOR_WET_MUD = new THREE.Color(0x241f18);
const COLOR_GRANITE = new THREE.Color(0x646861);
const COLOR_GRANITE_LIGHT = new THREE.Color(0x85877c);
const COLOR_MOSS = new THREE.Color(0x4d6234);
const COLOR_RIVERBED = new THREE.Color(0x3b352a);
const COLOR_TRACK = new THREE.Color(0x67543c);

/**
 * Neutral mottled detail map multiplied over the vertex-coloured terrain.
 * It breaks up the 1.9 m heightfield facets without another draw call.
 */
function createGroundDetailTexture() {
  if (typeof document === "undefined") return null;
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const image = ctx.createImageData(size, size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const broad = valueNoise(x * 0.055, y * 0.055, 401);
      const grain = hash2(x, y, 907);
      const shade = clamp(0.72 + broad * 0.34 + (grain - 0.5) * 0.14, 0, 1);
      const offset = (y * size + x) * 4;
      image.data[offset] = Math.round(shade * 255);
      image.data[offset + 1] = Math.round(shade * 249);
      image.data[offset + 2] = Math.round(shade * 236);
      image.data[offset + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(52, 52);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = GRAPHICS.anisotropy;
  return texture;
}

/**
 * Heightfield terrain, authored trail and surface oracle.
 *
 * Row 0 is world z = -120; row 127 is z = +120. The Cannon heightfield is
 * mirrored on its local Y axis by the standard -90° quaternion, so its data
 * is stored as data[xi][yi] = heights[127 - yi][xi]. That keeps the physical
 * triangles and the visual mesh on exactly the same diagonal.
 */
export class Terrain {
  constructor(scene, physics) {
    this.scene = scene;
    this.physics = physics;
    this.size = TERRAIN.size;
    this.resolution = N;
    this.elementSize = E;
    this.half = HALF;
    this.waterLevel = WATER_LEVEL;
    this.riverCenterZ = TERRAIN.riverCenterZ;
    this.riverHalfWidth = TERRAIN.riverHalfWidth;
    this.heights = new Float32Array(N * N);
    this.colors = new Float32Array(N * N * 3);
    this.nearestIndex = new Uint16Array(N * N);
    this.nearestDistance = new Float32Array(N * N);
    this.nearestSide = new Float32Array(N * N);
    this._nearest = { index: 0, distance: 0, side: 0, distanceAlong: 0, sample: null };
    this._surfaceCache = null;

    this.#buildTrail();
    this.#buildCheckpointSpecs();
    this.#assignTrailStages();
    this.#sculptHeights();
    this.#paintBiomes();
    this.#createMesh();
    this.#createCollider();
  }

  // ------------------------------------------------------------------
  // Trail authoring
  // ------------------------------------------------------------------
  #buildTrail() {
    const curve = new THREE.CatmullRomCurve3(
      TRAIL_POINTS.map(([x, z, y]) => new THREE.Vector3(x, y, z)),
      false,
      "catmullrom",
      0.5,
    );
    this.curve = curve;
    this.trailLength = curve.getLength();

    const samples = [];
    const count = 720;
    for (let i = 0; i <= count; i += 1) {
      const t = i / count;
      const point = curve.getPointAt(t);
      samples.push({
        x: point.x,
        z: point.z,
        y: point.y,
        distance: t * this.trailLength,
        tangentX: 0,
        tangentZ: -1,
        stage: "dirt",
      });
    }
    for (let i = 0; i < samples.length; i += 1) {
      const previous = samples[Math.max(0, i - 1)];
      const next = samples[Math.min(samples.length - 1, i + 1)];
      let dx = next.x - previous.x;
      let dz = next.z - previous.z;
      const length = Math.hypot(dx, dz) || 1;
      samples[i].tangentX = dx / length;
      samples[i].tangentZ = dz / length;
    }
    this.trailSamples = samples;
  }

  #nearestSample(x, z) {
    const samples = this.trailSamples;
    let best = 0;
    let bestDistanceSq = Infinity;
    for (let i = 0; i < samples.length; i += 1) {
      const dx = x - samples[i].x;
      const dz = z - samples[i].z;
      const distanceSq = dx * dx + dz * dz;
      if (distanceSq < bestDistanceSq) {
        bestDistanceSq = distanceSq;
        best = i;
      }
    }
    const sample = samples[best];
    const dx = x - sample.x;
    const dz = z - sample.z;
    return {
      index: best,
      distance: Math.sqrt(bestDistanceSq),
      side: sample.tangentX * dz - sample.tangentZ * dx,
      distanceAlong: sample.distance,
      sample,
    };
  }

  #buildCheckpointSpecs() {
    this.checkpoints = CHECKPOINT_ANCHORS.map((anchor) => {
      const nearest = this.#nearestSample(anchor.x, anchor.z);
      const gate = nearest.sample;
      const respawnIndex = this.#sampleIndexAtDistance(gate.distance - 8);
      const respawn = this.trailSamples[respawnIndex];
      return {
        ...anchor,
        distanceAlong: gate.distance,
        x: gate.x,
        z: gate.z,
        y: gate.y,
        tangentX: gate.tangentX,
        tangentZ: gate.tangentZ,
        radius: 7.5,
        respawn: {
          x: respawn.x,
          z: respawn.z,
          dirX: respawn.tangentX,
          dirZ: respawn.tangentZ,
        },
      };
    });
    this.cpDistances = this.checkpoints.map((checkpoint) => checkpoint.distanceAlong);
  }

  #sampleIndexAtDistance(distance) {
    const samples = this.trailSamples;
    const target = clamp(distance, 0, this.trailLength);
    let best = 0;
    let bestDelta = Infinity;
    for (let i = 0; i < samples.length; i += 1) {
      const delta = Math.abs(samples[i].distance - target);
      if (delta < bestDelta) {
        bestDelta = delta;
        best = i;
      }
    }
    return best;
  }

  #assignTrailStages() {
    const [cp1, cp2, cp3, cp4, cp5] = this.cpDistances;
    for (const sample of this.trailSamples) {
      const d = sample.distance;
      if (d >= cp5 - 14) sample.stage = "summit";
      else if (d >= cp4 - 10) sample.stage = "ridge";
      else if (d >= cp3 - 6 && d <= cp3 + 30) sample.stage = "river";
      else if (d >= cp2 - 4 && d <= cp2 + 39) sample.stage = "bog";
      else if (d < cp1 + 14) sample.stage = "camp";
      else sample.stage = "dirt";
    }
  }

  // ------------------------------------------------------------------
  // Height sculpting
  // ------------------------------------------------------------------
  #baseHeight(x, z) {
    const broad = fbm(x * 0.018 + 31, z * 0.018 - 17, 3, 4);
    const fine = valueNoise(x * 0.07 - 12, z * 0.07 + 8, 9);
    return (broad - 0.5) * 6.4 + (fine - 0.5) * 1.2 + 0.25;
  }

  #riverMask(z) {
    return 1 - smoothstep(
      TERRAIN.riverHalfWidth - 1,
      TERRAIN.riverHalfWidth + 5,
      Math.abs(z - this.riverCenterZ),
    );
  }

  #riverBed(x, z) {
    const texture = (valueNoise(x * 0.24, z * 0.24, 21) - 0.5) * 0.32;
    let bed = TERRAIN.riverBed + texture;
    const channel = TERRAIN.deepChannel;
    const dist = Math.hypot(x - channel.x, z - channel.z);
    const depth = Math.exp(-((dist / channel.radius) ** 2));
    bed -= channel.extraDepth * depth;
    return bed;
  }

  #trailTarget(nearest) {
    const { sample, side } = nearest;
    let target = sample.y;

    if (sample.stage === "bog") {
      const leftRut = gaussian(side + 0.95, 0.34);
      const rightRut = gaussian(side - 0.95, 0.34);
      target -= (leftRut + rightRut) * 0.075;
      target += (valueNoise(sample.distance * 1.7, side * 2.1, 44) - 0.5) * 0.045;
    } else if (sample.stage === "ridge") {
      const tilt = clamp(side, -4.6, 4.6) * 0.10;
      const ledges = Math.sin(sample.distance * 0.85) * 0.055;
      target += tilt + ledges;
    } else if (sample.stage === "summit") {
      target += (valueNoise(sample.x * 0.5, sample.z * 0.5, 71) - 0.5) * 0.08;
    } else if (sample.stage === "camp") {
      target += (valueNoise(sample.x * 0.8, sample.z * 0.8, 81) - 0.5) * 0.025;
    }
    return target;
  }

  #stageWidth(stage) {
    switch (stage) {
      case "camp": return 8.0;
      case "bog": return 5.4;
      case "river": return 6.0;
      case "ridge": return 4.6;
      case "summit": return 8.5;
      default: return 4.8;
    }
  }

  #stageBlend(stage) {
    switch (stage) {
      case "camp": return 10;
      case "bog": return 8;
      case "river": return 8;
      case "ridge": return 11;
      case "summit": return 14;
      default: return 9;
    }
  }

  #sculptHeights() {
    const [cp1, cp2, cp3, cp4, cp5] = this.cpDistances;
    for (let row = 0; row < N; row += 1) {
      const z = -HALF + row * E;
      for (let col = 0; col < N; col += 1) {
        const x = -HALF + col * E;
        const nearest = this.#nearestSample(x, z);
        const index = row * N + col;
        this.nearestIndex[index] = nearest.index;
        this.nearestDistance[index] = nearest.distance;
        this.nearestSide[index] = nearest.side;

        let base = this.#baseHeight(x, z);
        base = lerp(base, this.#riverBed(x, z), this.#riverMask(z));

        // High granite shoulders flank the ridge cut, then fall away at the
        // summit so the lookout reads as a broad ridge platform.
        const ridgeMass =
          smoothstep(cp4 - 16, cp4, nearest.distanceAlong) *
          (1 - smoothstep(cp5 - 7, cp5 + 18, nearest.distanceAlong));
        base += ridgeMass * Math.min(nearest.distance, 30) * 0.42;

        const sample = nearest.sample;
        const width = this.#stageWidth(sample.stage);
        const blend = this.#stageBlend(sample.stage);
        const trailWeight = 1 - smoothstep(width, width + blend, nearest.distance);
        const target = this.#trailTarget(nearest);
        const height = lerp(base, target, trailWeight);
        this.heights[index] = height;
      }
    }
  }

  // ------------------------------------------------------------------
  // Biome painting
  // ------------------------------------------------------------------
  #paintBiomes() {
    const [cp1, cp2, cp3, cp4, cp5] = this.cpDistances;
    const color = new THREE.Color();
    // Additional biome encoding buffer: R=mud, G=rock, B=dirt/moss
    const biomeEncoding = new Float32Array(N * N * 3);

    for (let row = 0; row < N; row += 1) {
      const z = -HALF + row * E;
      for (let col = 0; col < N; col += 1) {
        const x = -HALF + col * E;
        const index = row * N + col;
        const height = this.heights[index];
        const nearby = this.nearestIndex[index];
        const trailDistance = this.nearestDistance[index];
        const side = this.nearestSide[index];
        const sample = this.trailSamples[nearby];
        const d = sample.distance;
        const grade = this.#slopeAt(x, z);
        const variation = valueNoise(x * 0.22, z * 0.22, 123);
        const trailWeight = 1 - smoothstep(4.8, 12, trailDistance);
        const riverMask = this.#riverMask(z);
        const bogZone = d >= cp2 - 5 && d <= cp2 + 40;
        const ridgeZone = d >= cp4 - 12 && d <= cp5 + 16;
        const summitZone = d >= cp5 - 16;

        color.copy(COLOR_DIRT).lerp(COLOR_DIRT_LIGHT, variation * 0.55);

        // Mossy green banks away from the packed trail.
        const moss = (1 - trailWeight) * (1 - smoothstep(0.28, 0.7, grade));
        color.lerp(COLOR_MOSS, moss * (0.38 + variation * 0.3));

        let mudFactor = 0;
        let rockFactor = 0;
        let dirtFactor = 1;

        if (bogZone && trailDistance < 11) {
          color.lerp(COLOR_MUD, 0.8 + variation * 0.14);
          if (trailWeight > 0.5) {
            color.lerp(COLOR_WET_MUD, (trailWeight - 0.5) * 0.9);
          }
          mudFactor = 0.8 + variation * 0.14;
        }
        if (riverMask > 0.02) {
          color.lerp(COLOR_MUD, riverMask * 0.6);
          mudFactor = Math.max(mudFactor, riverMask * 0.6);
        }
        if (height < WATER_LEVEL + 0.25) {
          color.lerp(COLOR_RIVERBED, 0.7);
        }

        const rockBlend = clamp(
          smoothstep(0.34, 0.72, grade) + (ridgeZone ? 0.72 : 0) + (summitZone ? 0.28 : 0),
          0,
          1,
        );
        if (rockBlend > 0.01) {
          color.lerp(
            variation > 0.5 ? COLOR_GRANITE_LIGHT : COLOR_GRANITE,
            rockBlend,
          );
          rockFactor = rockBlend;
        }

        // Faint twin wheel tracks and a sun-caught centre line keep the trail
        // legible across the open dirt and camp stages.
        if (trailWeight > 0.18 && !bogZone && !ridgeZone && !summitZone) {
          const rut = Math.exp(-(((Math.abs(side) - 1.05) / 0.34) ** 2));
          color.lerp(COLOR_TRACK, clamp(rut, 0, 1) * 0.32 * trailWeight);
          if (trailWeight > 0.35) {
            color.lerp(COLOR_DIRT_LIGHT, trailWeight * 0.14);
          }
        }

        dirtFactor = 1 - Math.max(mudFactor, rockFactor);

        const offset = index * 3;
        this.colors[offset] = color.r;
        this.colors[offset + 1] = color.g;
        this.colors[offset + 2] = color.b;

        // Store biome encoding: R=mud, G=rock, B=dirt
        biomeEncoding[offset] = mudFactor;
        biomeEncoding[offset + 1] = rockFactor;
        biomeEncoding[offset + 2] = dirtFactor;
      }
    }

    // Store biome encoding as a separate attribute for the shader
    if (!this.geometry) {
      // First pass - just store for later use in #createMesh
      this._biomeEncoding = biomeEncoding;
    } else {
      this.geometry.setAttribute("biome", new THREE.BufferAttribute(biomeEncoding, 3));
      this.geometry.attributes.biome.needsUpdate = true;
    }

    this._cp1 = cp1;
    this._cp2 = cp2;
    this._cp3 = cp3;
    this._cp4 = cp4;
    this._cp5 = cp5;
  }

  // ------------------------------------------------------------------
  // Render mesh + Cannon collider
  // ------------------------------------------------------------------
  #createMesh() {
    const vertexCount = N * N;
    const positions = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    const colors = this.colors;
    for (let row = 0; row < N; row += 1) {
      const z = -HALF + row * E;
      for (let col = 0; col < N; col += 1) {
        const index = row * N + col;
        const offset = index * 3;
        positions[offset] = -HALF + col * E;
        positions[offset + 1] = this.heights[index];
        positions[offset + 2] = z;
        uvs[index * 2] = col / (N - 1);
        uvs[index * 2 + 1] = 1 - row / (N - 1);
      }
    }

    const indices = [];
    for (let row = 0; row < N - 1; row += 1) {
      for (let col = 0; col < N - 1; col += 1) {
        const a = row * N + col;
        const b = row * N + col + 1;
        const c = (row + 1) * N + col;
        const d = (row + 1) * N + col + 1;
        // Diagonal a-d, matching Cannon's cell triangulation exactly.
        indices.push(c, d, a, b, a, d);
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute("biome", new THREE.BufferAttribute(this._biomeEncoding, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();

    // Procedural PBR textures from TextureLibrary
    const textures = getTextureLibrary();
    const terrainTex = textures.get("terrain");

    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.97,
      metalness: 0,
      flatShading: false,
      map: terrainTex?.map ?? createGroundDetailTexture(),
      bumpMap: terrainTex?.bumpMap ?? null,
      roughnessMap: terrainTex?.roughnessMap ?? null,
      bumpScale: 0.18,
      // Custom shader tweak: Deep Mud renders wet/glossy (roughness 0.14),
      // Granite Rock and Packed Dirt render crisp/gritty (roughness 0.88)
      onBeforeCompile: (shader) => {
        shader.uniforms.uMudWetness = { value: 0.14 };
        shader.uniforms.uRockRoughness = { value: 0.88 };
        shader.uniforms.uDirtRoughness = { value: 0.88 };
        shader.vertexShader = shader.vertexShader.replace(
          '#include <common>',
          `#include <common>
          attribute vec3 biome;
          varying vec3 vBiome;
        `
        ).replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vBiome = biome;
        `
        );
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <roughnessmap_pars_fragment>',
          `#include <roughnessmap_pars_fragment>
          uniform float uMudWetness;
          uniform float uRockRoughness;
          uniform float uDirtRoughness;
          varying vec3 vBiome;
        `
        ).replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          // vBiome: R=mud, G=rock, B=dirt
          float isMud = step(0.3, vBiome.r);
          float isRock = step(0.3, vBiome.g);
          float isDirt = 1.0 - max(isMud, isRock);
          float biomeRoughness = mix(uDirtRoughness, uMudWetness, isMud);
          biomeRoughness = mix(biomeRoughness, uRockRoughness, isRock);
          roughnessFactor = max(roughnessFactor, biomeRoughness);
        `
        );
      },
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = "MunjaTrailTerrain";
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    this.mesh = mesh;
    this.geometry = geometry;
    this.material = material;
    this.scene.add(mesh);
  }

  #createCollider() {
    const data = Array.from({ length: N }, () => new Array(N).fill(0));
    for (let xi = 0; xi < N; xi += 1) {
      for (let yi = 0; yi < N; yi += 1) {
        data[xi][yi] = this.heights[(N - 1 - yi) * N + xi];
      }
    }
    const shape = new CANNON.Heightfield(data, { elementSize: E });
    const body = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.STATIC,
      material: this.physics.envMaterial,
      collisionFilterGroup: COLLISION_GROUP.ENVIRONMENT,
      collisionFilterMask: COLLISION_GROUP.VEHICLE,
    });
    body.addShape(shape);
    body.position.set(-HALF, 0, HALF);
    body.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    body.name = "terrain-heightfield";
    this.physics.world.addBody(body);
    this.body = body;
    this.shape = shape;
  }

  // ------------------------------------------------------------------
  // Sampling API
  // ------------------------------------------------------------------
  getHeight(x, z) {
    const fx = clamp((x + HALF) / E, 0, N - 1.001);
    const fz = clamp((z + HALF) / E, 0, N - 1.001);
    const col = Math.min(Math.floor(fx), N - 2);
    const row = Math.min(Math.floor(fz), N - 2);
    const u = fx - col;
    const v = fz - row;
    const h00 = this.heights[row * N + col];
    const h10 = this.heights[row * N + col + 1];
    const h01 = this.heights[(row + 1) * N + col];
    const h11 = this.heights[(row + 1) * N + col + 1];
    if (u >= v) return h00 + u * (h10 - h00) + v * (h11 - h10);
    return h00 + v * (h01 - h00) + u * (h11 - h01);
  }

  #slopeAt(x, z) {
    const step = 1.1;
    const dx = this.getHeight(x + step, z) - this.getHeight(x - step, z);
    const dz = this.getHeight(x, z + step) - this.getHeight(x, z - step);
    return Math.hypot(dx, dz) / (step * 2);
  }

  getNormal(x, z, target = new THREE.Vector3()) {
    const step = 1.0;
    const dx = this.getHeight(x + step, z) - this.getHeight(x - step, z);
    const dz = this.getHeight(x, z + step) - this.getHeight(x, z - step);
    return target.set(-dx, step * 2, -dz).normalize();
  }

  getNearestTrail(x, z) {
    return this.#nearestSample(x, z);
  }

  getTrailSampleAtDistance(distance) {
    return this.trailSamples[this.#sampleIndexAtDistance(distance)];
  }

  isInWater(x, z) {
    return Math.abs(z - this.riverCenterZ) <= this.riverHalfWidth + 5 &&
      this.getHeight(x, z) < WATER_LEVEL;
  }

  /**
   * Combined physical/visual surface classification. `psi` tunes the mud and
   * rock grip curves exactly as specified for the tyre-pressure model.
   */
  getSurfaceAt(x, z, psi = 28) {
    const height = this.getHeight(x, z);
    const slope = this.#slopeAt(x, z);
    const nearest = this.#nearestSample(x, z);
    const sample = nearest.sample;
    const stage = sample.stage;
    const d = sample.distance;

    if (
      Math.abs(z - this.riverCenterZ) <= this.riverHalfWidth + 5 &&
      height < WATER_LEVEL
    ) {
      const depth = WATER_LEVEL - height;
      return makeSurface(
        "WATER",
        "RIVER CROSSING",
        0.62,
        0.22 * depth,
        0,
        depth,
        { biome: "river", slope },
      );
    }

    const muddyBank =
      (stage === "river" && nearest.distance < 14) ||
      (stage === "bog" && nearest.distance < 9) ||
      (d >= this._cp2 - 4 && d <= this._cp2 + 39 && nearest.distance < 8);

    if (muddyBank) {
      return makeSurface(
        "MUD",
        "DEEP MUD",
        mudGrip(psi),
        0.38,
        0.14,
        0,
        { biome: "mud", slope },
      );
    }

    const rocky =
      ((d >= this._cp4 - 12 && d <= this._cp5 + 18) && nearest.distance < 30) ||
      (stage === "summit" && nearest.distance < 24) ||
      slope > 0.62;

    if (rocky) {
      return makeSurface(
        "ROCK",
        "GRANITE ROCK",
        rockGrip(psi),
        0.02,
        0,
        0,
        { biome: "granite", slope },
      );
    }

    return makeSurface(
      "DIRT",
      "PACKED DIRT",
      1,
      0.04,
      0,
      0,
      { biome: nearest.distance < 12 ? "trail" : "moss", slope },
    );
  }

  get checkpointSpecs() {
    return this.checkpoints;
  }
}

export { TRAIL_POINTS, CHECKPOINT_ANCHORS };
