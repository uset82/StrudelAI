/**
 * parts.json validation for "numbers before geometry".
 *
 * Checks the shape of the spec, the attachment graph, normalized mechanical
 * controls, and a few geometric consistency rules that catch the mistakes which
 * cost a full rebuild: floating parts, overlapping volumes, a scale that does
 * not add up, and duplicate node names.
 *
 * Pure data in / data out, so it runs before Blender starts.
 */

const SHAPE_SOURCES = new Set(['code', 'generator', 'procedural-hybrid'])
const CONTROL_KINDS = new Set(['hinge_rad', 'rotary_rad', 'slide_m', 'press_m'])
const AXES = new Set(['X', 'Y', 'Z'])
const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/
const HEX_PATTERN = /^#[0-9a-fA-F]{6}$/

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function isTriple(value, positive = false) {
  return Array.isArray(value)
    && value.length === 3
    && value.every((entry) => isFiniteNumber(entry) && (!positive || entry > 0))
}

function isDesignSpec(spec) {
  if (spec === null || typeof spec !== 'object' || Array.isArray(spec)) return false
  if (typeof spec.version === 'string' && typeof spec.units === 'string') return false
  const parts = spec.parts
  if (!Array.isArray(parts)) return false
  if (spec.units !== null && typeof spec.units === 'object') return true
  return parts.some((part) => part !== null && typeof part === 'object' && (part.parent !== undefined || part.shape !== undefined))
}

/**
 * Design-doc dialect used by `docs/design/garden-3d/parts.json`: scene units,
 * `parent`/`gap_mm` attachment edges, `shape`/`radius`/`z` geometry and a
 * `rig.range01` normalized control. It carries the same invariants that matter
 * before geometry, so validate those and skip the metre-based volume math.
 */
function validateDesignSpec(spec, options = {}) {
  const toleranceMm = options.toleranceMm ?? 2.5
  const errors = []
  const warnings = []
  const push = (list, message) => list.push(message)
  const parts = spec.parts
  const byName = new Map()
  let total = 0

  parts.forEach((part, index) => {
    const prefix = `parts[${index}]`
    if (part === null || typeof part !== 'object' || Array.isArray(part)) {
      push(errors, `${prefix}: must be an object`)
      return
    }
    const name = part.name
    if (typeof name !== 'string' || name.trim() === '') {
      push(errors, `${prefix}.name: required string`)
    } else if (byName.has(name)) {
      push(errors, `${prefix}.name: duplicate part "${name}"`)
    } else {
      byName.set(name, part)
      if (/[<>]/.test(name)) {
        push(warnings, `${name}: template name with <placeholder>; expand to one node name per exported part`)
      }
    }
    if (part.gap_mm !== undefined && (!isFiniteNumber(part.gap_mm) || Math.abs(part.gap_mm) > toleranceMm)) {
      push(errors, `${prefix}.gap_mm: ${part.gap_mm} mm; attachment gaps must be 0 mm`)
    }
    const material = part.material
    if (material === null || typeof material !== 'object') {
      push(warnings, `${prefix}.material: no material declared`)
    } else if (typeof material.hex === 'string' && !HEX_PATTERN.test(material.hex)) {
      push(errors, `${prefix}.material.hex: expected #rrggbb`)
    }
    if (part.rig !== undefined && part.rig !== null) {
      const range = part.rig.range01
      if (!Array.isArray(range) || range.length !== 2 || range[0] !== 0 || range[1] !== 1) {
        push(warnings, `${prefix}.rig.range01: mechanical controls should be normalized to [0, 1]`)
      }
    }
    total += Number.isInteger(part.count) && part.count > 1 ? part.count : 1
  })

  const parents = new Map()
  for (const [name, part] of byName) {
    const parent = part.parent
    if (parent === null || parent === undefined || parent === '') continue
    if (typeof parent !== 'string') {
      push(errors, `${name}.parent: must be a part name or null`)
      continue
    }
    if (!byName.has(parent)) {
      push(errors, `${name}.parent: "${parent}" is not a part in this spec`)
      continue
    }
    if (parent === name) {
      push(errors, `${name}.parent: a part cannot parent itself`)
      continue
    }
    parents.set(name, parent)
  }
  for (const name of parents.keys()) {
    const seen = new Set([name])
    let cursor = parents.get(name)
    while (cursor !== undefined) {
      if (seen.has(cursor)) {
        push(errors, `${name}.parent: attachment cycle through "${cursor}"`)
        break
      }
      seen.add(cursor)
      cursor = parents.get(cursor)
    }
  }

  const floorAttached = [...byName.values()].filter((part) => part.parent === null || part.parent === undefined).length
  const declaredUnits = spec.units && typeof spec.units === 'object' ? String(spec.units.scene ?? 'scene') : String(spec.units ?? 'unspecified')
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    summary: {
      parts: total,
      floorAttached,
      units: declaredUnits,
      anchorReference: typeof spec.anchorReference === 'string'
        ? spec.anchorReference
        : (typeof spec.reference?.image === 'string' ? spec.reference.image : null),
      declaredOverallCm: null,
      declaredTriangles: null,
      mechanicalControls: [...byName.values()].filter((part) => part.rig).length,
    },
  }
}

