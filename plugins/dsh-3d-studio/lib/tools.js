/**
 * Model-facing tool definitions for the Blender 3D Studio.
 *
 * Four bounded tools cover the production loop:
 *   blender_run      build with a rerunnable Python script
 *   blender_inspect  measure + render + tile a contact sheet (+ GLB contract audit)
 *   blender_style    apply an art-direction preset, hero preview
 *   blender_parts    validate parts.json before geometry
 */

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { applyStyle, inspectAsset, listPresets, resolveArtifact, runBuild } from './blender.js'
import { validatePartsSpec } from './spec.js'

const stringArray = { type: 'array', items: { type: 'string' } }
const nullableString = { oneOf: [{ type: 'null' }, { type: 'string' }] }

function text(value) {
  return [{ type: 'text', text: value }]
}

function tail(value, lines) {
  const all = String(value ?? '').split(/\r?\n/)
  return all.slice(Math.max(0, all.length - lines)).join('\n').trimEnd()
}

function inspectRender(args, value) {
  const lines = [
    `Inspected ${value.input}`,
    `parts ${value.parts} | triangles ${value.triangles} | size ${value.sizeCm.widthX} x ${value.sizeCm.depthY} x ${value.sizeCm.heightZ} cm | floor ${value.floorOffsetMm} mm`,
  ]
  if (value.glb) {
    lines.push(`GLB contract: ${value.glb.ok ? 'PASS' : 'FAIL'} | ${value.glb.triangles} tris | ${value.glb.sizeKB} KB | forbidden ${value.glb.forbidden.length > 0 ? value.glb.forbidden.join(', ') : 'none'}`)
    if (value.glb.warnings.length > 0) lines.push(`GLB warnings: ${value.glb.warnings.join('; ')}`)
  }
  if (value.warnings.length > 0) {
    lines.push('Warnings:')
    for (const warning of value.warnings) lines.push(`- ${warning}`)
  }
  if (value.issues.length > 0) {
    lines.push('Spec issues:')
    for (const issue of value.issues) lines.push(`- ${issue}`)
  }
  if (value.renders.length > 0) {
    lines.push(`Renders (${value.renders.length}): ${value.renders.join(', ')}`)
  }
  if (value.contactSheet) {
    lines.push(`Contact sheet: ${value.contactSheet}`)
    lines.push('Open the contact sheet as an image, list what is wrong in cm/mm against the reference, then fix and re-run (max 3 rounds per part).')
  }
  lines.push(`Full report: ${value.reportPath}`)
  if (value.stdoutTail) lines.push(`Blender log tail:\n${value.stdoutTail}`)
  return text(lines.join('\n'))
}

function runRender(args, value) {
  const lines = [
    `Blender script ${value.ok ? 'succeeded' : 'FAILED'}: ${value.script} (exit ${value.exitCode}, ${Math.round(value.durationMs / 100) / 10}s)`,
  ]
  if (value.timedOut) lines.push('The process was killed after the timeout.')
  if (value.studio) lines.push(`STUDIO_JSON: ${JSON.stringify(value.studio)}`)
  if (value.stdout) lines.push(`stdout tail:\n${tail(value.stdout, 40)}`)
  if (value.stderr) lines.push(`stderr tail:\n${tail(value.stderr, 24)}`)
  lines.push('Measure and render the result with blender_inspect before calling this part done.')
  return text(lines.join('\n'))
}

function styleRender(args, value) {
  if (value.mode === 'catalog') {
    const lines = ['Art-direction presets (tools/blender/style-presets):', '']
    for (const preset of value.presets) {
      const safe = preset.repoSafe ? 'repo-safe' : 'not for Home/Garden/OLED'
      lines.push(`- ${preset.id} — ${preset.label} [${safe}]`)
      if (preset.intent) lines.push(`  ${preset.intent}`)
    }
    lines.push('', 'Pick one with blender_style { preset }, or use strudel-hardware for product surfaces inside the app.')
    return text(lines.join('\n'))
  }
  const applied = value.applied
  const lines = [
    `Applied ${applied.preset} to ${applied.input}`,
    `Saved: ${applied.save}`,
    applied.preview ? `Preview: ${applied.preview}` : 'Preview skipped',
    `Camera ${applied.lens} mm | ${applied.engine} ${applied.samples} samples`,
    'Open the preview, judge composition/lighting/material, then change one variable per round.',
  ]
  return text(lines.join('\n'))
}

