/**
 * botanical_fx.js (v3 — Blender Macro PBR + True 3D Tactile Leaf Displacement)
 * Reusable Three.js (r147.0) 11-effect photorealistic botanical shader & lighting rig.
 * - Keeps original Blender .glb UVs & packed macro PBR textures intact
 * - Displaces ONLY leaf/canopy/spathe/shrub vertices in the vertex shader
 * - Recomputes vertex normals analytically via finite-difference tangent gradients
 * - Layers deep vein-aware relief/emboss, fBM breakup, roughness, AO, SSS, Fresnel & Bloom
 */

(function (global) {
  'use strict';

  const BOTANICAL_FX_CONFIG = {
    // True 3D geometry silhouette displacement (foliage meshes only)
    displacement: {
      enabled: true,
      waveAmplitude: 0.0022,  // subtle organic wave enhancing real ADEL 3D curvature
      waveFreq: 5.8,          // spatial frequency of leaf waves
      marginRipple: 0.0018,   // gentle wavy/rippled margins near |u| -> 0.5
      cupStrength: 0.0022,    // natural micro-cupping without crumpling small leaves
      archStrength: 0.0020,   // gentle midrib micro-arching
      normalEps: 0.012,       // finite-difference step for perturbed vertex normal
    },
    noise: {
      enabled: true,
      scale: 4.5,             // world/UV frequency
      colorBreakup: 0.14,     // muted olive / deep green variation
      agingEdge: 0.08,        // tiny brownish aging warmth on edges
      microSpeckle: 0.055,    // natural organic speckling
    },
    bump: {
      enabled: true,
      strength: 0.145,        // deep tactile micro-relief (02 Deep 3D Emboss)
      veinRelief: 0.22,       // raises veins/midribs physically using texture luma
      frequency: 44.0,        // fine cuticle / soil grit frequency
    },
    roughness: {
      enabled: true,
      leafMin: 0.36,
      leafMax: 0.84,
      soilMin: 0.80,
      soilMax: 0.96,
      variation: 0.22,
    },
    ao: {
      enabled: true,
      hemiIntensity: 0.72,
      contactHeight: 0.24,    // pot/soil contact zone darkening
      contactStrength: 0.36,
      creviceStrength: 0.26,  // wave folds & recessed vein crevices
      foldDarken: 0.16,
    },
    shadow: {
      enabled: true,
      mapSize: 2048,
      bias: -0.0005,
      normalBias: 0.018,
      radius: 2.6,
      frustum: 3.1,
    },
    sss: {
      enabled: true,
      intensity: 0.44,
      distortion: 0.40,
      power: 2.8,
      color: 0xc2e65c,        // warm yellowish-green backlit glow
    },
    reflection: {
      enabled: true,
      floorOpacity: 0.84,     // subtle damp stone/puddle sheen (never mirror-like)
      mirrorColor: 0xaab8c9,
    },
    fresnel: {
      enabled: true,
      leafIntensity: 0.28,
      otherIntensity: 0.10,
      power: 3.0,
      color: 0xdff0e0,        // soft sky/sunlight rim tracing wavy silhouettes
    },
    fog: {
      enabled: true,
      density: 0.072,
    },
    bloom: {
      enabled: true,
      threshold: 1.08,        // high luminance threshold (>= 0.9)
      strength: 0.19,         // subtle selective bloom (0.15 - 0.25)
      greenhouseStrength: 0.25,
      radius: 0.36,
    },
    aces: {
      enabled: true,
      exposureLight: 0.96,
      exposureDark: 1.05,
    },
    // 12. Filmic Editorial Color Grading (IPB-formal cool shadows + warm morning highlights)
    grading: {
      enabled: true,
      contrast: 1.08,              // gentle filmic S-curve contrast
      saturation: 1.07,            // balanced natural botanical vibrance
      shadowTint: 0xdfe9f7,        // subtle cool IPB-slate shadow depth
      highlightTint: 0xfff5e4,     // warm morning sunlight highlight roll-off
      splitStrength: 0.16,         // gentle split-tone blend
      warmth: 0.03,                // subtle organic daylight warmth
    },
  };

  // Shared GLSL 3D Value Noise + multi-octave fBM (usable in both Vertex & Fragment shaders)
  const GLSL_NOISE_LIB = /* glsl */ `
    float bfx_hash(vec3 p) {
      p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
      p *= 17.0;
      return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
    }
    float bfx_noise(vec3 x) {
      vec3 i = floor(x);
      vec3 f = fract(x);
      f = f * f * (3.0 - 2.0 * f);
      return mix(
        mix(mix(bfx_hash(i + vec3(0,0,0)), bfx_hash(i + vec3(1,0,0)), f.x),
            mix(bfx_hash(i + vec3(0,1,0)), bfx_hash(i + vec3(1,1,0)), f.x), f.y),
        mix(mix(bfx_hash(i + vec3(0,0,1)), bfx_hash(i + vec3(1,0,1)), f.x),
            mix(bfx_hash(i + vec3(0,1,1)), bfx_hash(i + vec3(1,1,1)), f.x), f.y),
        f.z
      );
    }
    float bfx_fbm(vec3 p) {
      float v = 0.0;
      float a = 0.5;
      for (int i = 0; i < 3; i++) {
        v += a * bfx_noise(p);
        p = p * 2.07 + vec3(13.1, 7.7, 5.3);
        a *= 0.5;
      }
      return v;
    }
  `;

  function classifyMaterial(matName) {
    const nm = (matName || '').toLowerCase();
    // Strictly exclude wood/stems/twigs/branches/pots/soil from leaf displacement!
    const isWoodOrStem = /branch|twig|stem|trunk|bark|root|petiole|vine|pot|polybag|soil|burlap|rope|celdek|steel|bench|fan|floor|cataphyll|crown|bud|concrete|aisle|curb|gravel|pvc|pipe|aluminum|frame|paranet|shade|panel|box|tank|brass|nozzle|driver|status/.test(nm);
    const isLeafMesh = !isWoodOrStem && /leaf|leaves|canopy|spathe|foliage/.test(nm);
    const isFoliage = isLeafMesh || /petiole|flower/.test(nm);
    return {
      isLeafMesh,
      isFoliage,
      isSoilOrBark: /soil|bark|burlap|rope|celdek|twig|branch|concrete|gravel|curb|aisle/.test(nm),
      isEmissive: /led_grow|status|emit/.test(nm),
      isGlass: /roof|polycarb|glass|paranet|shade/.test(nm),
    };
  }

  function patchBotanicalMaterial(mat, meta, cfg, state, lightDirVec) {
    if (meta.isEmissive || meta.isGlass) return;

    const isLeaf = meta.isLeafMesh;
    const isFoliage = meta.isFoliage;
    const isSoil = meta.isSoilOrBark;
    if (isFoliage) mat.side = THREE.DoubleSide;

    mat.customProgramCacheKey = () =>
      `bfx_v3_${isLeaf ? 'leaf' : isFoliage ? 'fol' : isSoil ? 'soil' : 'std'}`;

    mat.onBeforeCompile = (shader) => {
      // Displacement uniforms (strictly non-zero on leaf meshes only)
      shader.uniforms.uDispOn = { value: isLeaf && state.noise && cfg.displacement.enabled ? 1.0 : 0.0 };
      shader.uniforms.uWaveAmp = { value: cfg.displacement.waveAmplitude };
      shader.uniforms.uWaveFreq = { value: cfg.displacement.waveFreq };
      shader.uniforms.uMarginRipple = { value: cfg.displacement.marginRipple };
      shader.uniforms.uCupStr = { value: cfg.displacement.cupStrength };
      shader.uniforms.uArchStr = { value: cfg.displacement.archStrength };
      shader.uniforms.uNormEps = { value: cfg.displacement.normalEps };

      // Fragment uniforms
      shader.uniforms.uNoiseOn = { value: state.noise ? 1.0 : 0.0 };
      shader.uniforms.uNoiseScale = { value: cfg.noise.scale };
      shader.uniforms.uColorBreakup = { value: isFoliage ? cfg.noise.colorBreakup : cfg.noise.colorBreakup * 0.65 };
      shader.uniforms.uAgingEdge = { value: isFoliage ? cfg.noise.agingEdge : 0.0 };
      shader.uniforms.uMicroSpeckle = { value: cfg.noise.microSpeckle };

      shader.uniforms.uBumpOn = { value: state.bump ? 1.0 : 0.0 };
      shader.uniforms.uBumpStrength = { value: isSoil ? cfg.bump.strength * 1.4 : cfg.bump.strength };
      shader.uniforms.uVeinRelief = { value: isLeaf ? cfg.bump.veinRelief : 0.0 };
      shader.uniforms.uBumpFreq = { value: isSoil ? cfg.bump.frequency * 1.15 : cfg.bump.frequency };

      shader.uniforms.uRoughOn = { value: state.rough ? 1.0 : 0.0 };
      shader.uniforms.uRoughMin = { value: isFoliage ? cfg.roughness.leafMin : isSoil ? cfg.roughness.soilMin : 0.28 };
      shader.uniforms.uRoughMax = { value: isFoliage ? cfg.roughness.leafMax : isSoil ? cfg.roughness.soilMax : 0.80 };
      shader.uniforms.uRoughVar = { value: cfg.roughness.variation };

      shader.uniforms.uAOOn = { value: state.ao ? 1.0 : 0.0 };
      shader.uniforms.uContactH = { value: cfg.ao.contactHeight };
      shader.uniforms.uContactStr = { value: cfg.ao.contactStrength };
      shader.uniforms.uCreviceStr = { value: cfg.ao.creviceStrength };
      shader.uniforms.uFoldDarken = { value: cfg.ao.foldDarken };

      shader.uniforms.uSSS = { value: isFoliage && state.sss ? cfg.sss.intensity : 0.0 };
      shader.uniforms.uSSSDist = { value: cfg.sss.distortion };
      shader.uniforms.uSSSPower = { value: cfg.sss.power };
      shader.uniforms.uSSSColor = { value: new THREE.Color(cfg.sss.color) };

      shader.uniforms.uFresnel = { value: state.fresnel ? (isFoliage ? cfg.fresnel.leafIntensity : cfg.fresnel.otherIntensity) : 0.0 };
      shader.uniforms.uFresnelPower = { value: cfg.fresnel.power };
      shader.uniforms.uFresnelColor = { value: new THREE.Color(cfg.fresnel.color) };

      shader.uniforms.uLightDir = { value: lightDirVec.clone().normalize() };
      shader.uniforms.uIsFoliage = { value: isFoliage ? 1.0 : 0.0 };
      shader.uniforms.uIsLeaf = { value: isLeaf ? 1.0 : 0.0 };

      // 12. Filmic Color Grading uniforms
      shader.uniforms.uGradeOn = { value: state.grading !== false && cfg.grading.enabled ? 1.0 : 0.0 };
      shader.uniforms.uGradeContrast = { value: cfg.grading.contrast };
      shader.uniforms.uGradeSat = { value: cfg.grading.saturation };
      shader.uniforms.uShadowTint = { value: new THREE.Color(cfg.grading.shadowTint) };
      shader.uniforms.uHighTint = { value: new THREE.Color(cfg.grading.highlightTint) };
      shader.uniforms.uSplitStr = { value: cfg.grading.splitStrength };
      shader.uniforms.uGradeWarmth = { value: cfg.grading.warmth };

      mat.userData.bfxShader = shader;

      // ------------------------------------------------------------------
      // VERTEX SHADER: Organic 3D Leaf Wave, Margin Ripple, Cupping & Normal Recompute
      // ------------------------------------------------------------------
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform float uDispOn;
          uniform float uWaveAmp;
          uniform float uWaveFreq;
          uniform float uMarginRipple;
          uniform float uCupStr;
          uniform float uArchStr;
          uniform float uNormEps;
          varying vec3 vBfxWorldPos;
          varying float vBfxDisp;
          varying vec2 vBfxUv;
          ${GLSL_NOISE_LIB}

          float bfx_leafHeight(vec3 p, vec2 uvCoord) {
            float margin = smoothstep(0.18, 0.50, abs(uvCoord.x - 0.5));
            float tip = smoothstep(0.10, 0.95, uvCoord.y);
            float wave = (bfx_fbm(p * uWaveFreq) - 0.5) * 2.0 * uWaveAmp;
            float ripple = sin(uvCoord.y * 16.0 + bfx_noise(p * 3.8) * 4.5) * margin * uMarginRipple;
            float cup = (abs(uvCoord.x - 0.5) * 2.0) * (1.0 - 0.35 * tip) * uCupStr;
            float arch = -pow(tip, 1.8) * uArchStr;
            return wave + ripple + cup + arch;
          }`
        )
        .replace(
          '#include <beginnormal_vertex>',
          `#include <beginnormal_vertex>
          float bfxDispVal = 0.0;
          #ifdef USE_UV
            vBfxUv = uv;
          #else
            vBfxUv = vec2(0.5);
          #endif
          if (uDispOn > 0.5) {
            vec3 bfxRefP = (modelMatrix * vec4(position, 1.0)).xyz;
            float h0 = bfx_leafHeight(bfxRefP, vBfxUv);
            float hx = bfx_leafHeight(bfxRefP + vec3(uNormEps, 0.0, 0.0), vBfxUv + vec2(0.015, 0.0));
            float hz = bfx_leafHeight(bfxRefP + vec3(0.0, 0.0, uNormEps), vBfxUv + vec2(0.0, 0.015));
            vec3 waveGrad = vec3((hx - h0) / uNormEps, 0.0, (hz - h0) / uNormEps);
            objectNormal = normalize(objectNormal - waveGrad * 0.55);
            bfxDispVal = h0;
          }`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vBfxDisp = bfxDispVal;
          if (uDispOn > 0.5) {
            transformed += normalize(normal) * bfxDispVal;
          }`
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
          vBfxWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
        );

      // ------------------------------------------------------------------
      // FRAGMENT SHADER: 01 fBM, 02 Deep Relief/Vein Emboss, 03 Roughness, 04 AO, 06 SSS, 08 Fresnel
      // ------------------------------------------------------------------
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vBfxWorldPos;
          varying float vBfxDisp;
          varying vec2 vBfxUv;
          uniform float uNoiseOn;
          uniform float uNoiseScale;
          uniform float uColorBreakup;
          uniform float uAgingEdge;
          uniform float uMicroSpeckle;
          uniform float uBumpOn;
          uniform float uBumpStrength;
          uniform float uVeinRelief;
          uniform float uBumpFreq;
          uniform float uRoughOn;
          uniform float uRoughMin;
          uniform float uRoughMax;
          uniform float uRoughVar;
          uniform float uAOOn;
          uniform float uContactH;
          uniform float uContactStr;
          uniform float uCreviceStr;
          uniform float uFoldDarken;
          uniform float uSSS;
          uniform float uSSSDist;
          uniform float uSSSPower;
          uniform vec3 uSSSColor;
          uniform float uFresnel;
          uniform float uFresnelPower;
          uniform vec3 uFresnelColor;
          uniform vec3 uLightDir;
          uniform float uIsFoliage;
          uniform float uIsLeaf;
          uniform float uGradeOn;
          uniform float uGradeContrast;
          uniform float uGradeSat;
          uniform vec3 uShadowTint;
          uniform vec3 uHighTint;
          uniform float uSplitStr;
          uniform float uGradeWarmth;
          ${GLSL_NOISE_LIB}`
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
          float bfxN = bfx_fbm(vBfxWorldPos * uNoiseScale);
          float bfxMicro = bfx_noise(vBfxWorldPos * (uNoiseScale * 6.5));
          float bfxTexLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          if (uNoiseOn > 0.5) {
            vec3 oliveShift = vec3(0.92, 1.03, 0.78);
            vec3 deepShift  = vec3(0.84, 0.90, 0.85);
            vec3 organicTint = mix(deepShift, oliveShift, bfxN);
            diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * organicTint, uColorBreakup);
            float speck = (bfxMicro - 0.5) * uMicroSpeckle;
            diffuseColor.rgb = clamp(diffuseColor.rgb + vec3(speck * 0.9, speck * 0.85, speck * 0.65), 0.0, 1.0);
            if (uAgingEdge > 0.001) {
              float edgeZone = smoothstep(0.30, 0.50, abs(vBfxUv.x - 0.5));
              float ageMask = smoothstep(0.62, 0.90, bfxN) * (0.35 + 0.65 * edgeZone) * uAgingEdge;
              diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.28, 0.19, 0.10), ageMask);
            }
          }`
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          if (uRoughOn > 0.5) {
            float rMod = mix(uRoughMin, uRoughMax, clamp(0.55 - bfxTexLuma * 0.35 + (bfxN - 0.5) * 0.45, 0.0, 1.0));
            roughnessFactor = clamp(mix(roughnessFactor, rMod, uRoughVar), 0.06, 0.98);
          }`
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          if (uBumpOn > 0.5 && (uBumpStrength > 0.0001 || uVeinRelief > 0.0001)) {
            float hFine = bfx_fbm(vBfxWorldPos * uBumpFreq) * uBumpStrength;
            float hVein = smoothstep(0.24, 0.68, bfxTexLuma) * uVeinRelief;
            float hTot = hFine + hVein;
            vec3 dPosX = dFdx(vBfxWorldPos);
            vec3 dPosY = dFdy(vBfxWorldPos);
            float dHX = dFdx(hTot);
            float dHY = dFdy(hTot);
            vec3 surfGrad = cross(dPosY, normal) * dHX + cross(normal, dPosX) * dHY;
            normal = normalize(normal - surfGrad * 1.15);
          }`
        )
        .replace(
          '#include <dithering_fragment>',
          `
          vec3 bfxViewDir = normalize(vViewPosition);
          vec3 bfxNrm = normalize(normal);

          if (uAOOn > 0.5) {
            float groundAO = mix(1.0 - uContactStr, 1.0, smoothstep(0.0, uContactH, vBfxWorldPos.y));
            float creviceAO = mix(1.0 - uCreviceStr, 1.0, clamp(dot(bfxNrm, vec3(0.0, 1.0, 0.0)) * 0.5 + 0.5, 0.0, 1.0));
            float foldAO = uIsLeaf > 0.5 ? (1.0 - clamp(-vBfxDisp * 18.0, 0.0, 1.0) * uFoldDarken) : 1.0;
            gl_FragColor.rgb *= groundAO * mix(1.0, creviceAO, 0.65) * foldAO;
          }

          if (uSSS > 0.001 && uIsFoliage > 0.5) {
            vec3 sssVec = normalize(-uLightDir + bfxNrm * uSSSDist);
            float backDot = pow(clamp(dot(bfxViewDir, sssVec), 0.0, 1.0), uSSSPower);
            float edgeThin = 1.0 - abs(dot(bfxNrm, bfxViewDir));
            float veinOpacity = uIsLeaf > 0.5 ? mix(1.0, 0.42, smoothstep(0.32, 0.72, bfxTexLuma)) : 1.0;
            gl_FragColor.rgb += diffuseColor.rgb * uSSSColor * backDot * (0.35 + 0.65 * edgeThin) * veinOpacity * uSSS;
          }

          if (uFresnel > 0.001) {
            float fres = pow(1.0 - max(dot(bfxNrm, bfxViewDir), 0.0), uFresnelPower);
            gl_FragColor.rgb += uFresnelColor * fres * uFresnel;
          }

          // 12. Filmic Editorial Color Grading (split-tone + contrast + vibrance)
          if (uGradeOn > 0.5) {
            vec3 gCol = gl_FragColor.rgb;
            float gLuma = dot(gCol, vec3(0.299, 0.587, 0.114));
            vec3 splitTint = mix(uShadowTint, uHighTint, smoothstep(0.12, 0.88, gLuma));
            gCol = mix(gCol, gCol * splitTint, uSplitStr);
            // Toe-preserving filmic contrast (keeps dark velvet Anthurium detail rich!)
            vec3 sCurve = gCol * gCol * (3.0 - 2.0 * clamp(gCol, 0.0, 1.0));
            float cMix = clamp((uGradeContrast - 1.0) * 1.4, -0.35, 0.45);
            gCol = mix(gCol, sCurve, cMix);
            // Balanced natural saturation & subtle daylight warmth
            float gLuma2 = dot(gCol, vec3(0.299, 0.587, 0.114));
            gCol = mix(vec3(gLuma2), gCol, uGradeSat);
            gCol += vec3(uGradeWarmth * 0.65, uGradeWarmth * 0.25, -uGradeWarmth * 0.45) * smoothstep(0.25, 0.9, gLuma2);
            gl_FragColor.rgb = max(gCol, vec3(0.0));
          }

          #include <dithering_fragment>`
        );
    };
    mat.needsUpdate = true;
  }

  function updatePatchedUniforms(entries, cfg, state) {
    entries.forEach((entry) => {
      const m = entry.mat;
      const meta = entry.meta;
      if (m.normalScale) {
        const s = state.bump ? entry.origNormalScale : 0.0;
        m.normalScale.set(s, s);
      }
      if ('roughnessMap' in m) {
        m.roughnessMap = state.rough ? entry.origRoughMap : null;
        m.roughness = state.rough ? entry.origRoughness : 0.58;
      }
      const sh = m.userData.bfxShader;
      if (!sh) return;
      sh.uniforms.uDispOn.value = meta.isLeafMesh && state.noise && cfg.displacement.enabled ? 1.0 : 0.0;
      sh.uniforms.uWaveAmp.value = cfg.displacement.waveAmplitude;
      sh.uniforms.uMarginRipple.value = cfg.displacement.marginRipple;
      sh.uniforms.uNoiseOn.value = state.noise ? 1.0 : 0.0;
      sh.uniforms.uBumpOn.value = state.bump ? 1.0 : 0.0;
      sh.uniforms.uBumpStrength.value = meta.isSoilOrBark ? cfg.bump.strength * 1.4 : cfg.bump.strength;
      sh.uniforms.uVeinRelief.value = meta.isLeafMesh ? cfg.bump.veinRelief : 0.0;
      sh.uniforms.uRoughOn.value = state.rough ? 1.0 : 0.0;
      sh.uniforms.uAOOn.value = state.ao ? 1.0 : 0.0;
      sh.uniforms.uSSS.value = meta.isFoliage && state.sss ? cfg.sss.intensity : 0.0;
      sh.uniforms.uFresnel.value = state.fresnel
        ? (meta.isFoliage ? cfg.fresnel.leafIntensity : cfg.fresnel.otherIntensity)
        : 0.0;
      if (sh.uniforms.uGradeOn) {
        sh.uniforms.uGradeOn.value = state.grading !== false && cfg.grading.enabled ? 1.0 : 0.0;
        sh.uniforms.uGradeContrast.value = cfg.grading.contrast;
        sh.uniforms.uGradeSat.value = cfg.grading.saturation;
      }
    });
  }

  function disposeModel(root) {
    if (!root) return;
    root.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach((m) => {
          ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'bumpMap'].forEach((k) => {
            if (m[k] && typeof m[k].dispose === 'function') m[k].dispose();
          });
          m.dispose();
        });
      }
    });
  }

  global.BotanicalFX = {
    CONFIG: BOTANICAL_FX_CONFIG,
    classifyMaterial,
    patchBotanicalMaterial,
    updatePatchedUniforms,
    disposeModel,
  };
})(window);
