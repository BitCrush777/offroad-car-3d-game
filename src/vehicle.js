import * as THREE from "three";
import * as CANNON from "cannon-es";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import {
  VEHICLE,
  SUSPENSION,
  COLORS,
  DRIVETRAIN,
  GRAPHICS,
  TERRAIN,
  DEVICE,
  RESOURCE,
  clamp,
  damp,
} from "./config.js";
import { Drivetrain } from "./drivetrain.js";
import { getTextureLibrary } from "./textures.js";

const FORWARD = new CANNON.Vec3(0, 0, -1);
const LOCAL_UP = new CANNON.Vec3(0, 1, 0);
const WORLD_UP = new CANNON.Vec3(0, 1, 0);
const WHEEL_TRACK_HALF = 1.03;

const STRUT_UP = new THREE.Vector3(0, 1, 0);
const IDENTITY_SCALE = new THREE.Vector3(1, 1, 1);
const WHEEL_Z = VEHICLE.wheelBase / 2;

const MIN_WHEEL_GROUND_NORMAL_Y = 0.55;

function matte(color, roughness = 0.7, metalness = 0.05) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness });
}

function sourceMaterial(family, color, overrides = {}) {
  const material = new THREE.MeshStandardMaterial({
    color,
    roughness: 0.7,
    metalness: 0.08,
    ...overrides,
  });
  material.userData.family = family;
  return material;
}

let vehicleEnvironment = null;

function getVehicleEnvironment() {
  if (vehicleEnvironment) return vehicleEnvironment;
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 32;
  const ctx = canvas.getContext("2d");
  const gradient = ctx.createLinearGradient(0, 0, 0, canvas.height);
  gradient.addColorStop(0, "#b9d2e2");
  gradient.addColorStop(0.42, "#f3d9ae");
  gradient.addColorStop(0.52, "#d8b07a");
  gradient.addColorStop(1, "#6b5238");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  vehicleEnvironment = new THREE.CanvasTexture(canvas);
  vehicleEnvironment.mapping = THREE.EquirectangularReflectionMapping;
  vehicleEnvironment.colorSpace = THREE.SRGBColorSpace;
  return vehicleEnvironment;
}

function makeMaterialLibrary() {
  const environment = getVehicleEnvironment();
  const textures = getTextureLibrary();
  const tireTex = textures.get("tire");
  const brushedSteelTex = textures.get("brushedSteel");
  const mudSplatterTex = textures.get("mudSplatter");

  // Every static mesh is baked into one vertex-coloured batch per family by
  // mergeVisualTree. The shared targets below are the only materials the
  // renderer ever sees, which keeps the rig under its draw-call budget.
  const targets = {
    paint: new THREE.MeshPhysicalMaterial({
      color: COLORS.body,
      roughness: 0.38,
      metalness: 0.35,
      clearcoat: 0.85,       // increased for richer clearcoat
      clearcoatRoughness: 0.14, // lower for sharper reflections
      envMap: environment,
      envMapIntensity: 1.3,   // increased for stronger IBL
      vertexColors: true,
      toneMapped: true,
    }),
    trim: new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.58,
      metalness: 0.12,
      envMap: environment,
      envMapIntensity: 0.35,
      vertexColors: true,
    }),
    metal: new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.42,
      metalness: 0.62,
      envMap: environment,
      envMapIntensity: 0.8,
      map: brushedSteelTex?.map ?? null,
      normalMap: brushedSteelTex?.normalMap ?? null,
      roughnessMap: brushedSteelTex?.roughnessMap ?? null,
      vertexColors: true,
    }),
    interior: new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.78,
      metalness: 0.1,
      envMap: environment,
      envMapIntensity: 0.25,
      vertexColors: true,
    }),
    rim: new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.34,
      metalness: 0.78,
      envMap: environment,
      envMapIntensity: 1.25,
      vertexColors: true,
    }),
    glass: new THREE.MeshPhysicalMaterial({
      color: COLORS.glass,
      roughness: 0.06,
      metalness: 0.15,
      clearcoat: 1,
      clearcoatRoughness: 0.04,
      transparent: true,
      opacity: 0.62,
      envMap: environment,
      envMapIntensity: 1.35,
      depthWrite: false,
      side: THREE.FrontSide,
    }),
    tire: new THREE.MeshStandardMaterial({
      color: COLORS.tire,
      roughness: 0.95,
      metalness: 0.01,
      map: tireTex?.map ?? null,
      normalMap: tireTex?.normalMap ?? null,
      roughnessMap: tireTex?.roughnessMap ?? null,
      bumpScale: 0.045,
    }),
    headlight: new THREE.MeshStandardMaterial({
      color: COLORS.light,
      emissive: COLORS.light,
      emissiveIntensity: 0,
      roughness: 0.15,
      metalness: 0.1,
    }),
    headlightOn: new THREE.MeshStandardMaterial({
      color: COLORS.light,
      emissive: COLORS.light,
      emissiveIntensity: 3.2,
      roughness: 0.15,
      metalness: 0.1,
    }),
    tail: new THREE.MeshStandardMaterial({
      color: COLORS.redLight,
      emissive: COLORS.redLight,
      emissiveIntensity: 0.55,
      roughness: 0.3,
    }),
    tailBrake: new THREE.MeshStandardMaterial({
      color: COLORS.redLight,
      emissive: 0xff2a12,
      emissiveIntensity: 3,
      roughness: 0.3,
    }),
    reverse: new THREE.MeshStandardMaterial({
      color: 0xfff4d6,
      emissive: 0xfff4d6,
      emissiveIntensity: 0,
      roughness: 0.3,
    }),
    reverseOn: new THREE.MeshStandardMaterial({
      color: 0xfff4d6,
      emissive: 0xfff4d6,
      emissiveIntensity: 2.5,
      roughness: 0.3,
    }),
    caliper: new THREE.MeshStandardMaterial({
      color: 0xb03a2e,
      roughness: 0.35,
      metalness: 0.55,
      envMap: environment,
      envMapIntensity: 0.5,
    }),
    mud: new THREE.MeshStandardMaterial({
      color: 0x2a2218,
      roughness: 0.95,
      metalness: 0.02,
      map: mudSplatterTex?.map ?? null,
      normalMap: mudSplatterTex?.normalMap ?? null,
      roughnessMap: mudSplatterTex?.roughnessMap ?? null,
      transparent: true,
      opacity: 0.85,
      alphaTest: 0.15,
      depthWrite: false,
    }),
    mudBody: new THREE.MeshStandardMaterial({
      color: 0x2a2218,
      roughness: 0.95,
      metalness: 0.02,
      map: mudSplatterTex?.map ?? null,
      normalMap: mudSplatterTex?.normalMap ?? null,
      roughnessMap: mudSplatterTex?.roughnessMap ?? null,
      transparent: true,
      opacity: 0.7,
      alphaTest: 0.1,
      depthWrite: false,
    }),
  };

  targets.mudBody.userData.renderOrder = 5;
  return { targets, environment };
}