function partsRender(args, value) {
  const lines = [`parts spec: ${value.ok ? 'VALID' : 'INVALID'}`]
  if (value.summary) {
    lines.push(`parts ${value.summary.parts} | floor-attached ${value.summary.floorAttached} | units ${value.summary.units} | mechanical controls ${value.summary.mechanicalControls}`)
    if (value.summary.declaredTriangles) lines.push(`declared triangles ${value.summary.declaredTriangles}`)
  }
  if (value.errors.length > 0) {
    lines.push('Errors:')
    for (const error of value.errors) lines.push(`- ${error}`)
  }
  if (value.warnings.length > 0) {
    lines.push('Warnings:')
    for (const warning of value.warnings) lines.push(`- ${warning}`)
  }
  if (value.ok && value.warnings.length === 0) lines.push('No gaps, overlaps or naming problems detected in spec space.')
  return text(lines.join('\n'))
}

export function createTools(settings) {
  return [
    {
      name: 'blender_run',
      description:
        'Run a Blender 4.5 Python script headless (Route 2) and return the exit code, the tail of stdout/stderr, and any STUDIO_JSON payload the script prints. '
        + 'Keep every build step as its own rerunnable .py file under tools/blender/. '
        + 'Render and measure afterwards with blender_inspect; do not judge a build from stdout alone.',
      parameters: {
        type: 'object',
        properties: {
          script: { type: 'string', description: 'Repo-relative path to the .py script, e.g. tools/blender/build_strudel_turntable.py' },
          argv: { ...stringArray, description: 'Optional arguments passed to the script after "--" (each a single string).' },
          timeoutSec: { type: 'number', description: 'Kill the process after this many seconds. Default 600, minimum useful value 60.' },
        },
        required: ['script'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            script: { type: 'string' },
            argv: stringArray,
            exitCode: { type: 'integer' },
            durationMs: { type: 'integer' },
            timedOut: { type: 'boolean' },
            stdout: { type: 'string' },
            stderr: { type: 'string' },
            studio: { oneOf: [{ type: 'null' }, { type: 'object', properties: {}, additionalProperties: true }] },
          },
          required: ['ok', 'script', 'argv', 'exitCode', 'durationMs', 'timedOut', 'stdout', 'stderr'],
          additionalProperties: false,
        },
        render: runRender,
      },
      timeoutMs: 900000,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        return runBuild(settings, args ?? {}, exec)
      },
    },
    {
      name: 'blender_inspect',
      description:
        'Measure and render an existing 3D asset (.blend/.glb/.gltf/.fbx/.obj/.stl) with Blender 4.5 headless. '
        + 'Writes JSON facts (named parts, sizes in cm, triangles, floor offset, unapplied scale, unpacked textures, attachment gaps against parts.json), '
        + 'renders front/side/top/three-quarter EEVEE views into outDir, and tiles them into one contact-sheet.png. '
        + 'For .glb it also audits the export contract: Draco/KTX2/Meshopt, external textures, triangle and size budgets. '
        + 'Open the contact sheet as an image, compare it with the reference, list what is wrong in cm/mm, fix, and repeat for at most 3 rounds per part.',
      parameters: {
        type: 'object',
        properties: {
          input: { type: 'string', description: 'Repo-relative or absolute asset path, e.g. public/models/StrudelAI.glb' },
          parts: { type: 'string', description: 'Optional parts.json / orthographic-spec.json to check attachment gaps and sizes against.' },
          views: {
            type: 'string',
            description: 'Comma-separated QA views: front,side,top,back,three_quarter,exploded, or none for facts only. Default front,side,top,three_quarter.',
          },
          res: { type: 'integer', description: 'Render size in pixels per orthographic view. Default 768; use 320-512 while iterating.' },
          explode: { type: 'number', description: 'Optional exploded-view offset in metres (e.g. 0.08). Renders an extra exploded.png.' },
          preset: { type: 'string', description: 'Style preset id used for the three-quarter hero view and QA lighting (see blender_style catalog).' },
          contactSheet: { type: 'boolean', description: 'Tile the renders into contact-sheet.png. Default true.' },
          outDir: { type: 'string', description: 'Output directory, repo-relative. Default scratch/3d-qa/<asset-name>.' },
          timeoutSec: { type: 'number', description: 'Blender timeout in seconds. Default 300.' },
        },
        required: ['input'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            input: { type: 'string' },
            reportPath: { type: 'string' },
            contactSheet: nullableString,
            parts: { type: 'integer' },
            triangles: { type: 'integer' },
            sizeCm: {
              type: 'object',
              properties: { widthX: { type: 'number' }, depthY: { type: 'number' }, heightZ: { type: 'number' } },
              required: ['widthX', 'depthY', 'heightZ'],
              additionalProperties: false,
            },
            floorOffsetMm: { type: 'number' },
            warnings: stringArray,
            issues: stringArray,
            renders: stringArray,
            glb: {
              oneOf: [
                { type: 'null' },
                {
                  type: 'object',
                  properties: {
                    ok: { type: 'boolean' },
                    triangles: { type: 'integer' },
                    sizeKB: { type: 'number' },
                    forbidden: stringArray,
                    externalTextures: stringArray,
                    warnings: stringArray,
                  },
                  required: ['ok', 'triangles', 'sizeKB', 'forbidden', 'externalTextures', 'warnings'],
                  additionalProperties: false,
                },
              ],
            },
            stdoutTail: { type: 'string' },
          },
          required: ['input', 'reportPath', 'parts', 'triangles', 'sizeCm', 'floorOffsetMm', 'warnings', 'issues', 'renders'],
          additionalProperties: false,
        },
        render: inspectRender,
      },
      timeoutMs: 900000,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        const result = await inspectAsset(settings, args ?? {}, exec)
        const report = result.report
        const issues = []
        const spec = report.specCheck
        if (spec) {
          for (const missing of spec.missingParts ?? []) issues.push(`missing part "${missing}"`)
          for (const issue of spec.issues ?? []) {
            if (issue.kind === 'attachment-gap') issues.push(`${issue.part} -> ${issue.attachesTo}: ${issue.gapMm} mm gap (must be 0)`)
            else if (issue.kind === 'size') issues.push(`${issue.part}: size differs from spec by ${issue.deltaCm.join(' / ')} cm (W/D/H)`)
            else if (issue.kind === 'pivot') issues.push(`${issue.part}: pivot differs from spec by ${issue.deltaMm.join(' / ')} mm`)
            else issues.push(`${issue.part}: ${issue.kind}`)
          }
          for (const floater of spec.floaters ?? []) issues.push(`${floater.part} floats ${floater.nearestPartGapMm} mm from the nearest part`)
        }
        return {
          input: result.input,
          reportPath: result.reportPath,
          contactSheet: result.contactSheet,
          parts: report.totals.meshObjects,
          triangles: report.totals.triangles,
          sizeCm: report.sizeCm,
          floorOffsetMm: report.floorOffsetMm,
          warnings: (report.warnings ?? []).slice(0, 12),
          issues: issues.slice(0, 24),
          renders: Object.values(report.renders?.paths ?? {}),
          glb: result.glb
            ? {
                ok: result.glb.ok,
                triangles: result.glb.triangles,
                sizeKB: result.glb.sizeKB,
                forbidden: result.glb.forbiddenExtensions.map((entry) => entry.extension),
                externalTextures: result.glb.images.external,
                warnings: result.glb.warnings,
              }
            : null,
          stdoutTail: tail(result.log.join('\n'), 12),
        }
      },
    },
    {
      name: 'blender_style',
      description:
        'Apply a cinematic art-direction preset to a 3D scene: world, seamless sweep backdrop, three-point light rig, camera and lens, EEVEE/Cycles settings and AgX colour management. '
        + 'Call without a preset to list the catalog. Presets live in tools/blender/style-presets and are shared with every agent. '
        + 'Saves a styled .blend and renders a hero preview; change one variable per round.',
      parameters: {
        type: 'object',
        properties: {
          input: { type: 'string', description: 'Asset to style (.blend/.glb/.fbx). Required when preset is set.' },
          preset: { type: 'string', description: 'Preset id from the catalog, e.g. strudel-hardware, studio-night, nocturne-brass, grow-subsoil.' },
          save: { type: 'string', description: 'Optional output .blend path. Default scratch/3d-qa/styled/<asset>-<preset>.blend.' },
          preview: { type: 'boolean', description: 'Render the hero preview. Default true.' },
          presetsDir: { type: 'string', description: 'Optional alternate preset directory (repo-relative).' },
        },
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            mode: { type: 'string', enum: ['catalog', 'applied'] },
            presets: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  label: { type: 'string' },
                  intent: { type: 'string' },
                  repoSafe: { type: 'boolean' },
                },
                required: ['id', 'label', 'intent', 'repoSafe'],
                additionalProperties: false,
              },
            },
            applied: {
              oneOf: [
                { type: 'null' },
                {
                  type: 'object',
                  properties: {
                    preset: { type: 'string' },
                    input: { type: 'string' },
                    save: { type: 'string' },
                    preview: nullableString,
                    lens: { type: 'number' },
                    engine: { type: 'string' },
                    samples: { type: 'integer' },
                  },
                  required: ['preset', 'input', 'save', 'preview', 'lens', 'engine', 'samples'],
                  additionalProperties: false,
                },
              ],
            },
          },
          required: ['mode', 'presets', 'applied'],
          additionalProperties: false,
        },
        render: styleRender,
      },
      timeoutMs: 900000,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        const options = args ?? {}
        const presetsDir = options.presetsDir ? resolve(settings.repoRoot, options.presetsDir) : settings.presetsDir
        if (!options.preset) {
          const presets = listPresets(presetsDir).map((preset) => ({
            id: preset.id,
            label: preset.label,
            intent: preset.intent,
            repoSafe: preset.repoSafe,
          }))
          return { mode: 'catalog', presets, applied: null }
        }
        if (!options.input) throw new Error('input is required when preset is set')
        const result = await applyStyle(settings, { ...options, presetsDir }, exec)
        const camera = result.studio?.camera ?? {}
        const render = result.studio?.render ?? {}
        return {
          mode: 'applied',
          presets: [],
          applied: {
            preset: result.preset,
            input: result.input,
            save: result.save,
            preview: result.preview,
            lens: Number(camera.lens) || 0,
            engine: String(render.engine ?? 'BLENDER_EEVEE_NEXT'),
            samples: Number(render.samples) || 0,
          },
        }
      },
    },
    {
      name: 'blender_parts',
      description:
        'Validate parts.json before any geometry exists. Understands both the canonical parts.schema.json spec (metres, pivotBlenderXYZ, attachesTo) '
        + 'and the design-doc dialect (units.metresPerUnit, parent/gap_mm, rig.range01). Checks required fields, the attachment graph (parents exist, no cycles, 0 mm gaps), '
        + 'normalized 0..1 mechanical controls, duplicate node names, overlapping volumes and declared overall size. '
        + 'Run it before modelling and again after export so a wrong number costs one line instead of a rebuild.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Repo-relative parts.json / orthographic-spec.json path.' },
          spec: { type: 'string', description: 'Inline JSON spec, when the file does not exist yet.' },
          toleranceMm: { type: 'number', description: 'Attachment/overlap tolerance in millimetres. Default 2.5.' },
        },
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            errors: stringArray,
            warnings: stringArray,
            summary: {
              oneOf: [
                { type: 'null' },
                {
                  type: 'object',
                  properties: {
                    parts: { type: 'integer' },
                    floorAttached: { type: 'integer' },
                    units: { type: 'string' },
                    anchorReference: nullableString,
                    declaredOverallCm: { oneOf: [{ type: 'null' }, { type: 'array', items: { type: 'number' } }] },
                    declaredTriangles: { oneOf: [{ type: 'null' }, { type: 'integer' }] },
                    mechanicalControls: { type: 'integer' },
                  },
                  required: ['parts', 'floorAttached', 'units', 'anchorReference', 'declaredOverallCm', 'declaredTriangles', 'mechanicalControls'],
                  additionalProperties: false,
                },
              ],
            },
          },
          required: ['ok', 'errors', 'warnings', 'summary'],
          additionalProperties: false,
        },
        render: partsRender,
      },
      timeoutMs: 30000,
      isConcurrencySafe: () => true,
      async execute(args) {
        const options = args ?? {}
        let spec = null
        if (typeof options.spec === 'string' && options.spec.trim() !== '') {
          try {
            spec = JSON.parse(options.spec)
          } catch (error) {
            throw new Error(`inline spec is not valid JSON: ${error.message}`)
          }
        } else if (typeof options.path === 'string' && options.path.trim() !== '') {
          const absolute = resolveArtifact(settings, options.path)
          try {
            spec = JSON.parse(readFileSync(absolute, 'utf8'))
          } catch (error) {
            throw new Error(`cannot read JSON from ${absolute}: ${error.message}`)
          }
        } else {
          throw new Error('provide path or spec')
        }
        return validatePartsSpec(spec, { toleranceMm: Number(options.toleranceMm) || 2.5 })
      },
    },
  ]
}
