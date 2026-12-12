# Low Range: Offroad 4x4

**Munja Trail** — a browser-based 3D off-road simulator built around a mechanical 4x4, surface-aware physics, and winch recovery. The terrain, truck, textures, sky, and audio are generated at runtime.

![JavaScript](https://img.shields.io/badge/JavaScript-ES_Modules-F7DF1E?logo=javascript&logoColor=black)
![Three.js](https://img.shields.io/badge/Three.js-0.187.0-000000?logo=three.js&logoColor=white)
![Cannon-es](https://img.shields.io/badge/Cannon--es-0.20.0-4B5563)
![Vite](https://img.shields.io/badge/Vite-8.4.1-646CFF?logo=vite&logoColor=white)
![MIT](https://img.shields.io/badge/License-MIT-22C55E)

## Overview

Low Range is a single-page WebGL game about getting a heavy 4x4 through terrain that punishes momentum. A run starts at Trailhead Dirt Camp and climbs through Boggy Basin, Munja River Crossing, Billy Goat Granite Ridge, and Lookout Summit. Checkpoint gates refuel and repair the truck; fuel burn, impact damage, water depth, tyre pressure, and drivetrain setup change how each stage plays.

The project has no backend and no external model, texture, or audio pack. It is a self-contained technical build focused on vehicle dynamics, per-wheel surface response, procedural rendering, and consistent controls across desktop, touch, and gamepad.

## Key Features

- **Five-stage trail with checkpoint service.** One 240 × 240 m heightfield, sampled 128 times per side, carries the full route from dirt camp to summit. Stopping inside a checkpoint gate restores fuel and body condition.
- **Mechanical 4x4 drivetrain.** Selectable `2H` / `4H` / `4L` transfer case with different speed and torque profiles, independent front and rear differential locks, 10–32 PSI tyre pressure, and a rear-axle handbrake. The chassis uses Cannon's `RaycastVehicle` with independent coil-sprung wheels.
- **Surface-aware traction.** Each wheel samples the terrain at its contact point, so mud, water, and rock apply different grip, rolling drag, and sinkage. The river adds depth-scaled drag and buoyancy; deep water triggers recovery warnings.
- **Winch-based recovery loop.** A 25 m raycast winch anchors to marked trees and boulders, then applies a tension-clamped pull while the player reels in. Fuel, impact damage, submersion damage, and checkpoint repairs keep recovery decisions tied to the run state.
- **Procedural presentation.** Runtime-generated PBR textures, an expedition wagon, sky/IBL, water shader, instanced foliage, dust/mud/water particles, and synthesized engine, tyre, winch, and impact audio. Rendering supports `LOW`, `AUTO`, `HIGH`, and `ULTRA` presets plus Golden Hour, Humid Midday, and Stormy Overcast lighting.
- **Multi-input garage.** Keyboard and mouse, multi-touch HUD with safe-area support, and the HTML5 Gamepad API all feed the same input state. Paint and graphics-preset choices persist in `localStorage`.

## Tech Stack & Architecture

| Layer | Technology |
| --- | --- |
| App shell | HTML5, CSS, vanilla JavaScript ES modules |
| Rendering | Three.js 0.187.0, `EffectComposer`, `UnrealBloomPass`, `OutputPass`, canvas-generated PBR textures |
| Physics | Cannon-es 0.20.0, `RaycastVehicle`, heightfield collider, raycasts, fixed-step simulation |
| Audio | Web Audio API synthesis; no audio files |
| Build | Vite 8.4.1, ES2020 target, manual vendor chunks |
| Hosting | Static `dist/` bundle; deployable to Vercel, Netlify, or GitHub Pages |

`src/main.js` wires the systems together and drives the fixed-step loop. The main runtime data flow is:

```mermaid
flowchart LR
    Input[InputManager<br/>keyboard · touch · gamepad] --> Drivetrain[Drivetrain<br/>range · diffs · tyre PSI]
    Drivetrain --> Vehicle[Vehicle<br/>RaycastVehicle + procedural body]
    Terrain[Terrain heightfield] --> Physics[Cannon-es world]
    Vehicle <--> Physics
    World[World<br/>scenery · water · checkpoints] --> Scene[Three.js scene]
    World --> Physics
    Vehicle --> Scene
    Scene --> PostFX[PostFX<br/>bloom · grade]
    PostFX --> Canvas[WebGL canvas]
    Input --> Winch[Winch]
    Winch --> Vehicle
    Input --> UI[GameUI · Menu · Audio]
    UI --> HUD[HTML HUD]
```

## Project Structure

```text
.
├── index.html              HUD, title screen, modals, touch controls, loading state
├── src/
│   ├── main.js             boot sequence, fixed-step loop, checkpoints, wiring
│   ├── config.js           physics, drivetrain, graphics, camera, winch tuning
│   ├── physics.js          Cannon world and static colliders
│   ├── terrain.js          240 m heightfield, trail gradient, surface queries
│   ├── world.js            scenery, water, checkpoints, lighting, shadows
│   ├── vehicle.js          RaycastVehicle rig, procedural wagon, optional GLB body
│   ├── drivetrain.js       2H/4H/4L, differential locks, tyre pressure, torque
│   ├── winch.js            anchor raycasting, cable mesh, tension, auto-detach
│   ├── camera.js           spring-damped chase camera and orbit controls
│   ├── input.js            keyboard, mouse, multi-touch, gamepad normalization
│   ├── ui.js               telemetry, warnings, 4x4 setup drawer, safe areas
│   ├── menu.js             title/garage, quality and paint persistence, guide
│   ├── audio.js            procedural engine, tyre, winch, hiss, and impact audio
│   ├── particles.js        pooled dust, mud, and water spray
│   ├── postfx.js           bloom, cinematic grade, quality-tier switching
│   ├── textures.js         procedural PBR texture generation
│   └── style.css           responsive HUD, menus, and touch layout
├── docs/screenshot.png     Gameplay capture
├── vite.config.js          Relative base, ES2020 target, vendor chunking
├── package.json            Scripts and pinned dependencies
└── LICENSE                 MIT license
```

## Getting Started

### Prerequisites

- Node.js `^20.19.0` or `>=22.12.0` (the Vite 8 requirement)
- npm
- A WebGL-capable browser with hardware acceleration enabled

No `.env` file or environment variables are required.

### Installation & Setup

```bash
git clone https://github.com/BitCrush777/offroad-car-3d-game.git
cd offroad-car-3d-game
npm ci
```

### Run Locally

```bash
npm run dev
```

The `dev` script includes `--host`, so Vite prints a local URL and a network URL for testing on a phone connected to the same Wi-Fi. Use landscape orientation for the clearest view of ledges and water.

To verify the production bundle:

```bash
npm run build
npm run preview
```

`build` writes the static site to `dist/`; `preview` serves it with the same host flag. The Vite config uses `base: "./"`, so the output also works from a subdirectory.

### Optional Custom Truck Body

The procedural wagon is the default. To use a body-only GLB instead:

1. Create `public/models/`.
2. Add a body-only model at `public/models/truck.glb` (wheels are not required).
3. Restart the dev server or rebuild the bundle.

`src/vehicle.js` probes the file with a `HEAD` request, rejects HTML fallback responses, normalizes the model's longest horizontal dimension to 4.35 m, places its underside 0.54 m above the trail, and keeps the procedural wheels, axles, suspension, and physics intact. A missing or malformed file falls back to the procedural truck.

## Controls

| Action | Desktop | Touch | Gamepad |
| --- | --- | --- | --- |
| Throttle / brake / reverse | `W` / `S` or `↑` / `↓` | `GAS` / `BRK` pedals; drag for partial input | `RT` / `LT` |
| Steer | `A` / `D` or `←` / `→` | Bottom-left `◀` / `▶` pads | Left stick X |
| Handbrake | `Space` | Hold `HANDBRAKE` | `B` |
| Transfer case | `G` to cycle; `1` / `2` / `3` for `2H` / `4H` / `4L` | `4x4 SETUP` drawer | `Y` to cycle |
| Differential locks | `F` front, `V` rear | `4x4 SETUP` drawer | `4x4 SETUP` drawer |
| Tyre pressure | `[` / `]` or `-` / `=` | `4x4 SETUP` drawer | `4x4 SETUP` drawer |
| Winch | Click a marked anchor, hold `E` to reel, `X` to detach | Tap anchor, hold `REEL IN`, tap `DETACH` | Hold `A` to reel |
| Lights / reset / mute | `L` / `R` / `M` | HUD buttons | HUD buttons |
| Telemetry / guide | `H` / Guide button | HUD buttons | HUD buttons |
| Camera | Mouse drag to orbit, wheel to zoom | One-finger drag, two-finger pinch | Not mapped |

The in-game Guide panel contains the full control reference, including the mobile setup drawer and controller mappings.

## Media

<p align="center">
  <img width="100%" src="./docs/screenshot.png" alt="Low Range expedition wagon on the Munja Trail" />
</p>
<p align="center"><sub>Gameplay capture from <code>docs/screenshot.png</code>.</sub></p>

## Current Status

- `npm run build` completes successfully with Vite 8.4.1.
- The current browser runtime stops during scene initialization with a shadow-frustum `TypeError`. The failure reproduces in both the deployed Vercel build and a clean local production preview.
- The live-demo link is intentionally omitted until the boot path is fixed. The capture above is the committed gameplay reference.

## Author & License

Built by **Sai Darshan K** ([@BitCrush777](https://github.com/BitCrush777)).

MIT © 2026 Sai Darshan K. See [LICENSE](./LICENSE).
