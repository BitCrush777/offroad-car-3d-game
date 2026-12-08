# Low Range: Offroad 4x4 — Munja Trail

A browser-based 3D off-road 4x4 rock-crawling and trail-recovery simulator built with Three.js and Cannon-es.

![Three.js](https://img.shields.io/badge/Three.js-0.187.0-000000)
![Cannon-es](https://img.shields.io/badge/Cannon--es-0.20.0-4b5563)
![Vite](https://img.shields.io/badge/Vite-8.4.1-646CFF?logo=vite&logoColor=white)
![Vanilla JS](https://img.shields.io/badge/Vanilla_JS-ES_Modules-F7DF1E?logo=javascript&logoColor=black)
![Web Audio API](https://img.shields.io/badge/Web_Audio_API-zero--asset-FF6B35)

**[Play Live Demo](YOUR_DEPLOYED_LINK_HERE)**

<!-- Replace YOUR_DEPLOYED_LINK_HERE with your Vercel or Netlify URL after deploying. -->

![Gameplay Preview](./docs/screenshot.png)

<!-- Replace docs/screenshot.png with a fresh 1600x900 gameplay capture before publishing. -->

Five checkpoint stages climb from a dirt camp through a bog, a river ford, and a granite ridge to a lookout summit. The truck, terrain, textures, and soundscape are generated at runtime — there are no external art or audio files to download.

## Core Gameplay & Simulation Features

### Mechanical 4x4 drivetrain & suspension

- **Long-travel `CANNON.RaycastVehicle` suspension** with four independent coil-sprung wheels (0.48 m rest length, 0.42 m travel), solid axles, and coilovers that visibly articulate and compress.
- **Selectable transfer case** — `2H` (rear drive, 55 km/h cap), `4H` (50/50, 38 km/h), and `4L` (2.8× torque, 16 km/h crawl cap, 3.2× off-throttle engine braking for descents). Defaults to `4H`.
- **Independent front and rear differential locks** — open diffs bias torque to the unloaded wheel; locking an axle splits drive evenly. A locked front axle also reduces available steering angle.
- **Tyre pressure from 10–32 PSI** in 4 PSI steps (default 28 PSI). Lower pressure raises grip from 1.6 to 3.1, improves mud and rock traction, but adds rolling resistance and softens steering response.
- **Rear-axle handbrake** (`Space`) — locks only the rear wheels and cuts up to 90% of drive torque, so the tail can rotate or the truck can hold on a grade.

### Five-stage Munja Trail

- A single **240 m × 240 m heightfield** sampled 128 times per side. The render mesh and Cannon heightfield share the same grid, cell diagonal, and authored trail gradient.
- **Trailhead Dirt Camp → Boggy Basin → Munja River Crossing → Billy Goat Granite Ridge → Lookout Summit**, each with a checkpoint gate and stage banner.
- **Boggy Basin** applies a 0.65 mud-grip factor at the default 28 PSI, extra rolling drag, and 0.14 m of contact sinkage. Wheels progressively cake with visible mud that washes off in water.
- **Munja River** samples depth at each tyre contact, adding depth-scaled hydrodynamic drag and buoyancy. A **DEEP WATER** warning appears above the hood line, and a roof-submersion recovery panel appears if the river wins.
- **Checkpoint service** — stop below 3 km/h inside a gate to refuel and repair at 25% per second.
- **Summit summary** records run time, winch recoveries, remaining fuel, and body condition.

### Winch & survival loop

- **25 m raycast winch** — click or tap a highlighted tree/boulder anchor, then hold `E` or the on-screen reel button. A tensioned cable mesh spans the fairlead to the anchor with a 26 kN tension clamp and 3 m/s reel speed.
- Controlled approach in the last 2.5 m prevents slamming the anchor, and the cable auto-detaches beyond 28 m.
- **Fuel management** — idle burn is 0.008%/s; full throttle adds 0.24%/s in `2H`, scaling to about 0.33%/s in `4L`. At 0% the engine dies, but the electric winch still works.
- **Impact durability** — hits above 5.5 m/s cause up to 32 damage. Below 50% health torque drops to 80%; below 15% the truck enters limp mode at 40% torque. A submerged roof adds 1.6 damage per second.
- **Automatic checkpoint service** restores both fuel and durability when the truck is stopped inside a gate.

### Zero-asset procedural audio

- Saw + triangle engine with a low-pass filter and waveshaper, pitched by RPM and load.
- Surface-aware tyre noise that follows dirt, mud, water, and rock, plus wheel-slip intensity.
- Tension-reactive winch motor whine, pneumatic air-down hiss, and collision impact thuds.
- `AudioContext` unlocks on the first key or pointer gesture, with click-free gain ramps and automatic suspension when the tab is hidden.

### Graphics, camera & garage

- **`LOW` / `AUTO` / `HIGH` presets** switch at runtime: 1.0–2.0 DPR, 1024–2048 px shadows, 45–300 particles, optional grass, and `HIGH`-only UnrealBloom. `LOW` replaces the shadow pass with a contact blob.
- `ACESFilmicToneMapping`, PCF shadows, PMREM image-based lighting from a procedural sky, instanced foliage and scenery, merged vehicle material batches, and canvas-generated PBR textures.
- Spring-damped chase camera with 360° orbit, scroll/pinch zoom, and speed-based auto-recenter while rolling forward.
- Title garage with three clearcoat paints (Olive Drab, Desert Tan, Slate Charcoal) and graphics quality persisted to `localStorage`.

## Controls Reference

Bindings are defined in `src/input.js`; the standard-layout gamepad map is in `src/config.js`.

### Desktop — keyboard & mouse

| Action | Input |
| --- | --- |
| Throttle / brake and reverse | `W` / `S` or `↑` / `↓` |
| Steer left / right | `A` / `D` or `←` / `→` |
| Handbrake (rear axle) | `Space` |
| Cycle transfer case | `G` |
| Select `2H` / `4H` / `4L` | `1` / `2` / `3` |
| Front diff lock | `F` |
| Rear diff lock | `V` |
| Tyre pressure down | `[` or `-` (numpad `-`) |
| Tyre pressure up | `]` or `=` (numpad `+`) |
| Attach winch | Click a highlighted anchor within 25 m |
| Reel winch in | Hold `E` |
| Detach winch | `X` |
| Headlights | `L` |
| Reset upright | `R` |
| Mute audio | `M` |
| Telemetry panel | `H` |
| Controls guide | `?` |
| Orbit camera / zoom | Mouse drag / wheel |

### Mobile & tablet — touchscreen

| Action | Gesture |
| --- | --- |
| Steer | Bottom-left `◀` / `▶` pads; multi-touch supported |
| Throttle | Bottom-right `GAS` pedal; drag up for 10%–100% |
| Brake / reverse | Bottom-right `BRK` pedal; drag up for 0%–100% |
| Handbrake | Hold the `HANDBRAKE` button |
| Attach winch | Tap a highlighted anchor within 25 m |
| Reel / detach winch | Hold `REEL IN` / tap `DETACH` |
| Orbit / zoom | One-finger drag / two-finger pinch |
| Range, lockers, PSI | Collapsible `4x4 SETUP` drawer |
| Portrait play | Rotate prompt; landscape is recommended |

### Controller — HTML5 Gamepad API

| Action | Input |
| --- | --- |
| Steer | Left stick X axis |
| Throttle | `RT` analog trigger |
| Brake / reverse | `LT` analog trigger |
| Handbrake | `B` |
| Reel winch in | Hold `A` |
| Cycle transfer case | `Y` |
| Diff locks / PSI | Not mapped; use the `4x4 SETUP` drawer |

## Project Architecture

```text
.
├── index.html              HUD, title screen, modals, touch controls, loading state
├── package.json            Scripts and runtime dependencies
├── package-lock.json       Locked dependency tree
├── vite.config.js          Relative base, ES2020 target, manual vendor chunks
├── README.md               This file
├── LICENSE                 MIT license
├── docs/
│   └── screenshot.png      README gameplay capture
└── src/
    ├── main.js             Boot, renderer/composer, fixed-step loop, checkpoints, service
    ├── config.js           Physics, drivetrain, graphics, camera, winch, audio, resource tuning
    ├── physics.js          Cannon world, 1/60 s accumulator, static colliders and materials
    ├── vehicle.js          RaycastVehicle rig, procedural wagon, wheels, coilovers, mud, GLB override
    ├── drivetrain.js       2H/4H/4L, diff locks, tyre pressure, torque curve, engine braking
    ├── terrain.js          240 m heightfield mesh + collider, trail gradient, surface oracle
    ├── world.js            Scenery, checkpoint gates, winch anchors, sky/IBL, water shader, shadows
    ├── winch.js            Anchor raycasting, cable mesh, tension servo, reel and auto-detach
    ├── camera.js           Spring chase camera, orbit, zoom, speed-based auto-recenter
    ├── input.js            Keyboard, mouse, multi-touch, gamepad normalization and events
    ├── ui.js               HUD, telemetry, 4x4 setup drawer, warnings, portrait guard
    ├── menu.js             Title/garage, paint and quality persistence, guide, summit summary
    ├── audio.js            Procedural engine, tyre, winch, hiss, and impact synthesis
    ├── particles.js        Pooled dust, mud, and water spray with tiered budgets
    ├── textures.js         Procedural PBR canvas textures for tyres, steel, and mud
    └── style.css           Responsive HUD, menu, safe-area, and touch layout
```

An optional custom body can be added at `public/models/truck.glb`; it is not committed to the repository.

## Getting Started & Local Phone Testing

**Requirements:** Node.js `^20.19.0` or `>=22.12.0` (the Vite 8 requirement) and a WebGL-capable browser.

```bash
npm install
npm run dev
```

The `dev` script already passes `--host`, so Vite prints both a Local and a Network URL.

### Test on a phone over local Wi-Fi

```bash
npm run dev -- --host
```

1. Keep the phone and computer on the same Wi-Fi network.
2. Open the **Network** URL Vite prints (not `localhost`).
3. Allow Node.js through the host firewall if the page does not load.
4. Rotate to landscape for the clearest view of ledges and water.

### Production build

```bash
npm run build
npm run preview -- --host
```

`build` emits the static bundle to `dist/`; `preview` serves it locally. The `preview` script also includes `--host`.

## Deployment & Custom `.glb` Truck Support

The bundle uses `base: "./"`, so it works from a root domain, a subdirectory, or GitHub Pages without rewrite rules.

### Vercel

```bash
npm run build
npx vercel --prod
```

Or import the repository in the Vercel dashboard and accept the default Vite settings.

### Netlify Drop

```bash
npm run build
```

Drag the generated `dist/` folder onto [Netlify Drop](https://app.netlify.com/drop). No build settings are required.

### Custom body with `public/models/truck.glb`

1. Create `public/models/` in the project root.
2. Drop a body-only GLB at `public/models/truck.glb` (no wheels needed).
3. Restart the dev server or rebuild the production bundle.

`src/vehicle.js` probes the file with a `HEAD` request, rejects HTML fallback responses, and then:

- normalizes the model's longest horizontal dimension to **4.35 m**;
- centers it on X/Z and places its underside **0.54 m** above the trail;
- enables shadows on every mesh;
- hides the procedural body shell and fixed accessories;
- keeps the procedural wheels, axles, coilovers, brakes, and physics untouched.

If the file is missing or malformed, the game silently falls back to the procedural expedition wagon. No GLB is bundled with this repository.

## Roadmap

- Additional trails, biomes, and dynamic weather.
- Save/resume runs plus per-checkpoint split times and leaderboards.
- Winch cable collision and wrapping around anchors.
- Remappable gamepad/touch controls and accessibility options.
- Replay, photo mode, and shareable run cards.
- More body styles and expedition accessory loadouts.

## License

MIT © 2026 Sai Darshan K. See [LICENSE](./LICENSE).
