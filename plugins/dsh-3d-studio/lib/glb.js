/**
 * GLB contract audit without Blender.
 *
 * The repository ships GLBs into React Three Fiber, so the contract is narrow
 * and non-negotiable: named nodes, packed textures, no Draco/KTX2/Meshopt
 * (their decoders spawn Web Workers on cold load), and a size budget.
 *
 * Reads only the JSON chunk of the binary container, so it is fast enough to
 * run after every export.
 */

import { readFileSync, statSync } from 'node:fs'

const FORBIDDEN_EXTENSIONS = new Map([
  ['KHR_draco_mesh_compression', 'Draco decoder loads a Web Worker'],
  ['KHR_texture_basisu', 'KTX2 transcoder loads a Web Worker'],
  ['EXT_meshopt_compression', 'Meshopt decoder loads a Web Worker'],
])

export function auditGlb(filePath, budgets = {}) {
  const bytes = readFileSync(filePath)
  const sizeKB = Math.round((statSync(filePath).size / 1024) * 10) / 10
  if (bytes.length < 20 || bytes.readUInt32LE(0) !== 0x46546c67) {
    throw new Error(`${filePath} is not a binary glTF (GLB) file`)
  }
  const version = bytes.readUInt32LE(4)
  let offset = 12
  let json = null
  while (offset + 8 <= bytes.length) {
    const chunkLength = bytes.readUInt32LE(offset)
    const chunkType = bytes.readUInt32LE(offset + 4)
    const chunkStart = offset + 8
    if (chunkType === 0x4e4f534a) {
      json = JSON.parse(bytes.subarray(chunkStart, chunkStart + chunkLength).toString('utf8'))
      break
    }
    offset = chunkStart + chunkLength
  }
  if (json === null) throw new Error(`${filePath} has no JSON chunk`)

  const used = json.extensionsUsed ?? []
  const required = json.extensionsRequired ?? []
  const forbidden = [...new Set([...used, ...required])]
    .filter((name) => FORBIDDEN_EXTENSIONS.has(name))
    .map((name) => ({ extension: name, reason: FORBIDDEN_EXTENSIONS.get(name) }))

  const nodes = Array.isArray(json.nodes) ? json.nodes : []
  const meshes = Array.isArray(json.meshes) ? json.meshes : []
  const materials = Array.isArray(json.materials) ? json.materials : []
  const images = Array.isArray(json.images) ? json.images : []
  const accessors = Array.isArray(json.accessors) ? json.accessors : []

  let triangles = 0
  for (const mesh of meshes) {
    for (const primitive of mesh.primitives ?? []) {
      const mode = primitive.mode ?? 4
      if (mode !== 4) continue
      const indexAccessor = primitive.indices === undefined ? null : accessors[primitive.indices]
      const positionAccessor = primitive.attributes?.POSITION === undefined
        ? null
        : accessors[primitive.attributes.POSITION]
      const count = indexAccessor?.count ?? positionAccessor?.count ?? 0
      triangles += Math.floor(count / 3)
    }
  }

  const externalImages = images
    .filter((image) => typeof image.uri === 'string' && !image.uri.startsWith('data:'))
    .map((image) => image.uri)
  const embeddedImages = images.filter((image) => image.bufferView !== undefined || String(image.uri ?? '').startsWith('data:')).length
  const nodeNames = nodes.map((node) => node.name).filter((name) => typeof name === 'string' && name.length > 0)

  const warnings = []
  if (forbidden.length > 0) {
    warnings.push(`compressed extensions present: ${forbidden.map((entry) => entry.extension).join(', ')}`)
  }
  if (externalImages.length > 0) {
    warnings.push(`${externalImages.length} external texture file(s); pack them into the GLB`)
  }
  if (nodes.length !== nodeNames.length) {
    warnings.push(`${nodes.length - nodeNames.length} node(s) have no name`)
  }
  if (triangles > (budgets.maxTriangles ?? 150000)) {
    warnings.push(`${triangles} triangles exceed the ${budgets.maxTriangles ?? 150000} budget`)
  }
  if (sizeKB > (budgets.maxSizeKB ?? 1536)) {
    warnings.push(`${sizeKB} KB exceeds the ${budgets.maxSizeKB ?? 1536} KB budget`)
  }
  if (version !== 2) warnings.push(`glTF container version ${version} is not 2`)

  return {
    ok: forbidden.length === 0 && externalImages.length === 0,
    version,
    sizeKB,
    generator: json.asset?.generator ?? 'unknown',
    triangles,
    nodes: nodes.length,
    nodeNames: nodeNames.slice(0, 64),
    meshes: meshes.length,
    materials: materials.length,
    images: { total: images.length, embedded: embeddedImages, external: externalImages.slice(0, 12) },
    animations: (json.animations ?? []).length,
    skins: (json.skins ?? []).length,
    extensionsUsed: used,
    extensionsRequired: required,
    forbiddenExtensions: forbidden,
    warnings,
  }
}
