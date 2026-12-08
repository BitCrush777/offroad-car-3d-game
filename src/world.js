import * as THREE from "three";
import * as CANNON from "cannon-es";
import {
  COLORS,
  DEVICE,
  GRAPHICS,
  TERRAIN,
  getGraphicsPreset,
} from "./config.js";
import { Terrain } from "./terrain.js";
import { ParticleSystem } from "./particles.js";
import { getTextureLibrary } from "./textures.js";

const SUN_OFFSET = new THREE.Vector3(34, 48, 24);

function mulberry32(seed) {
  let value = seed;
  return () => {
    value |= 0;
    value = (value + 0x6d2b79f5) | 0;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createLabelTexture(title, subtitle, accent = "#f0a53c") {
  const canvas = document.createElement("canvas");
  canvas.width = 768;
  canvas.height = 320;
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = "rgba(20, 19, 14, 0.94)";
  ctx.beginPath();
  ctx.roundRect(10, 10, 748, 300, 24);
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = "rgba(247, 230, 196, 0.35)";
  ctx.stroke();

  ctx.fillStyle = accent;
  ctx.fillRect(44, 50, 12, 220);

  ctx.fillStyle = "#fff5df";
  ctx.font = "800 148px Trebuchet MS, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(title, 90, 190);

  ctx.fillStyle = "rgba(231, 220, 200, 0.66)";
  ctx.font = "600 28px Consolas, monospace";
  ctx.letterSpacing = "5px";
  ctx.fillText(subtitle.toUpperCase(), 94, 248);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function createGateTexture(checkpoint) {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "rgba(24, 23, 17, 0.97)";
  ctx.fillRect(0, 0, 1024, 256);
  ctx.strokeStyle = checkpoint.accent;
  ctx.lineWidth = 10;
  ctx.strokeRect(8, 8, 1008, 240);

  ctx.fillStyle = checkpoint.accent;
  ctx.fillRect(30, 38, 164, 180);
  ctx.fillStyle = "#171712";
  ctx.font = "900 58px Trebuchet MS, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("CP", 112, 102);
  ctx.fillText(String(checkpoint.number), 112, 162);

  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#fff4dd";
  ctx.font = "900 84px Trebuchet MS, sans-serif";
  ctx.fillText(checkpoint.banner, 228, 132);
  ctx.fillStyle = "rgba(226, 216, 195, 0.72)";
  ctx.font = "600 29px Consolas, monospace";
  ctx.letterSpacing = "5px";
  ctx.fillText(checkpoint.subtitle, 232, 190);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function createSign(text, subtitle, accent, width = 240, height = 104) {
  const group = new THREE.Group();
  const plane = new THREE.Mesh(
    new THREE.PlaneGeometry(width / 100, height / 100),
    new THREE.MeshBasicMaterial({
      map: createLabelTexture(text, subtitle, accent),
      transparent: true,
      side: THREE.DoubleSide,
      toneMapped: false,
      depthWrite: false,
    }),
  );
  plane.position.y = 1.62;
  group.add(plane);

  const postMaterial = new THREE.MeshStandardMaterial({
    color: 0x3e4038,
    roughness: 0.68,
    metalness: 0.35,
  });
  for (const x of [-0.87, 0.87]) {
    const post = new THREE.Mesh(
      new THREE.CylinderGeometry(0.038, 0.05, 1.6, 7),
      postMaterial,
    );
    post.position.set(x, 0.8, 0);
    post.castShadow = true;
    group.add(post);
  }
  return group;
}

/**
 * The Munja Trail environment. All repeated scenery is instanced, and only
 * trail-adjacent trees/boulders receive static colliders and winch anchors.
 */
export class World {
  constructor(scene, renderer, physics) {
    this.scene = scene;
    this.renderer = renderer;
    this.physics = physics;
    this.root = new THREE.Group();
    this.root.name = "MunjaTrail";
    this.scene.add(this.root);
    this.winchAnchors = [];
    this.checkpoints = [];

    this.terrain = new Terrain(this.root, physics);

    this.textures = getTextureLibrary();
    this.pmremGenerator = null;
    this.environmentMap = null;

    this.#configureScene();
    this.#createSky();
    this.#createDistantTerrain();
    this.#createLighting();
    this.#createWater();
    this.#createTrailMarkers();
    this.#createCheckpoints();
    this.#createFoliage();
    this.#createBoulders();
    this.#createRiverCobbles();
    this.#createCamp();
    this.#applyShadowBudget();
    this.particles = new ParticleSystem(this.root);
    this.contactShadow = null;
    this.grassMesh = null;
    this.graphicsTier = GRAPHICS.quality;
    this.shadowExtent = GRAPHICS.shadowExtent;
    this.applyGraphicsQuality(GRAPHICS.quality);
    this.updateShadowFrustum(new THREE.Vector3(0, 0, 100));
  }

  #configureScene() {
    this.scene.background = new THREE.Color(GRAPHICS.fogColor);
    this.scene.fog = new THREE.FogExp2(GRAPHICS.fogColor, 0.0038);
  }

  #createSky() {
    // Atmospheric gradient Sky Dome with sun disc
    const geometry = new THREE.SphereGeometry(480, 48, 24);
    const material = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      toneMapped: false,
      uniforms: {
        topColor: { value: new THREE.Color(GRAPHICS.skyTop) },
        horizonColor: { value: new THREE.Color(GRAPHICS.skyHorizon) },
        groundHaze: { value: new THREE.Color(0xcdb58e) },
        sunColor: { value: new THREE.Color(0xffe2b1) },
        sunDirection: { value: SUN_OFFSET.clone().normalize() },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldPosition;
        void main() {
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vWorldPosition = worldPos.xyz;
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 topColor;
        uniform vec3 horizonColor;
        uniform vec3 groundHaze;
        uniform vec3 sunColor;
        uniform vec3 sunDirection;
        varying vec3 vWorldPosition;
        void main() {
          vec3 dir = normalize(vWorldPosition);
          float h = clamp(dir.y * 0.9 + 0.18, 0.0, 1.0);
          vec3 color = mix(groundHaze, horizonColor, smoothstep(0.0, 0.26, h));
          color = mix(color, topColor, smoothstep(0.18, 0.9, h));
          float sun = max(dot(dir, normalize(sunDirection)), 0.0);
          color += sunColor * (pow(sun, 1200.0) * 1.6 + pow(sun, 24.0) * 0.18);
          gl_FragColor = vec4(color, 1.0);
        }
      `,
    });
    const sky = new THREE.Mesh(geometry, material);
    sky.frustumCulled = false;
    sky.renderOrder = -10;
    this.scene.add(sky);
    this.sky = sky;

    // Sun glare sprite (additive)
    const sunCanvas = document.createElement("canvas");
    sunCanvas.width = 256;
    sunCanvas.height = 256;
    const ctx = sunCanvas.getContext("2d");
    const grad = ctx.createRadialGradient(128, 128, 8, 128, 128, 128);
    grad.addColorStop(0, "rgba(255,250,240,1)");
    grad.addColorStop(0.12, "rgba(255,230,180,0.7)");
    grad.addColorStop(0.35, "rgba(255,200,140,0.25)");
    grad.addColorStop(0.7, "rgba(255,180,120,0.06)");
    grad.addColorStop(1, "rgba(255,160,100,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);
    const sunTex = new THREE.CanvasTexture(sunCanvas);
    const sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: sunTex,
        transparent: true,
        depthWrite: false,
        toneMapped: false,
        fog: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    sprite.scale.set(52, 52, 1);
    sprite.position.copy(SUN_OFFSET).normalize().multiplyScalar(400);
    this.scene.add(sprite);
    this.sunSprite = sprite;

    // Build IBL environment map from sky + ground
    this.#buildEnvironmentMap();
  }

  #buildEnvironmentMap() {
    if (!this.renderer || this.environmentMap) return;

    const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    pmremGenerator.compileEquirectangularShader();

    // Create a minimal scene matching the sky dome for reflection capture
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(GRAPHICS.fogColor);
    envScene.fog = new THREE.FogExp2(GRAPHICS.fogColor, 0.0038);

    // Sky dome (same shader)
    const envSkyGeo = new THREE.SphereGeometry(100, 32, 16);
    const envSkyMat = this.sky.material.clone();
    const envSky = new THREE.Mesh(envSkyGeo, envSkyMat);
    envSky.scale.setScalar(100);
    envScene.add(envSky);

    // Ground plane for lower hemisphere reflections
    const groundGeo = new THREE.PlaneGeometry(400, 400);
    const groundMat = new THREE.MeshStandardMaterial({
      color: 0x4a4235,
      roughness: 0.95,
      metalness: 0,
    });
    const ground = new THREE.Mesh(groundGeo, groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -2;
    envScene.add(ground);

    // Sun directional light for env capture
    const envSun = new THREE.DirectionalLight(GRAPHICS.sunColor, 2.6);
    envSun.position.copy(SUN_OFFSET);
    envScene.add(envSun);

    const envHemi = new THREE.HemisphereLight(0xcfe2e6, 0x756044, 1.22);
    envScene.add(envHemi);

    this.environmentMap = pmremGenerator.fromScene(envScene).texture;
    this.scene.environment = this.environmentMap;
    this.scene.environmentIntensity = GRAPHICS.envIntensity;

    // Dispose PMREM generator's internal render targets
    pmremGenerator.dispose();
    this.pmremGenerator = null;
  }

  #createDistantTerrain() {
    const random = mulberry32(99133);
    const count = DEVICE.isMobile ? 30 : 52;
    const geometry = new THREE.ConeGeometry(1, 1, 4, 1);
    const material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 1,
      metalness: 0,
      flatShading: true,
      envMap: this.environmentMap,
      envMapIntensity: 0.15,
    });
    const mountains = new THREE.InstancedMesh(geometry, material, count);
    mountains.name = "DistantRidges";
    const dummy = new THREE.Object3D();
    const colors = [
      new THREE.Color(0x8a7c68),
      new THREE.Color(0x94836d),
      new THREE.Color(0x7f7363),
      new THREE.Color(0x9c8870),
      new THREE.Color(0x877b6c),
    ];
    for (let i = 0; i < count; i += 1) {
      const angle = (i / count) * Math.PI * 2 + random() * 0.25;
      const radius = 215 + random() * 100;
      const height = 20 + random() * 38;
      const width = height * (0.6 + random() * 0.8);
      dummy.position.set(
        Math.cos(angle) * radius,
        height / 2 - 10,
        Math.sin(angle) * radius,
      );
      dummy.rotation.set(0, random() * Math.PI, 0);
      dummy.scale.set(width, height, width * (0.6 + random() * 0.7));
      dummy.updateMatrix();
      mountains.setMatrixAt(i, dummy.matrix);
      mountains.setColorAt(i, colors[Math.floor(random() * colors.length)]);
    }
    mountains.instanceMatrix.needsUpdate = true;
    if (mountains.instanceColor) mountains.instanceColor.needsUpdate = true;
    this.root.add(mountains);

    const skirt = new THREE.Mesh(
      new THREE.CircleGeometry(360, 56),
      new THREE.MeshStandardMaterial({ color: 0x87775f, roughness: 1, metalness: 0, envMap: this.environmentMap, envMapIntensity: 0.1 }),
    );
    skirt.rotation.x = -Math.PI / 2;
    skirt.position.y = -5.2;
    this.root.add(skirt);
  }

  #createLighting() {
    this.hemi = new THREE.HemisphereLight(0xcfe2e6, 0x756044, 1.35);
    this.scene.add(this.hemi);

    this.sun = new THREE.DirectionalLight(GRAPHICS.sunColor, 2.8);
    this.sun.position.copy(SUN_OFFSET);
    this.sun.target.position.set(0, 0, 0);
    this.sun.castShadow = GRAPHICS.shadows;
    if (GRAPHICS.shadows) {
      this.sun.shadow.mapSize.set(GRAPHICS.shadowMapSize, GRAPHICS.shadowMapSize);
      const extent = GRAPHICS.shadowExtent;
      const camera = this.sun.shadow.camera;
      camera.left = -extent;
      camera.right = extent;
      camera.top = extent;
      camera.bottom = -extent;
      camera.near = GRAPHICS.shadowNear;
      camera.far = 200;
      camera.updateProjectionMatrix();
      this.sun.shadow.bias = -0.00032;
      this.sun.shadow.normalBias = 0.035;
      this.sun.shadow.radius = GRAPHICS.shadowType === "PCF" ? 3 : 2;
    }
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);
  }

  #createWater() {
    const width = TERRAIN.size - 4;
    const depth = (TERRAIN.riverHalfWidth + 5) * 2;
    const geometry = new THREE.PlaneGeometry(width, depth, 1, 1);

    const terrainTex = this.textures.get("terrain");

    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uDeep: { value: new THREE.Color(0x234a4d) },
        uShallow: { value: new THREE.Color(0x6d9b92) },
        uSun: { value: new THREE.Color(0xdce7ce) },
        uSkyTop: { value: new THREE.Color(GRAPHICS.skyTop) },
        uSkyHorizon: { value: new THREE.Color(GRAPHICS.skyHorizon) },
        uEnvIntensity: { value: 0.5 },
        uNormalMap: { value: terrainTex?.bumpMap ?? null },
        uNormalScale: { value: new THREE.Vector2(0.18, 0.18) },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorld;
        varying vec2 vUv;
        void main() {
          vec4 world = modelMatrix * vec4(position, 1.0);
          vWorld = world.xyz;
          vUv = uv;
          gl_Position = projectionMatrix * viewMatrix * world;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uDeep;
        uniform vec3 uShallow;
        uniform vec3 uSun;
        uniform vec3 uSkyTop;
        uniform vec3 uSkyHorizon;
        uniform float uEnvIntensity;
        uniform sampler2D uNormalMap;
        uniform vec2 uNormalScale;
        varying vec3 vWorld;
        varying vec2 vUv;

        vec3 sampleNormal(vec2 uv) {
          vec3 n = texture2D(uNormalMap, uv).rgb;
          return normalize(n * 2.0 - 1.0);
        }

        void main() {
          // Dual-layer scrolling normals for ripple animation
          vec2 uv1 = vUv * 8.0 + vec2(uTime * 0.03, uTime * 0.05);
          vec2 uv2 = vUv * 4.0 - vec2(uTime * 0.02, uTime * 0.04);
          vec3 n1 = sampleNormal(uv1);
          vec3 n2 = sampleNormal(uv2);
          vec3 normal = normalize(mix(n1, n2, 0.55) * vec3(uNormalScale, 1.0));

          // Fresnel for edge glow
          vec3 viewDir = normalize(cameraPosition - vWorld);
          float fresnel = pow(1.0 - max(dot(viewDir, normal), 0.0), 3.0);

          // Base water color with depth falloff
          float depthFade = smoothstep(-2.5, -0.5, vWorld.y);
          vec3 color = mix(uDeep, uShallow, depthFade);

          // Stylised sky reflection: a horizon-to-zenith gradient, tilted by
          // the reflected view ray. Cheaper and more stable than sampling the
          // PMREM atlas with a plain UV lookup.
          vec3 reflectDir = reflect(-viewDir, normal);
          vec3 skyReflect = mix(
            uSkyHorizon,
            uSkyTop,
            smoothstep(-0.1, 0.65, reflectDir.y)
          );
          color += skyReflect * uEnvIntensity * 0.6 * (0.3 + fresnel * 0.7);

          // Sun specular
          vec3 sunDir = normalize(vec3(0.52, 0.74, 0.37));
          float sunSpec = pow(max(dot(reflectDir, sunDir), 0.0), 64.0);
          color += uSun * sunSpec * 0.5 * fresnel;

          // Foam at shoreline (where water meets terrain)
          float shore = smoothstep(0.92, 0.98, depthFade);
          color += vec3(0.95, 0.92, 0.88) * shore * 0.4;

          float alpha = mix(0.85, 0.55, depthFade) * (1.0 - shore * 0.3);
          gl_FragColor = vec4(color, alpha);
        }
      `,
    });
    const water = new THREE.Mesh(geometry, material);
    water.name = "MunjaRiver";
    water.rotation.x = -Math.PI / 2;
    water.position.set(0, TERRAIN.waterLevel, TERRAIN.riverCenterZ);
    water.renderOrder = 2;
    this.root.add(water);
    this.water = water;
    this.waterMaterial = material;
  }

  #createTrailMarkers() {
    const samples = [];
    for (let distance = 22; distance < this.terrain.trailLength - 15; distance += 19) {
      samples.push(this.terrain.getTrailSampleAtDistance(distance));
    }
    const postGeometry = new THREE.CylinderGeometry(0.045, 0.06, 0.92, 6);
    const postMaterial = new THREE.MeshStandardMaterial({
      color: 0x514735,
      roughness: 0.92,
      metalness: 0,
      envMap: this.environmentMap,
      envMapIntensity: 0.2,
    });
    const posts = new THREE.InstancedMesh(postGeometry, postMaterial, samples.length * 2);
    posts.name = "TrailMarkerPosts";
    posts.castShadow = true;
    const capGeometry = new THREE.BoxGeometry(0.18, 0.1, 0.05);
    const capMaterial = new THREE.MeshStandardMaterial({
      color: 0xf0a53c,
      emissive: 0x5a3207,
      emissiveIntensity: 0.4,
      roughness: 0.6,
    });
    const caps = new THREE.InstancedMesh(capGeometry, capMaterial, samples.length * 2);
    caps.name = "TrailMarkerCaps";

    const dummy = new THREE.Object3D();
    let index = 0;
    for (const sample of samples) {
      const rightX = -sample.tangentZ;
      const rightZ = sample.tangentX;
      const heading = Math.atan2(-sample.tangentX, -sample.tangentZ);
      for (const side of [-1, 1]) {
        const x = sample.x + rightX * side * 4.6;
        const z = sample.z + rightZ * side * 4.6;
        const y = this.terrain.getHeight(x, z);
        dummy.position.set(x, y + 0.46, z);
        dummy.rotation.set(0, heading, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        posts.setMatrixAt(index, dummy.matrix);

        dummy.position.set(x, y + 0.86, z);
        dummy.updateMatrix();
        caps.setMatrixAt(index, dummy.matrix);
        index += 1;
      }
    }
    posts.instanceMatrix.needsUpdate = true;
    caps.instanceMatrix.needsUpdate = true;
    this.root.add(posts, caps);
  }

  #createCheckpoints() {
    const specs = this.terrain.checkpointSpecs;
    const dummy = new THREE.Object3D();
    const woodMaterial = new THREE.MeshStandardMaterial({
      color: 0x5c4934,
      roughness: 0.88,
      metalness: 0.02,
      envMap: this.environmentMap,
      envMapIntensity: 0.15,
    });
    const postGeometry = new THREE.CylinderGeometry(0.14, 0.19, 1, 7);
    const posts = new THREE.InstancedMesh(postGeometry, woodMaterial, specs.length * 2);
    posts.name = "CheckpointPosts";
    posts.castShadow = true;
    posts.receiveShadow = true;

    const crossGeometry = new THREE.BoxGeometry(1, 1, 1);
    const crossMaterial = new THREE.MeshStandardMaterial({
      color: 0x4c3b2a,
      roughness: 0.86,
      metalness: 0.02,
    });
    const crosses = new THREE.InstancedMesh(crossGeometry, crossMaterial, specs.length);
    crosses.name = "CheckpointCrossbars";
    crosses.castShadow = true;

    const flagGeometry = new THREE.PlaneGeometry(0.34, 0.52);
    const flagMaterial = new THREE.MeshStandardMaterial({
      color: 0xd87b38,
      roughness: 0.75,
      metalness: 0,
      side: THREE.DoubleSide,
    });
    const flags = new THREE.InstancedMesh(flagGeometry, flagMaterial, specs.length * 2);
    flags.name = "CheckpointFlags";
    flags.castShadow = true;

    let postIndex = 0;
    let flagIndex = 0;
    for (const spec of specs) {
      const baseY = this.terrain.getHeight(spec.x, spec.z);
      const rightX = -spec.tangentZ;
      const rightZ = spec.tangentX;
      const heading = Math.atan2(-spec.tangentX, -spec.tangentZ);

      for (const side of [-1, 1]) {
        const x = spec.x + rightX * side * 3.35;
        const z = spec.z + rightZ * side * 3.35;
        dummy.position.set(x, baseY + 1.62, z);
        dummy.rotation.set(0, heading, 0);
        dummy.scale.set(1, 3.24, 1);
        dummy.updateMatrix();
        posts.setMatrixAt(postIndex, dummy.matrix);

        dummy.position.set(x + rightX * side * 0.32, baseY + 3.02, z + rightZ * side * 0.32);
        dummy.rotation.set(0, heading, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        flags.setMatrixAt(flagIndex, dummy.matrix);
        postIndex += 1;
        flagIndex += 1;
      }

      dummy.position.set(spec.x, baseY + 3.12, spec.z);
      dummy.rotation.set(0, heading, 0);
      dummy.scale.set(6.9, 0.22, 0.22);
      dummy.updateMatrix();
      crosses.setMatrixAt(specs.indexOf(spec), dummy.matrix);

      const banner = new THREE.Mesh(
        new THREE.PlaneGeometry(6.4, 1.6),
        new THREE.MeshBasicMaterial({
          map: createGateTexture(spec),
          transparent: true,
          side: THREE.DoubleSide,
          toneMapped: false,
        }),
      );
      banner.name = `CheckpointBanner${spec.number}`;
      banner.position.set(spec.x, baseY + 2.34, spec.z);
      banner.rotation.y = heading;
      this.root.add(banner);

      this.checkpoints.push({
        ...spec,
        position: new THREE.Vector3(spec.x, baseY, spec.z),
        respawn: {
          ...spec.respawn,
          y: this.terrain.getHeight(spec.respawn.x, spec.respawn.z),
        },
      });
    }

    posts.instanceMatrix.needsUpdate = true;
    crosses.instanceMatrix.needsUpdate = true;
    flags.instanceMatrix.needsUpdate = true;
    this.root.add(posts, crosses, flags);
  }

  // ------------------------------------------------------------------
  // Instanced foliage and rocks
  // ------------------------------------------------------------------
  #addTreeCollider(x, z, baseY, radius) {
    this.physics.addStaticCylinder({
      name: "tree-trunk",
      position: new THREE.Vector3(x, baseY + 1.45, z),
      radius,
      height: 2.9,
    });
  }

  #createFoliage() {
    const random = mulberry32(42711);
    const trees = [];
    const cpSpecs = this.terrain.checkpointSpecs;
    const isNearGate = (x, z) => cpSpecs.some((cp) => Math.hypot(x - cp.x, z - cp.z) < 7.5);
    const target = DEVICE.isMobile ? 74 : 132;

    for (let distance = 14; distance < this.terrain.trailLength - 8; distance += 4.7) {
      if (trees.length >= target) break;
      const sample = this.terrain.getTrailSampleAtDistance(distance);
      const rightX = -sample.tangentZ;
      const rightZ = sample.tangentX;
      for (const side of [-1, 1]) {
        if (trees.length >= target) break;
        if (random() < 0.38) continue;
        const lateral = 7.4 + random() * 17;
        const x = sample.x + rightX * side * lateral + (random() - 0.5) * 2.4;
        const z = sample.z + rightZ * side * lateral + (random() - 0.5) * 2.4;
        if (Math.abs(x) > 116 || Math.abs(z) > 116) continue;
        if (isNearGate(x, z)) continue;
        if (this.terrain.isInWater(x, z)) continue;
        const nearest = this.terrain.getNearestTrail(x, z);
        if (nearest.distance < 6.4) continue;
        if (nearest.sample.stage === "bog" && nearest.distance < 13) continue;
        if (nearest.sample.stage === "river" && nearest.distance < 17) continue;
        if (this.terrain.getSurfaceAt(x, z, 28).slope > 0.56) continue;
        trees.push(this.#makeTree(x, z, random));
      }
    }

    let attempts = 0;
    while (trees.length < target && attempts < target * 8) {
      attempts += 1;
      const x = (random() - 0.5) * 232;
      const z = (random() - 0.5) * 232;
      if (this.terrain.isInWater(x, z)) continue;
      const nearest = this.terrain.getNearestTrail(x, z);
      if (nearest.distance < 10) continue;
      if (isNearGate(x, z)) continue;
      if (this.terrain.getSurfaceAt(x, z, 28).slope > 0.52) continue;
      trees.push(this.#makeTree(x, z, random));
    }

    this.trees = trees;
    this.#registerTreePhysics(trees);
    const dummy = new THREE.Object3D();
    const trunkGeometry = new THREE.CylinderGeometry(1, 1, 1, 6);
    const trunkMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.95,
      metalness: 0,
      envMap: this.environmentMap,
      envMapIntensity: 0.1,
    });
    const trunks = new THREE.InstancedMesh(trunkGeometry, trunkMaterial, trees.length);
    trunks.name = "TreeTrunks";
    trunks.castShadow = true;
    trunks.receiveShadow = true;
    trunks.frustumCulled = false;

    const canopyGeometry = new THREE.ConeGeometry(1, 1, 7, 1);
    const canopyMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.94,
      metalness: 0,
      flatShading: true,
    });
    const canopiesA = new THREE.InstancedMesh(canopyGeometry, canopyMaterial, trees.length);
    const canopiesB = new THREE.InstancedMesh(canopyGeometry, canopyMaterial, trees.length);
    canopiesA.name = "TreeCanopyLower";
    canopiesB.name = "TreeCanopyUpper";
    for (const canopy of [canopiesA, canopiesB]) {
      canopy.castShadow = true;
      canopy.receiveShadow = true;
      canopy.frustumCulled = false;
    }

    const trunkColor = new THREE.Color();
    const canopyColor = new THREE.Color();
    const greens = [0x465b34, 0x52683a, 0x3c512f, 0x5f7042, 0x4b5f38];

    for (let i = 0; i < trees.length; i += 1) {
      const tree = trees[i];
      dummy.position.set(tree.x, tree.baseY + tree.height * 0.5, tree.z);
      dummy.rotation.set(0, tree.rotation, 0);
      dummy.scale.set(tree.radius, tree.height, tree.radius);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);
      trunkColor.setHex(0x5a4630).multiplyScalar(0.8 + random() * 0.35);
      trunks.setColorAt(i, trunkColor);

      dummy.position.set(tree.x, tree.baseY + tree.height * 0.72, tree.z);
      dummy.scale.set(tree.canopyRadius, tree.canopyHeight, tree.canopyRadius);
      dummy.updateMatrix();
      canopiesA.setMatrixAt(i, dummy.matrix);
      canopyColor.setHex(greens[Math.floor(random() * greens.length)]).multiplyScalar(0.86 + random() * 0.28);
      canopiesA.setColorAt(i, canopyColor);

      dummy.position.set(tree.x, tree.baseY + tree.height * 0.98, tree.z);
      dummy.scale.set(tree.canopyRadius * 0.68, tree.canopyHeight * 0.72, tree.canopyRadius * 0.68);
      dummy.updateMatrix();
      canopiesB.setMatrixAt(i, dummy.matrix);
      canopiesB.setColorAt(i, canopyColor.clone().multiplyScalar(1.08));
    }

    for (const mesh of [trunks, canopiesA, canopiesB]) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      this.root.add(mesh);
    }

    // Shrubs
    const shrubCount = DEVICE.isMobile ? 90 : 150;
    const shrubs = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(1, 0),
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 1,
        metalness: 0,
        flatShading: true,
      }),
      shrubCount,
    );
    shrubs.name = "TrailShrubs";
    shrubs.receiveShadow = true;
    shrubs.frustumCulled = false;
    const shrubColor = new THREE.Color();
    let shrubIndex = 0;
    let shrubAttempts = 0;
    while (shrubIndex < shrubCount && shrubAttempts < shrubCount * 7) {
      shrubAttempts += 1;
      const distance = random() * this.terrain.trailLength;
      const sample = this.terrain.getTrailSampleAtDistance(distance);
      const side = random() < 0.5 ? -1 : 1;
      const lateral = 5.5 + random() * 14;
      const x = sample.x - sample.tangentZ * side * lateral + (random() - 0.5) * 3;
      const z = sample.z + sample.tangentX * side * lateral + (random() - 0.5) * 3;
      if (this.terrain.isInWater(x, z)) continue;
      if (this.terrain.getSurfaceAt(x, z, 28).slope > 0.58) continue;
      const baseY = this.terrain.getHeight(x, z);
      const scale = 0.22 + random() * 0.55;
      dummy.position.set(x, baseY + scale * 0.5, z);
      dummy.rotation.set(0, random() * Math.PI, 0);
      dummy.scale.set(scale, scale * (0.7 + random() * 0.5), scale);
      dummy.updateMatrix();
      shrubs.setMatrixAt(shrubIndex, dummy.matrix);
      shrubColor.setHex(0x57693d).multiplyScalar(0.8 + random() * 0.4);
      shrubs.setColorAt(shrubIndex, shrubColor);
      shrubIndex += 1;
    }
    shrubs.count = shrubIndex;
    shrubs.instanceMatrix.needsUpdate = true;
    if (shrubs.instanceColor) shrubs.instanceColor.needsUpdate = true;
    this.root.add(shrubs);

    // ── Instanced Grass Tufts / Ferns (AUTO desktop & HIGH) ──
    this.#createGrass();
  }

  #createGrass() {
    if (this.grassMesh) {
      this.root.remove(this.grassMesh);
      this.grassMesh.geometry.dispose();
      this.grassMesh.material.dispose();
      this.grassMesh = null;
    }

    const preset = getGraphicsPreset(this.graphicsTier);
    if (!preset.grassEnabled || preset.grassCount === 0) return;

    const random = mulberry32(77123);
    const count = preset.grassCount;

    // Custom shader material for grass with wind animation
    const grassMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexColors: true,
      alphaTest: 0.3,
      uniforms: {
        uTime: { value: 0 },
        uWindStrength: { value: 0.18 },
      },
      vertexShader: /* glsl */ `
        varying vec3 vColor;
        uniform float uTime;
        uniform float uWindStrength;
        void main() {
          vColor = color;
          // Wind sway: bend top of grass blade
          float heightFactor = smoothstep(-0.2, 0.2, position.y);
          float wind = sin(uTime * 1.2 + position.x * 4.0 + position.z * 3.0) * uWindStrength * heightFactor;
          vec3 transformed = position;
          transformed.x += wind;
          transformed.z += wind * 0.5;
          vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(transformed, 1.0);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        void main() {
          gl_FragColor = vec4(vColor, 1.0);
        }
      `,
    });

    // Combine blade + fern geometries into one for instancing
    const combinedGeo = new THREE.BufferGeometry();
    const positions = [];
    const uvs = [];
    const colors = [];
    const indices = [];

    // Blade (2 triangles)
    positions.push(
      -0.04, -0.225, 0,  0.04, -0.225, 0,  0, 0.225, 0,
      -0.04, -0.225, 0,  0, 0.225, 0,  0.04, -0.225, 0
    );
    uvs.push(0,0,  1,0,  0.5,1,  0,0,  0.5,1,  1,0);
    colors.push(0.4,0.55,0.3,  0.4,0.55,0.3,  0.5,0.7,0.35,
                0.4,0.55,0.3,  0.5,0.7,0.35,  0.4,0.55,0.3);
    indices.push(0,1,2,  3,4,5);

    // Fern (2 triangles, wider)
    positions.push(
      -0.09, -0.175, 0,  0.09, -0.175, 0,  0, 0.175, 0,
      -0.09, -0.175, 0,  0, 0.175, 0,  0.09, -0.175, 0
    );
    uvs.push(0,0,  1,0,  0.5,1,  0,0,  0.5,1,  1,0);
    colors.push(0.35,0.5,0.28,  0.35,0.5,0.28,  0.45,0.65,0.32,
                0.35,0.5,0.28,  0.45,0.65,0.32,  0.35,0.5,0.28);
    indices.push(6,7,8,  9,10,11);

    combinedGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    combinedGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    combinedGeo.setAttribute('grassColor', new THREE.Float32BufferAttribute(colors, 3));
    combinedGeo.setIndex(indices);

    const grass = new THREE.InstancedMesh(combinedGeo, grassMaterial, count);
    grass.name = "TrailGrass";
    grass.frustumCulled = false;
    grass.renderOrder = 1;

    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    const greens = [
      new THREE.Color(0x4a6b38),
      new THREE.Color(0x587842),
      new THREE.Color(0x3d5a2f),
      new THREE.Color(0x628048),
      new THREE.Color(0x506b3a),
    ];
    const browns = [
      new THREE.Color(0x6b5a3c),
      new THREE.Color(0x7a6544),
      new THREE.Color(0x5d4f34),
    ];

    let placed = 0;
    let attempts = 0;
    while (placed < count && attempts < count * 10) {
      attempts += 1;
      const distance = random() * this.terrain.trailLength;
      const sample = this.terrain.getTrailSampleAtDistance(distance);
      const side = random() < 0.5 ? -1 : 1;
      const lateral = 2.8 + random() * 12; // Close to trail
      const x = sample.x - sample.tangentZ * side * lateral + (random() - 0.5) * 2;
      const z = sample.z + sample.tangentX * side * lateral + (random() - 0.5) * 2;
      if (this.terrain.isInWater(x, z)) continue;
      if (this.terrain.getSurfaceAt(x, z, 28).slope > 0.52) continue;
      const baseY = this.terrain.getHeight(x, z);
      const surface = this.terrain.getSurfaceAt(x, z, 28);
      if (surface.surfaceType === "ROCK" || surface.surfaceType === "WATER") continue;

      const isFern = random() < 0.25;
      const scale = 0.7 + random() * 0.6;
      const rotation = random() * Math.PI * 2;

      dummy.position.set(x, baseY, z);
      dummy.rotation.set(0, rotation, 0);
      dummy.scale.set(scale, scale * (0.8 + random() * 0.4), scale);
      dummy.updateMatrix();
      grass.setMatrixAt(placed, dummy.matrix);

      const c = isFern ? browns[Math.floor(random() * browns.length)] : greens[Math.floor(random() * greens.length)];
      grass.setColorAt(placed, c);
      placed += 1;
    }
    grass.count = placed;
    grass.instanceMatrix.needsUpdate = true;
    if (grass.instanceColor) grass.instanceColor.needsUpdate = true;
    this.root.add(grass);
    this.grassMesh = grass;
    this.grassMaterial = grassMaterial;
  }

  #makeTree(x, z, random) {
    const baseY = this.terrain.getHeight(x, z);
    const height = 3.4 + random() * 3.4;
    const radius = 0.16 + random() * 0.14;
    return {
      x,
      z,
      baseY,
      height,
      radius,
      rotation: random() * Math.PI * 2,
      canopyRadius: 1.35 + random() * 1.15,
      canopyHeight: height * (1.05 + random() * 0.35),
    };
  }

  #registerTreePhysics(trees) {
    for (const tree of trees) {
      const nearest = this.terrain.getNearestTrail(tree.x, tree.z);
      if (nearest.distance > 28) continue;
      this.#addTreeCollider(tree.x, tree.z, tree.baseY, Math.max(tree.radius * 1.4, 0.28));
      if (nearest.distance <= 25) {
        this.winchAnchors.push({
          position: new THREE.Vector3(tree.x, tree.baseY + 1.15, tree.z),
          type: "tree",
        });
      }
    }
  }

  #createBoulders() {
    const random = mulberry32(81409);
    const rocks = [];
    const cpSpecs = this.terrain.checkpointSpecs;
    const nearGate = (x, z) => cpSpecs.some((cp) => Math.hypot(x - cp.x, z - cp.z) < 6.5);

    for (let distance = 24; distance < this.terrain.trailLength - 10; distance += 6.5) {
      const sample = this.terrain.getTrailSampleAtDistance(distance);
      const rightX = -sample.tangentZ;
      const rightZ = sample.tangentX;
      for (const side of [-1, 1]) {
        if (random() < 0.45) continue;
        const ridge = sample.stage === "ridge" || sample.stage === "summit";
        const river = sample.stage === "river";
        const lateral = (ridge ? 5.4 : river ? 12.5 : 7.2) + random() * (ridge ? 10 : 8);
        const x = sample.x + rightX * side * lateral + (random() - 0.5) * 2.5;
        const z = sample.z + rightZ * side * lateral + (random() - 0.5) * 2.5;
        if (Math.abs(x) > 116 || Math.abs(z) > 116) continue;
        if (nearGate(x, z)) continue;
        const nearest = this.terrain.getNearestTrail(x, z);
        if (nearest.distance < 4.4) continue;
        if (this.terrain.isInWater(x, z)) continue;
        rocks.push(this.#makeRock(x, z, side, ridge, random));
      }
    }

    const scatterCount = DEVICE.isMobile ? 24 : 44;
    for (let i = 0; i < scatterCount; i += 1) {
      const x = (random() - 0.5) * 228;
      const z = (random() - 0.5) * 228;
      if (Math.abs(x) > 116 || Math.abs(z) > 116) continue;
      if (nearGate(x, z)) continue;
      if (this.terrain.isInWater(x, z)) continue;
      const nearest = this.terrain.getNearestTrail(x, z);
      if (nearest.distance < 8) continue;
      const ridge = nearest.sample.stage === "ridge" || nearest.sample.stage === "summit";
      rocks.push(this.#makeRock(x, z, random() < 0.5 ? -1 : 1, ridge, random));
    }

    const terrainTex = this.textures.get("terrain");
    const geometry = new THREE.DodecahedronGeometry(1, 0);
    const material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.98,
      metalness: 0.02,
      flatShading: true,
      map: terrainTex?.map ?? null,
      bumpMap: terrainTex?.bumpMap ?? null,
      roughnessMap: terrainTex?.roughnessMap ?? null,
    });
    const mesh = new THREE.InstancedMesh(geometry, material, rocks.length);
    mesh.name = "TrailBoulders";
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    for (let i = 0; i < rocks.length; i += 1) {
      const rock = rocks[i];
      dummy.position.set(rock.x, rock.baseY + rock.sy * 0.38, rock.z);
      dummy.rotation.set(rock.rx, rock.ry, rock.rz);
      dummy.scale.set(rock.sx, rock.sy, rock.sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      color.setHex(0x76746b).multiplyScalar(0.72 + random() * 0.42);
      mesh.setColorAt(i, color);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.root.add(mesh);

    for (const rock of rocks) {
      const nearest = this.terrain.getNearestTrail(rock.x, rock.z);
      if (nearest.distance > 27) continue;
      const radius = Math.max(rock.sx, rock.sy, rock.sz) * 0.66;
      this.physics.addStaticSphere({
        name: "boulder",
        position: new THREE.Vector3(rock.x, rock.baseY + rock.sy * 0.38, rock.z),
        radius,
        friction: 0.9,
      });
      if (nearest.distance <= 25 && Math.max(rock.sx, rock.sy, rock.sz) > 0.7) {
        this.winchAnchors.push({
          position: new THREE.Vector3(rock.x, rock.baseY + rock.sy * 0.55, rock.z),
          type: "rock",
        });
      }
    }
    this.boulders = rocks;
  }

  #makeRock(x, z, side, ridge, random) {
    const baseY = this.terrain.getHeight(x, z);
    const scale = (ridge ? 0.55 : 0.4) + random() * (ridge ? 1.7 : 1.1);
    return {
      x,
      z,
      baseY,
      sx: scale * (0.75 + random() * 0.65),
      sy: scale * (0.55 + random() * 0.5),
      sz: scale * (0.75 + random() * 0.65),
      rx: random() * 0.6,
      ry: random() * Math.PI * 2,
      rz: random() * 0.6,
      side,
    };
  }

  #createRiverCobbles() {
    const random = mulberry32(33107);
    const count = DEVICE.isMobile ? 36 : 64;
    const terrainTex = this.textures.get("terrain");
    const geometry = new THREE.DodecahedronGeometry(1, 0);
    const material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.9,
      metalness: 0.05,
      flatShading: true,
      map: terrainTex?.map ?? null,
      bumpMap: terrainTex?.bumpMap ?? null,
      roughnessMap: terrainTex?.roughnessMap ?? null,
    });
    const cobbles = new THREE.InstancedMesh(geometry, material, count);
    cobbles.name = "RiverCobbles";
    cobbles.receiveShadow = true;
    cobbles.frustumCulled = false;
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    for (let i = 0; i < count; i += 1) {
      const x = -72 + random() * 150;
      const z = TERRAIN.riverCenterZ + (random() - 0.5) * (TERRAIN.riverHalfWidth * 1.85);
      const baseY = this.terrain.getHeight(x, z);
      const scale = 0.16 + random() * 0.52;
      dummy.position.set(x, baseY + scale * 0.45, z);
      dummy.rotation.set(random() * 0.8, random() * Math.PI * 2, random() * 0.8);
      dummy.scale.set(scale * (0.8 + random() * 0.5), scale * 0.55, scale * (0.8 + random() * 0.5));
      dummy.updateMatrix();
      cobbles.setMatrixAt(i, dummy.matrix);
      color.setHex(0x756f60).multiplyScalar(0.72 + random() * 0.4);
      cobbles.setColorAt(i, color);

      if (i < 12 && Math.abs(x) < 45) {
        this.physics.addStaticSphere({
          name: "river-cobble",
          position: new THREE.Vector3(x, baseY + scale * 0.45, z),
          radius: scale * 0.7,
          friction: 0.9,
        });
      }
    }
    cobbles.instanceMatrix.needsUpdate = true;
    if (cobbles.instanceColor) cobbles.instanceColor.needsUpdate = true;
    this.root.add(cobbles);
  }

  #createCamp() {
    const spec = this.terrain.checkpointSpecs[0];
    const baseY = this.terrain.getHeight(11, 101);
    const tentMaterial = new THREE.MeshStandardMaterial({
      color: 0x6f6a50,
      roughness: 0.9,
      metalness: 0,
      side: THREE.DoubleSide,
    });
    const tent = new THREE.Mesh(new THREE.ConeGeometry(2.15, 1.8, 4, 1), tentMaterial);
    tent.position.set(11.5, baseY + 0.9, 101.5);
    tent.rotation.y = Math.PI / 4;
    tent.castShadow = true;
    tent.receiveShadow = true;
    this.root.add(tent);

    const sign = createSign(
      "MUNJA TRAIL",
      "Stage 1 · trailhead dirt camp",
      "#f0a53c",
      300,
      108,
    );
    sign.position.set(-8.6, this.terrain.getHeight(-8.6, 103), 100.5);
    sign.rotation.y = 0.22;
    this.root.add(sign);

    this.physics.addStaticBox({
      name: "camp-tent",
      position: new THREE.Vector3(11.5, baseY + 0.8, 101.5),
      halfExtents: [1.3, 0.8, 1.3],
      friction: 0.8,
    });
    this.startSign = sign;
    this.startTent = tent;
    this.start = spec;
  }

  #applyShadowBudget() {
    if (!DEVICE.isMobile) return;
    this.root.traverse((object) => {
      if (object.isMesh) object.castShadow = false;
    });
    for (const name of ["TreeTrunks", "TrailBoulders"]) {
      const mesh = this.root.getObjectByName(name);
      if (mesh) mesh.castShadow = true;
    }
  }

  /**
   * Phase 6 live render preset. DPR, directional shadows, shadow-map
   * resolution/frustum and the particle pool all change in place. LOW swaps the
   * shadow pass for a cheap contact blob under the rig.
   */
  applyGraphicsQuality(tier) {
    const preset = getGraphicsPreset(tier);
    this.graphicsTier = preset.tier;
    this.shadowExtent = preset.shadowExtent;

    this.renderer.setPixelRatio(
      Math.min(window.devicePixelRatio || 1, preset.pixelRatio),
    );
    this.renderer.shadowMap.enabled = preset.shadows;
    // PCFSoftShadowMap removed in r158+, use PCFShadowMap with radius for soft shadows
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    if (this.sun) {
      this.sun.castShadow = preset.shadows;
      if (preset.shadows) {
        const size = preset.shadowMapSize;
        if (
          this.sun.shadow.mapSize.x !== size ||
          this.sun.shadow.mapSize.y !== size
        ) {
          this.sun.shadow.mapSize.set(size, size);
          if (this.sun.shadow.map) {
            this.sun.shadow.map.dispose();
            this.sun.shadow.map = null;
          }
        }
        this.sun.shadow.radius = preset.shadowRadius ?? 2;
        const shadowCamera = this.sun.shadow.camera;
        shadowCamera.left = -preset.shadowExtent;
        shadowCamera.right = preset.shadowExtent;
        shadowCamera.top = preset.shadowExtent;
        shadowCamera.bottom = -preset.shadowExtent;
        shadowCamera.updateProjectionMatrix();
      } else if (this.sun.shadow.map) {
        this.sun.shadow.map.dispose();
        this.sun.shadow.map = null;
      }
    }

    this.#setContactShadowVisible(preset.contactShadow);
    this.particles?.applyGraphicsQuality(preset.tier);

    // Grass on/off per tier
    if (preset.grassEnabled !== (this.grassMesh !== null)) {
      this.#createGrass();
    }

    // IBL intensity
    if (this.scene.environment && this.scene.environmentIntensity !== undefined) {
      this.scene.environmentIntensity = preset.envIntensity ?? GRAPHICS.envIntensity;
    }

    this.renderer.shadowMap.needsUpdate = true;
    this.#refreshShadowMaterials();
    return preset;
  }

  #refreshShadowMaterials() {
    this.scene.traverse((object) => {
      if (!object.isMesh) return;
      const materials = Array.isArray(object.material)
        ? object.material
        : [object.material];
      for (const material of materials) {
        if (material) material.needsUpdate = true;
      }
    });
  }

  #setContactShadowVisible(visible) {
    if (!this.contactShadow) this.#createContactShadow();
    this.contactShadow.visible = Boolean(visible);
  }

  #createContactShadow() {
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext("2d");
    const gradient = ctx.createRadialGradient(64, 64, 8, 64, 64, 62);
    gradient.addColorStop(0, "rgba(0, 0, 0, 0.70)");
    gradient.addColorStop(0.55, "rgba(0, 0, 0, 0.38)");
    gradient.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 128, 128);

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        map: texture,
        transparent: true,
        opacity: 0.46,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    mesh.name = "LowTierContactShadow";
    mesh.rotation.x = -Math.PI / 2;
    mesh.renderOrder = 3;
    mesh.scale.set(4.5, 4.5, 1);
    mesh.visible = false;
    this.root.add(mesh);
    this.contactShadow = mesh;
  }

  updateShadowFrustum(truckPosition) {
    if (!this.sun) return;
    const extent = this.shadowExtent;
    const mapSize = this.sun.shadow.mapSize.x || GRAPHICS.shadowMapSize;
    const texel = (extent * 2) / mapSize;
    const snappedX = Math.round(truckPosition.x / texel) * texel;
    const snappedZ = Math.round(truckPosition.z / texel) * texel;
    const targetY = Number.isFinite(truckPosition.y) ? truckPosition.y : 0;
    this.sun.target.position.set(snappedX, targetY, snappedZ);
    this.sun.position.set(
      snappedX + SUN_OFFSET.x,
      targetY + SUN_OFFSET.y,
      snappedZ + SUN_OFFSET.z,
    );
    this.sun.target.updateMatrixWorld();
  }

  update(dt, truckPosition, vehicle) {
    this.updateShadowFrustum(truckPosition);
    if (this.contactShadow?.visible && vehicle?.body) {
      const position = vehicle.body.position;
      const groundY = this.terrain.getHeight(position.x, position.z);
      const hover = Math.max(0, position.y - groundY - 0.9);
      this.contactShadow.position.set(
        position.x,
        groundY + 0.055,
        position.z,
      );
      this.contactShadow.material.opacity = 0.46 * (1 - Math.min(hover / 4, 0.72));
      const scale = 4.5 + Math.min(hover, 4) * 0.35;
      this.contactShadow.scale.set(scale, scale, 1);
    }
    if (this.waterMaterial) {
      this.waterMaterial.uniforms.uTime.value += dt;
    }
    if (this.grassMaterial) {
      this.grassMaterial.uniforms.uTime.value += dt;
    }
    this.particles?.update(dt, vehicle);
  }

  dispose() {
    if (this.environmentMap) {
      this.environmentMap.dispose();
      this.environmentMap = null;
    }
    if (this.grassMesh) {
      this.grassMesh.geometry.dispose();
      this.grassMesh.material.dispose();
      this.grassMesh = null;
    }
    if (this.contactShadow) {
      this.contactShadow.geometry.dispose();
      this.contactShadow.material.dispose();
      this.contactShadow = null;
    }
    if (this.sunSprite) {
      this.sunSprite.material.map?.dispose();
      this.sunSprite.material.dispose();
    }
    if (this.sky) {
      this.sky.geometry.dispose();
      this.sky.material.dispose();
    }
  }
}