const { targets, environment } = makeMaterialLibrary();

// Expose for external updates (e.g., graphics quality)
export { targets, environment };

export class Vehicle extends EventTarget {
  constructor(scene, physics) {
    super();
    this.scene = scene;
    this.physics = physics;
    this.drivetrain = new Drivetrain(this);
    this.root = new THREE.Group();
    this.root.name = "VehicleRoot";
    scene.add(this.root);

    this.chassisPivot = new THREE.Group();
    this.chassisPivot.name = "ChassisPivot";
    this.root.add(this.chassisPivot);

    this.wheelRoot = new THREE.Group();
    this.wheelRoot.name = "WheelAssemblies";
    scene.add(this.wheelRoot);
    this.wheels = [];

    this.#buildTruck();
    this.#createPhysicsBody();
    this.#createRaycastVehicle();
    this.#createScratch();
    this.resetUpright(true);

    this.disposed = false;
    this.glbModel = null;
    // Optional author override. Never blocks the procedural rig or logs on a
    // missing /models/truck.glb.
    void this.#tryGlbOverride();

    // Contact shadow for vehicle grounding
    this.contactShadow = null;
    this.#createContactShadow();
  }

  // ──────────────────────────────────────────────────────────────────────
  // Procedural Expedition Wagon Build
  // ──────────────────────────────────────────────────────────────────────
  #buildTruck() {
    const m = targets;
    const body = new THREE.Group();
    body.name = "BodyShell";
    const accessories = new THREE.Group();
    accessories.name = "TrailAccessories";

    // Reusable geometry helpers
    const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
    const cyl = (rT, rB, h, seg = 16) => new THREE.CylinderGeometry(rT, rB, h, seg);
    const sph = (r, seg = 16) => new THREE.SphereGeometry(r, seg, seg);
    const plane = (w, h) => new THREE.PlaneGeometry(w, h);

    // Vertex color helpers
    const vc = (hex) => new THREE.Color(hex);
    const setVC = (geo, hex) => {
      const colors = [];
      const count = geo.attributes.position.count;
      const c = vc(hex);
      for (let i = 0; i < count; i++) colors.push(c.r, c.g, c.b);
      geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    };

    // ════════════════════════════════════════════════════════════════════
    // LOWER TUB & CHASSIS FRAME
    // ════════════════════════════════════════════════════════════════════
    const tubGeo = box(1.95, 0.55, 3.8);
    tubGeo.translate(0, 0.275, 0);
    setVC(tubGeo, COLORS.framework);
    body.add(new THREE.Mesh(tubGeo, m.paint));

    // Rock sliders
    const sliderGeo = box(0.12, 0.18, 3.2);
    sliderGeo.translate(0, 0.09, 0);
    for (const x of [-1.03, 1.03]) {
      const g = sliderGeo.clone();
      g.translate(x, 0, 0);
      setVC(g, COLORS.trim);
      body.add(new THREE.Mesh(g, m.trim));
    }

    // ════════════════════════════════════════════════════════════════════
    // STEPPED HOOD WITH RAISED CENTER BULGE
    // ════════════════════════════════════════════════════════════════════
    const hoodBase = box(1.7, 0.38, 1.1);
    hoodBase.translate(0, 0.56, 1.45);
    setVC(hoodBase, COLORS.body);
    body.add(new THREE.Mesh(hoodBase, m.paint));

    const bulge = box(0.68, 0.18, 0.85);
    bulge.translate(0, 0.79, 1.35);
    setVC(bulge, COLORS.body);
    body.add(new THREE.Mesh(bulge, m.paint));

    // Cowl
    const cowl = box(1.55, 0.12, 0.35);
    cowl.translate(0, 0.72, 0.45);
    setVC(cowl, COLORS.trim);
    body.add(new THREE.Mesh(cowl, m.trim));

    // ════════════════════════════════════════════════════════════════════
    // CABIN / GREENHOUSE
    // ════════════════════════════════════════════════════════════════════
    const cabinFloor = box(1.5, 0.08, 1.6);
    cabinFloor.translate(0, 0.72, -0.3);
    setVC(cabinFloor, COLORS.framework);
    body.add(new THREE.Mesh(cabinFloor, m.paint));

    // A-pillars
    const pillarGeo = box(0.07, 0.78, 0.07);
    const pillarPositions = [
      [-0.7, 1.11, 0.35], [0.7, 1.11, 0.35],   // A-pillars
      [-0.7, 1.11, -0.75], [0.7, 1.11, -0.75], // B-pillars
      [-0.7, 1.11, -1.1], [0.7, 1.11, -1.1],   // C-pillars
      [-0.5, 1.11, -1.45], [0.5, 1.11, -1.45], // D-pillars (tailgate)
    ];
    for (const [x, y, z] of pillarPositions) {
      const g = pillarGeo.clone();
      g.translate(x, y, z);
      setVC(g, COLORS.trim);
      body.add(new THREE.Mesh(g, m.trim));
    }

    // Thin roof
    const roofGeo = box(1.5, 0.06, 1.9);
    roofGeo.translate(0, 1.5, -0.3);
    setVC(roofGeo, COLORS.roof);
    body.add(new THREE.Mesh(roofGeo, m.trim));

    // ════════════════════════════════════════════════════════════════════
    // GLASS: flush windshield, 6 side windows, tailgate glass
    // ════════════════════════════════════════════════════════════════════
    const glassGeo = box(1.4, 0.6, 0.04);
    // Windshield
    const ws = glassGeo.clone();
    ws.translate(0, 1.05, 0.55);
    ws.rotateX(-0.55);
    body.add(new THREE.Mesh(ws, m.glass));

    // Side windows (front doors)
    for (const x of [-0.72, 0.72]) {
      const sw = box(0.55, 0.5, 0.04);
      sw.translate(x, 1.0, -0.15);
      body.add(new THREE.Mesh(sw, m.glass));
    }
    // Rear side windows
    for (const x of [-0.72, 0.72]) {
      const sw = box(0.45, 0.5, 0.04);
      sw.translate(x, 1.0, -0.85);
      body.add(new THREE.Mesh(sw, m.glass));
    }
    // Tailgate glass
    const tg = box(1.1, 0.45, 0.04);
    tg.translate(0, 1.0, -1.35);
    body.add(new THREE.Mesh(tg, m.glass));

    // ════════════════════════════════════════════════════════════════════
    // INNER WHEEL-WELL LINERS & UNDERBODY
    // ════════════════════════════════════════════════════════════════════
    const linerGeo = box(0.55, 0.5, 0.7);
    for (const [x, z] of [[-1.03, 1.34], [1.03, 1.34], [-1.03, -1.34], [1.03, -1.34]]) {
      const g = linerGeo.clone();
      g.translate(x, 0, z);
      setVC(g, COLORS.framework);
      body.add(new THREE.Mesh(g, m.trim));
    }

