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
      clearcoat: 0.75,
      clearcoatRoughness: 0.18,
      envMap: environment,
      envMapIntensity: 0.9,
      vertexColors: true,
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
      bumpMap: brushedSteelTex?.bumpMap ?? null,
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
      bumpMap: tireTex?.bumpMap ?? null,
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
      bumpMap: mudSplatterTex?.bumpMap ?? null,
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
      bumpMap: mudSplatterTex?.bumpMap ?? null,
      roughnessMap: mudSplatterTex?.roughnessMap ?? null,
      transparent: true,
      opacity: 0.8,
      alphaTest: 0.15,
      depthWrite: false,
    }),
  };
  targets.mud.userData.renderOrder = 5;
  targets.mudBody.userData.renderOrder = 5;
  targets.rim.userData.bakeColor = new THREE.Color(COLORS.rim);
  for (const target of Object.values(targets)) target.userData.batchTarget = true;

  const paintSource = (color, factor) => {
    const material = new THREE.MeshStandardMaterial({ color });
    material.userData.family = "paint";
    material.userData.paintFactor = factor;
    return material;
  };

  return {
    targets,
    paint: targets.paint,
    body: paintSource(COLORS.body, 1),
    bodyDark: paintSource(COLORS.bodyDark, 0.76),
    roof: paintSource(COLORS.roof, 1.14),
    trim: sourceMaterial("trim", COLORS.trim, { roughness: 0.8 }),
    frame: sourceMaterial("trim", COLORS.framework, { roughness: 0.86 }),
    charcoalTrim: sourceMaterial("trim", 0x1e2220, {
      roughness: 0.5,
      metalness: 0.15,
    }),
    steel: sourceMaterial("metal", COLORS.steel, { roughness: 0.46 }),
    chrome: sourceMaterial("metal", 0x9b9b90, { roughness: 0.22 }),
    hub: sourceMaterial("metal", COLORS.hub, { roughness: 0.42 }),
    canvas: sourceMaterial("trim", COLORS.canvas, { roughness: 0.92 }),
    gearTan: sourceMaterial("trim", COLORS.gearTan, { roughness: 0.82 }),
    jerryRed: sourceMaterial("trim", COLORS.jerryRed, { roughness: 0.62 }),
    jerryYellow: sourceMaterial("trim", COLORS.jerryYellow, {
      roughness: 0.62,
    }),
    plate: sourceMaterial("trim", 0xd8d7ca, { roughness: 0.55 }),
    amber: sourceMaterial("trim", COLORS.amberLight, { roughness: 0.35 }),
    interiorPlastic: sourceMaterial("interior", 0x24211d, {
      roughness: 0.85,
    }),
    interiorMetal: sourceMaterial("interior", 0x4a4a48, {
      roughness: 0.45,
      metalness: 0.4,
    }),
    seatFabric: sourceMaterial("interior", 0x544636, { roughness: 0.9 }),
    glass: targets.glass,
    glassDark: targets.glass,
    headlight: targets.headlight,
    headlightOn: targets.headlightOn,
    tail: targets.tail,
    tailBrake: targets.tailBrake,
    reverse: targets.reverse,
    reverseOn: targets.reverseOn,
    tire: targets.tire,
    rim: targets.rim,
    mudSplatter: targets.mud,
    mudBody: targets.mudBody,
  };
}

function addMesh(parent, geometry, material, castShadow = true) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function addBox(parent, material, size, position, rotation = null) {
  const mesh = addMesh(
    parent,
    new THREE.BoxGeometry(size[0], size[1], size[2]),
    material,
  );
  mesh.position.set(position[0], position[1], position[2]);
  if (rotation) mesh.rotation.set(rotation[0], rotation[1], rotation[2]);
  return mesh;
}

function addCylinder(parent, material, radius, height, position, rotation, segments = 12) {
  const mesh = addMesh(
    parent,
    new THREE.CylinderGeometry(radius, radius, height, segments),
    material,
  );
  mesh.position.set(position[0], position[1], position[2]);
  if (rotation) mesh.rotation.set(rotation[0], rotation[1], rotation[2]);
  return mesh;
}

function addTorus(
  parent,
  material,
  radius,
  tube,
  position,
  rotation = null,
  arc = Math.PI * 2,
  radialSegments = 6,
  tubularSegments = 22,
) {
  const mesh = addMesh(
    parent,
    new THREE.TorusGeometry(radius, tube, radialSegments, tubularSegments, arc),
    material,
  );
  mesh.position.set(position[0], position[1], position[2]);
  if (rotation) mesh.rotation.set(rotation[0], rotation[1], rotation[2]);
  return mesh;
}

function addBall(parent, material, radius, position, segments = 8) {
  const mesh = addMesh(
    parent,
    new THREE.SphereGeometry(radius, segments, Math.max(6, segments - 2)),
    material,
  );
  mesh.position.set(position[0], position[1], position[2]);
  return mesh;
}

function addStrut(parent, material, from, to, radius = 0.03, segments = 8) {
  const start = new THREE.Vector3(from[0], from[1], from[2]);
  const end = new THREE.Vector3(to[0], to[1], to[2]);
  const delta = end.clone().sub(start);
  const length = delta.length();
  if (length < 0.001) return null;

  const mesh = addMesh(
    parent,
    new THREE.CylinderGeometry(radius, radius, length, segments),
    material,
  );
  mesh.position.copy(start).addScaledVector(delta, 0.5);
  mesh.quaternion.setFromUnitVectors(STRUT_UP, delta.normalize());
  return mesh;
}

function addBeamBox(parent, material, size, from, to) {
  const start = new THREE.Vector3(from[0], from[1], from[2]);
  const end = new THREE.Vector3(to[0], to[1], to[2]);
  const delta = end.clone().sub(start);
  const length = delta.length();
  if (length < 0.001) return null;
  const mesh = addMesh(
    parent,
    new THREE.BoxGeometry(size[0], size[1], length),
    material,
  );
  mesh.position.copy(start).addScaledVector(delta, 0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), delta.normalize());
  return mesh;
}

function cylinderAlongX(radius, width, segments, openEnded = false) {
  const geo = new THREE.CylinderGeometry(radius, radius, width, segments, 1, openEnded);
  geo.rotateZ(Math.PI / 2);
  return geo;
}

/**
 * Trapezoidal side glass pane lying in the YZ plane. The leading edge leans
 * back with the A-pillar while the trailing edge stays parallel to the
 * B/C/D pillar, so every pane is truly flush and the six window bays read as
 * one continuous greenhouse. Position/normal/uv are always present, which
 * keeps the merged glass batch attribute-compatible.
 */
function createSideGlassGeometry(side, yLow, yHigh, zFrontLow, zFrontHigh, zRear) {
  const x = side * 0.795;
  const positions = [
    x, yLow, zFrontLow,
    x, yLow, zRear,
    x, yHigh, zRear,
    x, yHigh, zFrontHigh,
  ];
  const normals = [
    side, 0, 0,
    side, 0, 0,
    side, 0, 0,
    side, 0, 0,
  ];
  const uvs = [0, 0, 1, 0, 1, 1, 0, 1];
  const indices = side > 0 ? [0, 2, 1, 0, 3, 2] : [0, 1, 2, 0, 2, 3];
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  return geometry;
}

function createWheelWellLiner(side, radius = 0.57, width = 0.44) {
  const geometry = new THREE.CylinderGeometry(
    radius,
    radius,
    width,
    16,
    1,
    true,
    0,
    Math.PI,
  );
  geometry.rotateZ(Math.PI / 2);
  // The liner is only ever seen from inside the wheel opening, so point the
  // faces inward. Without this the open cylinder backface-culls and the arch
  // reads straight through to the trail.
  return invertGeometryNormals(geometry);
}

function invertGeometryNormals(geometry) {
  const normal = geometry.attributes.normal;
  if (normal) {
    for (let i = 0; i < normal.count; i += 1) {
      normal.setXYZ(
        i,
        -normal.getX(i),
        -normal.getY(i),
        -normal.getZ(i),
      );
    }
    normal.needsUpdate = true;
  }
  const index = geometry.index;
  if (index) {
    const array = index.array;
    for (let i = 0; i < array.length; i += 3) {
      const swap = array[i];
      array[i] = array[i + 2];
      array[i + 2] = swap;
    }
    index.needsUpdate = true;
  }
  return geometry;
}

function createWheelWellCap(side, radius = 0.585) {
  const geometry = new THREE.CircleGeometry(radius, 16, 0, Math.PI);
  geometry.rotateY((side * Math.PI) / 2);
  return geometry;
}

/**
 * Wide matte arch flare: a half-annulus band extruded from the body side to
 * the tyre shoulder. The band stops at the sill line (0.35 m above the wheel
 * centre) so it reads as a fender eyebrow rather than a full fender skirt.
 */
function createArchFlareGeometry(side, inner = 0.6, outer = 0.69, depth = 0.27) {
  const sillRise = 0.35;
  const outerStart = Math.asin(sillRise / outer);
  const innerStart = Math.asin(sillRise / inner);
  const shape = new THREE.Shape();
  shape.absarc(0, 0, outer, outerStart, Math.PI - outerStart, false);
  shape.lineTo(-Math.cos(innerStart) * inner, sillRise);
  shape.absarc(0, 0, inner, Math.PI - innerStart, innerStart, true);
  shape.closePath();

  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.006,
    bevelSegments: 1,
    curveSegments: 18,
  });
  if (side > 0) {
    geometry.rotateY(-Math.PI / 2);
    geometry.translate(0.9 + depth, 0, 0);
  } else {
    geometry.rotateY(Math.PI / 2);
    geometry.translate(-0.9 - depth, 0, 0);
  }
  return geometry;
}

/**
 * Phase 3 shadow budget. After batching, only the painted shell casts a
 * directional shadow. That keeps the rig's shadow contribution at one draw on
 * every tier while still grounding the truck in AUTO/HIGH.
 */
function applyShadowBudget(vehicle) {
  for (const mesh of vehicle.mergedBatches.values()) {
    mesh.castShadow = false;
  }
  const paintBatch = vehicle.mergedBatches.get(vehicle.materials.targets.paint);
  if (paintBatch) paintBatch.castShadow = true;
}

function flattenIndex(geometry) {
  if (!geometry.index) return geometry;
  const flat = geometry.toNonIndexed();
  geometry.dispose();
  return flat;
}

function bakeColor(geometry, color) {
  const count = geometry.attributes.position.count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    colors[i * 3] = color.r;
    colors[i * 3 + 1] = color.g;
    colors[i * 3 + 2] = color.b;
  }
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return geometry;
}

/**
 * Build a single vertex-coloured geometry from a list of { geometry, color }
 * parts. Used by the instanced wheels, axles and suspension struts so each
 * moving assembly costs one draw regardless of its detail count.
 */
function mergeColoredParts(parts) {
  const geometries = parts.map(({ geometry, color }) => {
    const flat = flattenIndex(geometry);
    return bakeColor(flat, color instanceof THREE.Color ? color : new THREE.Color(color));
  });
  const merged = mergeGeometries(geometries, false);
  for (const geometry of geometries) geometry.dispose();
  return merged;
}

function mergePlainParts(parts) {
  const geometries = parts.map((geometry) => flattenIndex(geometry));
  const merged = mergeGeometries(geometries, false);
  for (const geometry of geometries) geometry.dispose();
  return merged;
}

/**
 * Collapse every static mesh below `root` into one mesh per material family.
 * Source colours are baked into vertex colours, which is what lets painted
 * panels, trim, steel, interior and gear share a handful of draws while still
 * keeping their individual tints. Transparent glass and mud are merged too;
 * only their depth-sorted passes remain separate.
 */
