# Offroad Car 3D Game

Low Range: Offroad 4x4 is a browser-based expedition trail game built with **Three.js** and **Cannon-es**. Drive a detailed 4x4 expedition wagon across the Munja Trail, manage fuel and rig health, lock the diffs, and use the winch to pull yourself out of trouble.

![Offroad wagon preview](docs/preview.jpg)

## Features

- Detailed procedural 4x4 expedition wagon with clearcoat paint, tinted glass, roof rack, snorkel, winch bumper, and beadlock wheels
- Live solid axles, coilovers, suspension articulation, and reactive brake/reverse/headlight lighting
- Arcade-sim off-road physics with 4WD, 4H/4L, front/rear diff locks, and a rear-axle handbrake
- Procedural terrain, water crossings, mud, rocks, and checkpoint services
- Winch recovery, fuel and durability management, and summit summaries
- Keyboard, touch, and gamepad controls with responsive mobile HUD
- Optional GLB vehicle override at `public/models/truck.glb`

## Controls

| Action | Keyboard |
| --- | --- |
| Throttle / brake | `W` / `S` or `↑` / `↓` |
| Steer | `A` / `D` or `←` / `→` |
| Handbrake | `Space` |
| Headlights | `L` |
| Reset run | `R` |
| Toggle telemetry | `H` |
| Toggle audio | `M` |

Touch controls and gamepad input are detected automatically.

## Run locally

```bash
npm install
npm run dev
```

Open the URL shown by Vite (usually `http://localhost:5173`).

## Build

```bash
npm run build
npm run preview
```

The production output is written to `dist/`.

## Optional custom vehicle model

Drop a GLB at `public/models/truck.glb`. It will be auto-scaled to 4.35 m, aligned to the chassis, and used in place of the procedural body shell while retaining the procedural wheels, suspension, and physics. If the file is absent, the procedural wagon is used with no errors.

## Tech stack

- [Three.js](https://threejs.org/) — rendering
- [Cannon-es](https://github.com/pmndrs/cannon-es) — vehicle physics
- [Vite](https://vite.dev/) — development and build tooling