export function validatePartsSpec(spec, options = {}) {
  const toleranceMm = options.toleranceMm ?? 2.5
  const errors = []
  const warnings = []
  const push = (list, message) => list.push(message)

  if (isDesignSpec(spec)) {
    return validateDesignSpec(spec, { toleranceMm })
  }
  if (spec === null || typeof spec !== 'object' || Array.isArray(spec)) {
    return { ok: false, errors: ['spec must be a JSON object'], warnings: [], summary: null }
  }
  if (typeof spec.version !== 'string' || spec.version.trim() === '') push(errors, 'version: required string, e.g. "1.0.0"')
  if (!['cm', 'm'].includes(spec.units)) push(errors, 'units: must be "cm" or "m"')
  if (typeof spec.anchorReference !== 'string' || spec.anchorReference.trim() === '') {
    push(errors, 'anchorReference: required real-world dimension used to calibrate scale')
  }
  const overall = spec.overallSizeCm
  if (overall === null || typeof overall !== 'object') {
    push(errors, 'overallSizeCm: required object { width, depth, height }')
  } else {
    for (const key of ['width', 'depth', 'height']) {
      if (!isFiniteNumber(overall[key]) || overall[key] <= 0) push(errors, `overallSizeCm.${key}: required positive number`)
    }
  }
  const parts = spec.parts
  if (!Array.isArray(parts) || parts.length === 0) {
    push(errors, 'parts: required non-empty array')
    return { ok: false, errors, warnings, summary: null }
  }

  const byName = new Map()
  const unitScaleToCm = spec.units === 'm' ? 100 : 1
  let totalTriangles = 0
  let floorAttached = 0

  parts.forEach((part, index) => {
    const prefix = `parts[${index}]`
    if (part === null || typeof part !== 'object' || Array.isArray(part)) {
      push(errors, `${prefix}: must be an object`)
      return
    }
    const name = part.name
    if (typeof name !== 'string' || !NAME_PATTERN.test(name)) {
      push(errors, `${prefix}.name: required exporter-safe node name (letters, digits, underscore)`)
    } else if (byName.has(name)) {
      push(errors, `${prefix}.name: duplicate part name "${name}"`)
    } else {
      byName.set(name, part)
    }
    if (!SHAPE_SOURCES.has(part.shapeSource)) {
      push(errors, `${prefix}.shapeSource: must be code | generator | procedural-hybrid`)
    }
    if (!isTriple(part.sizeMeters, true)) {
      push(errors, `${prefix}.sizeMeters: required [widthX, depthY, heightZ] positive numbers in metres`)
    }
    if (!isTriple(part.pivotBlenderXYZ)) {
      push(errors, `${prefix}.pivotBlenderXYZ: required [x, y, z] numbers from the base centre`)
    }
    const attachesTo = part.attachesTo
    if (attachesTo !== null && attachesTo !== undefined && typeof attachesTo !== 'string') {
      push(errors, `${prefix}.attachesTo: must be a part name, "floor", or null`)
    }
    const material = part.material
    if (material === null || typeof material !== 'object') {
      push(errors, `${prefix}.material: required object { name, hex, metallic, roughness }`)
    } else {
      if (typeof material.name !== 'string' || material.name.trim() === '') push(errors, `${prefix}.material.name: required string`)
      if (typeof material.hex !== 'string' || !HEX_PATTERN.test(material.hex)) push(errors, `${prefix}.material.hex: required #rrggbb`)
      if (!isFiniteNumber(material.metallic) || material.metallic < 0 || material.metallic > 1) {
        push(errors, `${prefix}.material.metallic: required number 0..1`)
      }
      if (!isFiniteNumber(material.roughness) || material.roughness < 0.05 || material.roughness > 1) {
        push(warnings, `${prefix}.material.roughness: use 0.05..1; below 0.10 clips white on large flats`)
      }
    }
    if (part.mechanicalControl01 !== undefined && part.mechanicalControl01 !== null) {
      const control = part.mechanicalControl01
      if (typeof control !== 'object' || !CONTROL_KINDS.has(control.kind)) {
        push(errors, `${prefix}.mechanicalControl01.kind: hinge_rad | rotary_rad | slide_m | press_m`)
      }
      if (!AXES.has(control.axis)) push(errors, `${prefix}.mechanicalControl01.axis: X | Y | Z`)
      if (!Array.isArray(control.range) || control.range.length !== 2 || !control.range.every(isFiniteNumber)) {
        push(errors, `${prefix}.mechanicalControl01.range: [min, max]`)
      } else if (control.range[0] === control.range[1]) {
        push(errors, `${prefix}.mechanicalControl01.range: min and max must differ`)
      }
    }
    if (isFiniteNumber(part.triangles)) totalTriangles += part.triangles
    if (attachesTo === 'floor') floorAttached += 1
  })

  // Attachment graph: parents must exist and no chain may cycle.
  const parents = new Map()
  for (const [name, entry] of byName) {
    const parent = entry?.attachesTo
    if (parent === undefined || parent === null || parent === '' || parent === 'floor') continue
    if (typeof parent !== 'string') continue
    if (!byName.has(parent)) {
      push(errors, `${name}.attachesTo: "${parent}" is not a part in this spec`)
      continue
    }
    if (parent === name) {
      push(errors, `${name}.attachesTo: a part cannot attach to itself`)
      continue
    }
    parents.set(name, parent)
  }
  for (const name of parents.keys()) {
    const seen = new Set([name])
    let cursor = parents.get(name)
    while (cursor !== undefined) {
      if (seen.has(cursor)) {
        push(errors, `${name}.attachesTo: attachment cycle through "${cursor}"`)
        break
      }
      seen.add(cursor)
      cursor = parents.get(cursor)
    }
  }
  if (floorAttached === 0) push(warnings, 'no part attaches to "floor": nothing defines the ground contact')

  // Volume heuristics: pivot centre +/- half size, converted to cm.
  const volumes = new Map()
  for (const [name, part] of byName) {
    if (!isTriple(part.sizeMeters, true) || !isTriple(part.pivotBlenderXYZ)) continue
    const half = part.sizeMeters.map((value) => (value * unitScaleToCm) / 2)
    const centre = part.pivotBlenderXYZ.map((value) => value * unitScaleToCm)
    volumes.set(name, {
      centre,
      half,
      low: centre.map((value, axis) => value - half[axis]),
      high: centre.map((value, axis) => value + half[axis]),
    })
  }
  const names = [...volumes.keys()]
  for (let i = 0; i < names.length; i += 1) {
    for (let j = i + 1; j < names.length; j += 1) {
      const a = volumes.get(names[i])
      const b = volumes.get(names[j])
      const overlap = [0, 1, 2].map((axis) => Math.min(a.high[axis], b.high[axis]) - Math.max(a.low[axis], b.low[axis]))
      const intersecting = overlap.every((value) => value > toleranceMm / 10)
      if (intersecting && parents.get(names[i]) !== names[j] && parents.get(names[j]) !== names[i]) {
        push(warnings, `"${names[i]}" and "${names[j]}" occupy the same volume in spec space (${overlap.map((value) => Math.round(value * 10) / 10).join(' x ')} cm overlap)`)
      }
      if (parents.get(names[i]) === names[j] || parents.get(names[j]) === names[i]) {
        const separation = overlap.map((value) => Math.max(0, -value))
        const gap = Math.sqrt(separation.reduce((total, value) => total + value ** 2, 0))
        if (gap > toleranceMm / 10) {
          push(warnings, `"${names[i]}" -> "${names[j]}" has a ${(gap * 10).toFixed(1)} mm gap in spec space`)
        }
      }
    }
  }

  // Floating parts: a part with no attachment edge and no floor contact.
  const attachedNames = new Set(parents.keys())
  for (const [name, entry] of byName) {
    if (entry?.attachesTo === 'floor') attachedNames.add(name)
  }
  for (const [name, volume] of volumes) {
    if (attachedNames.has(name)) continue
    if (Math.abs(volume.low[2]) <= toleranceMm / 10) continue
    let nearest = Infinity
    for (const [otherName, other] of volumes) {
      if (otherName === name) continue
      const separation = [0, 1, 2].map((axis) => Math.max(
        0,
        volume.low[axis] - other.high[axis],
        other.low[axis] - volume.high[axis],
      ))
      const gap = Math.sqrt(separation.reduce((total, value) => total + value ** 2, 0))
      nearest = Math.min(nearest, gap)
    }
    if (Number.isFinite(nearest) && nearest > toleranceMm / 10) {
      push(warnings, `"${name}" floats ${(nearest * 10).toFixed(1)} mm from the nearest part and is not attached to anything`)
    }
  }

  // Overall size sanity: union of spec volumes vs declared overallSizeCm.
  if (overall && typeof overall === 'object' && volumes.size > 0) {
    const low = [Infinity, Infinity, Infinity]
    const high = [-Infinity, -Infinity, -Infinity]
    for (const volume of volumes.values()) {
      for (const axis of [0, 1, 2]) {
        low[axis] = Math.min(low[axis], volume.low[axis])
        high[axis] = Math.max(high[axis], volume.high[axis])
      }
    }
    const union = [high[0] - low[0], high[1] - low[1], high[2] - low[2]]
    const declared = [overall.width, overall.depth, overall.height]
    const delta = union.map((value, axis) => Math.round((value - declared[axis]) * 10) / 10)
    if (delta.some((value) => Math.abs(value) > 0.5)) {
      push(warnings, `declared overallSizeCm differs from the spec volume union by ${delta.join(' / ')} cm (W/D/H)`)
    }
  }

  const triangleBudget = spec.triangleBudget
  if (isFiniteNumber(triangleBudget) && totalTriangles > 0 && totalTriangles > triangleBudget) {
    push(warnings, `${totalTriangles} declared triangles exceed triangleBudget ${triangleBudget}`)
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    summary: {
      parts: byName.size,
      floorAttached,
      units: spec.units,
      anchorReference: spec.anchorReference ?? null,
      declaredOverallCm: overall ? [overall.width, overall.depth, overall.height] : null,
      declaredTriangles: totalTriangles || null,
      mechanicalControls: [...byName.values()].filter((part) => part.mechanicalControl01).length,
    },
  }
}