function mergeVisualTree(root, targets) {
  root.updateMatrixWorld(true);
  const rootInverse = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const batches = new Map();
  const sources = [];
  const instanceMatrix = new THREE.Matrix4();

  const targetFor = (material) => {
    const family = material?.userData?.family;
    return (family && targets[family]) || material;
  };

  const bake = (sourceGeometry, matrix, sourceMaterial, targetMaterial) => {
    let geometry = sourceGeometry.clone().applyMatrix4(matrix);
    if (geometry.index) {
      const flat = geometry.toNonIndexed();
      geometry.dispose();
      geometry = flat;
    }
    if (targetMaterial.vertexColors) {
      const isPaint = sourceMaterial.userData?.family === "paint";
      const factor = sourceMaterial.userData?.paintFactor ?? 1;
      const count = geometry.attributes.position.count;
      const colors = new Float32Array(count * 3);
      const color = sourceMaterial.userData?.bakeColor ?? sourceMaterial.color;
      for (let i = 0; i < count; i += 1) {
        colors[i * 3] = isPaint ? factor : color.r;
        colors[i * 3 + 1] = isPaint ? factor : color.g;
        colors[i * 3 + 2] = isPaint ? factor : color.b;
      }
      geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    }
    return geometry;
  };

  root.traverse((child) => {
    if (!child.isMesh) return;
    if (child.userData.skipMerge) return;
    const targetMaterial = targetFor(child.material);
    const matrix = new THREE.Matrix4().multiplyMatrices(
      rootInverse,
      child.matrixWorld,
    );
    if (child.isInstancedMesh) {
      for (let i = 0; i < child.count; i += 1) {
        child.getMatrixAt(i, instanceMatrix);
        const instanceRoot = new THREE.Matrix4().multiplyMatrices(
          matrix,
          instanceMatrix,
        );
        const geometry = bake(
          child.geometry,
          instanceRoot,
          child.material,
          targetMaterial,
        );
        let batch = batches.get(targetMaterial);
        if (!batch) {
          batch = { geometries: [], castShadow: false, receiveShadow: false };
          batches.set(targetMaterial, batch);
        }
        batch.geometries.push(geometry);
        batch.castShadow = batch.castShadow || child.castShadow;
        batch.receiveShadow = batch.receiveShadow || child.receiveShadow;
      }
    } else {
      const geometry = bake(
        child.geometry,
        matrix,
        child.material,
        targetMaterial,
      );
      let batch = batches.get(targetMaterial);
      if (!batch) {
        batch = { geometries: [], castShadow: false, receiveShadow: false };
        batches.set(targetMaterial, batch);
      }
      batch.geometries.push(geometry);
      batch.castShadow = batch.castShadow || child.castShadow;
      batch.receiveShadow = batch.receiveShadow || child.receiveShadow;
    }
    sources.push(child);
  });

  for (const child of sources) {
    child.removeFromParent();
    if (child.isInstancedMesh) child.dispose();
    else child.geometry.dispose();
  }

  const mergedMeshes = new Map();
  let index = 0;
  for (const [material, batch] of batches) {
    const geometry = mergeGeometries(batch.geometries, false);
    for (const source of batch.geometries) source.dispose();
    if (!geometry) continue;
    geometry.computeBoundingSphere();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `${root.name}Batched${index}`;
    mesh.castShadow = material.transparent ? false : batch.castShadow;
    mesh.receiveShadow = batch.receiveShadow;
    mesh.renderOrder = material.userData?.renderOrder ?? 0;
    root.add(mesh);
    mergedMeshes.set(material, mesh);
    index += 1;
  }
  return mergedMeshes;
}

// ─── Procedural Geometry Builders ───

function createBeveledBodyProfile() {
  const shape = new THREE.Shape();
  // Side profile: starts at rear bumper, goes up to tailgate, roof, windshield, hood, front bumper
  shape.moveTo(2.1, 0.2);   // rear bottom
  shape.lineTo(2.1, 0.5);   // rear bumper up
  shape.lineTo(1.8, 0.5);   // tailgate inset
  shape.lineTo(1.8, 1.45);  // tailgate up to roof
  shape.lineTo(-1.3, 1.45); // roof forward
  shape.lineTo(-1.5, 1.3);  // windshield rake
  shape.lineTo(-1.8, 1.3);  // cowl
  shape.lineTo(-2.0, 0.85); // hood front
  shape.lineTo(-2.1, 0.85); // hood nose
  shape.lineTo(-2.1, 0.25); // front bumper down
  shape.lineTo(-1.9, 0.25); // front bumper inset
  shape.lineTo(-1.9, 0.6);  // grille up
  shape.lineTo(2.1, 0.6);   // along rocker
  shape.closePath();
  return shape;
}

function createBeveledCabinProfile() {
  const shape = new THREE.Shape();
  shape.moveTo(1.8, 0.5);   // B-pillar base
  shape.lineTo(1.8, 1.45);  // rear roof
  shape.lineTo(-1.3, 1.45); // roof front
  shape.lineTo(-1.5, 1.3);  // windshield
  shape.lineTo(-1.3, 0.5);  // A-pillar
  shape.closePath();
  return shape;
}

function createOverfenderArc(isFront, side) {
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(side * 0.9, 0.2, isFront ? -1.4 : 1.4),
    new THREE.Vector3(side * 1.1, 0.3, isFront ? -1.3 : 1.3),
    new THREE.Vector3(side * 1.25, 0.35, isFront ? -1.15 : 1.15),
    new THREE.Vector3(side * 1.3, 0.32, isFront ? -1.0 : 1.0),
    new THREE.Vector3(side * 1.25, 0.25, isFront ? -0.85 : 0.85),
    new THREE.Vector3(side * 1.1, 0.2, isFront ? -0.7 : 0.7),
  ]);
  return curve;
}

function createTireProfile(psi = 28) {
  const radius = VISUAL_WHEEL_RADIUS;
  const width = VISUAL_WHEEL_WIDTH;
  const bulge = psi < 16 ? 0.035 : 0;
  const half = width / 2 + bulge;
  const bead = 0.3;
  const outer = radius - 0.055;

  // Symmetric cross-section around the wheel centreline. LatheGeometry then
  // revolves it around Y; the caller rotates the result onto the X axle.
  return [
    new THREE.Vector2(bead, -width / 2),
    new THREE.Vector2(bead + 0.02, -half + 0.015),
    new THREE.Vector2(outer, -half - 0.015),
    new THREE.Vector2(radius - 0.018, -half + 0.01),
    new THREE.Vector2(radius, -half + 0.07),
    new THREE.Vector2(radius, half - 0.07),
    new THREE.Vector2(radius - 0.018, half - 0.01),
    new THREE.Vector2(outer, half + 0.015),
    new THREE.Vector2(bead + 0.02, half - 0.015),
    new THREE.Vector2(bead, width / 2),
  ];
}

const X_AXIS = new THREE.Vector3(1, 0, 0);
// Art-spec wheel size (39" tyre, 13.4" wide) while Cannon keeps the locked
// 0.48 m / 0.38 m collision values. The tiny radius overlap is absorbed by the
// tyre's visual sink into the trail.
const VISUAL_WHEEL_RADIUS = 0.5;
const VISUAL_WHEEL_WIDTH = 0.34;

function createWheelTireGeometry() {
  const width = VISUAL_WHEEL_WIDTH;
  const radius = VISUAL_WHEEL_RADIUS;
  const lathe = new THREE.LatheGeometry(
    createTireProfile(28),
    GRAPHICS.wheelSegments,
  );
  const parts = [lathe];
  for (const side of [-1, 1]) {
    const beadRing = new THREE.TorusGeometry(
      0.365,
      0.022,
      6,
      GRAPHICS.wheelSegments,
    );
    beadRing.rotateX(Math.PI / 2);
    beadRing.translate(0, side * (width / 2 - 0.002), 0);
    parts.push(beadRing);
  }
  // Exactly 20 staggered tread blocks: ten per side, alternating shoulder
  // rows as the wheel rolls. The boxes are the visible 3D lugs; the canvas
  // texture supplies the fine rubber grain between them.
  const lugCount = 20;
  const lugRadius = radius - 0.032;
  for (let i = 0; i < lugCount; i += 1) {
    const angle = (i / lugCount) * Math.PI * 2;
    const side = i % 2 === 0 ? 1 : -1;
    const lug = new THREE.BoxGeometry(0.096, width * 0.34, 0.155);
    const helper = new THREE.Object3D();
    helper.position.set(
      Math.cos(angle) * lugRadius,
      side * width * 0.21,
      Math.sin(angle) * lugRadius,
    );
    helper.rotation.y = -angle;
    helper.rotation.z = side * 0.12;
    helper.updateMatrix();
    lug.applyMatrix4(helper.matrix);
    parts.push(lug);
  }
  const merged = mergePlainParts(parts);
  merged.rotateZ(Math.PI / 2);
  return merged;
}

function createWheelRimGeometry() {
  const width = VISUAL_WHEEL_WIDTH;
  const segments = Math.max(10, GRAPHICS.wheelSegments);
  const rimColor = new THREE.Color(COLORS.rim);
  const chrome = new THREE.Color(0x9b9b90);
  const dark = new THREE.Color(0x2b2e31);
  const parts = [];

  const barrel = new THREE.CylinderGeometry(
    0.292,
    0.292,
    width + 0.004,
    segments,
    1,
    true,
  );
  barrel.rotateZ(Math.PI / 2);
  parts.push({ geometry: barrel, color: rimColor });

  for (const face of [-1, 1]) {
    // Recessed spoke face + outer beadlock lip = deep-dish gunmetal wheel.
    const faceX = face * width * 0.29;
    const lipX = face * (width / 2 + 0.004);

    for (let i = 0; i < 6; i += 1) {
      const angle = (i / 6) * Math.PI * 2;
      const spoke = new THREE.BoxGeometry(0.045, 0.286, 0.07);
      const helper = new THREE.Object3D();
      helper.position.set(
        faceX + face * 0.012,
        Math.cos(angle) * 0.145,
        Math.sin(angle) * 0.145,
      );
      helper.rotation.x = angle;
      helper.updateMatrix();
      spoke.applyMatrix4(helper.matrix);
      parts.push({ geometry: spoke, color: rimColor });
    }

    const lip = new THREE.TorusGeometry(0.286, 0.017, 6, segments);
    lip.rotateY(Math.PI / 2);
    lip.translate(lipX, 0, 0);
    parts.push({ geometry: lip, color: rimColor });

    const machinedRing = new THREE.TorusGeometry(0.262, 0.012, 5, segments);
    machinedRing.rotateY(Math.PI / 2);
    machinedRing.translate(faceX + face * 0.028, 0, 0);
    parts.push({ geometry: machinedRing, color: chrome });

    // 12 beadlock bolts around the outer ring.
    for (let i = 0; i < 12; i += 1) {
      const angle = (i / 12) * Math.PI * 2;
      const bolt = new THREE.CylinderGeometry(0.011, 0.011, 0.024, 6);
      bolt.rotateZ(Math.PI / 2);
      bolt.translate(
        faceX + face * 0.038,
        Math.cos(angle) * 0.238,
        Math.sin(angle) * 0.238,
      );
      parts.push({ geometry: bolt, color: chrome });
    }

    // Six lug nuts on the locking hub.
    for (let i = 0; i < 6; i += 1) {
      const angle = (i / 6) * Math.PI * 2 + Math.PI / 6;
      const nut = new THREE.CylinderGeometry(0.017, 0.017, 0.026, 6);
      nut.rotateZ(Math.PI / 2);
      nut.translate(
        faceX + face * 0.034,
        Math.cos(angle) * 0.12,
        Math.sin(angle) * 0.12,
      );
      parts.push({ geometry: nut, color: chrome });
    }

    const cap = new THREE.CylinderGeometry(0.072, 0.072, 0.046, 12);
    cap.rotateZ(Math.PI / 2);
    cap.translate(faceX + face * 0.028, 0, 0);
    parts.push({ geometry: cap, color: chrome });

    // Locking-hub cross (the compact 4x4 selector on the centre cap).
    for (let i = 0; i < 4; i += 1) {
      const angle = (i / 4) * Math.PI * 2;
      const key = new THREE.BoxGeometry(0.016, 0.07, 0.018);
      const helper = new THREE.Object3D();
      helper.position.set(
        faceX + face * 0.054,
        Math.cos(angle) * 0.034,
        Math.sin(angle) * 0.034,
      );
      helper.rotation.x = angle;
      helper.updateMatrix();
      key.applyMatrix4(helper.matrix);
      parts.push({ geometry: key, color: dark });
    }
  }

  // Ventilated rotor with dark cooling slots, tucked inside the barrel.
  const rotor = new THREE.CylinderGeometry(0.19, 0.19, 0.026, 18);
  rotor.rotateZ(Math.PI / 2);
  parts.push({ geometry: rotor, color: dark });
  for (let i = 0; i < 10; i += 1) {
    const angle = (i / 10) * Math.PI * 2;
    const slot = new THREE.BoxGeometry(0.03, 0.11, 0.012);
    const helper = new THREE.Object3D();
    helper.position.set(
      0.028,
      Math.cos(angle) * 0.135,
      Math.sin(angle) * 0.135,
    );
    helper.rotation.x = angle;
    helper.updateMatrix();
    slot.applyMatrix4(helper.matrix);
    parts.push({ geometry: slot, color: dark });
  }

  return mergeColoredParts(parts);
}

function createWheelMudGeometry() {
  const profile = createTireProfile(28).map(
    (point) => new THREE.Vector2(point.x + 0.012, point.y * 1.05),
  );
  const geometry = new THREE.LatheGeometry(profile, GRAPHICS.wheelSegments);
  geometry.rotateZ(Math.PI / 2);
  return geometry;
}

