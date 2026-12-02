import type { Material } from 'three';

/**
 * Growth reveal: per-branch growth (0..1) lives in one uniform array. Wood and leaves are built once
 * per seed, and the shader reproduces `twigProgress` / `visibleTwigPoints` from plantGeometry.ts:
 *   age = 1.65 g − 0.65 g²;  progress = clamp((age − birth) / (maturity − birth)).
 * A vertex at `aAlong` is visible while aAlong ≤ progress, so the 3D wood matches the DOM hit layer
 * at any growth, and dragging a branch never rebuilds geometry.
 */
export interface GrowthUniforms {
    uGrowth: { value: Float32Array };
}

export function createGrowthUniforms(): GrowthUniforms {
    return { uGrowth: { value: new Float32Array(12) } };
}

const PROGRESS_GLSL = /* glsl */ `
uniform float uGrowth[12];
float gardenProgress(float g, float birth, float maturity) {
    float age = 1.65 * g - 0.65 * g * g;
    return clamp((age - birth) / max(0.001, maturity - birth), 0.0, 1.0);
}`;

/** Wood and tendrils: shrink to the centreline at the growth cut, and discard everything beyond it. */
export function applyWoodReveal(material: Material, uniforms: GrowthUniforms): void {
    material.onBeforeCompile = shader => {
        shader.uniforms.uGrowth = uniforms.uGrowth;
        shader.vertexShader = shader.vertexShader
            .replace('#include <common>', `#include <common>
attribute float aAlong;
attribute float aBranch;
attribute float aBirth;
attribute float aMaturity;
attribute vec3 aCenter;
varying float vGardenCut;
${PROGRESS_GLSL}`)
            .replace('#include <begin_vertex>', `#include <begin_vertex>
{
    float gardenP = gardenProgress(uGrowth[int(aBranch + 0.5)], aBirth, aMaturity);
    float gardenKeep = clamp((gardenP - aAlong) / 0.04 + 0.12, 0.0, 1.0);
    transformed = aCenter + (transformed - aCenter) * gardenKeep;
    vGardenCut = gardenP <= 0.0005 ? -1.0 : gardenP - aAlong;
}`);
        shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', `#include <common>
varying float vGardenCut;`)
            .replace('void main() {', `void main() {
    if (vGardenCut < -0.002) discard;`);
    };
    material.customProgramCacheKey = () => 'garden-wood-reveal';
    material.needsUpdate = true;
}

/** Leaves (instanced): scale in from the leaf base as the wood passes the attachment point. */
export function applyLeafReveal(material: Material, uniforms: GrowthUniforms): void {
    material.onBeforeCompile = shader => {
        shader.uniforms.uGrowth = uniforms.uGrowth;
        shader.vertexShader = shader.vertexShader
            .replace('#include <common>', `#include <common>
attribute vec4 aReveal; // branch, along, birth, maturity
${PROGRESS_GLSL}`)
            .replace('#include <begin_vertex>', `#include <begin_vertex>
{
    float gardenP = gardenProgress(uGrowth[int(aReveal.x + 0.5)], aReveal.z, aReveal.w);
    // At the final attachment there is no remaining twig along which a bud can open.
    float start = min(aReveal.y, 0.90);
    transformed *= smoothstep(start, min(1.0, start + 0.10), gardenP);
}`);
    };
    material.customProgramCacheKey = () => 'garden-leaf-reveal';
    material.needsUpdate = true;
}