    // Underbody pan
    const underGeo = box(1.6, 0.04, 3.2);
    underGeo.translate(0, -0.02, 0);
    setVC(underGeo, COLORS.framework);
    body.add(new THREE.Mesh(underGeo, m.trim));

    // ════════════════════════════════════════════════════════════════════
    // FRONT END: SLOTTED GRILLE, CHROME BEZEL HEADLIGHTS, AMBER CORNERS
    // ════════════════════════════════════════════════════════════════════
    // Grille shell
    const grilleGeo = box(1.3, 0.55, 0.08);
    grilleGeo.translate(0, 0.55, 1.85);
    setVC(grilleGeo, COLORS.trim);
    body.add(new THREE.Mesh(grilleGeo, m.trim));

    // Grille slats
    const slatGeo = box(1.15, 0.03, 0.06);
    for (let i = 0; i < 7; i++) {
      const g = slatGeo.clone();
      g.translate(0, 0.7 - i * 0.075, 1.87);
      setVC(g, COLORS.steel);
      body.add(new THREE.Mesh(g, m.metal));
    }

    // Headlight bezels (chrome)
    const bezelGeo = cyl(0.13, 0.13, 0.08, 16);
    for (const x of [-0.55, 0.55]) {
      const g = bezelGeo.clone();
      g.translate(x, 0.55, 1.9);
      g.rotateX(Math.PI / 2);
      setVC(g, COLORS.steel);
      body.add(new THREE.Mesh(g, m.metal));

      // Headlight lens
      const lensGeo = cyl(0.11, 0.11, 0.05, 16);
      const lg = lensGeo.clone();
      lg.translate(x, 0.55, 1.93);
      lg.rotateX(Math.PI / 2);
      body.add(new THREE.Mesh(lg, m.headlight));
      this.headlightMeshes = this.headlightMeshes || [];
      this.headlightMeshes.push(lg);
    }

    // Amber corner markers
    const amberGeo = box(0.08, 0.08, 0.05);
    for (const x of [-0.8, 0.8]) {
      const g = amberGeo.clone();
      g.translate(x, 0.4, 1.9);
      body.add(new THREE.Mesh(g, m.headlight));
      this.amberMeshes = this.amberMeshes || [];
      this.amberMeshes.push(g);
    }

    // ════════════════════════════════════════════════════════════════════
    // WINCH BUMPER, RED D-RINGS, FAIRLEAD
    // ════════════════════════════════════════════════════════════════════
    const bumperGeo = box(1.8, 0.3, 0.18);
    bumperGeo.translate(0, 0.35, 2.0);
    setVC(bumperGeo, COLORS.trim);
    body.add(new THREE.Mesh(bumperGeo, m.trim));

    // Winch drum
    const drumGeo = cyl(0.15, 0.15, 0.22, 12);
    drumGeo.translate(0, 0.35, 2.08);
    drumGeo.rotateX(Math.PI / 2);
    setVC(drumGeo, COLORS.steel);
    body.add(new THREE.Mesh(drumGeo, m.metal));

    // Fairlead
    const fairleadGeo = box(0.3, 0.1, 0.04);
    fairleadGeo.translate(0, 0.35, 2.18);
    setVC(fairleadGeo, COLORS.steel);
    body.add(new THREE.Mesh(fairleadGeo, m.metal));

    // Red D-rings
    const ringGeo = new THREE.TorusGeometry(0.07, 0.015, 8, 16);
    for (const x of [-0.65, 0.65]) {
      const g = ringGeo.clone();
      g.translate(x, 0.35, 1.95);
      g.rotateX(Math.PI / 2);
      setVC(g, COLORS.redLight);
      body.add(new THREE.Mesh(g, m.tail));
    }

    // ════════════════════════════════════════════════════════════════════
    // SNORKEL (A-pillar hugging, 32°)
    // ════════════════════════════════════════════════════════════════════
    const snorkelGeo = cyl(0.055, 0.055, 1.35, 10);
    snorkelGeo.translate(-0.72, 0.7, 0.35);
    snorkelGeo.rotateX(-0.55); // 32° ≈ 0.55 rad
    setVC(snorkelGeo, COLORS.trim);
    body.add(new THREE.Mesh(snorkelGeo, m.trim));

    // Snorkel head
    const headGeo = box(0.18, 0.12, 0.1);
    headGeo.translate(-0.72, 1.95, -0.05);
    setVC(headGeo, COLORS.trim);
    body.add(new THREE.Mesh(headGeo, m.trim));

    // ════════════════════════════════════════════════════════════════════
    // ROOF RACK (slim 0.11 m)
    // ════════════════════════════════════════════════════════════════════
    const rackGeo = box(1.3, 0.11, 1.5);
    rackGeo.translate(0, 1.53, -0.3);
    setVC(rackGeo, COLORS.steel);
    accessories.add(new THREE.Mesh(rackGeo, m.metal));

    // Rack rails
    const railGeo = cyl(0.02, 0.02, 1.5, 8);
    for (const x of [-0.6, 0.6]) {
      const g = railGeo.clone();
      g.translate(x, 1.585, -0.3);
      setVC(g, COLORS.steel);
      accessories.add(new THREE.Mesh(g, m.metal));
    }

    // ════════════════════════════════════════════════════════════════════
    // ACCESSORIES: JERRY CANS, TRACTION BOARDS, LED BAR
    // ════════════════════════════════════════════════════════════════════
    // Jerry cans on roof rack (correctly sized ~0.35x0.2x0.45)
    const canGeo = box(0.35, 0.45, 0.2);
    for (const x of [-0.45, 0.45]) {
      const g = canGeo.clone();
      g.translate(x, 1.65, -0.3);
      setVC(g, COLORS.jerryRed);
      accessories.add(new THREE.Mesh(g, m.paint));
      // Yellow stripe
      const stripe = box(0.33, 0.06, 0.22);
      stripe.translate(x, 1.82, -0.3);
      setVC(stripe, COLORS.jerryYellow);
      accessories.add(new THREE.Mesh(stripe, m.paint));
    }

    // Traction boards (side mount)
    const boardGeo = box(0.1, 0.05, 0.9);
    for (const x of [-1.08, 1.08]) {
      const g = boardGeo.clone();
      g.translate(x, 0.5, -0.3);
      setVC(g, 0x6b5a3c);
      accessories.add(new THREE.Mesh(g, m.trim));
    }

    // LED light bar on roof rack front
    const barGeo = box(0.8, 0.04, 0.06);
    barGeo.translate(0, 1.58, 0.45);
    setVC(barGeo, COLORS.steel);
    accessories.add(new THREE.Mesh(barGeo, m.metal));

    // LED lenses
    const ledGeo = box(0.06, 0.03, 0.04);
    for (let i = 0; i < 10; i++) {
      const g = ledGeo.clone();
      g.translate(-0.35 + i * 0.07, 1.58, 0.47);
      body.add(new THREE.Mesh(g, m.headlightOn));
      this.ledBarMeshes = this.ledBarMeshes || [];
      this.ledBarMeshes.push(g);
    }

