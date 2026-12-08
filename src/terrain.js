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
    this.splatWeights = new Float32Array(N * N * 4); // R=Dirt, G=Mud, B=Rock, A=Moss
    this.nearestIndex = new Uint16Array(N * N);
    this.nearestDistance = new Float32Array(N * N);
    this.nearestSide = new Float32Array(N * N);
    this._nearest = { index: 0, distance: 0, side: 0, distanceAlong: 0, sample: null };
    this._surfaceCache = null;
    this.textures = getTextureLibrary();
    this.material = null;
    this.mesh = null;
    this.geometry = null;
    this.body = null;
    this.shape = null;

    this.#buildTrail();
    this.#buildCheckpointSpecs();
    this.#assignTrailStages();
    this.#sculptHeights();
    this.#paintBiomesAndSplats();
    this.#createMesh();
    this.#createCollider();
  }

  // ──────────────────────────────────────────────────────────────────────
  // Trail authoring
  // ──────────────────────────────────────────────────────────────────────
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

  // ──────────────────────────────────────────────────────────────────────
  // Height sculpting
  // ──────────────────────────────────────────────────────────────────────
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

  // ──────────────────────────────────────────────────────────────────────
  // Biome painting + Splat weights (R=Dirt, G=Mud, B=Rock, A=Moss)
  // ──────────────────────────────────────────────────────────────────────
  #paintBiomesAndSplats() {
    const [cp1, cp2, cp3, cp4, cp5] = this.cpDistances;
    const vertexCount = N * N;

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

        // ─── Splat weights ───
        let dirt = 1, mud = 0, rock = 0, moss = 0;

        // River / water zone
        if (riverMask > 0.02) {
          mud = Math.max(mud, riverMask * 0.7);
        }
        if (height < WATER_LEVEL + 0.25) {
          mud = Math.max(mud, 0.8);
        }

        // Bog zone
        if (bogZone && trailDistance < 11) {
          mud = Math.max(mud, 0.8 + variation * 0.14);
          if (trailWeight > 0.5) {
            mud = Math.max(mud, (trailWeight - 0.5) * 0.9);
          }
        }

        // Rock zone (steep slopes, ridge, summit)
        const rockBlend = clamp(
          smoothstep(0.34, 0.72, grade) + (ridgeZone ? 0.72 : 0) + (summitZone ? 0.28 : 0),
          0, 1,
        );
        if (rockBlend > 0.01) {
          rock = Math.max(rock, rockBlend);
        }

        // Moss on gentle slopes away from trail
        const mossAmount = (1 - trailWeight) * (1 - smoothstep(0.28, 0.7, grade));
        if (mossAmount > 0.01) {
          moss = Math.max(moss, mossAmount * (0.38 + variation * 0.3));
        }

        // Dirt is what's left after mud/rock/moss
        dirt = 1 - Math.max(mud, rock, moss);
        dirt = Math.max(0, dirt);

        // Normalize so they sum to ~1
        const sum = dirt + mud + rock + moss;
        if (sum > 0) {
          dirt /= sum;
          mud /= sum;
          rock /= sum;
          moss /= sum;
        }

        const si = index * 4;
        this.splatWeights[si] = dirt;
        this.splatWeights[si + 1] = mud;
        this.splatWeights[si + 2] = rock;
        this.splatWeights[si + 3] = moss;

        this._cp1 = cp1;
        this._cp2 = cp2;
        this._cp3 = cp3;
        this._cp4 = cp4;
        this._cp5 = cp5;
      }
    }
  }

  // ──────────────────────────────────────────────────────────────────────
  // Render mesh + Cannon collider
  // ──────────────────────────────────────────────────────────────────────
  #createMesh() {
    const vertexCount = N * N;
    const positions = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    const uvs2 = new Float32Array(vertexCount * 2); // macro UV for variation
    const splats = this.splatWeights;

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
        // Macro UV at 1/8 scale for low-frequency variation
        uvs2[index * 2] = col / (N - 1) * 8;
        uvs2[index * 2 + 1] = (1 - row / (N - 1)) * 8;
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
    geometry.setAttribute("uv2", new THREE.BufferAttribute(uvs2, 2));
    geometry.setAttribute("splat", new THREE.BufferAttribute(splats, 4));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();

    // PBR Splatmapped Terrain Material
    const dirtTex = this.textures.get("terrainDirt");
    const mudTex = this.textures.get("terrainMud");
    const rockTex = this.textures.get("terrainRock");
    const mossTex = this.textures.get("terrainMoss");

    const material = new THREE.MeshStandardMaterial({
      roughness: 0.9,
      metalness: 0,
      vertexColors: false,
      onBeforeCompile: (shader) => {
        // Inject splat textures and uniforms
        shader.uniforms.uDirtMap = { value: dirtTex?.map ?? null };
        shader.uniforms.uDirtNormal = { value: dirtTex?.normalMap ?? null };
        shader.uniforms.uDirtRoughness = { value: dirtTex?.roughnessMap ?? null };
        shader.uniforms.uDirtAO = { value: dirtTex?.aoMap ?? null };

        shader.uniforms.uMudMap = { value: mudTex?.map ?? null };
        shader.uniforms.uMudNormal = { value: mudTex?.normalMap ?? null };
        shader.uniforms.uMudRoughness = { value: mudTex?.roughnessMap ?? null };
        shader.uniforms.uMudAO = { value: mudTex?.aoMap ?? null };

        shader.uniforms.uRockMap = { value: rockTex?.map ?? null };
        shader.uniforms.uRockNormal = { value: rockTex?.normalMap ?? null };
        shader.uniforms.uRockRoughness = { value: rockTex?.roughnessMap ?? null };
        shader.uniforms.uRockAO = { value: rockTex?.aoMap ?? null };

        shader.uniforms.uMossMap = { value: mossTex?.map ?? null };
        shader.uniforms.uMossNormal = { value: mossTex?.normalMap ?? null };
        shader.uniforms.uMossRoughness = { value: mossTex?.roughnessMap ?? null };
        shader.uniforms.uMossAO = { value: mossTex?.aoMap ?? null };

        // Puddle uniforms
        shader.uniforms.uPuddleMask = { value: 0.0 }; // set per-frame if needed
        shader.uniforms.uTime = { value: 0 };

        // Attributes
        shader.vertexShader = shader.vertexShader.replace(
          '#include <common>',
          `#include <common>
          attribute vec4 splat;
          varying vec4 vSplat;
          varying vec2 vUv2;
        `
        ).replace(
          '#include <uv_vertex>',
          `#include <uv_vertex>
          vSplat = splat;
          vUv2 = uv2;
        `
        );

        // Fragment: sample all 4 layers at dual UV scales, blend by splat weights
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <common>',
          `#include <common>
          uniform sampler2D uDirtMap; uniform sampler2D uDirtNormal; uniform sampler2D uDirtRoughness; uniform sampler2D uDirtAO;
          uniform sampler2D uMudMap; uniform sampler2D uMudNormal; uniform sampler2D uMudRoughness; uniform sampler2D uMudAO;
          uniform sampler2D uRockMap; uniform sampler2D uRockNormal; uniform sampler2D uRockRoughness; uniform sampler2D uRockAO;
          uniform sampler2D uMossMap; uniform sampler2D uMossNormal; uniform sampler2D uMossRoughness; uniform sampler2D uMossAO;
          uniform float uPuddleMask; uniform float uTime;
          varying vec4 vSplat;
          varying vec2 vUv2;
          #define SATURATE(x) clamp(x, 0.0, 1.0)
        `
        ).replace(
          '#include <map_particle_fragment>', // hook point before map sampling
          `#include <map_particle_fragment>
          // ─── PBR Splatmap Blending ───
          vec2 uvDetail = vUv * 32.0;   // near detail repeat
          vec2 uvMacro = vUv2;          // low-frequency variation

          // Sample all layers
          vec3 dirtCol  = texture2D(uDirtMap,  uvDetail).rgb * texture2D(uDirtMap,  uvMacro * 0.5).rgb;
          vec3 mudCol   = texture2D(uMudMap,   uvDetail).rgb * texture2D(uMudMap,   uvMacro * 0.5).rgb;
          vec3 rockCol  = texture2D(uRockMap,  uvDetail).rgb * texture2D(uRockMap,  uvMacro * 0.5).rgb;
          vec3 mossCol  = texture2D(uMossMap,  uvDetail).rgb * texture2D(uMossMap,  uvMacro * 0.5).rgb;

          vec3 dirtNrm  = unpackRGB2Normal(texture2D(uDirtNormal,  uvDetail).rgb);
          vec3 mudNrm   = unpackRGB2Normal(texture2D(uMudNormal,   uvDetail).rgb);
          vec3 rockNrm  = unpackRGB2Normal(texture2D(uRockNormal,  uvDetail).rgb);
          vec3 mossNrm  = unpackRGB2Normal(texture2D(uMossNormal,  uvDetail).rgb);

          float dirtRgh  = texture2D(uDirtRoughness,  uvDetail).r;
          float mudRgh   = texture2D(uMudRoughness,   uvDetail).r;
          float rockRgh  = texture2D(uRockRoughness,  uvDetail).r;
          float mossRgh  = texture2D(uMossRoughness,  uvDetail).r;

          float dirtAO   = texture2D(uDirtAO,  uvDetail).r;
          float mudAO    = texture2D(uMudAO,   uvDetail).r;
          float rockAO   = texture2D(uRockAO,  uvDetail).r;
          float mossAO   = texture2D(uMossAO,  uvDetail).r;

          // Blend by splat weights (vSplat: R=dirt, G=mud, B=rock, A=moss)
          vec3 blendedAlbedo = vSplat.r * dirtCol + vSplat.g * mudCol + vSplat.b * rockCol + vSplat.a * mossCol;
          vec3 blendedNormal = normalize(vSplat.r * dirtNrm + vSplat.g * mudNrm + vSplat.b * rockNrm + vSplat.a * mossNrm);
          float blendedRoughness = vSplat.r * dirtRgh + vSplat.g * mudRgh + vSplat.b * rockRgh + vSplat.a * mossRgh;
          float blendedAO = vSplat.r * dirtAO + vSplat.g * mudAO + vSplat.b * rockAO + vSplat.a * mossAO;

          // ─── Slope-based rock blending (steep faces become rock) ───
          // Approximate slope from normal Y
          float slopeFactor = 1.0 - max(blendedNormal.y, 0.0);
          slopeFactor = smoothstep(0.3, 0.7, slopeFactor);
          float rockOverride = vSplat.b + slopeFactor * (1.0 - vSplat.b);
          blendedAlbedo = mix(blendedAlbedo, rockCol, rockOverride * 0.5);
          blendedNormal = normalize(mix(blendedNormal, rockNrm, rockOverride * 0.5));
          blendedRoughness = mix(blendedRoughness, rockRgh, rockOverride * 0.5);
          blendedAO = mix(blendedAO, rockAO, rockOverride * 0.5);

          // ─── Dynamic Mud Puddles ───
          // In mud zones with low slope, create mirror-smooth water film
          float isMudZone = step(0.3, vSplat.g);
          float isFlat = step(0.85, blendedNormal.y);
          float puddleMask = isMudZone * isFlat * (0.4 + 0.6 * sin(uTime * 0.7 + vUv.x * 20.0 + vUv.y * 15.0));
          puddleMask = SATURATE(puddleMask);

          // Puddles: flatten normal, drop roughness to 0.05, darken albedo, boost Fresnel
          if (puddleMask > 0.01) {
            blendedNormal = normalize(mix(blendedNormal, vec3(0,1,0), puddleMask * 0.95));
            blendedRoughness = mix(blendedRoughness, 0.05, puddleMask);
            blendedAlbedo = mix(blendedAlbedo, mudCol * 0.4, puddleMask * 0.8);
            blendedAO = mix(blendedAO, 0.2, puddleMask * 0.5);
          }

          // Apply to material
          diffuseColor.rgb = blendedAlbedo;
          normalMapType = ObjectSpaceNormalMap; // we provide world-space normal
          // We'll override normal in normalmap_pars_fragment
        `
        );

        // Override normal mapping
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <normalmap_pars_fragment>',
          `#include <normalmap_pars_fragment>
          vec3 blendedNormal; // defined in map_particle_fragment replacement
        `
        ).replace(
          '#include <normalmap_fragment>',
          `#include <normalmap_fragment>
          // Use our pre-blended world-space normal
          normal = normalize(blendedNormal);
        `
        ).replace(
          '#include <roughnessmap_pars_fragment>',
          `#include <roughnessmap_pars_fragment>
          float blendedRoughness; // from splat blend
        `
        ).replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          roughnessFactor = max(roughnessFactor, blendedRoughness);
        `
        ).replace(
          '#include <aomap_pars_fragment>',
          `#include <aomap_pars_fragment>
          float blendedAO; // from splat blend
        `
        ).replace(
          '#include <aomap_fragment>',
          `#include <aomap_fragment>
          reflectedLight.indirectDiffuse *= blendedAO;
        `
        );
      },
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = "MunjaTrailTerrain";
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.frustumCulled = false;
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

  // ──────────────────────────────────────────────────────────────────────
  // Sampling API
  // ──────────────────────────────────────────────────────────────────────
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

  /** Update time uniform for animated puddles. */
  updateTime(time) {
    if (this.material) {
      this.material.uniforms.uTime.value = time;
    }
  }

  dispose() {
    if (this.mesh) {
      this.scene.remove(this.mesh);
      this.mesh.geometry.dispose();
      this.mesh.material.dispose();
      this.mesh = null;
    }
    if (this.body) {
      this.physics.world.removeBody(this.body);
      this.body = null;
    }
  }
}

export { TRAIL_POINTS, CHECKPOINT_ANCHORS };