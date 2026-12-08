import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { getGraphicsPreset } from "./config.js";

/** Cinematic color grading shader (split toning, vignette, micro-contrast, subtle CA). */
const CinematicGradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uExposure: { value: 1.08 },
    uWarmth: { value: 0.18 },
    uCoolShadows: { value: 0.12 },
    uVignette: { value: 0.18 },
    uContrast: { value: 1.06 },
    uSaturation: { value: 1.04 },
    uChromaticAberration: { value: 0.0008 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uExposure;
    uniform float uWarmth;
    uniform float uCoolShadows;
    uniform float uVignette;
    uniform float uContrast;
    uniform float uSaturation;
    uniform float uChromaticAberration;
    varying vec2 vUv;

    // ACES Filmic Tone Mapping (optimized)
    vec3 acesFilm(vec3 x) {
      float a = 2.51;
      float b = 0.03;
      float c = 2.43;
      float d = 0.59;
      float e = 0.14;
      return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
    }

    // Hue-preserving saturation
    vec3 saturate(vec3 color, float saturation) {
      float luminance = dot(color, vec3(0.2126, 0.7152, 0.0722));
      return mix(vec3(luminance), color, saturation);
    }

    // Split toning: warm highlights, cool shadows
    vec3 splitTone(vec3 color, float warmth, float coolShadows) {
      float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
      vec3 warmTint = vec3(1.0, 0.92, 0.78);
      vec3 coolTint = vec3(0.85, 0.92, 1.0);
      vec3 tone = mix(coolTint, warmTint, smoothstep(0.2, 0.7, luma));
      return color * mix(vec3(1.0), tone, warmth * 0.5 + coolShadows * 0.3);
    }

    // Vignette
    float vignette(vec2 uv, float amount) {
      vec2 center = uv - 0.5;
      float dist = length(center) * 1.414;
      return 1.0 - smoothstep(0.4, 1.0, dist) * amount;
    }

    // Subtle chromatic aberration
    vec3 chromaticAberration(sampler2D tex, vec2 uv, float amount) {
      vec2 offset = (uv - 0.5) * amount;
      float r = texture2D(tex, uv + offset).r;
      float g = texture2D(tex, uv).g;
      float b = texture2D(tex, uv - offset).b;
      return vec3(r, g, b);
    }

    void main() {
      vec2 uv = vUv;
      vec3 color = texture2D(tDiffuse, uv).rgb;

      // Chromatic aberration (before tone mapping for cleaner result)
      if (uChromaticAberration > 0.0) {
        color = chromaticAberration(tDiffuse, uv, uChromaticAberration);
      }

      // Exposure
      color *= uExposure;

      // Tone mapping
      color = acesFilm(color);

      // Split toning
      color = splitTone(color, uWarmth, uCoolShadows);

      // Contrast (around middle gray)
      color = mix(vec3(0.18), color, uContrast);

      // Saturation
      color = saturate(color, uSaturation);

      // Vignette
      color *= vignette(uv, uVignette);

      gl_FragColor = vec4(color, 1.0);
    }
  `,
};

/** Manages the post-processing pipeline per graphics tier. */
export class PostFX {
  constructor(renderer, scene, camera) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.composer = null;
    this.bloomPass = null;
    this.gtaoPass = null;
    this.gradePass = null;
    this.outputPass = null;
    this.enabled = false;
    this.tier = "AUTO";
    this.width = window.innerWidth;
    this.height = window.innerHeight;
  }

  /** Create or rebuild the composer for the given tier. */
  setTier(tier) {
    const preset = getGraphicsPreset(tier);
    this.tier = preset.tier;
    const wantsComposer = preset.postfxEnabled || preset.bloomEnabled || preset.gtaoEnabled;

    if (wantsComposer && !this.composer) {
      this.#createComposer(preset);
    } else if (!wantsComposer && this.composer) {
      this.#disposeComposer();
    } else if (this.composer) {
      this.#reconfigureComposer(preset);
    }
    return preset;
  }

  #createComposer(preset) {
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));

    if (preset.gtaoEnabled) {
      this.gtaoPass = new GTAOPass(this.scene, this.camera, this.width, this.height);
      this.gtaoPass.radius = 0.6;
      this.gtaoPass.attenuationDistance = 35.0;
      this.gtaoPass.thickness = 1.8;
      this.gtaoPass.intensity = 0.9;
      this.gtaoPass.samples = 16;
      this.gtaoPass.denoise = true;
      this.gtaoPass.denoiseKernel = 7;
      this.gtaoPass.denoiseIterations = 2;
      this.gtaoPass.denoiseRadius = 4;
      this.composer.addPass(this.gtaoPass);
    }

    if (preset.bloomEnabled) {
      this.bloomPass = new UnrealBloomPass(
        new THREE.Vector2(this.width, this.height),
        GRAPHICS.bloomStrength,
        GRAPHICS.bloomRadius,
        GRAPHICS.bloomThreshold
      );
      this.bloomPass.threshold = GRAPHICS.bloomThreshold;
      this.bloomPass.strength = GRAPHICS.bloomStrength;
      this.bloomPass.radius = GRAPHICS.bloomRadius;
      this.composer.addPass(this.bloomPass);
    }

    if (preset.postfxEnabled) {
      this.gradePass = new ShaderPass(CinematicGradeShader);
      this.composer.addPass(this.gradePass);
    }

    this.outputPass = new OutputPass();
    this.composer.addPass(this.outputPass);
    this.enabled = true;
  }

  #reconfigureComposer(preset) {
    // Bloom
    if (preset.bloomEnabled && !this.bloomPass) {
      this.bloomPass = new UnrealBloomPass(
        new THREE.Vector2(this.width, this.height),
        GRAPHICS.bloomStrength,
        GRAPHICS.bloomRadius,
        GRAPHICS.bloomThreshold
      );
      this.bloomPass.threshold = GRAPHICS.bloomThreshold;
      this.bloomPass.strength = GRAPHICS.bloomStrength;
      this.bloomPass.radius = GRAPHICS.bloomRadius;
      // Insert before output pass
      const passes = this.composer.passes;
      const outputIndex = passes.findIndex(p => p instanceof OutputPass);
      if (outputIndex > 0) {
        passes.splice(outputIndex, 0, this.bloomPass);
      } else {
        this.composer.addPass(this.bloomPass);
      }
    } else if (!preset.bloomEnabled && this.bloomPass) {
      this.composer.removePass(this.bloomPass);
      this.bloomPass.dispose();
      this.bloomPass = null;
    }

    // GTAO
    if (preset.gtaoEnabled && !this.gtaoPass) {
      this.gtaoPass = new GTAOPass(this.scene, this.camera, this.width, this.height);
      this.gtaoPass.radius = 0.6;
      this.gtaoPass.attenuationDistance = 35.0;
      this.gtaoPass.thickness = 1.8;
      this.gtaoPass.intensity = 0.9;
      this.gtaoPass.samples = 16;
      this.gtaoPass.denoise = true;
      this.gtaoPass.denoiseKernel = 7;
      this.gtaoPass.denoiseIterations = 2;
      this.gtaoPass.denoiseRadius = 4;
      const passes = this.composer.passes;
      const renderIndex = passes.findIndex(p => p instanceof RenderPass);
      if (renderIndex >= 0) {
        passes.splice(renderIndex + 1, 0, this.gtaoPass);
      } else {
        this.composer.addPass(this.gtaoPass);
      }
    } else if (!preset.gtaoEnabled && this.gtaoPass) {
      this.composer.removePass(this.gtaoPass);
      this.gtaoPass.dispose();
      this.gtaoPass = null;
    }

    // Grade
    if (preset.postfxEnabled && !this.gradePass) {
      this.gradePass = new ShaderPass(CinematicGradeShader);
      const passes = this.composer.passes;
      const outputIndex = passes.findIndex(p => p instanceof OutputPass);
      if (outputIndex > 0) {
        passes.splice(outputIndex, 0, this.gradePass);
      } else {
        this.composer.addPass(this.gradePass);
      }
    } else if (!preset.postfxEnabled && this.gradePass) {
      this.composer.removePass(this.gradePass);
      this.gradePass.dispose();
      this.gradePass = null;
    }
  }

  #disposeComposer() {
    if (this.composer) {
      this.composer.dispose();
      this.composer = null;
    }
    if (this.bloomPass) {
      this.bloomPass.dispose();
      this.bloomPass = null;
    }
    if (this.gtaoPass) {
      this.gtaoPass.dispose();
      this.gtaoPass = null;
    }
    if (this.gradePass) {
      this.gradePass.dispose();
      this.gradePass = null;
    }
    if (this.outputPass) {
      this.outputPass.dispose();
      this.outputPass = null;
    }
    this.enabled = false;
  }

  /** Render through the composer. */
  render() {
    if (this.composer) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  /** Handle window resize. */
  setSize(width, height) {
    this.width = width;
    this.height = height;
    if (this.composer) {
      this.composer.setSize(width, height);
      if (this.bloomPass) this.bloomPass.setSize(width, height);
      if (this.gtaoPass) this.gtaoPass.setSize(width, height);
    }
  }

  /** Update time-varying uniforms (e.g., for animated grade). */
  update(dt) {
    if (this.gradePass) {
      // Could animate subtle grade parameters here if desired
    }
    if (this.gtaoPass) {
      // GTAO pass updates internally
    }
  }

  /** Clean up all resources. */
  dispose() {
    this.#disposeComposer();
  }
}

// Re-export GRAPHICS for bloom constants used above
import { GRAPHICS } from "./config.js";