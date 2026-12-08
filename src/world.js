import * as THREE from "three";
import * as CANNON from "cannon-es";
import { Sky } from "three/examples/jsm/objects/Sky.js";
import {
  COLORS,
  DEVICE,
  GRAPHICS,
  TERRAIN,
  getGraphicsPreset,
  getTimeOfDayPreset,
  TIME_OF_DAY_ORDER,
} from "./config.js";
import { Terrain } from "./terrain.js";
import { ParticleSystem } from "./particles.js";
import { getTextureLibrary } from "./textures.js";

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
    this.timeOfDay = "GOLDEN_HOUR";
    this.todPreset = getTimeOfDayPreset(this.timeOfDay);
    this.sunDirection = new THREE.Vector3();
    this.sunTarget = new THREE.Vector3();
    this.sky = null;
    this.sunSprite = null;
    this.hemi = null;
    this.sun = null;
    this.water = null;
    this.waterMaterial = null;
    this.mountains = null;
    this.mistRing = null;
    this.trees = null;
    this.grassMesh = null;
    this.grassMaterial = null;
    this.contactShadow = null;
    this.sunMotes = null;
    this.sunMotesMaterial = null;
    this.graphicsTier = GRAPHICS.quality;
    this.shadowExtent = GRAPHICS.shadowExtent;
    this.globalTime = 0;

    this.#configureScene();
    this.#createPhysicalSky();
    this.#createMistyMountainRing();
    this.#createLighting();
    this.#createWater();
    this.#createTrailMarkers();
    this.#createCheckpoints();
    this.#createRealisticFoliage();
    this.#createBoulders();
    this.#createRiverCobbles();
    this.#createCamp();
    this.#applyShadowBudget();
    this.particles = new ParticleSystem(this.root);
    this.#createSunMotes();
    this.applyGraphicsQuality(GRAPHICS.quality);
    this.updateShadowFrustum(new THREE.Vector3(0, 0, 100));
    this.#createPhysicalSky();
  }

  #configureScene() {
    this.scene.background = new THREE.Color(this.todPreset.fogColor);
    this.scene.fog = new THREE.FogExp2(this.todPreset.fogColor, this.todPreset.fogDensity);
  }

  /** Create physically-based atmospheric sky using Three.js Sky shader. */
  #createPhysicalSky() {
    this.sky = new Sky();
    this.sky.scale.setScalar(480);
    this.sky.renderOrder = -10;
    this.scene.add(this.sky);

    this.#updateSkyUniforms();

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
    this.sunSprite = sprite;
    this.scene.add(sprite);

    // Build IBL environment map from sky + ground
    this.#buildEnvironmentMap();
  }

  /** Update Sky shader uniforms for current time of day. */
  #updateSkyUniforms() {
    if (!this.sky) return;
    const p = this.todPreset;
    const phi = THREE.MathUtils.degToRad(90 - p.sunElevation);
    const theta = THREE.MathUtils.degToRad(p.sunAzimuth);
    this.sunDirection.set(
      Math.sin(phi) * Math.cos(theta),
      Math.cos(phi),
      Math.sin(phi) * Math.sin(theta)
    );

    const uniforms = this.sky.material.uniforms;
    uniforms.turbidity.value = p.turbidity;
    uniforms.rayleigh.value = p.rayleigh;
    uniforms.mieCoefficient.value = p.mieCoefficient;
    uniforms.mieDirectionalG.value = p.mieDirectionalG;
    uniforms.sunPosition.value.copy(this.sunDirection);
    // Sky shader doesn't have exposure; use cloud params for variety
    uniforms.cloudCoverage.value = 0.35;
    uniforms.cloudDensity.value = 0.35;
    uniforms.cloudElevation.value = 0.5;
    uniforms.showSunDisc.value = 1;
  }

  /** Build IBL environment map from sky + ground for PBR reflections. */
  #buildEnvironmentMap() {
    if (!this.renderer || this.environmentMap) return;

    const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    pmremGenerator.compileEquirectangularShader();

    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(this.todPreset.fogColor);
    envScene.fog = new THREE.FogExp2(this.todPreset.fogColor, this.todPreset.fogDensity);

    // Sky dome (clone of physical sky)
    const envSky = this.sky.clone();
    envSky.scale.setScalar(100);
    envScene.add(envSky);

    // Ground plane for lower hemisphere reflections
    const groundGeo = new THREE.PlaneGeometry(400, 400);
    const groundMat = new THREE.MeshStandardMaterial({
      color: 0x3a3528,
      roughness: 0.95,
      metalness: 0,
    });
    const ground = new THREE.Mesh(groundGeo, groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -2;
    envScene.add(ground);

    // Sun directional light for env capture
    const envSun = new THREE.DirectionalLight(this.todPreset.sunColor, this.todPreset.sunIntensity * 0.8);
    envSun.position.copy(this.sunDirection).multiplyScalar(100);
    envScene.add(envSun);

    const envHemi = new THREE.HemisphereLight(this.todPreset.hemiSky, this.todPreset.hemiGround, this.todPreset.hemiIntensity);
    envScene.add(envHemi);

    this.environmentMap = pmremGenerator.fromScene(envScene).texture;
    this.scene.environment = this.environmentMap;
    this.scene.environmentIntensity = this.todPreset.envIntensity;

    pmremGenerator.dispose();
    this.pmremGenerator = null;
  }

  /** Create 360° misty mountain silhouette ring at map perimeter. */
  #createMistyMountainRing() {
    const random = mulberry32(99133);
    const count = DEVICE.isMobile ? 36 : 64;
    const geometry = new THREE.ConeGeometry(1, 1, 5, 1);
    const material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 1,
      metalness: 0,
      flatShading: true,
      envMap: this.environmentMap,
      envMapIntensity: 0.1,
      transparent: true,
      opacity: 0.7,
      depthWrite: false,
    });
    this.mountains = new THREE.InstancedMesh(geometry, material, count);
    this.mountains.name = "DistantMistyRidges";
    this.mountains.frustumCulled = false;
    const dummy = new THREE.Object3D();
    const colors = [
      new THREE.Color(0x6a7a8a),
      new THREE.Color(0x7a8a9a),
      new THREE.Color(0x5a6a7a),
      new THREE.Color(0x8a9aa8),
      new THREE.Color(0x6a7580),
    ];
    for (let i = 0; i < count; i += 1) {
      const angle = (i / count) * Math.PI * 2 + random() * 0.25;
      const radius = 230 + random() * 80;
      const height = 30 + random() * 50;
      const width = height * (0.7 + random() * 0.9);
      dummy.position.set(
        Math.cos(angle) * radius,
        height / 2 - 15,
        Math.sin(angle) * radius,
      );
      dummy.rotation.set(0, random() * Math.PI, 0);
      dummy.scale.set(width, height, width * (0.7 + random() * 0.7));
      dummy.updateMatrix();
      this.mountains.setMatrixAt(i, dummy.matrix);
      this.mountains.setColorAt(i, colors[Math.floor(random() * colors.length)]);
    }
    this.mountains.instanceMatrix.needsUpdate = true;
    if (this.mountains.instanceColor) this.mountains.instanceColor.needsUpdate = true;
    this.root.add(this.mountains);

    // Subtle horizon skirt
    const skirt = new THREE.Mesh(
      new THREE.CircleGeometry(380, 64),
      new THREE.MeshStandardMaterial({
        color: 0x7a8590,
        roughness: 1,
        metalness: 0,
        envMap: this.environmentMap,
        envMapIntensity: 0.05,
        transparent: true,
        opacity: 0.3,
        depthWrite: false,
      }),
    );
    skirt.rotation.x = -Math.PI / 2;
    skirt.position.y = -8;
    skirt.renderOrder = -5;
    this.root.add(skirt);
  }

  /** 3-Point Natural Outdoor Lighting. */
  #createLighting() {
    const p = this.todPreset;

    // Cool sky-to-forest hemisphere fill
    this.hemi = new THREE.HemisphereLight(p.hemiSky, p.hemiGround, p.hemiIntensity);
    this.scene.add(this.hemi);

    // Warm golden key light (sun)
    this.sun = new THREE.DirectionalLight(p.sunColor, p.sunIntensity);
    this.sun.position.copy(this.sunDirection).multiplyScalar(80);
    this.sun.target = this.sunTarget;
    this.sun.castShadow = GRAPHICS.shadows;
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);

    this.#updateShadowSettings();
  }

  /** Update shadow camera and map settings per current preset. */
  #updateShadowSettings() {
    if (!this.sun) return;
    const preset = getGraphicsPreset(this.graphicsTier);

    this.sun.castShadow = preset.shadows;
    if (preset.shadows) {
      const size = preset.shadowMapSize;
      if (this.sun.shadow.mapSize.x !== size || this.sun.shadow.mapSize.y !== size) {
        this.sun.shadow.mapSize.set(size, size);
        if (this.sun.shadow.map) {
          this.sun.shadow.map.dispose();
          this.sun.shadow.map = null;
        }
      }
      this.sun.shadow.radius = preset.shadowRadius ?? 2;
      this.sun.shadow.bias = -0.0004;
      this.sun.shadow.normalBias = 0.035;
      const camera = this.sun.shadow.camera;
      const extent = this.shadowExtent;
      camera.left = -extent;
      camera.right = extent;
      camera.top = extent;
      camera.bottom = -extent;
      camera.near = GRAPHICS.shadowNear;
      camera.far = GRAPHICS.shadowFar;
      camera.updateProjectionMatrix();
    } else if (this.sun.shadow.map) {
      this.sun.shadow.map.dispose();
      this.sun.shadow.map = null;
    }
    this.renderer.shadowMap.enabled = preset.shadows;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.needsUpdate = true;
  }

  /** Photorealistic River Water with dual normal scroll, Fresnel, depth absorption, sun sparkle, foam. */
  #createWater() {
    const width = TERRAIN.size - 4;
    const depth = (TERRAIN.riverHalfWidth + 5) * 2;
    const geometry = new THREE.PlaneGeometry(width, depth, 1, 1);

    const terrainTex = this.textures.get("terrainDirt");

    this.waterMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uDeep: { value: new THREE.Color(0x183035) },
        uShallow: { value: new THREE.Color(0x4a8078) },
        uSun: { value: new THREE.Color(0xffe1b8) },
        uSkyTop: { value: new THREE.Color(0x7294aa) },
        uSkyHorizon: { value: new THREE.Color(0xe8cfab) },
        uEnvIntensity: { value: 0.8 },
        uNormalMap: { value: terrainTex?.normalMap ?? null },
        uNormalScale: { value: new THREE.Vector2(0.15, 0.15) },
        uEnvMap: { value: this.environmentMap },
        uFoamTexture: { value: null }, // could add foam texture
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorld;
        varying vec2 vUv;
        varying vec3 vNormal;
        void main() {
          vec4 world = modelMatrix * vec4(position, 1.0);
          vWorld = world.xyz;
          vUv = uv;
          vNormal = normalize(normalMatrix * normal);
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
        uniform samplerCube uEnvMap;
        varying vec3 vWorld;
        varying vec2 vUv;
        varying vec3 vNormal;

        vec3 sampleNormal(vec2 uv) {
          vec3 n = texture2D(uNormalMap, uv).rgb;
          return normalize(n * 2.0 - 1.0);
        }

        // Schlick Fresnel
        float fresnel(vec3 viewDir, vec3 normal, float f0) {
          float cosTheta = max(dot(viewDir, normal), 0.0);
          return f0 + (1.0 - f0) * pow(1.0 - cosTheta, 5.0);
        }

        void main() {
          // Dual-layer scrolling normals for ripple animation
          vec2 uv1 = vUv * 6.0 + vec2(uTime * 0.025, uTime * 0.04);
          vec2 uv2 = vUv * 3.0 - vec2(uTime * 0.015, uTime * 0.035);
          vec3 n1 = sampleNormal(uv1);
          vec3 n2 = sampleNormal(uv2);
          vec3 normal = normalize(mix(n1, n2, 0.55) * vec3(uNormalScale, 1.0));
          normal = normalize(normal + vNormal * 0.1);

          vec3 viewDir = normalize(cameraPosition - vWorld);
          vec3 reflectDir = reflect(-viewDir, normal);

          // Depth-based absorption (muddy teal)
          float depthFade = smoothstep(-2.5, -0.5, vWorld.y);
          vec3 waterColor = mix(uDeep, uShallow, depthFade);

          // Environment reflection (cubemap)
          vec3 envReflect = textureCube(uEnvMap, reflectDir).rgb;
          waterColor += envReflect * uEnvIntensity * 0.5 * fresnel(viewDir, normal, 0.02);

          // Sky reflection gradient (fallback/blend)
          vec3 skyReflect = mix(
            uSkyHorizon,
            uSkyTop,
            smoothstep(-0.1, 0.65, reflectDir.y)
          );
          waterColor += skyReflect * uEnvIntensity * 0.3 * fresnel(viewDir, normal, 0.04);

          // Sun specular sparkle
          vec3 sunDir = normalize(vec3(0.52, 0.74, 0.37));
          float sunSpec = pow(max(dot(reflectDir, sunDir), 0.0), 128.0);
          waterColor += uSun * sunSpec * 0.8 * fresnel(viewDir, normal, 0.02);

          // Secondary highlight (glint)
          float glint = pow(max(dot(reflectDir, sunDir), 0.0), 32.0) * 0.3;
          waterColor += uSun * glint * fresnel(viewDir, normal, 0.05);

          // Foam at shoreline
          float shore = smoothstep(0.9, 0.98, depthFade);
          float foamNoise = sin(vWorld.x * 3.0 + uTime * 2.0) * sin(vWorld.z * 2.5 - uTime * 1.5) * 0.5 + 0.5;
          float foam = shore * foamNoise * 0.6;
          waterColor += vec3(0.98, 0.95, 0.9) * foam;

          // Caustics on riverbed (subtle)
          float caustic = sin(vWorld.x * 15.0 + uTime * 3.0) * sin(vWorld.z * 12.0 - uTime * 2.0) * 0.02;
          waterColor += uSun * caustic * (1.0 - depthFade);

          float alpha = mix(0.88, 0.6, depthFade) * (1.0 - foam * 0.4);
          gl_FragColor = vec4(waterColor, alpha);
        }
      `,
    });

    this.water = new THREE.Mesh(geometry, this.waterMaterial);
    this.water.name = "MunjaRiver";
    this.water.rotation.x = -Math.PI / 2;
    this.water.position.set(0, TERRAIN.waterLevel, TERRAIN.riverCenterZ);
    this.water.renderOrder = 2;
    this.root.add(this.water);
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

      // Banner created in main.js via UI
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

  // ──────────────────────────────────────────────────────────────────────
  // Realistic Foliage: Branching trees + leaf cards + grass/ferns + boulders
  // ──────────────────────────────────────────────────────────────────────
  #addTreeCollider(x, z, baseY, radius) {
    this.physics.addStaticCylinder({
      name: "tree-trunk",
      position: new THREE.Vector3(x, baseY + 1.45, z),
      radius,
      height: 2.9,
    });
  }

  #createRealisticFoliage() {
    const random = mulberry32(42711);
    const trees = [];
    const cpSpecs = this.terrain.checkpointSpecs;
    const isNearGate = (x, z) => cpSpecs.some((cp) => Math.hypot(x - cp.x, z - cp.z) < 7.5);
    const target = DEVICE.isMobile ? 74 : 132;

    // Tree trunk material with bark PBR
    const barkTex = this.textures.get("treeBark");
    const trunkGeometry = new THREE.CylinderGeometry(1, 1, 1, 7, 1, true); // open top for branches
    const trunkMaterial = new THREE.MeshStandardMaterial({
      map: barkTex?.map ?? null,
      normalMap: barkTex?.normalMap ?? null,
      roughnessMap: barkTex?.roughnessMap ?? null,
      aoMap: barkTex?.aoMap ?? null,
      roughness: 0.95,
      metalness: 0,
      envMap: this.environmentMap,
      envMapIntensity: 0.1,
    });

    // Leaf card material (alpha-tested)
    const foliageAtlas = this.textures.get("foliageAtlas");
    const leafGeometry = new THREE.PlaneGeometry(1, 1);
    const leafMaterial = new THREE.MeshStandardMaterial({
      map: foliageAtlas?.map ?? null,
      normalMap: foliageAtlas?.normalMap ?? null,
      roughnessMap: foliageAtlas?.roughnessMap ?? null,
      alphaTest: 0.45,
      transparent: true,
      side: THREE.DoubleSide,
      envMap: this.environmentMap,
      envMapIntensity: 0.15,
      vertexColors: true,
      onBeforeCompile: (shader) => {
        // Wind sway in vertex shader
        shader.uniforms.uTime = { value: 0 };
        shader.uniforms.uWindStrength = { value: 0.18 };
        shader.vertexShader = shader.vertexShader.replace(
          '#include <common>',
          `#include <common>
          uniform float uTime;
          uniform float uWindStrength;
          attribute vec3 color;
          varying vec3 vColor;
        `
        ).replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vColor = color;
          // Wind sway: bend top of leaf card
          float heightFactor = smoothstep(0.0, 0.5, position.y);
          float wind = sin(uTime * 0.8 + position.x * 5.0 + position.z * 4.0) * uWindStrength * heightFactor;
          vec3 transformed = position;
          transformed.x += wind;
          transformed.z += wind * 0.6;
        `
        ).replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          diffuseColor.rgb *= vColor;
        `
        );
      },
    });

    // Create tree data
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

    // ── Instanced Trunks ──
    const trunks = new THREE.InstancedMesh(trunkGeometry, trunkMaterial, trees.length);
    trunks.name = "TreeTrunks";
    trunks.castShadow = true;
    trunks.receiveShadow = true;
    trunks.frustumCulled = false;

    // ── Instanced Leaf Canopies (crossed cards per tree) ──
    const canopyCount = trees.length * 6; // 6 cards per tree (3 crossed pairs)
    const canopies = new THREE.InstancedMesh(leafGeometry, leafMaterial, canopyCount);
    canopies.name = "TreeCanopies";
    canopies.castShadow = true;
    canopies.receiveShadow = true;
    canopies.frustumCulled = false;
    canopies.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(canopyCount * 3), 3);

    const dummy = new THREE.Object3D();
    const trunkColor = new THREE.Color();
    const canopyColor = new THREE.Color();
    const greens = [
      new THREE.Color(0x3d5a2f),
      new THREE.Color(0x4a6b38),
      new THREE.Color(0x52683a),
      new THREE.Color(0x5f7042),
      new THREE.Color(0x4b5f38),
    ];

    let canopyIndex = 0;
    for (let i = 0; i < trees.length; i += 1) {
      const tree = trees[i];
      // Trunk
      dummy.position.set(tree.x, tree.baseY + tree.height * 0.5, tree.z);
      dummy.rotation.set(0, tree.rotation, 0);
      dummy.scale.set(tree.radius, tree.height, tree.radius);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);
      trunkColor.setHex(0x5a4630).multiplyScalar(0.8 + random() * 0.35);
      trunks.setColorAt(i, trunkColor);

      // Canopy: 3 crossed pairs at different heights
      for (let pair = 0; pair < 3; pair++) {
        const heightRatio = 0.6 + pair * 0.15;
        const scale = tree.canopyRadius * (0.9 - pair * 0.15);
        const y = tree.baseY + tree.height * heightRatio;
        for (let cross = 0; cross < 2; cross++) {
          dummy.position.set(tree.x, y, tree.z);
          dummy.rotation.set(0, tree.rotation + cross * Math.PI * 0.5, 0);
          dummy.scale.set(scale, tree.canopyHeight * 0.4, scale);
          dummy.updateMatrix();
          canopies.setMatrixAt(canopyIndex, dummy.matrix);
          const c = greens[Math.floor(random() * greens.length)].clone().multiplyScalar(0.85 + random() * 0.3);
          canopies.setColorAt(canopyIndex, c);
          canopyIndex++;
        }
      }
    }

    trunks.instanceMatrix.needsUpdate = true;
    if (trunks.instanceColor) trunks.instanceColor.needsUpdate = true;
    canopies.instanceMatrix.needsUpdate = true;
    if (canopies.instanceColor) canopies.instanceColor.needsUpdate = true;
    this.root.add(trunks, canopies);

    // ── Ground Cover: Shrubs ──
    const shrubCount = DEVICE.isMobile ? 90 : 150;
    const shrubGeometry = new THREE.IcosahedronGeometry(1, 0);
    const shrubMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 1,
      metalness: 0,
      flatShading: true,
      vertexColors: true,
      envMap: this.environmentMap,
      envMapIntensity: 0.1,
    });
    const shrubs = new THREE.InstancedMesh(shrubGeometry, shrubMaterial, shrubCount);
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
      shrubColor.setHex(0x4a5c30).multiplyScalar(0.8 + random() * 0.4);
      shrubs.setColorAt(shrubIndex, shrubColor);
      shrubIndex += 1;
    }
    shrubs.count = shrubIndex;
    shrubs.instanceMatrix.needsUpdate = true;
    if (shrubs.instanceColor) shrubs.instanceColor.needsUpdate = true;
    this.root.add(shrubs);

    // ── Instanced Grass Tufts / Ferns ──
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

    // Grass blade + fern geometry with vertex colors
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
    colors.push(0.35,0.55,0.28,  0.35,0.55,0.28,  0.45,0.7,0.35,
                0.35,0.55,0.28,  0.45,0.7,0.35,  0.35,0.55,0.28);
    indices.push(0,1,2,  3,4,5);

    // Fern (2 triangles, wider)
    positions.push(
      -0.09, -0.175, 0,  0.09, -0.175, 0,  0, 0.175, 0,
      -0.09, -0.175, 0,  0, 0.175, 0,  0.09, -0.175, 0
    );
    uvs.push(0,0,  1,0,  0.5,1,  0,0,  0.5,1,  1,0);
    colors.push(0.3,0.48,0.25,  0.3,0.48,0.25,  0.4,0.65,0.3,
                0.3,0.48,0.25,  0.4,0.65,0.3,  0.3,0.48,0.25);
    indices.push(6,7,8,  9,10,11);

    combinedGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    combinedGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    combinedGeo.setAttribute('grassColor', new THREE.Float32BufferAttribute(colors, 3));
    combinedGeo.setIndex(indices);

    const grassMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexColors: true,
      alphaTest: 0.35,
      uniforms: {
        uTime: { value: 0 },
        uWindStrength: { value: 0.15 },
      },
      vertexShader: /* glsl */ `
        attribute vec3 grassColor;
        varying vec3 vColor;
        uniform float uTime;
        uniform float uWindStrength;
        void main() {
          vColor = grassColor;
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

    this.grassMesh = new THREE.InstancedMesh(combinedGeo, grassMaterial, count);
    this.grassMesh.name = "TrailGrass";
    this.grassMesh.frustumCulled = false;
    this.grassMesh.renderOrder = 1;
    this.grassMaterial = grassMaterial;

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
      const lateral = 2.8 + random() * 12;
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
      this.grassMesh.setMatrixAt(placed, dummy.matrix);

      const c = isFern ? browns[Math.floor(random() * browns.length)] : greens[Math.floor(random() * greens.length)];
      this.grassMesh.setColorAt(placed, c);
      placed += 1;
    }
    this.grassMesh.count = placed;
    this.grassMesh.instanceMatrix.needsUpdate = true;
    if (this.grassMesh.instanceColor) this.grassMesh.instanceColor.needsUpdate = true;
    this.root.add(this.grassMesh);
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

    const rockTex = this.textures.get("terrainRock");
    const geometry = new THREE.DodecahedronGeometry(1, 0);
    const material = new THREE.MeshStandardMaterial({
      map: rockTex?.map ?? null,
      normalMap: rockTex?.normalMap ?? null,
      roughnessMap: rockTex?.roughnessMap ?? null,
      aoMap: rockTex?.aoMap ?? null,
      roughness: 0.85,
      metalness: 0.02,
      flatShading: false,
      vertexColors: true,
      envMap: this.environmentMap,
      envMapIntensity: 0.15,
    });
    const mesh = new THREE.InstancedMesh(geometry, material, rocks.length);
    mesh.name = "TrailBoulders";
    mesh.castShadow = true;
    mesh.receiveShadow = true
    mesh.frustumCulled = false;
    const dummy = new THREE.Object3D()
    const color = new THREE.Color()
    for (let i = 0; i < rocks.length; i += 1) {
      const rock = rocks[i];
      dummy.position.set(rock.x, rock.baseY + rock.sy * 0.38, rock.z);
      dummy.rotation.set(rock.rx, rock.ry, rock.rz);
      dummy.scale.set(rock.sx, rock.sy, rock.sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      color.setHex(0x76746b).multiplyScalar(0.72 + random() * 0.42)
      mesh.setColorAt(i, color)
    }
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    this.root.add(mesh)

    for (const rock of rocks) {
      const nearest = this.terrain.getNearestTrail(rock.x, rock.z)
      if (nearest.distance > 27) continue
      const radius = Math.max(rock.sx, rock.sy, rock.sz) * 0.66
      this.physics.addStaticSphere({
        name: "boulder",
        position: new THREE.Vector3(rock.x, rock.baseY + rock.sy * 0.38, rock.z),
        radius,
        friction: 0.9,
      })
      if (nearest.distance <= 25 && Math.max(rock.sx, rock.sy, rock.sz) > 0.7) {
        this.winchAnchors.push({
          position: new THREE.Vector3(rock.x, rock.baseY + rock.sy * 0.55, rock.z),
          type: "rock",
        })
      }
    }
    this.boulders = rocks
  }

  #makeRock(x, z, side, ridge, random) {
    const baseY = this.terrain.getHeight(x, z)
    const scale = (ridge ? 0.55 : 0.4) + random() * (ridge ? 1.7 : 1.1)
    return {
      x, z, baseY,
      sx: scale * (0.75 + random() * 0.65),
      sy: scale * (0.55 + random() * 0.5),
      sz: scale * (0.75 + random() * 0.65),
      rx: random() * 0.6,
      ry: random() * Math.PI * 2,
      rz: random() * 0.6,
      side,
    }
  }

  #createRiverCobbles() {
    const random = mulberry32(33107)
    const count = DEVICE.isMobile ? 36 : 64
    const rockTex = this.textures.get("terrainRock")
    const geometry = new THREE.DodecahedronGeometry(1, 0)
    const material = new THREE.MeshStandardMaterial({
      map: rockTex?.map ?? null,
      normalMap: rockTex?.normalMap ?? null,
      roughnessMap: rockTex?.roughnessMap ?? null,
      aoMap: rockTex?.aoMap ?? null,
      roughness: 0.9,
      metalness: 0.05,
      flatShading: false,
      vertexColors: true,
      envMap: this.environmentMap,
      envMapIntensity: 0.15,
    })
    const cobbles = new THREE.InstancedMesh(geometry, material, count)
    cobbles.name = "RiverCobbles"
    cobbles.receiveShadow = true
    cobbles.frustumCulled = false
    const dummy = new THREE.Object3D()
    const color = new THREE.Color()
    for (let i = 0; i < count; i += 1) {
      const x = -72 + random() * 150
      const z = TERRAIN.riverCenterZ + (random() - 0.5) * (TERRAIN.riverHalfWidth * 1.85)
      const baseY = this.terrain.getHeight(x, z)
      const scale = 0.16 + random() * 0.52
      dummy.position.set(x, baseY + scale * 0.45, z)
      dummy.rotation.set(random() * 0.8, random() * Math.PI * 2, random() * 0.8)
      dummy.scale.set(scale * (0.8 + random() * 0.5), scale * 0.55, scale * (0.8 + random() * 0.5))
      dummy.updateMatrix()
      cobbles.setMatrixAt(i, dummy.matrix)
      color.setHex(0x756f60).multiplyScalar(0.72 + random() * 0.4)
      cobbles.setColorAt(i, color)

      if (i < 12 && Math.abs(x) < 45) {
        this.physics.addStaticSphere({
          name: "river-cobble",
          position: new THREE.Vector3(x, baseY + scale * 0.45, z),
          radius: scale * 0.7,
          friction: 0.9,
        })
      }
    }
    cobbles.instanceMatrix.needsUpdate = true
    if (cobbles.instanceColor) cobbles.instanceColor.needsUpdate = true
    this.root.add(cobbles)
  }

  #createCamp() {
    const spec = this.terrain.checkpointSpecs[0]
    const baseY = this.terrain.getHeight(11, 101)
    const tentMaterial = new THREE.MeshStandardMaterial({
      color: 0x6f6a50,
      roughness: 0.9,
      metalness: 0,
      side: THREE.DoubleSide,
    })
    const tent = new THREE.Mesh(new THREE.ConeGeometry(2.15, 1.8, 4, 1), tentMaterial)
    tent.position.set(11.5, baseY + 0.9, 101.5)
    tent.rotation.y = Math.PI / 4
    tent.castShadow = true
    tent.receiveShadow = true
    this.root.add(tent)

    // Sign created in main.js
    this.physics.addStaticBox({
      name: "camp-tent",
      position: new THREE.Vector3(11.5, baseY + 0.8, 101.5),
      halfExtents: [1.3, 0.8, 1.3],
      friction: 0.8,
    })
    this.startTent = tent
    this.start = spec
  }

  /** Create subtle floating sun motes (golden dust particles). */
  #createSunMotes() {
    const count = DEVICE.isMobile ? 60 : 120
    const geometry = new THREE.BufferGeometry()
    const positions = new Float32Array(count * 3)
    const sizes = new Float32Array(count)
    const alphas = new Float32Array(count)
    const offsets = new Float32Array(count * 3)
    const speeds = new Float32Array(count)

    const random = mulberry32(88421)
    for (let i = 0; i < count; i++) {
      const angle = random() * Math.PI * 2
      const radius = 10 + random() * 100
      const height = 0.5 + random() * 20
      positions[i * 3] = Math.cos(angle) * radius
      positions[i * 3 + 1] = height
      positions[i * 3 + 2] = Math.sin(angle) * radius
      sizes[i] = 0.05 + random() * 0.12
      alphas[i] = 0.1 + random() * 0.25
      offsets[i * 3] = random() * 100
      offsets[i * 3 + 1] = random() * 100
      offsets[i * 3 + 2] = random() * 100
      speeds[i] = 0.02 + random() * 0.05
    }

    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage))
    geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1).setUsage(THREE.DynamicDrawUsage))
    geometry.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1).setUsage(THREE.DynamicDrawUsage))
    geometry.setAttribute('aOffset', new THREE.BufferAttribute(offsets, 3).setUsage(THREE.StaticDrawUsage))
    geometry.setAttribute('aSpeed', new THREE.BufferAttribute(speeds, 1).setUsage(THREE.StaticDrawUsage))

    const moteTex = this.textures.get("particleSunMote")
    this.sunMotesMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: moteTex?.map ?? null },
        uTime: { value: 0 },
        uCameraPos: { value: new THREE.Vector3() },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
      vertexShader: /* glsl */ `
        attribute float aSize;
        attribute float aAlpha;
        attribute vec3 aOffset;
        attribute float aSpeed;
        uniform float uTime;
        uniform vec3 uCameraPos;
        varying float vAlpha;
        void main() {
          vAlpha = aAlpha;
          vec3 pos = position;
          // Gentle drift
          pos.x += sin(uTime * aSpeed + aOffset.x) * 0.8;
          pos.y += sin(uTime * aSpeed * 0.7 + aOffset.y) * 0.4;
          pos.z += sin(uTime * aSpeed * 0.9 + aOffset.z) * 0.8;
          // Billboards
          vec4 mv = modelViewMatrix * vec4(pos, 1.0);
          gl_PointSize = aSize * (300.0 / max(1.0, -mv.z));
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        varying float vAlpha;
        void main() {
          vec4 sprite = texture2D(uMap, gl_PointCoord);
          if (sprite.a < 0.02) discard;
          gl_FragColor = vec4(1.0, 0.98, 0.9) * sprite.a * vAlpha;
        }
      `,
    })

    this.sunMotes = new THREE.Points(geometry, this.sunMotesMaterial)
    this.sunMotes.name = "SunMotes"
    this.sunMotes.frustumCulled = false
    this.sunMotes.renderOrder = 5
    this.root.add(this.sunMotes)
  }

  #applyShadowBudget() {
    if (!DEVICE.isMobile) return
    this.root.traverse((object) => {
      if (object.isMesh) object.castShadow = false
    })
    for (const name of ["TreeTrunks", "TrailBoulders"]) {
      const mesh = this.root.getObjectByName(name)
      if (mesh) mesh.castShadow = true
    }
  }

  /** Switch Time of Day preset. */
  setTimeOfDay(name) {
    if (!TIME_OF_DAY_ORDER.includes(name)) return false
    this.timeOfDay = name
    this.todPreset = getTimeOfDayPreset(name)
    this.#updateSkyUniforms()
    this.#configureScene()
    this.#buildEnvironmentMap()
    // Update lights
    if (this.hemi) {
      this.hemi.color.set(this.todPreset.hemiSky)
      this.hemi.groundColor.set(this.todPreset.hemiGround)
      this.hemi.intensity = this.todPreset.hemiIntensity
    }
    if (this.sun) {
      this.sun.color.set(this.todPreset.sunColor)
      this.sun.intensity = this.todPreset.sunIntensity
      this.sun.position.copy(this.sunDirection).multiplyScalar(80)
    }
    if (this.sunSprite) {
      this.sunSprite.position.copy(this.sunDirection).multiplyScalar(400)
      this.sunSprite.material.color.set(this.todPreset.sunColor)
    }
    if (this.waterMaterial) {
      this.waterMaterial.uniforms.uSun.value.set(this.todPreset.sunColor)
      this.waterMaterial.uniforms.uSkyTop.value.set(this.todPreset.hemiSky)
      this.waterMaterial.uniforms.uSkyHorizon.value.set(this.todPreset.hemiGround)
    }
    // Update environment intensity
    if (this.scene.environmentIntensity !== undefined) {
      this.scene.environmentIntensity = this.todPreset.envIntensity
    }
    return true
  }

  /** Cycle to next Time of Day preset. */
  cycleTimeOfDay() {
    const idx = TIME_OF_DAY_ORDER.indexOf(this.timeOfDay)
    const next = TIME_OF_DAY_ORDER[(idx + 1) % TIME_OF_DAY_ORDER.length]
    this.setTimeOfDay(next)
    return this.timeOfDay
  }

  /**
   * Phase 6 live render preset. DPR, directional shadows, shadow-map
   * resolution/frustum and the particle pool all change in place. LOW swaps the
   * shadow pass for a cheap contact blob under the rig.
   */
  applyGraphicsQuality(tier) {
    const preset = getGraphicsPreset(tier)
    this.graphicsTier = preset.tier
    this.shadowExtent = preset.shadowExtent

    this.renderer.setPixelRatio(
      Math.min(window.devicePixelRatio || 1, preset.pixelRatio),
    )

    this.#updateShadowSettings()

    this.#setContactShadowVisible(preset.contactShadow)
    this.particles?.applyGraphicsQuality(preset.tier)

    // Grass on/off per tier
    if (preset.grassEnabled !== (this.grassMesh !== null)) {
      this.#createGrass()
    }

    // IBL intensity
    if (this.scene.environment && this.scene.environmentIntensity !== undefined) {
      this.scene.environmentIntensity = preset.envIntensity ?? this.todPreset.envIntensity
    }

    this.renderer.shadowMap.needsUpdate = true
    this.#refreshShadowMaterials()
    return preset
  }

  #refreshShadowMaterials() {
    this.scene.traverse((object) => {
      if (!object.isMesh) return
      const materials = Array.isArray(object.material)
        ? object.material
        : [object.material]
      for (const material of materials) {
        if (material) material.needsUpdate = true
      }
    })
  }

  #setContactShadowVisible(visible) {
    if (!this.contactShadow) this.#createContactShadow()
    this.contactShadow.visible = Boolean(visible)
  }

  #createContactShadow() {
    const canvas = document.createElement("canvas")
    canvas.width = 128
    canvas.height = 128
    const ctx = canvas.getContext("2d")
    const gradient = ctx.createRadialGradient(64, 64, 8, 64, 64, 62)
    gradient.addColorStop(0, "rgba(0, 0, 0, 0.70)")
    gradient.addColorStop(0.55, "rgba(0, 0, 0, 0.38)")
    gradient.addColorStop(1, "rgba(0, 0, 0, 0)")
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, 128, 128)

    const texture = new THREE.CanvasTexture(canvas)
    texture.colorSpace = THREE.SRGBColorSpace
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        map: texture,
        transparent: true,
        opacity: 0.46,
        depthWrite: false,
        toneMapped: false,
      }),
    )
    mesh.name = "LowTierContactShadow"
    mesh.rotation.x = -Math.PI / 2
    mesh.renderOrder = 3
    mesh.scale.set(4.5, 4.5, 1)
    mesh.visible = false
    this.root.add(mesh)
    this.contactShadow = mesh
  }

  updateShadowFrustum(truckPosition) {
    if (!this.sun) return
    const extent = this.shadowExtent
    const mapSize = this.sun.shadow.mapSize.x || GRAPHICS.shadowMapSize
    const texel = (extent * 2) / mapSize
    const snappedX = Math.round(truckPosition.x / texel) * texel
    const snappedZ = Math.round(truckPosition.z / texel) * texel
    const targetY = Number.isFinite(truckPosition.y) ? truckPosition.y : 0
    this.sun.target.position.set(snappedX, targetY, snappedZ)
    this.sun.position.set(
      snappedX + this.sunDirection.x * 80,
      targetY + this.sunDirection.y * 80,
      snappedZ + this.sunDirection.z * 80,
    )
    this.sun.target.updateMatrixWorld()
  }

  update(dt, truckPosition, vehicle) {
    this.globalTime += dt
    this.updateShadowFrustum(truckPosition)

    if (this.contactShadow?.visible && vehicle?.body) {
      const position = vehicle.body.position
      const groundY = this.terrain.getHeight(position.x, position.z)
      const hover = Math.max(0, position.y - groundY - 0.9)
      this.contactShadow.position.set(
        position.x,
        groundY + 0.055,
        position.z,
      )
      this.contactShadow.material.opacity = 0.46 * (1 - Math.min(hover / 4, 0.72))
      const scale = 4.5 + Math.min(hover, 4) * 0.35
      this.contactShadow.scale.set(scale, scale, 1)
    }

    if (this.waterMaterial) {
      this.waterMaterial.uniforms.uTime.value += dt
    }
    if (this.grassMaterial) {
      this.grassMaterial.uniforms.uTime.value += dt
    }
    if (this.sunMotesMaterial) {
      this.sunMotesMaterial.uniforms.uTime.value += dt
      this.sunMotesMaterial.uniforms.uCameraPos.value.copy(this.renderer?.getCamera?.()?.position || new THREE.Vector3())
    }
    this.terrain.updateTime(this.globalTime)
    this.particles?.update(dt, vehicle)
  }

  dispose() {
    if (this.environmentMap) {
      this.environmentMap.dispose()
      this.environmentMap = null
    }
    if (this.grassMesh) {
      this.grassMesh.geometry.dispose()
      this.grassMesh.material.dispose()
      this.grassMesh = null
    }
    if (this.contactShadow) {
      this.contactShadow.geometry.dispose()
      this.contactShadow.material.dispose()
      this.contactShadow = null
    }
    if (this.sunSprite) {
      this.sunSprite.material.map?.dispose()
      this.sunSprite.material.dispose()
    }
    if (this.sky) {
      this.sky.geometry.dispose()
      this.sky.material.dispose()
      this.sky = null
    }
    if (this.mountains) {
      this.mountains.geometry.dispose()
      this.mountains.material.dispose()
    }
    if (this.sunMotes) {
      this.sunMotes.geometry.dispose()
      this.sunMotes.material.dispose()
    }
    if (this.waterMaterial) {
      this.waterMaterial.uniforms.uNormalMap.value?.dispose()
      this.waterMaterial.uniforms.uEnvMap.value?.dispose()
      this.waterMaterial.dispose()
    }
  }
}

// Utility
function mulberry32(seed) {
  let value = seed | 0
  return () => {
    value = (value + 0x6d2b79f5) | 0
    let t = value
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}