    // ════════════════════════════════════════════════════════════════════
    // REAR: TAILGATE, LIGHTS, SPARE TYRE MOUNT
    // ════════════════════════════════════════════════════════════════════
    const tailgateGeo = box(1.5, 1.0, 0.06);
    tailgateGeo.translate(0, 0.7, -1.55);
    setVC(tailgateGeo, COLORS.body);
    body.add(new THREE.Mesh(tailgateGeo, m.paint));

    // Tail lights
    const tailGeo = box(0.18, 0.18, 0.05);
    for (const x of [-0.7, 0.7]) {
      const g = tailGeo.clone();
      g.translate(x, 0.6, -1.58);
      body.add(new THREE.Mesh(g, m.tail));
      this.tailMeshes = this.tailMeshes || [];
      this.tailMeshes.push(g);
    }

    // Reverse lights
    const revGeo = box(0.12, 0.12, 0.05);
    for (const x of [-0.4, 0.4]) {
      const g = revGeo.clone();
      g.translate(x, 0.35, -1.58);
      body.add(new THREE.Mesh(g, m.reverse));
      this.reverseMeshes = this.reverseMeshes || [];
      this.reverseMeshes.push(g);
    }

    // Spare tyre on tailgate (5th wheel instance)
    this.spareMount = new THREE.Group();
    this.spareMount.position.set(0, 0.6, -1.5);
    this.root.add(this.spareMount);

    // ════════════════════════════════════════════════════════════════════
    // FINALIZE BODY
    // ════════════════════════════════════════════════════════════════════
    this.chassisPivot.add(body);
    this.chassisPivot.add(accessories);
    this.bodyGroup = body;
    this.accessoriesGroup = accessories;

