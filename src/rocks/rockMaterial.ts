import * as THREE from "three";
import { REACH, SHRINK_START } from "./rocks.ts";
import { BUMP_GLSL, NOISE_GLSL } from "../shaderHelpers.ts";
import { DRONE_OCCLUSION_GLSL, hullDiscsUniform } from "../drone/droneOcclusion.ts";

// Cobbles: per-instance colour (InstancedMesh.setColorAt) plus mottling and small pits so
// they read as weathered ice rather than smooth plastic. The noise runs on the unit rock's own
// coordinates, so the pattern stays attached to each rock and scales with it.

export function createRockMaterial(): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85 });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uHullDiscs = hullDiscsUniform;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vRockP;\nvarying float vRockScale;\nvarying vec3 vRockCentre;")
      // vRockP: unit rock, about −1..1. vRockScale: its size in metres, from the instance matrix.
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        vRockP = position;
        vRockScale = length(instanceMatrix[0].xyz);
        // Shrink to nothing over the last part of the rock's reach (rocks.ts), so it never pops.
        vRockCentre = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
        float eyeDistance = distance(cameraPosition, vRockCentre);
        float reach = ${(2 * REACH).toFixed(1)} * vRockScale; // the scale is the long semi-axis
        transformed *= 1.0 - clamp((eyeDistance / reach - ${SHRINK_START}) / ${(1 - SHRINK_START).toFixed(4)}, 0.0, 1.0);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>\nvarying vec3 vRockP;\nvarying float vRockScale;\nvarying vec3 vRockCentre;\n${NOISE_GLSL}${BUMP_GLSL}${DRONE_OCCLUSION_GLSL}${ROCK_GLSL}`,
      )
      .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb *= rockMottle();")
      .replace("#include <aomap_fragment>", "#include <aomap_fragment>\nreflectedLight.indirectDiffuse *= droneSkyVisibility(vRockCentre);")
      .replace("#include <normal_fragment_maps>", "#include <normal_fragment_maps>\nnormal = bumpNormal(normal, -vViewPosition, rockRelief());");
  };
  return material;
}

const ROCK_GLSL = /* glsl */ `

// 3D-ish noise from three 2D projections of the rock's surface.
float rockNoise(vec3 p) {
  return (qNoiseAA(p.xy + 3.1) + qNoiseAA(p.yz + 7.7) + qNoiseAA(p.zx + 1.3)) / 3.0;
}

/** Brightness: broad organic staining plus fine speckle. */
float rockMottle() {
  float stain = smoothstep(0.35, 0.65, rockNoise(vRockP * 2.5));
  float speck = rockNoise(vRockP * 22.0);
  return (1.0 - 0.22 * stain) * (0.88 + 0.24 * speck);
}

/** Small pits and roughness: height in metres (unit-rock units × the rock's size), for the bump map. */
float rockRelief() {
  return (0.03 * rockNoise(vRockP * 9.0) + 0.012 * rockNoise(vRockP * 30.0)) * vRockScale;
}
`;