function createAxleGeometry() {
  const half = VEHICLE.trackWidth / 2 - 0.08;
  const steel = new THREE.Color(COLORS.steel);
  const chrome = new THREE.Color(0x9b9b90);
  const dark = new THREE.Color(0x30343a);
  const parts = [];

  const tube = new THREE.CylinderGeometry(0.062, 0.062, half * 2, 10);
  tube.rotateZ(Math.PI / 2);
  parts.push({ geometry: tube, color: steel });

  const diff = new THREE.SphereGeometry(0.185, 12, 10);
  diff.scale(1.05, 0.86, 0.86);
  diff.translate(0.12, 0, 0);
  parts.push({ geometry: diff, color: dark });

  const cover = new THREE.CylinderGeometry(0.135, 0.135, 0.06, 12);
  cover.rotateZ(Math.PI / 2);
  cover.translate(0.12, 0, 0);
  parts.push({ geometry: cover, color: steel });

  const snout = new THREE.CylinderGeometry(0.075, 0.075, 0.16, 10);
  snout.rotateX(Math.PI / 2);
  snout.translate(0.12, 0.03, 0.16);
  parts.push({ geometry: snout, color: dark });

  const tie = new THREE.CylinderGeometry(0.024, 0.024, half * 2 - 0.42, 8);
  tie.rotateZ(Math.PI / 2);
  tie.translate(0, -0.075, 0.14);
  parts.push({ geometry: tie, color: chrome });

  for (const side of [-1, 1]) {
    const perch = new THREE.BoxGeometry(0.24, 0.05, 0.24);
    perch.translate(side * 0.78, 0.09, 0);
    parts.push({ geometry: perch, color: dark });
    const link = new THREE.CylinderGeometry(0.02, 0.02, 0.14, 6);
    link.translate(side * 0.78, 0.13, 0);
    parts.push({ geometry: link, color: chrome });
  }

  return mergeColoredParts(parts);
}

function createCoiloverGeometry() {
  const chrome = new THREE.Color(0x9b9b90);
  const steel = new THREE.Color(COLORS.steel);
  const dark = new THREE.Color(0x22262a);
  const parts = [];

  const lowerEye = new THREE.SphereGeometry(0.038, 8, 6);
  parts.push({ geometry: lowerEye, color: dark });

  const shockBody = new THREE.CylinderGeometry(0.034, 0.034, 0.5, 8);
  shockBody.translate(0, 0.3, 0);
  parts.push({ geometry: shockBody, color: steel });

  const shaft = new THREE.CylinderGeometry(0.017, 0.017, 0.5, 6);
  shaft.translate(0, 0.72, 0);
  parts.push({ geometry: shaft, color: chrome });

  const spring = createCoilSpringGeometry(0.072, 0.82, 6, 0.009);
  spring.translate(0, 0.08, 0);
  parts.push({ geometry: spring, color: chrome });

  const upperEye = new THREE.SphereGeometry(0.038, 8, 6);
  upperEye.translate(0, 1, 0);
  parts.push({ geometry: upperEye, color: dark });

  return mergeColoredParts(parts);
}

function createCaliperGeometry() {
  const body = new THREE.BoxGeometry(0.07, 0.16, 0.12);
  const bridge = new THREE.BoxGeometry(0.045, 0.05, 0.16);
  bridge.translate(0.05, 0.05, 0);
  const piston = new THREE.CylinderGeometry(0.035, 0.035, 0.06, 8);
  piston.rotateZ(Math.PI / 2);
  piston.translate(-0.045, 0, 0);
  return mergePlainParts([body, bridge, piston]);
}


function createCoilSpringGeometry(radius, height, coils, wireRadius) {
  const curve = new THREE.CatmullRomCurve3([]);
  const points = [];
  for (let i = 0; i <= coils * 20; i++) {
    const t = i / (coils * 20);
    const angle = t * coils * Math.PI * 2;
    const y = t * height;
    points.push(new THREE.Vector3(
      radius * Math.cos(angle),
      y,
      radius * Math.sin(angle)
    ));
  }
  const geo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), coils * 20, wireRadius, 8, false);
  return geo;
}

function createShockGeometry(length) {
  // Outer tube
  const outerGeo = new THREE.CylinderGeometry(0.028, 0.028, length, 8, 1, true);
  // Inner shaft
  const innerGeo = new THREE.CylinderGeometry(0.016, 0.016, length, 8, 1, true);
  return { outer: outerGeo, inner: innerGeo };
}

function createDriveshaftGeometry(length) {
  const geo = new THREE.CylinderGeometry(0.035, 0.035, length, 8);
  geo.rotateZ(Math.PI / 2);
  return geo;
}

function createSteeringTieRodGeometry() {
  const geo = new THREE.CylinderGeometry(0.022, 0.022, 1.9, 8);
  geo.rotateZ(Math.PI / 2);
  return geo;
}

function createSnorkelCurve() {
  // Hangs just outboard of the right A-pillar. The z offsets are sampled from
  // the same 32-degree rake used by the pillar itself, so the tube hugs the
  // glass rather than floating sideways in mid-air.
  return new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.915, 0.68, -1.02),
    new THREE.Vector3(0.905, 0.82, -0.985),
    new THREE.Vector3(0.892, 0.98, -0.925),
    new THREE.Vector3(0.875, 1.14, -0.845),
    new THREE.Vector3(0.852, 1.3, -0.755),
    new THREE.Vector3(0.84, 1.385, -0.685),
  ]);
}

function createCBAntennaCurve() {
  return new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.82, 0.88, -0.92),
    new THREE.Vector3(-0.82, 1.1, -0.92),
    new THREE.Vector3(-0.82, 1.4, -0.9),
    new THREE.Vector3(-0.82, 1.6, -0.85),
  ]);
}

export class Vehicle {
  constructor(scene, physicsWorld) {
    this.scene = scene;
    this.physics = physicsWorld;
    this.world = physicsWorld.world;
    this.forwardSpeed = 0;
    this.previousSpeed = 0;
    this.longAccel = 0;
    this.currentSteer = 0;
    this.steerVisual = 0;
    this.wheelSpin = 0;
    this.isGrounded = false;
    this.groundContacts = 0;
    this.contactCount = 0;
    this.autoResetGuard = 0;
    this.visualSink = 0;
    this.drivetrain = new Drivetrain();
    this.headlightsOn = false;
    this._lastSteerInput = 0;

    // Phase 4 endurance state
    this.fuel = RESOURCE.max;
    this.durability = RESOURCE.max;
    this.serviceActive = false;
    this.lastImpact = 0;
    this.onImpact = null;
    this.bodyColor = COLORS.body;
    this._winchQuaternion = new THREE.Quaternion();
    this.graphicsTier = "AUTO";

    // Dynamic mud accumulation
    this.mudFactors = [0, 0, 0, 0];
    this.bodyMudFactor = 0;

    this.materials = makeMaterialLibrary();
    this.mergedBatches = new Map();
    this.headlightBeam = null;
    this.headlightMesh = null;
    this.tailMesh = null;
    this.reverseMesh = null;
    this.interiorMesh = null;
    this.bodyMudMesh = null;
    this.root = new THREE.Group();
    this.root.name = "TrailRig";
    this.chassisPivot = new THREE.Group();
    this.chassisPivot.name = "ChassisVisual";
    this.root.add(this.chassisPivot);
    scene.add(this.root);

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
  }

  async #tryGlbOverride() {
    try {
      const base = import.meta.env.BASE_URL ?? "/";
      const url = `${base}${base.endsWith("/") ? "" : "/"}models/truck.glb`;
      const probe = await fetch(url, { method: "HEAD", cache: "no-store" });
      if (!probe.ok) return;
      const type = probe.headers.get("content-type") ?? "";
      // Dev servers sometimes answer unknown paths with index.html.
      if (type.includes("text/html")) return;

      const { GLTFLoader } = await import(
        "three/addons/loaders/GLTFLoader.js"
      );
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
      // 0.54 m is the body bottom above the trail. Translate that into the
      // chassis-space origin used by the procedural shell.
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

  #buildTruck() {
    const m = this.materials;
    const body = new THREE.Group();
    body.name = "BodyShell";
    const accessories = new THREE.Group();
    accessories.name = "TrailAccessories";
    this.chassisPivot.add(body, accessories);

    this.#buildChassis(body, m);
    this.#buildBody(body, m);
    this.#buildInterior(body, m);
    this.#buildTrailAccessories(accessories, m);

    // One merged mesh per material family for the whole static shell.
    this.mergedBatches = mergeVisualTree(this.chassisPivot, m.targets);
    this.interiorMesh = this.mergedBatches.get(m.targets.interior) ?? null;
    this.headlightMesh = this.mergedBatches.get(m.targets.headlight) ?? null;
    this.tailMesh = this.mergedBatches.get(m.targets.tail) ?? null;
    this.reverseMesh = this.mergedBatches.get(m.targets.reverse) ?? null;
    this.bodyMudMesh = this.mergedBatches.get(m.targets.mudBody) ?? null;
    if (this.bodyMudMesh) {
      this.bodyMudMesh.visible = false;
      this.bodyMudMesh.renderOrder = 5;
    }
    applyShadowBudget(this);

    this.#buildRunningGear(m);
    this.#buildWheels(m);
    this.#buildHeadlightBeam();
    this.applyGraphicsQuality(this.graphicsTier);
  }

  #buildChassis(parent, m) {
    const chassis = new THREE.Group();
    chassis.name = "LadderFrameDrivetrain";
    parent.add(chassis);

    // Ladder frame rails and crossmembers
    for (const side of [-1, 1]) {
      addBox(chassis, m.frame, [0.12, 0.17, 4.18], [side * 0.48, 0.02, 0.02]);
      for (const z of [-1.55, 0, 1.55]) {
        addBox(chassis, m.frame, [0.28, 0.08, 0.12], [side * 0.62, 0.1, z]);
      }
    }
    for (const z of [-1.78, -0.9, 0, 0.9, 1.78]) {
      addBox(chassis, m.frame, [1.02, 0.1, 0.09], [0, 0.02, z]);
    }

    // Skid plate, transmission pan and transfer case
    addBox(chassis, m.steel, [0.92, 0.05, 1.5], [0, -0.1, -0.48], [0.03, 0, 0]);
    addBox(chassis, m.steel, [0.38, 0.22, 0.5], [0.04, -0.08, 0.12]);
    addBox(chassis, m.frame, [0.28, 0.12, 0.4], [-0.22, -0.06, -0.14]);

    // Upper coil buckets. The springs and axle tubes themselves are separate
    // instanced assemblies so they can follow suspension travel.
    for (const z of [-WHEEL_Z, WHEEL_Z]) {
      for (const side of [-1, 1]) {
        const mountZ = z + (z < 0 ? 0.18 : -0.18);
        addBox(chassis, m.frame, [0.18, 0.07, 0.2], [side * 0.74, 0.07, mountZ]);
        addBox(chassis, m.frame, [0.08, 0.16, 0.08], [side * 0.74, 0.14, mountZ]);
      }
    }

    // Driveshafts and exhaust
    addStrut(chassis, m.steel, [0.06, -0.15, -0.05], [0.12, VEHICLE.wheelLocalY, -1.12], 0.035, 8);
    addStrut(chassis, m.steel, [0.06, -0.15, 0.3], [-0.12, VEHICLE.wheelLocalY, 1.12], 0.035, 8);
    addCylinder(chassis, m.steel, 0.035, 2.5, [0.56, -0.17, 0.8], [Math.PI / 2, 0, 0], 8);
    addCylinder(chassis, m.trim, 0.1, 0.56, [0.56, -0.17, 1.25], [Math.PI / 2, 0, 0], 10);
    addCylinder(chassis, m.chrome, 0.055, 0.24, [0.56, -0.17, 2.11], [Math.PI / 2, 0, 0], 10);

    // Fuel tank and skid straps
    addBox(chassis, m.steel, [0.68, 0.22, 0.72], [0, -0.02, 1.14]);
    addBox(chassis, m.frame, [0.72, 0.02, 0.04], [0, -0.14, 0.94]);
    addBox(chassis, m.frame, [0.72, 0.02, 0.04], [0, -0.14, 1.34]);