    // Merge static body parts by material family for draw-call budget
    this.#mergeBodyBatches();
  }

  /** Merge static geometry by material family. */
  #mergeBodyBatches() {
    this.mergedBatches = new Map();
    const families = ["paint", "trim", "metal", "interior", "glass"];

    for (const family of families) {
      const geos = [];
      const material = targets[family];
      this.bodyGroup.traverse((obj) => {
        if (obj.isMesh && obj.material === material) {
          obj.updateWorldMatrix(true, false);
          geos.push(obj.geometry.clone().applyMatrix4(obj.matrixWorld));
        }
      });
      this.accessoriesGroup.traverse((obj) => {
        if (obj.isMesh && obj.material === material) {
          obj.updateWorldMatrix(true, false);
          geos.push(obj.geometry.clone().applyMatrix4(obj.matrixWorld));
        }
      });

      if (geos.length > 0) {
        const merged = mergeGeometries(geos, true);
        const mesh = new THREE.Mesh(merged, material);
        mesh.name = `Merged_${family}`;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false;
        this.chassisPivot.add(mesh);
        this.mergedBatches.set(material, mesh);

        // Hide originals
        this.bodyGroup.traverse((obj) => {
          if (obj.isMesh && obj.material === material) obj.visible = false;
        });
        this.accessoriesGroup.traverse((obj) => {
          if (obj.isMesh && obj.material === material) obj.visible = false;
        });
      }
    }

    // Keep light meshes separate for emissive switching
    this.headlightMeshes = this.headlightMeshes || [];
    this.amberMeshes = this.amberMeshes || [];
    this.ledBarMeshes = this.ledBarMeshes || [];
    this.tailMeshes = this.tailMeshes || [];
    this.reverseMeshes = this.reverseMeshes || [];

    // Ensure merged meshes have correct render order
    for (const [mat, mesh] of this.mergedBatches) {
      if (mat === targets.mudBody) {
        mesh.renderOrder = 5;
      }
    }
  }

  // ──────────────────────────────────────────────────────────────────────
  // Physics & RaycastVehicle
  // ──────────────────────────────────────────────────────────────────────
  #createPhysicsBody() {
    const shape = new CANNON.Box(new CANNON.Vec3(1.0, 0.5, 1.8));
    this.body = new CANNON.Body({ mass: VEHICLE.mass, shape });
    this.body.position.set(VEHICLE.spawn.x, VEHICLE.chassisSpawnLift, VEHICLE.spawn.z);
    this.body.linearDamping = VEHICLE.linearDamping;
    this.body.angularDamping = VEHICLE.angularDamping;
    this.body.collisionResponse = true;
    this.physics.world.addBody(this.body);
    this.chassisBody = this.body;
  }

  #createRaycastVehicle() {
    this.raycastVehicle = new CANNON.RaycastVehicle({
      chassisBody: this.body,
      indexRightAxis: 0,
      indexUpAxis: 1,
      indexForwardAxis: 2,
    });

    const wheelOptions = {
      radius: VEHICLE.wheelRadius,
      directionLocal: new CANNON.Vec3(0, -1, 0),
      suspensionStiffness: SUSPENSION.stiffness,
      suspensionRestLength: SUSPENSION.restLength,
      maxSuspensionTravel: SUSPENSION.travel,
      dampingCompression: SUSPENSION.dampingCompression,
      dampingRelaxation: SUSPENSION.dampingRelaxation,
      frictionSlip: 1.0,
      rollInfluence: SUSPENSION.rollInfluence,
      axleLocal: new CANNON.Vec3(1, 0, 0),
      chassisConnectionPointLocal: new CANNON.Vec3(0, 0, 0),
      maxSuspensionForce: 100000,
      customSlidingRotationalSpeed: -30,
      useCustomSlidingRotationalSpeed: true,
    };

    const halfTrack = VEHICLE.trackWidth / 2;
    const halfBase = VEHICLE.wheelBase / 2;
    const connY = VEHICLE.wheelConnectionY;

    // Wheel indices: 0=FL, 1=FR, 2=RL, 3=RR
    this.raycastVehicle.addWheel({
      ...wheelOptions,
      chassisConnectionPointLocal: new CANNON.Vec3(-halfTrack, connY, halfBase),
      isFrontWheel: true,
    });
    this.raycastVehicle.addWheel({
      ...wheelOptions,
      chassisConnectionPointLocal: new CANNON.Vec3(halfTrack, connY, halfBase),
      isFrontWheel: true,
    });
    this.raycastVehicle.addWheel({
      ...wheelOptions,
      chassisConnectionPointLocal: new CANNON.Vec3(-halfTrack, connY, -halfBase),
      isFrontWheel: false,
    });
    this.raycastVehicle.addWheel({
      ...wheelOptions,
      chassisConnectionPointLocal: new CANNON.Vec3(halfTrack, connY, -halfBase),
      isFrontWheel: false,
    });

    this.raycastVehicle.setBrake(0, 0);
    this.raycastVehicle.setBrake(0, 1);
    this.raycastVehicle.setBrake(0, 2);
    this.raycastVehicle.setBrake(0, 3);

    this.physics.world.addBody(this.raycastVehicle);
  }

  #createScratch() {
    this.scratch = {
      quaternion: new THREE.Quaternion(),
      position: new THREE.Vector3(),
      velocity: new CANNON.Vec3(),
      wheelPosition: new THREE.Vector3(),
      wheelQuaternion: new THREE.Quaternion(),
      suspensionForce: new Float32Array(4),
      forward: new THREE.Vector3(),
      right: new THREE.Vector3(),
      up: new THREE.Vector3(),
      matrix: new THREE.Matrix4(),
    };
  }

  // ──────────────────────────────────────────────────────────────────────
  // Visual Wheels, Suspension, Brakes
  // ──────────────────────────────────────────────────────────────────────
  #createVisualWheels() {
    const segments = GRAPHICS.wheelSegments;
    const textures = getTextureLibrary();
    const tireTex = textures.get("tire");
    const rimTex = textures.get("brushedSteel");

    // Tire profile with dynamic PSI bulge
    function createTireProfile(psi = 28) {
      const bulge = psi < 16 ? 0.035 : 0;
      const width = 0.34;
      const half = width / 2 + bulge;
      const radius = 0.50;
      const points = [
        new THREE.Vector2(half, -radius),
        new THREE.Vector2(half, radius),
        new THREE.Vector2(half - 0.02, radius),
        new THREE.Vector2(half - 0.02, -radius),
      ];
      return points;
    }

    const profile = createTireProfile(28).map(p => new THREE.Vector2(p.x, p.y));
    const tireGeo = new THREE.LatheGeometry(profile, segments);
    tireGeo.rotateZ(Math.PI / 2);
    tireGeo.translate(0, 0, 0);

    // Rim geometry
    const rimGeo = new THREE.CylinderGeometry(0.28, 0.28, 0.32, segments, 1, true);
    rimGeo.rotateZ(Math.PI / 2);

    // Rotor
    const rotorGeo = new THREE.CylinderGeometry(0.16, 0.16, 0.018, segments);
    rotorGeo.rotateZ(Math.PI / 2);

    // Caliper bracket
    const caliperGeo = new THREE.BoxGeometry(0.12, 0.14, 0.08);

    this.wheelMeshes = [];
    this.rimMeshes = [];
    this.rotorMeshes = [];
    this.caliperMeshes = [];

    for (let i = 0; i < 4; i++) {
      // Tire
      const tireMesh = new THREE.Mesh(tireGeo, targets.tire);
      tireMesh.castShadow = true;
      tireMesh.receiveShadow = true;
      tireMesh.frustumCulled = false;
      this.wheelRoot.add(tireMesh);
      this.wheelMeshes.push(tireMesh);

      // Rim
      const rimMesh = new THREE.Mesh(rimGeo, targets.rim);
      rimMesh.castShadow = true;
      rimMesh.receiveShadow = true;
      rimMesh.frustumCulled = false;
      this.wheelRoot.add(rimMesh);
      this.rimMeshes.push(rimMesh);

      // Rotor
      const rotorMesh = new THREE.Mesh(rotorGeo, targets.metal);
      rotorMesh.castShadow = true;
      rotorMesh.receiveShadow = true;
      rotorMesh.frustumCulled = false;
      this.wheelRoot.add(rotorMesh);
      this.rotorMeshes.push(rotorMesh);

      // Caliper
      const caliperMesh = new THREE.Mesh(caliperGeo, targets.caliper);
      caliperMesh.castShadow = true;
      caliperMesh.receiveShadow = true;
      caliperMesh.frustumCulled = false;
      this.wheelRoot.add(caliperMesh);
      this.caliperMeshes.push(caliperMesh);
    }

    // Spare tyre on tailgate
    const spareTire = new THREE.Mesh(tireGeo, targets.tire);
    spareTire.castShadow = true;
    spareTire.receiveShadow = true;
    spareTire.frustumCulled = false;
    this.spareMount.add(spareTire);
    this.spareTireMesh = spareTire;

    const spareRim = new THREE.Mesh(rimGeo, targets.rim);
    spareRim.castShadow = true;
    spareRim.receiveShadow = true;
    spareRim.frustumCulled = false;
    this.spareMount.add(spareRim);
    this.spareRimMesh = spareRim;

    // Suspension struts (instanced)
    this.#createSuspensionStruts();
  }

  #createSuspensionStruts() {
    function createCoiloverGeometry() {
      const parts = [];
      const tubeGeo = new THREE.CylinderGeometry(0.035, 0.035, 0.8, 8, 1, true);
      tubeGeo.translate(0, 0.4, 0);
      parts.push({ geometry: tubeGeo, color: 0x3a3d34 });

      const springGeo = new THREE.TubeGeometry(
        new THREE.CatmullRomCurve3([
          new THREE.Vector3(0, 0, 0),
          new THREE.Vector3(0, 0.15, 0.03),
          new THREE.Vector3(0, 0.3, -0.03),
          new THREE.Vector3(0, 0.45, 0.03),
          new THREE.Vector3(0, 0.6, -0.03),
          new THREE.Vector3(0, 0.75, 0),
        ]),
        40, 0.012, 6, false,
      );
      springGeo.translate(0, 0.08, 0);
      parts.push({ geometry: springGeo, color: 0x8a8d84 });

      const topMount = new THREE.CylinderGeometry(0.05, 0.05, 0.06, 8);
      topMount.translate(0, 0.83, 0);
      parts.push({ geometry: topMount, color: 0x3a3d34 });

      const bottomMount = new THREE.CylinderGeometry(0.045, 0.045, 0.05, 8);
      bottomMount.translate(0, -0.02, 0);
      parts.push({ geometry: bottomMount, color: 0x3a3d34 });

      return parts;
    }

    const strutParts = createCoiloverGeometry();
    const strutGeos = strutParts.map(p => p.geometry.clone());
    const mergedStrut = mergeGeometries(strutGeos, true);
    const colors = [];
    const posCount = mergedStrut.attributes.position.count;
    let idx = 0;
    for (const part of strutParts) {
      const c = new THREE.Color(part.color);
      const partCount = part.geometry.attributes.position.count;
      for (let i = 0; i < partCount; i++) colors.push(c.r, c.g, c.b);
    }
    mergedStrut.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));

    this.strutBatch = new THREE.InstancedMesh(mergedStrut, targets.metal, 4);
    this.strutBatch.name = "InstancedCoilovers";
    this.strutBatch.castShadow = true;
    this.strutBatch.receiveShadow = true;
    this.strutBatch.frustumCulled = false;
    this.wheelRoot.add(this.strutBatch);
  }

  #createSolidAxles() {
    const axleGeo = new THREE.CylinderGeometry(0.07, 0.07, 2.2, 8);
    axleGeo.rotateZ(Math.PI / 2);
    this.axleBatch = new THREE.InstancedMesh(axleGeo, targets.metal, 2);
    this.axleBatch.name = "InstancedSolidAxles";
    this.axleBatch.castShadow = false;
    this.axleBatch.receiveShadow = true;
    this.axleBatch.frustumCulled = false;
    this.wheelRoot.add(this.axleBatch);
  }

  // ──────────────────────────────────────────────────────────────────────
  // GLB Override Support
  // ──────────────────────────────────────────────────────────────────────
  async #tryGlbOverride() {
    try {
      const base = import.meta.env.BASE_URL ?? "/";
      const url = `${base}${base.endsWith("/") ? "" : "/"}models/truck.glb`;
      const probe = await fetch(url, { method: "HEAD", cache: "no-store" });
      if (!probe.ok) return;
      const type = probe.headers.get("content-type") ?? "";
      if (type.includes("text/html")) return;

      const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
      const gltf = await new GLTFLoader().loadAsync(url);
      if (this.disposed) return;

      const model = gltf.scene;
      model.updateMatrixWorld(true);
      const bounds = new THREE.Box3().setFromObject(model);
      const size = bounds.getSize(new THREE.Vector3());
      const scale = 4.35 / Math.max(size.x, size.z, 0.001);
      model.scale.setScalar(scale);
      model.updateMatrixWorld(true);

      bounds.setFromObject(model);
      const center = bounds.getCenter(new THREE.Vector3());
      const groundOffset = VEHICLE.wheelLocalY - VEHICLE.wheelRadius;
      model.position.x -= center.x;
      model.position.z -= center.z;
      model.position.y += 0.54 + groundOffset - bounds.min.y;
      model.traverse((child) => {
        if (!child.isMesh) return;
        child.castShadow = true;
        child.receiveShadow = true;
      });

      // Keep the live procedural wheel/axle assemblies; retire only the
      // batched body shell and fixed accessories.
      for (const mesh of this.mergedBatches.values()) mesh.visible = false;
      this.chassisPivot.add(model);
      this.glbModel = model;
    } catch {
      // Optional asset only: a missing or malformed file falls back silently
      // to the fully procedural expedition wagon.
    }
  }

  // ──────────────────────────────────────────────────────────────────────
  // Contact Shadow (undercarriage AO)
  // ──────────────────────────────────────────────────────────────────────
  #createContactShadow() {
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext("2d");
    const gradient = ctx.createRadialGradient(64, 64, 8, 64, 64, 62);
    gradient.addColorStop(0, "rgba(0, 0, 0, 0.55)");
    gradient.addColorStop(0.5, "rgba(0, 0, 0, 0.25)");
    gradient.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 128, 128);

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    this.contactShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        map: texture,
        transparent: true,
        opacity: 0.5,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    this.contactShadow.name = "VehicleContactShadow";
    this.contactShadow.rotation.x = -Math.PI / 2;
    this.contactShadow.renderOrder = 3;
    this.contactShadow.scale.set(3.5, 3.5, 1);
    this.contactShadow.visible = true;
    this.root.add(this.contactShadow);
  }

  // ──────────────────────────────────────────────────────────────────────
  // Public API
  // ──────────────────────────────────────────────────────────────────────
  get body() { return this.body; }
  get position() { return this.body?.position ?? new THREE.Vector3(); }
  get quaternion() { return this.body?.quaternion ?? new THREE.Quaternion(); }

  getWinchOriginWorld() {
    const origin = new CANNON.Vec3(0, 0.35, 2.0);
    const worldOrigin = new CANNON.Vec3();
    this.body.pointToWorldFrame(origin, worldOrigin);
    return new THREE.Vector3(worldOrigin.x, worldOrigin.y, worldOrigin.z);
  }

  resetRunState() {
    this.fuel = RESOURCE.max;
    this.durability = RESOURCE.max;
    this.drivetrain.psi = DRIVETRAIN.psi.default;
    this.drivetrain.setMode(DRIVETRAIN.defaultMode);
    this.drivetrain.frontLocked = false;
    this.drivetrain.rearLocked = false;
  }

  resetUpright(hard = false, pose = null) {
    if (hard) {
      this.body.position.set(VEHICLE.spawn.x, VEHICLE.chassisSpawnLift, VEHICLE.spawn.z);
      this.body.velocity.set(0, 0, 0);
      this.body.angularVelocity.set(0, 0, 0);
      this.body.quaternion.set(0, 0, 0, 1);
      this.raycastVehicle.wheelInfos.forEach((w) => {
        w.suspensionLength = SUSPENSION.restLength;
        w.chassisConnectionPointLocal.set(w.chassisConnectionPointLocal.x, VEHICLE.wheelConnectionY, w.chassisConnectionPointLocal.z);
      });
    } else if (pose) {
      this.body.position.set(pose.x, this.terrain.getHeight(pose.x, pose.z) + 0.5, pose.z);
      this.body.velocity.set(0, 0, 0);
      this.body.angularVelocity.set(0, 0, 0);
      this.body.quaternion.setFromEuler(0, Math.atan2(pose.dirX, pose.dirZ), 0);
    }
    this.physics.resetClock();
    this.fuel = Math.max(this.fuel, 20);
    this.durability = Math.max(this.durability, 50);
  }

  applyService(dt, active) {
    if (!active) return;
    const rate = RESOURCE.serviceRatePerSecond * dt;
    this.fuel = Math.min(RESOURCE.max, this.fuel + rate);
    this.durability = Math.min(RESOURCE.max, this.durability + rate);
  }

  setBodyColor(hex) {
    targets.paint.color.setHex(hex);
    targets.paint.needsUpdate = true;
  }

  toggleHeadlights() {
    this.headlightsOn = !this.headlightsOn;
    this.#updateLights();
    return this.headlightsOn;
  }

  #updateLights() {
    const on = this.headlightsOn;
    for (const mesh of this.headlightMeshes) {
      mesh.material = on ? targets.headlightOn : targets.headlight;
    }
    for (const mesh of this.ledBarMeshes) {
      mesh.material = on ? targets.headlightOn : targets.headlight;
    }
    for (const mesh of this.amberMeshes) {
      mesh.material = on ? targets.headlightOn : targets.headlight;
    }
    if (this.headlightBeam) {
      const enabled = on && this.graphicsTier !== "LOW";
      this.headlightBeam.visible = enabled;
      this.headlightBeam.intensity = enabled ? 55 : 0;
    }
  }

  getSpeedKmh() {
    return Math.abs(this.body.velocity.z) * 3.6;
  }

  // ──────────────────────────────────────────────────────────────────────
  // Per-frame Visual Sync
  // ──────────────────────────────────────────────────────────────────────
  syncVisuals(dt, inputState) {
    if (!this.body || !this.raycastVehicle) return;

    const rv = this.raycastVehicle;
    const wheels = rv.wheelInfos;

    // Chassis transform
    this.chassisPivot.position.copy(this.body.position);
    this.chassisPivot.quaternion.copy(this.body.quaternion);

    // Update visual wheels, rotors, calipers
    for (let i = 0; i < 4; i++) {
      const wheel = wheels[i];
      rv.updateWheelTransform(i);
      const t = wheel.worldTransform;
      const pos = new THREE.Vector3(t.position.x, t.position.y, t.position.z);
      const quat = new THREE.Quaternion(t.quaternion.x, t.quaternion.y, t.quaternion.z, t.quaternion.w);

      this.wheelMeshes[i].position.copy(pos);
      this.wheelMeshes[i].quaternion.copy(quat);
      this.rimMeshes[i].position.copy(pos);
      this.rimMeshes[i].quaternion.copy(quat);
      this.rotorMeshes[i].position.copy(pos);
      this.rotorMeshes[i].quaternion.copy(quat);

      // Caliper stays on axle (doesn't spin with wheel)
      if (this.axleBatch) {
        // Calipers positioned relative to axle
        const axleIdx = i < 2 ? 0 : 1;
        const side = i % 2 === 0 ? -1 : 1;
        this.caliperMeshes[i].position.set(
          side * 1.1,
          pos.y - 0.05,
          pos.z
        );
        this.caliperMeshes[i].quaternion.copy(quat).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,0,1), Math.PI/2));
      }

      // Suspension length for strut scaling
      this.scratch.suspensionForce[i] = wheel.suspensionLength ?? SUSPENSION.restLength;
    }

    // Spare tyre (follows rear body)
    if (this.spareTireMesh && this.spareRimMesh) {
      this.spareMount.position.set(0, 0.6, -1.5);
      this.spareMount.quaternion.copy(this.body.quaternion);
    }

    // Update solid axles
    this.#updateSolidAxles(wheels);
    this.#updateStruts(wheels);

    // Brake / reverse lights
    const braking = inputState.brake > 0.01 && this.getSpeedKmh() > 1;
    const reversing = this.body.velocity.z > 0.1 && inputState.throttle < 0.01;
    for (const mesh of this.tailMeshes) mesh.material = braking ? targets.tailBrake : targets.tail;
    for (const mesh of this.reverseMeshes) mesh.material = reversing ? targets.reverseOn : targets.reverse;

    // Mud accumulation
    this.#updateMudAccumulation(dt, wheels);

    // Contact shadow
    this.#updateContactShadow();

    // Visual lean/pitch
    this.#updateVisualLean(dt, inputState);
  }

  #updateSolidAxles(wheels) {
    if (!this.axleBatch) return;
    for (let axleIndex = 0; axleIndex < 2; axleIndex++) {
      const left = wheels[axleIndex * 2].worldTransform.position;
      const right = wheels[axleIndex * 2 + 1].worldTransform.position;
      const center = new THREE.Vector3().addVectors(left, right).multiplyScalar(0.5);
      const dir = new THREE.Vector3().subVectors(right, left).normalize();
      const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir);
      const matrix = new THREE.Matrix4().compose(center, quat, new THREE.Vector3(2.2, 0.07, 0.07));
      this.axleBatch.setMatrixAt(axleIndex, matrix);
    }
    this.axleBatch.instanceMatrix.needsUpdate = true;
  }

  #updateStruts(wheels) {
    if (!this.strutBatch) return;
    for (let i = 0; i < 4; i++) {
      const wheel = wheels[i];
      const upper = this.#getStrutUpperMount(i);
      const lower = new THREE.Vector3(
        wheel.worldTransform.position.x,
        wheel.worldTransform.position.y,
        wheel.worldTransform.position.z,
      );
      const direction = new THREE.Vector3().subVectors(upper, lower).normalize();
      const length = upper.distanceTo(lower);
      const midpoint = new THREE.Vector3().addVectors(upper, lower).multiplyScalar(0.5);
      const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
      const matrix = new THREE.Matrix4().compose(midpoint, quat, new THREE.Vector3(1, length, 1));
      this.strutBatch.setMatrixAt(i, matrix);
    }
    this.strutBatch.instanceMatrix.needsUpdate = true;
  }

  #getStrutUpperMount(index) {
    const halfTrack = VEHICLE.trackWidth / 2;
    const halfBase = VEHICLE.wheelBase / 2;
    const side = index % 2 === 0 ? -1 : 1;
    const front = index < 2;
    return new THREE.Vector3(
      side * halfTrack,
      0.45,
      front ? halfBase : -halfBase,
    ).applyMatrix4(this.chassisPivot.matrixWorld);
  }

  #updateMudAccumulation(dt, wheels) {
    const drivetrain = this.drivetrain;
    if (!wheels || !drivetrain) return;

    let maxMud = 0;
    for (let i = 0; i < 4; i++) {
      const wheel = wheels[i];
      const surface = drivetrain.wheelSurface?.[i];
      if (!wheel?.isInContact || !surface) {
        this.mudFactors[i] = damp(this.mudFactors[i], 0, 2, dt);
      } else {
        let targetMud = 0;
        if (surface.surfaceType === "MUD") targetMud = 1.0;
        else if (surface.surfaceType === "WATER") targetMud = 0;
        else if (surface.surfaceType === "DIRT") targetMud = 0.15;
        else if (surface.surfaceType === "ROCK") targetMud = 0.05;
        this.mudFactors[i] = damp(this.mudFactors[i], targetMud, 3, dt);
      }
      maxMud = Math.max(maxMud, this.mudFactors[i]);
    }

    // Wheel mud (instanced)
    if (this.wheelMudBatch) {
      for (let i = 0; i < 4; i++) {
        const matrix = new THREE.Matrix4();
        const wheel = wheels[i];
        const pos = new THREE.Vector3(wheel.worldTransform.position.x, wheel.worldTransform.position.y, wheel.worldTransform.position.z);
        const quat = new THREE.Quaternion(wheel.worldTransform.quaternion.x, wheel.worldTransform.quaternion.y, wheel.worldTransform.quaternion.z, wheel.worldTransform.quaternion.w);
        matrix.compose(pos, quat, new THREE.Vector3(1, 1, this.mudFactors[i] * 0.8 + 0.2));
        this.wheelMudBatch.setMatrixAt(i, matrix);
      }
      this.wheelMudBatch.instanceMatrix.needsUpdate = true;
      this.wheelMudBatch.visible = maxMud > 0.05;
    }

    // Body mud
    if (this.bodyMudMesh) {
      this.bodyMudMesh.visible = maxMud > 0.2;
      this.bodyMudMesh.material.opacity = 0.7 * maxMud;
    }
  }

  #updateContactShadow() {
    if (!this.contactShadow || !this.terrain) return;
    const position = this.body.position;
    const groundY = this.terrain.getHeight(position.x, position.z);
    const hover = Math.max(0, position.y - groundY - 0.9);
    this.contactShadow.position.set(
      position.x,
      groundY + 0.05,
      position.z,
    );
    this.contactShadow.material.opacity = 0.5 * (1 - Math.min(hover / 3, 0.7));
    const scale = 3.5 + Math.min(hover, 3) * 0.3;
    this.contactShadow.scale.set(scale, scale, 1);
  }

  #updateVisualLean(dt, inputState) {
    const targetLean = -inputState.steer * VEHICLE.visualLean;
    const targetPitch = inputState.throttle > inputState.brake ? VEHICLE.visualPitch : -VEHICLE.visualPitch * 0.5;
    this.chassisPivot.rotation.z = damp(this.chassisPivot.rotation.z, targetLean, 5, dt);
    this.chassisPivot.rotation.x = damp(this.chassisPivot.rotation.x, targetPitch, 5, dt);
  }

  // ──────────────────────────────────────────────────────────────────────
  // Fixed-step Physics Update
  // ──────────────────────────────────────────────────────────────────────
  fixedUpdate(fixedDt, inputState) {
    this.drivetrain.update(fixedDt, inputState);
    this.#applyEngineForces(fixedDt, inputState);
    this.#applyBraking(fixedDt, inputState);
    this.#applyHandbrake(fixedDt, inputState);
    this.#updateCondition(fixedDt, inputState);
  }

  #applyEngineForces(fixedDt, inputState) {
    const rv = this.raycastVehicle;
    const mode = this.drivetrain.modeConfig;
    const speedKmh = this.getSpeedKmh();
    const speedRatio = speedKmh / Math.max(mode.topSpeedKmh, 1);

    let engineForce = 0;
    if (inputState.throttle > 0.01) {
      const torque = this.drivetrain.getTorqueAtSpeedRatio(speedRatio);
      engineForce = inputState.throttle * torque * mode.torqueMultiplier * DRIVETRAIN.baseAcceleration * this.body.mass;
    }

    const handbrakeAmount = clamp(inputState.handbrake ?? 0, 0, 1);
    engineForce *= 1 - handbrakeAmount * DRIVETRAIN.handbrakeDriveCut;

    const frontForce = mode.frontDrive ? engineForce * 0.5 : 0;
    const rearForce = engineForce * (mode.frontDrive ? 0.5 : 1.0);

    this.drivetrain.distributeAxle(rv.wheelInfos, 0, 1, frontForce, this.drivetrain.frontLocked);
    this.drivetrain.distributeAxle(rv.wheelInfos, 2, 3, rearForce, this.drivetrain.rearLocked);

    for (let i = 0; i < 4; i++) {
      rv.wheelInfos[i].engineForce = this.drivetrain.wheelForce[i] ?? 0;
    }
  }

  #applyBraking(fixedDt, inputState) {
    const rv = this.raycastVehicle;
    const serviceBrake = inputState.brake > 0.01 && this.getSpeedKmh() > 1;
    const brakeImpulse = serviceBrake
      ? (this.body.mass * DRIVETRAIN.brakeDeceleration * fixedDt * inputState.brake) / 4
      : 0;

    for (let i = 0; i < 4; i++) {
      rv.wheelInfos[i].brake = brakeImpulse;
    }
  }

  #applyHandbrake(fixedDt, inputState) {
    const rv = this.raycastVehicle;
    const handbrakeAmount = clamp(inputState.handbrake ?? 0, 0, 1);
    if (handbrakeAmount > 0) {
      const impulse = (this.body.mass * DRIVETRAIN.handbrakeDeceleration * fixedDt * handbrakeAmount) / 2;
      rv.wheelInfos[2].brake = Math.max(rv.wheelInfos[2].brake, impulse);
      rv.wheelInfos[3].brake = Math.max(rv.wheelInfos[3].brake, impulse);
    }
  }

  #updateCondition(dt, inputState) {
    if (this.fuel > 0) {
      const torqueMultiplier = this.drivetrain.modeConfig.torqueMultiplier;
      const load = 1 + (torqueMultiplier - 1) * RESOURCE.drivetrainLoadScale;
      const burn = RESOURCE.idleFuelBurnPerSecond + inputState.throttle * RESOURCE.throttleFuelBurnPerSecond * load;
      this.fuel = Math.max(0, this.fuel - burn * dt);
    }

    if (this.drivetrain.roofSubmerged) {
      this.durability = Math.max(0, this.durability - RESOURCE.roofDamagePerSecond * dt);
    }
  }

  #handleCollision(event) {
    const contact = event.contact;
    if (!contact?.getImpactVelocityAlongNormal) return;
    const impact = Math.abs(contact.getImpactVelocityAlongNormal());
    const damage = Math.min(
      RESOURCE.impactDamageMax,
      (impact - RESOURCE.impactVelocityThreshold) * RESOURCE.impactDamageScale,
    );
    if (damage <= 0) return;
    this.durability = Math.max(0, this.durability - damage);
    this.onImpact?.(impact, damage);
  }

  addFuel(amount) {
    this.fuel = Math.min(RESOURCE.max, this.fuel + amount);
  }

  repair(amount) {
    this.durability = Math.min(RESOURCE.max, this.durability + amount);
  }

  // ──────────────────────────────────────────────────────────────────────
  // Graphics Quality
  // ──────────────────────────────────────────────────────────────────────
  applyGraphicsQuality(tier) {
    this.graphicsTier = tier;
    const preset = getGraphicsPreset(tier);

    // Hide/show interior, calipers, headlight beam per tier
    const showDetail = tier !== "LOW";
    for (const mesh of [this.bodyMudMesh]) {
      if (mesh) mesh.visible = showDetail;
    }
    for (const mesh of this.caliperMeshes) {
      mesh.visible = showDetail;
    }
    if (this.headlightBeam) {
      this.headlightBeam.visible = this.headlightsOn && showDetail;
    }

    // Update material envMapIntensity
    const envIntensity = preset.envIntensity ?? GRAPHICS.envIntensity;
    targets.paint.envMapIntensity = envIntensity * 1.3;
    targets.glass.envMapIntensity = envIntensity * 1.35;
    targets.rim.envMapIntensity = envIntensity * 1.25;
    targets.metal.envMapIntensity = envIntensity * 0.8;
    targets.trim.envMapIntensity = envIntensity * 0.35;

    // Update paint clearcoat for ULTRA
    if (tier === "ULTRA") {
      targets.paint.clearcoat = 0.9;
      targets.paint.clearcoatRoughness = 0.12;
    } else {
      targets.paint.clearcoat = 0.85;
      targets.paint.clearcoatRoughness = 0.14;
    }
  }

  // ──────────────────────────────────────────────────────────────────────
  // Disposal
  // ──────────────────────────────────────────────────────────────────────
  dispose() {
    this.disposed = true;
    this.physics.world.removeBody(this.body);
    this.physics.world.removeBody(this.raycastVehicle);
    this.root.removeFromParent();
    for (const mesh of this.mergedBatches.values()) {
      mesh.geometry.dispose();
    }
    if (this.contactShadow) {
      this.contactShadow.geometry.dispose();
      this.contactShadow.material.dispose();
    }
    if (this.glbModel) {
      this.glbModel.traverse((child) => {
        if (child.isMesh) {
          child.geometry?.dispose();
          child.material?.dispose();
        }
      });
    }
  }
}