    // Tubular rock sliders with flat step treads
    for (const side of [-1, 1]) {
      addStrut(chassis, m.charcoalTrim, [side * 1.02, -0.16, -1.18], [side * 1.02, -0.16, 1.2], 0.055, 10);
      for (const z of [-0.85, 0.9]) {
        addStrut(chassis, m.charcoalTrim, [side * 0.8, -0.1, z], [side * 1.02, -0.16, z], 0.035, 6);
      }
    }
  }

  #buildBody(parent, m) {
    const shell = new THREE.Group();
    shell.name = "BodyPanels";
    parent.add(shell);

    const wheelY = VEHICLE.wheelLocalY;
    const bottom = 0;
    const belt = 0.94;
    const archRadius = 0.59;
    const archDz = Math.sqrt(
      archRadius * archRadius - (bottom - wheelY) * (bottom - wheelY),
    );
    const archStart = Math.atan2(bottom - wheelY, archDz);
    const archEnd = Math.PI - archStart;

    // ─── Lower body tub: 4.35 m x 1.78 m, seated on the ladder rails ───
    // The wheel arches are sculpted into the bottom edge of the side profile,
    // so the tyres sit in real openings instead of under a floating slab.
    const profile = new THREE.Shape();
    profile.moveTo(-2.175, bottom);
    profile.lineTo(-2.175, 0.7);
    profile.lineTo(-2.1, 0.82);
    profile.lineTo(-1.82, 0.88);
    profile.lineTo(-1.25, 0.91);
    profile.lineTo(-0.92, belt);
    profile.lineTo(1.92, belt);
    profile.lineTo(2.175, 0.86);
    profile.lineTo(2.175, bottom);
    profile.lineTo(WHEEL_Z + archDz, bottom);
    profile.absarc(WHEEL_Z, wheelY, archRadius, archStart, archEnd, false);
    profile.lineTo(-WHEEL_Z + archDz, bottom);
    profile.absarc(-WHEEL_Z, wheelY, archRadius, archStart, archEnd, false);
    profile.lineTo(-2.175, bottom);

    const bodyGeo = new THREE.ExtrudeGeometry(profile, {
      depth: 1.74,
      bevelEnabled: true,
      bevelThickness: 0.022,
      bevelSize: 0.025,
      bevelSegments: 2,
      curveSegments: 20,
    });
    bodyGeo.translate(0, 0, -0.87);
    bodyGeo.rotateY(-Math.PI / 2);
    const bodyMesh = addMesh(shell, bodyGeo, m.body);
    bodyMesh.name = "MainBody";

    // Crisp beltline strip, satin rocker cladding and door shut lines.
    for (const side of [-1, 1]) {
      addBox(shell, m.steel, [0.018, 0.028, 3.95], [
        side * 0.902,
        0.885,
        0.02,
      ]);

      const rockerSegments = [
        [-1.66, 0.34],
        [0, 1.72],
        [1.66, 0.34],
      ];
      for (const [z, length] of rockerSegments) {
        addBox(shell, m.charcoalTrim, [0.04, 0.2, length], [
          side * 0.898,
          0.1,
          z,
        ]);
      }

      addBox(shell, m.charcoalTrim, [0.045, 0.03, 3.72], [
        side * 0.906,
        0.36,
        0.02,
      ]);
      for (const z of [-0.88, -0.04, 0.86]) {
        addBox(shell, m.bodyDark, [0.014, 0.52, 0.018], [
          side * 0.9,
          0.58,
          z,
        ]);
      }
      for (const z of [-0.22, 0.56]) {
        addBox(shell, m.chrome, [0.026, 0.035, 0.16], [
          side * 0.914,
          0.785,
          z,
        ]);
        addBox(shell, m.charcoalTrim, [0.016, 0.06, 0.05], [
          side * 0.91,
          0.785,
          z + 0.1,
        ]);
      }

      // Mirror on an A-pillar stalk.
      addStrut(
        shell,
        m.steel,
        [side * 0.84, 1.01, -0.62],
        [side * 1.03, 1.03, -0.65],
        0.017,
        6,
      );
      addBox(shell, m.charcoalTrim, [0.13, 0.1, 0.07], [
        side * 1.035,
        1.03,
        -0.65,
      ]);
      addBox(shell, m.glass, [0.008, 0.072, 0.085], [
        side * 1.103,
        1.03,
        -0.67,
      ]);

      // Fuel filler on the right rear quarter.
      if (side > 0) {
        addCylinder(shell, m.steel, 0.067, 0.022, [
          side * 0.905,
          0.55,
          1.55,
        ], [0, 0, Math.PI / 2], 16);
        addCylinder(shell, m.charcoalTrim, 0.052, 0.026, [
          side * 0.91,
          0.55,
          1.55,
        ], [0, 0, Math.PI / 2], 12);
      }

      // Three gill vents behind the front wheel.
      for (let i = 0; i < 3; i += 1) {
        addBox(shell, m.frame, [0.016, 0.022, 0.22], [
          side * 0.908,
          0.66 + i * 0.045,
          -0.7,
        ]);
      }
    }

    // ─── Wheel wells: dark inward-facing liners, caps and wide arch flares ───
    for (const z of [-WHEEL_Z, WHEEL_Z]) {
      for (const side of [-1, 1]) {
        const liner = addMesh(
          shell,
          createWheelWellLiner(side, 0.57, 0.44),
          m.charcoalTrim,
        );
        liner.position.set(side * 0.78, wheelY, z);
        liner.name = `${z < 0 ? "Front" : "Rear"}${side < 0 ? "Left" : "Right"}WheelWell`;

        const cap = addMesh(
          shell,
          createWheelWellCap(side, 0.57),
          m.charcoalTrim,
        );
        cap.position.set(side * 0.56, wheelY, z);

        const flare = addMesh(
          shell,
          createArchFlareGeometry(side, 0.6, 0.69, 0.27),
          m.charcoalTrim,
        );
        flare.position.set(0, wheelY, z);
        flare.name = `${z < 0 ? "Front" : "Rear"}${side < 0 ? "Left" : "Right"}Flare`;

        // Rounded stainless lip along the outer edge of the flare band.
        const lipPoints = [];
        const sillRise = 0.35;
        const lipStart = Math.asin(sillRise / 0.682);
        for (let i = 0; i <= 14; i += 1) {
          const angle = lipStart + (i / 14) * (Math.PI - lipStart * 2);
          lipPoints.push(
            new THREE.Vector3(
              side * 1.168,
              wheelY + Math.sin(angle) * 0.682,
              z + Math.cos(angle) * 0.682,
            ),
          );
        }
        addMesh(
          shell,
          new THREE.TubeGeometry(
            new THREE.CatmullRomCurve3(lipPoints),
            22,
            0.015,
            6,
            false,
          ),
          m.steel,
        );

        addBox(shell, m.amber, [0.018, 0.045, 0.16], [
          side * 1.176,
          wheelY + 0.43,
          z + (z < 0 ? -0.46 : 0.46),
        ]);
      }
    }

    // ─── Underbody: belly pan, engine sump and driveline tunnel ───
    addBox(shell, m.frame, [1.5, 0.035, 3.5], [0, -0.028, 0.02]);
    addBox(shell, m.steel, [0.58, 0.2, 0.72], [0, -0.12, -1.28]);
    addBox(shell, m.frame, [0.34, 0.16, 0.8], [0, -0.12, -0.25]);
    addBox(shell, m.steel, [0.3, 0.18, 0.4], [0, -0.1, 0.32]);
    addBox(shell, m.frame, [0.18, 0.12, 0.55], [-0.36, -0.1, -0.62]);
    for (const side of [-1, 1]) {
      addStrut(
        shell,
        m.steel,
        [side * 0.7, -0.06, -1.7],
        [side * 0.9, -0.02, -0.8],
        0.035,
        6,
      );
    }

    // ─── Stepped hood, power bulge and cowl ───
    addBox(shell, m.body, [1.56, 0.052, 1.16], [0, 0.93, -1.5]);
    addBox(shell, m.body, [0.92, 0.024, 0.96], [0, 0.966, -1.53]);
    addBox(shell, m.body, [1.34, 0.03, 0.12], [0, 0.946, -2.06]);
    for (const x of [-0.71, 0.71]) {
      addBox(shell, m.bodyDark, [0.035, 0.018, 0.96], [x, 0.96, -1.53]);
    }
    addBox(shell, m.charcoalTrim, [1.5, 0.04, 0.15], [0, 0.958, -0.91]);
    for (const x of [-0.34, 0.34]) {
      addStrut(
        shell,
        m.charcoalTrim,
        [x, 0.978, -0.86],
        [x + 0.18, 0.99, -0.75],
        0.009,
        4,
      );
    }
    // Hood louvres and latches.
    for (const side of [-1, 1]) {
      for (let i = 0; i < 3; i += 1) {
        addBox(shell, m.frame, [0.24, 0.014, 0.045], [
          side * 0.42,
          0.982,
          -0.98 - i * 0.075,
        ]);
      }
      addBox(shell, m.chrome, [0.08, 0.025, 0.05], [
        side * 0.66,
        0.94,
        -2.04,
      ]);
      addStrut(
        shell,
        m.steel,
        [side * 0.62, 0.945, -0.94],
        [side * 0.68, 0.938, -1.0],
        0.012,
        5,
      );
    }

    // ─── Open greenhouse: thin roof on eight raked pillars ───
    const roof = addBox(shell, m.charcoalTrim, [1.58, 0.07, 2.6], [
      0,
      1.405,
      0.68,
    ]);
    roof.name = "RoofPanel";
    for (const side of [-1, 1]) {
      addBox(shell, m.charcoalTrim, [0.045, 0.035, 2.58], [
        side * 0.79,
        1.385,
        0.68,
      ]);
      // A-pillar is raked exactly 32 degrees from vertical.
      addBeamBox(
        shell,
        m.charcoalTrim,
        [0.072, 0.085],
        [side * 0.77, belt, -0.96],
        [side * 0.715, 1.4, -0.6725],
      );
      // B and C pillars rake gently into the roof; D closes the rear corner
      // so the quarter glass has no open triangular void behind it.
      addBeamBox(
        shell,
        m.charcoalTrim,
        [0.074, 0.085],
        [side * 0.79, belt, -0.02],
        [side * 0.738, 1.4, 0.03],
      );
      addBeamBox(
        shell,
        m.charcoalTrim,
        [0.074, 0.085],
        [side * 0.79, belt, 0.84],
        [side * 0.738, 1.4, 0.89],
      );
      addBeamBox(
        shell,
        m.charcoalTrim,
        [0.078, 0.085],
        [side * 0.79, belt, 1.89],
        [side * 0.74, 1.4, 1.95],
      );

      // Flush six-pane side glazing: A-B, B-C and C-D per side.
      const paneA = addMesh(
        shell,
        createSideGlassGeometry(side, 0.98, 1.35, -0.93, -0.69, -0.07),
        m.glass,
      );
      paneA.name = `${side < 0 ? "Left" : "Right"}FrontDoorGlass`;
      const paneB = addMesh(
        shell,
        createSideGlassGeometry(side, 0.98, 1.35, -0.01, -0.01, 0.82),
        m.glass,
      );
      paneB.name = `${side < 0 ? "Left" : "Right"}RearDoorGlass`;
      const paneC = addMesh(
        shell,
        createSideGlassGeometry(side, 0.98, 1.35, 0.9, 0.9, 1.87),
        m.glass,
      );
      paneC.name = `${side < 0 ? "Left" : "Right"}QuarterGlass`;

      addBox(shell, m.charcoalTrim, [0.028, 0.028, 2.55], [
        side * 0.797,
        0.972,
        0.52,
      ]);
      addBox(shell, m.charcoalTrim, [0.025, 0.03, 2.5], [
        side * 0.797,
        1.36,
        0.52,
      ]);
    }

    // Windshield, A-pillar gaskets and header.
    const windshield = addMesh(
      shell,
      new THREE.BoxGeometry(1.44, 0.5, 0.018),
      m.glass,
    );
    windshield.position.set(0, 1.18, -0.822);
    windshield.rotation.x = 0.5585;
    windshield.name = "Windshield";
    addBox(shell, m.charcoalTrim, [1.5, 0.055, 0.075], [0, 1.392, -0.662]);
    addBox(shell, m.charcoalTrim, [1.47, 0.035, 0.065], [0, 0.963, -0.99]);
    for (const side of [-1, 1]) {
      addBeamBox(
        shell,
        m.charcoalTrim,
        [0.045, 0.05],
        [side * 0.765, 0.95, -0.99],
        [side * 0.72, 1.4, -0.6725],
      );
    }
    for (const x of [-0.36, 0.36]) {
      addStrut(
        shell,
        m.frame,
        [x, 0.985, -0.99],
        [x + 0.16, 1.01, -0.88],
        0.009,
        4,
      );
    }

    // Tailgate glass and its frame.
    const rearGlass = addMesh(
      shell,
      new THREE.BoxGeometry(1.46, 0.38, 0.018),
      m.glass,
    );
    rearGlass.position.set(0, 1.165, 1.984);
    rearGlass.name = "RearWindow";
    addBox(shell, m.charcoalTrim, [1.5, 0.05, 0.055], [0, 1.382, 1.965]);
    addBox(shell, m.charcoalTrim, [1.5, 0.045, 0.055], [0, 0.962, 1.99]);
    for (const side of [-1, 1]) {
      addBox(shell, m.charcoalTrim, [0.055, 0.44, 0.05], [
        side * 0.73,
        1.17,
        1.985,
      ]);
    }

    // ─── Tailgate, rear bumper and lights ───
    addBox(shell, m.body, [1.64, 0.68, 0.045], [0, 0.56, 2.18]);
    addBox(shell, m.bodyDark, [1.5, 0.025, 0.03], [0, 0.24, 2.205]);
    addBox(shell, m.chrome, [0.2, 0.035, 0.035], [-0.46, 0.8, 2.205]);
    for (const y of [0.28, 0.84]) {
      addBox(shell, m.frame, [0.055, 0.06, 0.045], [-0.78, y, 2.205]);
    }
    addBox(shell, m.charcoalTrim, [1.94, 0.15, 0.2], [0, 0.17, 2.22]);
    for (const side of [-1, 1]) {
      addTorus(
        shell,
        m.jerryRed,
        0.045,
        0.011,
        [side * 0.58, 0.22, 2.315],
        null,
        Math.PI * 2,
        5,
        10,
      );
    }
    for (const x of [-0.76, 0.76]) {
      addBox(shell, m.charcoalTrim, [0.18, 0.31, 0.045], [x, 0.63, 2.2]);
      const tail = addBox(shell, m.tail, [0.12, 0.17, 0.025], [
        x,
        0.69,
        2.231,
      ]);
      tail.name = `Tail${x < 0 ? "L" : "R"}`;
      addBox(shell, m.amber, [0.12, 0.05, 0.025], [x, 0.56, 2.231]);
      const reverse = addBox(shell, m.reverse, [0.12, 0.055, 0.025], [
        x,
        0.49,
        2.231,
      ]);
      reverse.name = `Reverse${x < 0 ? "L" : "R"}`;
    }
    addBox(shell, m.tail, [0.42, 0.026, 0.02], [0, 0.925, 2.035]);
    addBox(shell, m.charcoalTrim, [0.36, 0.16, 0.025], [-0.5, 0.48, 2.205]);
    addBox(shell, m.plate, [0.31, 0.12, 0.016], [-0.5, 0.48, 2.222]);
    addBox(shell, m.headlight, [0.08, 0.022, 0.018], [-0.5, 0.57, 2.22]);
    addCylinder(shell, m.steel, 0.05, 0.08, [0.58, 1.16, 2.0], [
      Math.PI / 2,
      0,
      0,
    ], 10);

    // ─── Recessed front grille, headlights and indicators ───
    addBox(shell, m.frame, [1.36, 0.3, 0.055], [0, 0.6, -2.172]);
    addBox(shell, m.steel, [1.42, 0.03, 0.04], [0, 0.755, -2.18]);
    addBox(shell, m.steel, [1.42, 0.03, 0.04], [0, 0.445, -2.18]);
    for (const x of [-0.5, -0.3, -0.1, 0.1, 0.3, 0.5]) {
      addBox(shell, m.steel, [0.025, 0.27, 0.022], [x, 0.6, -2.195]);
    }
    addCylinder(shell, m.chrome, 0.035, 0.018, [0, 0.62, -2.204], [
      Math.PI / 2,
      0,
      0,
    ], 12);

    for (const x of [-0.63, 0.63]) {
      addCylinder(shell, m.chrome, 0.148, 0.065, [x, 0.7, -2.16], [
        Math.PI / 2,
        0,
        0,
      ], 20);
      addCylinder(shell, m.frame, 0.126, 0.052, [x, 0.7, -2.185], [
        Math.PI / 2,
        0,
        0,
      ], 18);
      const lens = addCylinder(shell, m.headlight, 0.101, 0.025, [
        x,
        0.7,
        -2.202,
      ], [Math.PI / 2, 0, 0], 18);
      lens.name = `Headlight${x < 0 ? "L" : "R"}`;
      addCylinder(shell, m.glass, 0.112, 0.012, [x, 0.7, -2.218], [
        Math.PI / 2,
        0,
        0,
      ], 18);
    }
    for (const x of [-0.83, 0.83]) {
      addBox(shell, m.amber, [0.08, 0.14, 0.045], [x, 0.59, -2.16]);
      addBox(shell, m.amber, [0.03, 0.11, 0.12], [x * 1.06, 0.59, -2.08]);
    }

    // ─── Tight tubular winch bumper, fairlead and recovery points ───
    // Deliberately kept below the grille and headlights so the chrome-bezel
    // lamps stay fully visible from the trail camera.
    for (const side of [-1, 1]) {
      addStrut(shell, m.charcoalTrim, [side * 0.86, 0.16, -2.275], [
        side * 0.86,
        0.53,
        -2.275,
      ], 0.042, 9);
      addStrut(shell, m.charcoalTrim, [side * 0.84, 0.44, -2.27], [
        side * 0.98,
        0.42,
        -2.02,
      ], 0.037, 8);
      addStrut(shell, m.charcoalTrim, [side * 0.86, 0.22, -2.275], [
        side * 0.96,
        0.24,
        -2.04,
      ], 0.034, 8);
      addBall(shell, m.charcoalTrim, 0.045, [side * 0.86, 0.53, -2.275], 8);
      addBall(shell, m.charcoalTrim, 0.043, [side * 0.86, 0.16, -2.275], 8);
    }
    addStrut(shell, m.charcoalTrim, [-0.86, 0.53, -2.275], [0.86, 0.53, -2.275], 0.04, 9);
    addStrut(shell, m.charcoalTrim, [-0.86, 0.16, -2.29], [0.86, 0.16, -2.29], 0.045, 9);
    addStrut(shell, m.charcoalTrim, [-0.4, 0.2, -2.3], [-0.4, 0.48, -2.295], 0.022, 7);
    addStrut(shell, m.charcoalTrim, [0.4, 0.2, -2.3], [0.4, 0.48, -2.295], 0.022, 7);
    addBox(shell, m.steel, [1.3, 0.035, 0.4], [0, 0.1, -2.13], [0.08, 0, 0]);
    addBox(shell, m.frame, [0.66, 0.06, 0.4], [0, 0.32, -2.18]);
    addCylinder(shell, m.steel, 0.1, 0.44, [0, 0.4, -2.16], [
      0,
      0,
      Math.PI / 2,
    ], 14);
    addCylinder(shell, m.charcoalTrim, 0.116, 0.34, [0, 0.4, -2.16], [
      0,
      0,
      Math.PI / 2,
    ], 14);
    for (const side of [-1, 1]) {
      addBox(shell, m.steel, [0.045, 0.24, 0.24], [side * 0.245, 0.4, -2.16]);
    }
    addBox(shell, m.steel, [0.27, 0.13, 0.04], [0, 0.4, -2.35]);
    for (const y of [0.37, 0.43]) {
      addCylinder(shell, m.chrome, 0.017, 0.21, [0, y, -2.365], [
        0,
        0,
        Math.PI / 2,
      ], 8);
    }
    for (const side of [-1, 1]) {
      addBox(shell, m.charcoalTrim, [0.09, 0.1, 0.04], [
        side * 0.58,
        0.17,
        -2.3,
      ]);
      addTorus(
        shell,
        m.jerryRed,
        0.055,
        0.014,
        [side * 0.58, 0.24, -2.325],
        null,
        Math.PI * 2,
        5,
        10,
      );
    }
    addStrut(shell, m.steel, [0.15, 0.37, -2.36], [0.15, 0.22, -2.38], 0.014, 6);
    const hook = addTorus(shell, m.chrome, 0.055, 0.016, [0.15, 0.18, -2.38], [0, 0, 0], Math.PI * 1.45, 5, 10);
    hook.rotation.z = -0.4;
    addBox(shell, m.jerryRed, [0.08, 0.1, 0.045], [0.15, 0.26, -2.38]);

    // ─── Dynamic mud coats (merged into one body mesh) ───
    const tailMud = new THREE.Mesh(
      new THREE.BoxGeometry(1.5, 0.28, 0.02),
      m.mudBody,
    );
    tailMud.name = "TailgateMudCoating";
    tailMud.position.set(0, 0.16, 2.207);
    tailMud.visible = false;
    tailMud.renderOrder = 5;
    shell.add(tailMud);

    for (const side of [-1, 1]) {
      const rockerMud = new THREE.Mesh(
        new THREE.BoxGeometry(0.05, 0.26, 1.75),
        m.mudBody,
      );
      rockerMud.name = `RockerMud${side < 0 ? "L" : "R"}`;
      rockerMud.position.set(side * 0.9, 0.1, 0.02);
      rockerMud.visible = false;
      rockerMud.renderOrder = 5;
      shell.add(rockerMud);
    }
  }

  #buildInterior(parent, m) {
    const interior = new THREE.Group();
    interior.name = "Interior";
    parent.add(interior);

    // Floor, firewall and dashboard
    addBox(interior, m.interiorPlastic, [1.5, 0.04, 2.4], [0, 0.965, 0.66]);
    addBox(interior, m.interiorPlastic, [1.46, 0.18, 0.24], [0, 1.03, -0.63]);
    addBox(interior, m.interiorPlastic, [0.44, 0.1, 0.05], [0, 1.1, -0.73]);
    addBox(interior, m.interiorMetal, [1.16, 0.028, 0.3], [0, 1.12, -0.6]);

    // Front bucket seats
    for (const side of [-1, 1]) {
      const x = side * 0.42;
      addBox(interior, m.seatFabric, [0.5, 0.12, 0.5], [x, 1.05, 0.0]);
      addBox(interior, m.seatFabric, [0.5, 0.34, 0.09], [x, 1.19, -0.22]);
      addBox(interior, m.seatFabric, [0.24, 0.1, 0.07], [x, 1.31, -0.24]);
      addBox(interior, m.interiorMetal, [0.035, 0.035, 0.4], [
        x + side * 0.24,
        0.99,
        0.0,
      ]);
    }

    // Rear bench and center console
    addBox(interior, m.seatFabric, [1.3, 0.12, 0.5], [0, 1.04, 1.25]);
    addBox(interior, m.seatFabric, [1.3, 0.32, 0.09], [0, 1.18, 1.47]);
    addBox(interior, m.interiorPlastic, [0.24, 0.18, 0.7], [0, 1.03, 0.1]);

    // Transfer-case lever and shifter
    addCylinder(interior, m.interiorMetal, 0.015, 0.18, [0.12, 1.13, 0.02], [
      0.15,
      0,
      0,
    ], 6);
    addBall(interior, m.interiorMetal, 0.03, [0.12, 1.22, 0.03], 8);
    addCylinder(interior, m.interiorMetal, 0.018, 0.2, [-0.05, 1.12, 0.12], [
      0.2,
      0,
      0,
    ], 6);
    addBall(interior, m.chrome, 0.028, [-0.05, 1.21, 0.13], 8);

    // Steering wheel and column (static once merged)
    const wheelMesh = addMesh(
      interior,
      new THREE.TorusGeometry(0.16, 0.014, 8, 16),
      m.interiorPlastic,
    );
    wheelMesh.position.set(-0.42, 1.17, -0.5);
    wheelMesh.rotation.x = -0.35;
    wheelMesh.name = "SteeringWheel";
    addBox(interior, m.interiorMetal, [0.2, 0.02, 0.02], [-0.42, 1.17, -0.5]);
    addCylinder(interior, m.interiorMetal, 0.024, 0.28, [-0.42, 1.02, -0.62], [
      Math.PI / 2,
      0,
      0,
    ], 8);

    // Roll cage
    for (const side of [-1, 1]) {
      addStrut(interior, m.interiorMetal, [side * 0.74, 1.0, 0.44], [
        side * 0.69,
        1.35,
        0.44,
      ], 0.02, 6);
      addStrut(interior, m.interiorMetal, [side * 0.72, 1.0, 1.62], [
        side * 0.68,
        1.35,
        1.62,
      ], 0.018, 6);
    }
    addStrut(interior, m.interiorMetal, [-0.69, 1.35, 0.44], [0.69, 1.35, 0.44], 0.02, 6);
    addStrut(interior, m.interiorMetal, [-0.68, 1.35, 1.62], [0.68, 1.35, 1.62], 0.018, 6);
    addStrut(interior, m.interiorMetal, [-0.69, 1.35, 0.44], [-0.68, 1.35, 1.62], 0.016, 6);
    addStrut(interior, m.interiorMetal, [0.69, 1.35, 0.44], [0.68, 1.35, 1.62], 0.016, 6);

    // Door pulls
    for (const side of [-1, 1]) {
      addBox(interior, m.interiorMetal, [0.04, 0.03, 0.22], [
        side * 0.7,
        1.06,
        0.08,
      ]);
    }
  }

  #buildTrailAccessories(parent, m) {
    // ─── Low-profile roof basket, flush with the rain gutters ───
    const rack = new THREE.Group();
    rack.name = "RoofRack";
    parent.add(rack);
    const railY = 1.518;
    const railFront = -0.56;
    const railRear = 1.94;
    for (const side of [-1, 1]) {
      addStrut(
        rack,
        m.frame,
        [side * 0.74, railY, railFront],
        [side * 0.74, railY, railRear],
        0.032,
        8,
      );
      for (const z of [-0.38, 0.38, 1.18, 1.78]) {
        addStrut(
          rack,
          m.frame,
          [side * 0.78, 1.39, z],
          [side * 0.74, railY, z],
          0.022,
          6,
        );
        addBall(rack, m.frame, 0.03, [side * 0.74, railY, z], 7);
      }
      addBall(rack, m.frame, 0.032, [side * 0.74, railY, railFront], 8);
      addBall(rack, m.frame, 0.032, [side * 0.74, railY, railRear], 8);
    }
    for (const z of [railFront, -0.08, 0.56, 1.2, railRear]) {
      addStrut(rack, m.frame, [-0.74, 1.492, z], [0.74, 1.492, z], 0.023, 8);
      addBall(rack, m.frame, 0.026, [-0.74, 1.492, z], 6);
      addBall(rack, m.frame, 0.026, [0.74, 1.492, z], 6);
    }

    // Slim front LED bar, tucked below the top rail.
    addBox(rack, m.frame, [1.24, 0.052, 0.075], [0, 1.52, -0.585]);
    for (const x of [-0.44, 0.44]) {
      addStrut(rack, m.frame, [x, 1.496, -0.585], [x, 1.395, -0.64], 0.018, 5);
    }
    for (const x of [-0.46, -0.276, -0.092, 0.092, 0.276, 0.46]) {
      addCylinder(rack, m.headlight, 0.033, 0.02, [x, 1.52, -0.627], [
        Math.PI / 2,
        0,
        0,
      ], 10);
    }
    for (const x of [-0.54, -0.18, 0.18, 0.54]) {
      addBox(rack, m.steel, [0.014, 0.045, 0.018], [x, 1.52, -0.635]);
    }

    // Rack floor panel so the cans and bag sit on a real deck.
    addBox(rack, m.frame, [1.34, 0.014, 1.32], [0, 1.503, 1.11]);

    // Two compact 20 L Jerry cans, correctly scaled 0.32 x 0.16 x 0.42 m.
    for (const can of [
      { x: -0.44, material: m.jerryRed },
      { x: -0.25, material: m.jerryYellow },
    ]) {
      addBox(rack, can.material, [0.16, 0.42, 0.32], [can.x, 1.72, 1.52]);
      addBox(rack, can.material, [0.13, 0.035, 0.28], [can.x, 1.935, 1.52]);
      addCylinder(rack, m.frame, 0.03, 0.04, [can.x + 0.03, 1.963, 1.44], [
        0,
        0,
        0,
      ], 8);
      addBox(rack, m.frame, [0.11, 0.03, 0.025], [can.x, 1.95, 1.62]);
      addStrut(rack, m.frame, [can.x - 0.07, 1.52, 1.7], [
        can.x + 0.07,
        1.923,
        1.7,
      ], 0.008, 5);
      addStrut(rack, m.frame, [can.x + 0.07, 1.52, 1.7], [
        can.x - 0.07,
        1.923,
        1.7,
      ], 0.008, 5);
      addBox(rack, m.frame, [0.18, 0.025, 0.04], [can.x, 1.514, 1.52]);
    }

    // Side-mounted pair of recovery traction boards with real mounting clamps.
    addBox(rack, m.gearTan, [0.032, 0.3, 1.06], [-0.843, 1.57, 0.64]);
    addBox(rack, m.gearTan, [0.032, 0.3, 1.06], [-0.877, 1.57, 0.64]);
    for (let i = 0; i < 7; i += 1) {
      addBox(rack, m.charcoalTrim, [0.014, 0.24, 0.028], [
        -0.898,
        1.57,
        0.2 + i * 0.145,
      ]);
    }
    for (const z of [0.22, 1.06]) {
      addBox(rack, m.frame, [0.045, 0.055, 0.06], [-0.83, 1.53, z]);
      addStrut(rack, m.frame, [-0.79, 1.39, z], [-0.86, 1.47, z], 0.011, 4);
    }

    // Compact soft cargo bag forward of the cans.
    addBox(rack, m.canvas, [0.5, 0.16, 0.52], [0.34, 1.59, 0.64]);
    addBox(rack, m.charcoalTrim, [0.52, 0.018, 0.54], [0.34, 1.679, 0.64]);
    for (const x of [0.12, 0.56]) {
      addBox(rack, m.frame, [0.05, 0.045, 0.03], [x, 1.65, 0.905]);
    }

    // ─── A-pillar snorkel: fender intake to roofline at exactly 32 degrees ───
    const snorkelCurve = createSnorkelCurve();
    const snorkelGeo = new THREE.TubeGeometry(snorkelCurve, 34, 0.052, 8, false);
    const snorkelMesh = addMesh(parent, snorkelGeo, m.charcoalTrim);
    snorkelMesh.name = "Snorkel";
    addCylinder(parent, m.charcoalTrim, 0.072, 0.03, [0.915, 0.665, -1.02], [
      0,
      0,
      0.55,
    ], 10);
    addBox(parent, m.frame, [0.12, 0.05, 0.2], [0.91, 0.69, -1.02]);
    // Ram-air head with a slotted forward face, aligned to the 32-degree pillar.
    addBox(parent, m.frame, [0.16, 0.13, 0.28], [0.84, 1.425, -0.72]);
    addBox(parent, m.charcoalTrim, [0.18, 0.02, 0.3], [0.84, 1.49, -0.72]);
    for (const y of [1.395, 1.425, 1.455]) {
      addBox(parent, m.steel, [0.13, 0.014, 0.022], [0.84, y, -0.868]);
    }
    addBox(parent, m.frame, [0.1, 0.045, 0.1], [0.8, 1.44, -0.72]);
    for (const [y, pillarZ, tubeZ] of [
      [1.0, -0.9225, -0.918],
      [1.2, -0.7975, -0.806],
    ]) {
      addStrut(
        parent,
        m.frame,
        [0.782, y, pillarZ],
        [0.885, y + 0.02, tubeZ],
        0.012,
        5,
      );
    }

    // ─── Rear tailgate spare carrier (tire drawn as instance #4) ───
    const spare = new THREE.Group();
    spare.name = "SpareCarrier";
    spare.position.set(0.14, 0.82, 2.22);
    parent.add(spare);
    addBox(spare, m.frame, [0.54, 0.56, 0.07], [0, 0, -0.18]);
    addBox(spare, m.steel, [0.72, 0.06, 0.05], [0, 0.04, -0.13]);
    addBox(spare, m.steel, [0.06, 0.72, 0.05], [0, 0, -0.13]);
    addTorus(spare, m.chrome, 0.25, 0.014, [0, 0, 0.18], null, Math.PI * 2, 5, 18);
    addBox(spare, m.canvas, [0.06, 0.58, 0.018], [0, 0, 0.17]);
    addBox(spare, m.canvas, [0.58, 0.06, 0.018], [0, 0, 0.17]);

    // ─── Left-side rear access ladder ───
    for (const x of [-0.86, -0.64]) {
      addStrut(parent, m.frame, [x, 0.24, 2.13], [x, 1.42, 2.13], 0.024, 6);
    }
    for (let i = 0; i < 5; i += 1) {
      const y = 0.34 + i * 0.22;
      addStrut(parent, m.frame, [-0.87, y, 2.13], [-0.63, y, 2.13], 0.017, 4);
    }
    addBox(parent, m.frame, [0.09, 0.08, 0.08], [-0.75, 1.44, 2.08]);

    // ─── CB antenna on the left cowl ───
    const antennaCurve = createCBAntennaCurve();
    const antennaGeo = new THREE.TubeGeometry(antennaCurve, 16, 0.006, 4, false);
    const antennaMesh = addMesh(parent, antennaGeo, m.chrome);
    antennaMesh.name = "CBAntenna";

    // ─── Rubber mud flaps behind all four arches ───
    for (const z of [-WHEEL_Z, WHEEL_Z]) {
      for (const side of [-1, 1]) {
        addBox(
          parent,
          m.frame,
          [0.33, 0.28, 0.028],
          [side * 0.98, -0.57, z + 0.54],
          [z < 0 ? -0.08 : 0.08, 0, side * 0.02],
        );
      }
    }
  }

  #buildRunningGear(m) {
    // Solid axles: two instances (front/rear), positioned from the live wheel
    // transforms so they articulate with the suspension.
    const axleGeometry = createAxleGeometry();
    this.axleBatch = new THREE.InstancedMesh(axleGeometry, m.targets.metal, 2);
    this.axleBatch.name = "InstancedSolidAxles";
    this.axleBatch.castShadow = false;
    this.axleBatch.receiveShadow = true;
    this.axleBatch.frustumCulled = false;
    this.wheelRoot.add(this.axleBatch);

    // Coilover assemblies: unit height along Y, scaled per instance to the
    // current mount-to-axle distance, so springs visibly compress.
    const strutGeometry = createCoiloverGeometry();
    this.strutBatch = new THREE.InstancedMesh(strutGeometry, m.targets.metal, 4);
    this.strutBatch.name = "InstancedCoilovers";
    this.strutBatch.castShadow = false;
    this.strutBatch.receiveShadow = true;
    this.strutBatch.frustumCulled = false;
    this.wheelRoot.add(this.strutBatch);

    // Brake calipers sit on the axle (not the spinning wheel) and are omitted
    // on the LOW tier.
    const caliperGeometry = createCaliperGeometry();
    this.caliperBatch = new THREE.InstancedMesh(
      caliperGeometry,
      m.targets.caliper,
      4,
    );
    this.caliperBatch.name = "InstancedBrakeCalipers";
    this.caliperBatch.castShadow = false;
    this.caliperBatch.receiveShadow = true;
    this.caliperBatch.frustumCulled = false;
    this.wheelRoot.add(this.caliperBatch);
  }

  #buildWheels(m) {
    // Physics and visuals share this spec list. Wheel world transforms are
    // read from Cannon each frame, so no per-wheel visual groups are needed.
    const specs = [
      { x: -WHEEL_TRACK_HALF, z: -WHEEL_Z, front: true, side: -1 },
      { x: WHEEL_TRACK_HALF, z: -WHEEL_Z, front: true, side: 1 },
      { x: -WHEEL_TRACK_HALF, z: WHEEL_Z, front: false, side: -1 },
      { x: WHEEL_TRACK_HALF, z: WHEEL_Z, front: false, side: 1 },
    ];
    this.wheels = specs.map((spec) => ({ spec }));
    this.wheelSpecs = specs;

    const tireGeometry = createWheelTireGeometry();
    this.tireBatch = new THREE.InstancedMesh(
      tireGeometry,
      m.targets.tire,
      5,
    );
    this.tireBatch.name = "InstancedTires";
    this.tireBatch.castShadow = false;
    this.tireBatch.receiveShadow = true;
    this.tireBatch.frustumCulled = false;
    this.wheelRoot.add(this.tireBatch);

    const rimGeometry = createWheelRimGeometry();
    this.rimBatch = new THREE.InstancedMesh(rimGeometry, m.targets.rim, 5);
    this.rimBatch.name = "InstancedRims";
    this.rimBatch.castShadow = false;
    this.rimBatch.receiveShadow = true;
    this.rimBatch.frustumCulled = false;
    this.wheelRoot.add(this.rimBatch);

    const mudGeometry = createWheelMudGeometry();
    this.wheelMudBatch = new THREE.InstancedMesh(
      mudGeometry,
      m.targets.mud,
      4,
    );
    this.wheelMudBatch.name = "InstancedWheelMud";
    this.wheelMudBatch.castShadow = false;
    this.wheelMudBatch.receiveShadow = false;
    this.wheelMudBatch.frustumCulled = false;
    this.wheelMudBatch.visible = false;
    this.wheelRoot.add(this.wheelMudBatch);

    // Tailgate spare: the fifth tire/rim instance rides on the body, not the
    // suspension. The roof is reserved for the low-profile basket and gear.
    this.spareMounts = [
      {
        position: new THREE.Vector3(0.14, 0.82, 2.22),
        quaternion: new THREE.Quaternion().setFromAxisAngle(
          new THREE.Vector3(0, 1, 0),
          Math.PI / 2,
        ),
        scale: 0.9,
      },
    ];
  }

  #buildHeadlightBeam() {
    // A single lightweight spot is enough to sell the beam on AUTO/HIGH.
    const beam = new THREE.SpotLight(0xfff2cc, 0, 26, 0.52, 0.45, 1.6);
    beam.name = "HeadlightBeam";
    beam.position.set(0, 0.7, -2.05);
    beam.target.position.set(0, 0.1, -14);
    beam.castShadow = false;
    beam.visible = false;
    this.chassisPivot.add(beam, beam.target);
    this.headlightBeam = beam;
  }

  /**
   * Phase 6 tier hook. LOW drops the cabin interior, brake calipers and the
   * headlight spot while keeping the sculpted body, lugged tires and live
   * axles; AUTO/HIGH keep everything.
   */
  applyGraphicsQuality(tier = "AUTO") {
    this.graphicsTier = tier;
    const fullDetail = tier !== "LOW";
    if (this.interiorMesh) this.interiorMesh.visible = fullDetail;
    if (this.caliperBatch) this.caliperBatch.visible = fullDetail;
    if (this.headlightBeam) {
      const enabled = fullDetail && this.headlightsOn;
      this.headlightBeam.visible = enabled;
      this.headlightBeam.intensity = enabled ? 55 : 0;
    }
  }

  // ─── Physics Body + RaycastVehicle ───
  #createPhysicsBody() {
    const body = this.physics.createVehicleBody();
    this.body = body;
    this.collisionListener = (event) => this.#handleCollision(event);
    body.addEventListener("collide", this.collisionListener);

    const main = new CANNON.Box(new CANNON.Vec3(0.94, 0.34, 1.96));
    body.addShape(main, new CANNON.Vec3(0, 0.46, 0.02));

    const skid = new CANNON.Box(new CANNON.Vec3(0.72, 0.1, 1.5));
    body.addShape(skid, new CANNON.Vec3(0, 0.02, 0));

    const cab = new CANNON.Box(new CANNON.Vec3(0.86, 0.29, 1.13));
    body.addShape(cab, new CANNON.Vec3(0, 1.07, 0.38));

    const rack = new CANNON.Box(new CANNON.Vec3(0.78, 0.07, 1.1));
    body.addShape(rack, new CANNON.Vec3(0, 1.46, 0.38));

    const frontBumper = new CANNON.Box(new CANNON.Vec3(1.0, 0.1, 0.14));
    body.addShape(frontBumper, new CANNON.Vec3(0, 0.25, -2.14));
    const rearBumper = new CANNON.Box(new CANNON.Vec3(0.98, 0.09, 0.13));
    body.addShape(rearBumper, new CANNON.Vec3(0, 0.23, 2.12));

    body.position.set(
      VEHICLE.spawn.x,
      VEHICLE.chassisSpawnLift + 0.18,
      VEHICLE.spawn.z,
    );
    body.quaternion.setFromEuler(0, 0, 0);
    body.updateMassProperties();

    body.linearDamping = VEHICLE.linearDamping;
    body.angularDamping = VEHICLE.angularDamping;
  }

  #createRaycastVehicle() {
    const raycastVehicle = new CANNON.RaycastVehicle({
      chassisBody: this.body,
      indexRightAxis: 0,
      indexUpAxis: 1,
      indexForwardAxis: 2,
    });

    for (const visual of this.wheels) {
      const { spec } = visual;
      raycastVehicle.addWheel({
        radius: VEHICLE.wheelRadius,
        directionLocal: new CANNON.Vec3(0, -1, 0),
        axleLocal: new CANNON.Vec3(1, 0, 0),
        chassisConnectionPointLocal: new CANNON.Vec3(
          spec.x,
          VEHICLE.wheelConnectionY,
          spec.z,
        ),
        suspensionRestLength: SUSPENSION.restLength,
        maxSuspensionTravel: SUSPENSION.travel,
        suspensionStiffness: SUSPENSION.stiffness,
        dampingCompression: SUSPENSION.dampingCompression,
        dampingRelaxation: SUSPENSION.dampingRelaxation,
        rollInfluence: SUSPENSION.rollInfluence,
        frictionSlip: this.drivetrain.gripScale,
        maxSuspensionForce: 10_000_000,
        isFrontWheel: spec.front,
        useCustomSlidingRotationalSpeed: false,
      });
    }

    this.raycastVehicle = raycastVehicle;
    raycastVehicle.addToWorld(this.world);
    this.#ignoreSteepWheelFaces(raycastVehicle);
  }

  #ignoreSteepWheelFaces(raycastVehicle) {
    const castRay = raycastVehicle.castRay.bind(raycastVehicle);
    raycastVehicle.castRay = (wheel) => {
      const depth = castRay(wheel);
      const result = wheel.raycastResult;
      if (result.body && result.hitNormalWorld.y < MIN_WHEEL_GROUND_NORMAL_Y) {
        result.reset();
        wheel.isInContact = false;
        wheel.suspensionLength = wheel.suspensionRestLength;
        wheel.suspensionRelativeVelocity = 0;
        wheel.clippedInvContactDotSuspension = 1;
        wheel.directionWorld.scale(-1, result.hitNormalWorld);
      }
      return depth;
    };
  }

  #createScratch() {
    this.scratch = {
      forward: new CANNON.Vec3(),
      planeForward: new CANNON.Vec3(0, 0, -1),
      normal: new CANNON.Vec3(),
      temp: new CANNON.Vec3(),
    };
    this.averageNormal = new CANNON.Vec3(0, 1, 0);
  }

  // ─── 60 Hz Drive Model ───
  fixedUpdate(dt, inputState) {
    const body = this.body;
    if (!body) return;

    if (body.position.y < -12) {
      this.resetUpright();
      return;
    }

    const wheels = this.raycastVehicle.wheelInfos;
    const scratch = this.scratch;

    let contacts = 0;
    let normalX = 0, normalY = 0, normalZ = 0;
    for (const wheel of wheels) {
      if (!wheel.isInContact) continue;
      const normal = wheel.raycastResult.hitNormalWorld;
      normalX += normal.x;
      normalY += normal.y;
      normalZ += normal.z;
      contacts += 1;
    }

    this.contactCount = contacts;
    this.groundContacts = contacts;
    this.isGrounded = contacts > 0;

    if (contacts > 0) {
      scratch.normal.set(normalX / contacts, normalY / contacts, normalZ / contacts);
      if (scratch.normal.lengthSquared() < 0.1) scratch.normal.copy(WORLD_UP);
      else scratch.normal.normalize();
      this.averageNormal.copy(scratch.normal);
    } else {
      this.averageNormal.copy(WORLD_UP);
    }

    body.quaternion.vmult(FORWARD, scratch.forward);
    scratch.planeForward.copy(scratch.forward);
    if (this.isGrounded) {
      const projection = scratch.planeForward.dot(this.averageNormal);
      scratch.temp.copy(this.averageNormal);
      scratch.temp.scale(projection, scratch.temp);
      scratch.planeForward.vsub(scratch.temp, scratch.planeForward);
    } else {
      scratch.planeForward.y = 0;
    }
    if (scratch.planeForward.lengthSquared() < 0.01) {
      scratch.planeForward.set(0, 0, -1);
    }
    scratch.planeForward.normalize();

    this.forwardSpeed = body.velocity.dot(scratch.planeForward);
    this.longAccel = clamp((this.forwardSpeed - this.previousSpeed) / dt, -8, 8);

    const speedRatio = clamp(Math.abs(this.forwardSpeed) / 18, 0, 1);
    const steerAngle =
      -inputState.steer *
        VEHICLE.maxSteerAngle *
        (1 - VEHICLE.highSpeedSteerFactor * speedRatio) *
        this.drivetrain.steerScale +
      this.steeringPull;
    this.currentSteer = steerAngle;
    this.raycastVehicle.setSteeringValue(steerAngle, 0);
    this.raycastVehicle.setSteeringValue(steerAngle, 1);

    this.drivetrain.update(dt, inputState, this, scratch.planeForward);
    this.#updateLights(inputState);
    this.#updateCondition(dt, inputState);
    this.previousSpeed = this.forwardSpeed;
  }

  #updateLights(input) {
    const braking =
      (input.brake > 0.05 && this.forwardSpeed > 0.1) ||
      (input.handbrake ?? 0) > 0.05;
    const reversing = input.brake > 0.05 && this.forwardSpeed <= -0.2;
    const targets = this.materials.targets;

    if (this.tailMesh) {
      this.tailMesh.material = braking ? targets.tailBrake : targets.tail;
    }
    if (this.reverseMesh) {
      this.reverseMesh.material = reversing ? targets.reverseOn : targets.reverse;
    }
    if (this.headlightMesh) {
      this.headlightMesh.material = this.headlightsOn
        ? targets.headlightOn
        : targets.headlight;
    }
    if (this.headlightBeam) {
      const enabled = this.headlightsOn && this.graphicsTier !== "LOW";
      this.headlightBeam.visible = enabled;
      this.headlightBeam.intensity = enabled ? 55 : 0;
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
    if (!Number.isFinite(impact) || impact <= RESOURCE.impactVelocityThreshold) return;

    const damage = Math.min(
      RESOURCE.impactDamageMax,
      (impact - RESOURCE.impactVelocityThreshold) * RESOURCE.impactDamageScale,
    );
    if (damage <= 0) return;
    this.lastImpact = impact;
    this.durability = Math.max(0, this.durability - damage);
    this.onImpact?.(impact, damage);
  }

  applyService(dt, active) {
    this.serviceActive = Boolean(active);
    if (!this.serviceActive) return;
    const amount = RESOURCE.serviceRatePerSecond * dt;
    this.fuel = Math.min(RESOURCE.max, this.fuel + amount);
    this.durability = Math.min(RESOURCE.max, this.durability + amount);
  }

  setBodyColor(hex) {
    const paint = this.materials?.targets?.paint;
    if (!paint) return this.bodyColor;
    paint.color.set(hex);
    this.bodyColor = new THREE.Color(hex).getHex();
    return this.bodyColor;
  }

  resetRunState(pose = null) {
    this.drivetrain.mode = DRIVETRAIN.defaultMode;
    this.drivetrain.frontLocked = false;
    this.drivetrain.rearLocked = false;
    this.drivetrain.psi = DRIVETRAIN.psi.default;
    this.fuel = RESOURCE.max;
    this.durability = RESOURCE.max;
    this.serviceActive = false;
    this.lastImpact = 0;
    this.visualSink = 0;
    this.headlightsOn = false;
    this.#updateLights({ brake: 0, handbrake: 0 });
    this.resetUpright(!pose, pose);
  }

  getWinchOriginWorld(target = new THREE.Vector3()) {
    const body = this.body;
    const q = body.quaternion;
    this._winchQuaternion.set(q.x, q.y, q.z, q.w);
    target.set(0, 0.43, -2.36);
    target.applyQuaternion(this._winchQuaternion);
    target.x += body.position.x;
    target.y += body.position.y;
    target.z += body.position.z;
    return target;
  }

  syncVisuals(dt, inputState) {
    const body = this.body;
    if (!body) return;

    this.visualSink = damp(this.visualSink, this.drivetrain.surfaceSink ?? 0, 7, dt);
    const sink = this.visualSink;
    this.root.position.set(
      body.position.x,
      body.position.y - sink * 0.45,
      body.position.z,
    );
    this.root.quaternion.set(
      body.quaternion.x,
      body.quaternion.y,
      body.quaternion.z,
      body.quaternion.w,
    );

    const speedNorm = clamp(Math.abs(this.forwardSpeed) / 14, 0, 1);
    const targetRoll = inputState.steer * VEHICLE.visualLean * speedNorm;
    const targetPitch = clamp(this.longAccel * 0.0035, -VEHICLE.visualPitch, VEHICLE.visualPitch);
    this.chassisPivot.rotation.z = damp(this.chassisPivot.rotation.z, targetRoll, 6, dt);
    this.chassisPivot.rotation.x = damp(this.chassisPivot.rotation.x, targetPitch, 6, dt);
    this.root.updateMatrixWorld(true);

    const wheels = this.raycastVehicle.wheelInfos;

    this.#syncLockedAxle(wheels, 0, 1, this.drivetrain.frontLocked);
    this.#syncLockedAxle(wheels, 2, 3, this.drivetrain.rearLocked);

    const wheelWorld = this._wheelWorld ?? (this._wheelWorld = Array.from(
      { length: 4 },
      () => ({
        position: new THREE.Vector3(),
        quaternion: new THREE.Quaternion(),
      }),
    ));
    const matrix = this._wheelMatrix ?? (this._wheelMatrix = new THREE.Matrix4());
    const scaleVec = this._wheelScale ?? (this._wheelScale = new THREE.Vector3());

    const contactFlags = wheels.map((wheel) => wheel.isInContact);
    for (let i = 0; i < wheels.length; i += 1) {
      this.raycastVehicle.updateWheelTransform(i);
      const transform = wheels[i].worldTransform;
      const entry = wheelWorld[i];
      entry.position.set(
        transform.position.x,
        transform.position.y - sink,
        transform.position.z,
      );
      entry.quaternion.set(
        transform.quaternion.x,
        transform.quaternion.y,
        transform.quaternion.z,
        transform.quaternion.w,
      );

      matrix.compose(entry.position, entry.quaternion, IDENTITY_SCALE);
      this.tireBatch.setMatrixAt(i, matrix);
      this.rimBatch.setMatrixAt(i, matrix);
    }

    // Roof and tailgate spares ride with the body, not the suspension.
    const chassisMatrix = this.chassisPivot.matrixWorld;
    for (let i = 0; i < this.spareMounts.length; i += 1) {
      const mount = this.spareMounts[i];
      scaleVec.setScalar(mount.scale);
      matrix.compose(mount.position, mount.quaternion, scaleVec);
      matrix.premultiply(chassisMatrix);
      this.tireBatch.setMatrixAt(4 + i, matrix);
      this.rimBatch.setMatrixAt(4 + i, matrix);
    }
    this.tireBatch.instanceMatrix.needsUpdate = true;
    this.rimBatch.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < wheels.length; i += 1) {
      wheels[i].isInContact = contactFlags[i];
    }

    this.#updateSuspensionVisuals(wheelWorld);

    // Brake calipers follow each wheel position but never spin.
    if (this.caliperBatch?.visible) {
      const midpoint = this._caliperPoint ?? (this._caliperPoint = new THREE.Vector3());
      for (let i = 0; i < 4; i += 1) {
        const spec = this.wheelSpecs[i];
        midpoint.copy(wheelWorld[i].position);
        midpoint.x -= spec.side * 0.07;
        midpoint.y += 0.12;
        matrix.compose(midpoint, this.root.quaternion, IDENTITY_SCALE);
        this.caliperBatch.setMatrixAt(i, matrix);
      }
      this.caliperBatch.instanceMatrix.needsUpdate = true;
    }

    this.#updateMudAccumulation(dt, wheelWorld);
  }

  #updateSuspensionVisuals(wheelWorld) {
    if (!this.strutBatch || !this.axleBatch) return;
    const matrix = this._gearMatrix ?? (this._gearMatrix = new THREE.Matrix4());
    const quaternion = this._gearQuat ?? (this._gearQuat = new THREE.Quaternion());
    const scale = this._gearScale ?? (this._gearScale = new THREE.Vector3());
    const direction = this._gearDir ?? (this._gearDir = new THREE.Vector3());
    const midpoint = this._gearMid ?? (this._gearMid = new THREE.Vector3());
    const upper = this._gearUpper ?? (this._gearUpper = new THREE.Vector3());
    const lower = this._gearLower ?? (this._gearLower = new THREE.Vector3());
    const chassisMatrix = this.chassisPivot.matrixWorld;

    // Solid axles connect each left/right wheel pair and tilt with them.
    for (let axleIndex = 0; axleIndex < 2; axleIndex += 1) {
      const left = wheelWorld[axleIndex * 2].position;
      const right = wheelWorld[axleIndex * 2 + 1].position;
      midpoint.addVectors(left, right).multiplyScalar(0.5);
      direction.subVectors(right, left);
      if (direction.lengthSq() < 1e-6) direction.set(1, 0, 0);
      direction.normalize();
      quaternion.setFromUnitVectors(X_AXIS, direction);
      scale.set(1, 1, 1);
      matrix.compose(midpoint, quaternion, scale);
      this.axleBatch.setMatrixAt(axleIndex, matrix);
    }
    this.axleBatch.instanceMatrix.needsUpdate = true;

    // Coilovers stretch from the axle perch up to the chassis bucket.
    for (let i = 0; i < 4; i += 1) {
      const spec = this.wheelSpecs[i];
      upper
        .set(
          spec.side * 0.72,
          0.12,
          spec.z + (spec.front ? 0.18 : -0.18),
        )
        .applyMatrix4(chassisMatrix);
      const axleBase = i < 2 ? 0 : 2;
      direction
        .subVectors(
          wheelWorld[axleBase + 1].position,
          wheelWorld[axleBase].position,
        )
        .normalize();
      lower
        .copy(wheelWorld[i].position)
        .addScaledVector(direction, -spec.side * 0.23);
      lower.y += 0.08;
      direction.subVectors(upper, lower);
      const length = Math.max(0.12, direction.length());
      direction.normalize();
      quaternion.setFromUnitVectors(STRUT_UP, direction);
      midpoint.copy(lower).addScaledVector(direction, length * 0.5);
      scale.set(1, length, 1);
      matrix.compose(midpoint, quaternion, scale);
      this.strutBatch.setMatrixAt(i, matrix);
    }
    this.strutBatch.instanceMatrix.needsUpdate = true;
  }

  #updateMudAccumulation(dt, wheelWorld) {
    const wheels = this.raycastVehicle?.wheelInfos;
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

        const rate = surface.surfaceType === "WATER" ? 3.5 : 1.8;
        this.mudFactors[i] = damp(this.mudFactors[i], targetMud, rate, dt);
      }
      maxMud = Math.max(maxMud, this.mudFactors[i]);
    }

    if (this.wheelMudBatch) {
      const matrix = this._wheelMatrix;
      const scaleVec = this._wheelScale;
      for (let i = 0; i < 4; i += 1) {
        const visible = this.mudFactors[i] > 0.05;
        scaleVec.setScalar(visible ? 1 : 0.0001);
        matrix.compose(wheelWorld[i].position, wheelWorld[i].quaternion, scaleVec);
        this.wheelMudBatch.setMatrixAt(i, matrix);
      }
      this.wheelMudBatch.instanceMatrix.needsUpdate = true;
      this.wheelMudBatch.visible = maxMud > 0.05;
      this.materials.targets.mud.opacity = Math.min(0.85, maxMud * 1.1);
    }

    const rearMud = (this.mudFactors[2] + this.mudFactors[3]) * 0.5;
    const frontMud = (this.mudFactors[0] + this.mudFactors[1]) * 0.5;
    const bodyTarget = Math.max(rearMud * 0.8, frontMud * 0.4);

    const bodySurface = drivetrain.currentSurface;
    if (bodySurface?.surfaceType === "WATER") {
      this.bodyMudFactor = damp(this.bodyMudFactor, 0, 4, dt);
    } else {
      this.bodyMudFactor = damp(this.bodyMudFactor, bodyTarget, 1.2, dt);
    }

    if (this.bodyMudMesh) {
      this.bodyMudMesh.visible = this.bodyMudFactor > 0.08;
      this.materials.targets.mudBody.opacity = Math.min(0.75, this.bodyMudFactor);
    }
  }

  #syncLockedAxle(wheels, a, b, locked) {
    if (!locked) return;
    const average = (wheels[a].rotation + wheels[b].rotation) * 0.5;
    wheels[a].rotation = average;
    wheels[b].rotation = average;
  }

  resetUpright(initial = false, pose = null) {
    const body = this.body;
    if (!body) return;

    const limit = TERRAIN.size / 2 - 4;
    const x = pose?.x ?? (initial ? VEHICLE.spawn.x : clamp(body.position.x, -limit, limit));
    const z = pose?.z ?? (initial ? VEHICLE.spawn.z : clamp(body.position.z, -limit, limit));

    const forward = new CANNON.Vec3();
    let dirX, dirZ;
    if (pose) {
      const length = Math.hypot(pose.dirX ?? 0, pose.dirZ ?? -1) || 1;
      dirX = (pose.dirX ?? 0) / length;
      dirZ = (pose.dirZ ?? -1) / length;
    } else {
      body.quaternion.vmult(FORWARD, forward);
      const horizontalLength = Math.hypot(forward.x, forward.z);
      dirX = horizontalLength > 0.2 ? forward.x / horizontalLength : 0;
      dirZ = horizontalLength > 0.2 ? forward.z / horizontalLength : -1;
    }

    const rightX = -dirZ;
    const rightZ = dirX;
    const probeOffsets = [
      [1.01, 1.34], [-1.01, 1.34], [1.01, -1.34], [-1.01, -1.34],
    ];
    let surfaces = 0, surfaceY = 0, normalX = 0, normalY = 0, normalZ = 0;
    for (const [offsetX, offsetZ] of probeOffsets) {
      const px = x + rightX * offsetX + dirX * offsetZ;
      const pz = z + rightZ * offsetX + dirZ * offsetZ;
      const result = new CANNON.RaycastResult();
      this.physics.raycastGround(
        new CANNON.Vec3(px, 45, pz),
        new CANNON.Vec3(px, -5, pz),
        result,
      );
      if (result.hasHit) {
        surfaceY += result.hitPointWorld.y;
        normalX += result.hitNormalWorld.x;
        normalY += result.hitNormalWorld.y;
        normalZ += result.hitNormalWorld.z;
        surfaces += 1;
      }
    }

    let normal = new CANNON.Vec3(0, 1, 0);
    if (surfaces > 0) {
      surfaceY /= surfaces;
      normal.set(normalX, normalY, normalZ);
      if (normal.lengthSquared() < 0.01) normal.set(0, 1, 0);
      else normal.normalize();
    } else {
      const result = new CANNON.RaycastResult();
      this.physics.raycastGround(
        new CANNON.Vec3(x, 45, z),
        new CANNON.Vec3(x, -5, z),
        result,
      );
      if (result.hasHit) {
        surfaceY = result.hitPointWorld.y;
        normal.copy(result.hitNormalWorld);
      }
    }

    if (normal.y < 0.35) normal.set(0, 1, 0);

    const upVec = new THREE.Vector3(normal.x, normal.y, normal.z);
    const forwardVec = new THREE.Vector3(dirX, 0, dirZ);
    forwardVec.addScaledVector(upVec, -forwardVec.dot(upVec));
    if (forwardVec.lengthSq() < 0.001) forwardVec.set(0, 0, -1);
    forwardVec.normalize();

    const rightVec = new THREE.Vector3().crossVectors(forwardVec, upVec).normalize();
    const backVec = forwardVec.clone().negate();
    const orientation = new THREE.Quaternion().setFromRotationMatrix(
      new THREE.Matrix4().makeBasis(rightVec, upVec, backVec),
    );

    body.position.set(
      x,
      surfaceY + (VEHICLE.chassisSpawnLift + VEHICLE.resetClearance) / Math.max(normal.y, 0.5),
      z,
    );
    body.quaternion.set(orientation.x, orientation.y, orientation.z, orientation.w);
    body.velocity.set(0, 0, 0);
    body.angularVelocity.set(0, 0, 0);
    body.force.set(0, 0, 0);
    body.torque.set(0, 0, 0);
    body.wakeUp();

    this.forwardSpeed = 0;
    this.previousSpeed = 0;
    this.longAccel = 0;
    this.steerVisual = 0;
    this.wheelSpin = 0;
    this.drivetrain.reset();

    if (this.raycastVehicle) {
      for (const wheel of this.raycastVehicle.wheelInfos) {
        wheel.engineForce = 0;
        wheel.brake = 0;
        wheel.steering = 0;
        wheel.rotation = 0;
        wheel.deltaRotation = 0;
        wheel.suspensionLength = wheel.suspensionRestLength;
        wheel.isInContact = false;
      }
      for (let i = 0; i < this.raycastVehicle.wheelInfos.length; i += 1) {
        this.raycastVehicle.updateWheelTransform(i);
      }
    }
  }

  getSpeedKmh() {
    const body = this.body;
    if (!body) return 0;
    return Math.hypot(body.velocity.x, body.velocity.z) * 3.6;
  }

  get signedSpeed() { return this.forwardSpeed; }
  get position() { return this.body.position; }

  get isFlipped() {
    const up = new CANNON.Vec3();
    this.body.quaternion.vmult(LOCAL_UP, up);
    return up.y < 0.2;
  }

  get torqueScale() {
    if (this.outOfFuel) return 0;
    if (this.durability < RESOURCE.limpThreshold) return RESOURCE.limpTorqueScale;
    if (this.durability < RESOURCE.damagedThreshold) return RESOURCE.damagedTorqueScale;
    return 1;
  }

  get steeringPull() {
    return this.durability >= RESOURCE.limpThreshold && this.durability < RESOURCE.damagedThreshold
      ? RESOURCE.steeringPull : 0;
  }

  get outOfFuel() { return this.fuel <= 0.001; }

  get conditionBand() {
    if (this.durability < RESOURCE.limpThreshold) return "critical";
    if (this.durability < RESOURCE.damagedThreshold) return "damaged";
    return "healthy";
  }

  get groundStateLabel() {
    if (!this.isGrounded) return "AIRBORNE";
    if (this.contactCount < 4) return `${this.contactCount} WHEEL${this.contactCount === 1 ? "" : "S"}`;
    return "GROUNDED";
  }

  get wheelTelemetry() {
    return this.drivetrain.getWheelTelemetry(this);
  }

  // ─── Public API for light toggle ───
  toggleHeadlights() {
    this.headlightsOn = !this.headlightsOn;
    this.#updateLights({ brake: 0, handbrake: 0 });
    return this.headlightsOn;
  }

  // ─── Cleanup ───
  dispose() {
    this.disposed = true;
    if (this.glbModel) {
      this.glbModel.traverse((child) => {
        if (!child.isMesh) return;
        child.geometry?.dispose();
        if (Array.isArray(child.material)) {
          for (const material of child.material) material?.dispose?.();
        } else {
          child.material?.dispose?.();
        }
      });
      this.glbModel.removeFromParent();
      this.glbModel = null;
    }
    for (const material of Object.values(this.materials.targets)) {
      material.dispose?.();
    }
    for (const mesh of this.mergedBatches.values()) {
      mesh.geometry?.dispose();
    }
    for (const batch of [
      this.tireBatch,
      this.rimBatch,
      this.wheelMudBatch,
      this.axleBatch,
      this.strutBatch,
      this.caliperBatch,
    ]) {
      batch?.geometry?.dispose();
    }

    this.scene.remove(this.root);
    this.scene.remove(this.wheelRoot);

    // Physics
    if (this.body) this.world.removeBody(this.body);
    if (this.raycastVehicle) this.raycastVehicle.removeFromWorld(this.world);
    if (this.collisionListener) this.body?.removeEventListener("collide", this.collisionListener);
  }
}