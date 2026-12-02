#!/usr/bin/env node
/**
 * Contact sheet for 3D QA renders.
 *
 * Tiles Blender preview renders into ONE image so a coding agent can judge
 * silhouette, proportions and material from all angles in a single look, without
 * loading four images into its context.
 *
 * Zero dependencies: decodes and re-encodes PNG with node:zlib only.
 *
 * Usage:
 *   node tools/blender/contact_sheet.mjs \
 *     --out scratch/blender-qa/contact-sheet.png \
 *     --cell 640 --gutter 16 --bg 0b0d0c \
 *     front=scratch/blender-qa/front.png \
 *     side=scratch/blender-qa/side.png \
 *     top=scratch/blender-qa/top.png \
 *     quarter=scratch/blender-qa/three_quarter.png
 *
 * Cell order is reading order: top-left, top-right, bottom-left, bottom-right.
 * Each cell carries 1-4 warm index dots in its top-left corner so the reading
 * order stays unambiguous in the composed image.
 *
 * Prints one machine-readable line:
 *   CONTACT_SHEET {"path":...,"width":...,"height":...,"cells":[{"label":"front","index":1,...}]}
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { deflateSync, inflateSync } from 'node:zlib'

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function fail(message) {
  process.stderr.write(`contact_sheet: ${message}\n`)
  process.exit(1)
}

function parseCli(argv) {
  const options = { out: null, cell: 640, gutter: 16, bg: '0b0d0c', cols: 0, labels: [], paths: [] }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--out' || arg === '--cell' || arg === '--gutter' || arg === '--bg' || arg === '--cols') {
      const value = argv[i + 1]
      if (value === undefined) fail(`missing value for ${arg}`)
      if (arg === '--out') options.out = value
      else if (arg === '--bg') options.bg = value.replace(/^#/, '')
      else options[arg.slice(2)] = Number(value)
      i += 1
      continue
    }
    if (arg.startsWith('--')) fail(`unknown option ${arg}`)
    const eq = arg.indexOf('=')
    if (eq > 0) {
      options.labels.push(arg.slice(0, eq))
      options.paths.push(arg.slice(eq + 1))
    } else {
      options.labels.push(`cell-${options.paths.length + 1}`)
      options.paths.push(arg)
    }
  }
  if (!options.out) fail('missing --out')
  if (options.paths.length === 0) fail('no render paths given')
  if (!Number.isFinite(options.cell) || options.cell < 64) fail('--cell must be >= 64')
  options.gutter = Math.max(0, Math.round(options.gutter))
  options.cell = Math.round(options.cell)
  return options
}

function decodePng(buffer, source) {
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    fail(`${source} is not a PNG`)
  }
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  const idat = []
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.toString('ascii', offset + 4, offset + 8)
    const data = buffer.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
      interlace = data[12]
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') {
      break
    }
    offset += 12 + length
  }
  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) {
    fail(`${source}: unsupported PNG (bitDepth=${bitDepth}, colorType=${colorType}, interlace=${interlace}); expected 8-bit RGB/RGBA`)
  }
  const channels = colorType === 6 ? 4 : 3
  const stride = width * channels
  const inflated = inflateSync(Buffer.concat(idat))
  if (inflated.length < (stride + 1) * height) fail(`${source}: truncated image data`)
  const pixels = Buffer.alloc(stride * height)
  let cursor = 0
  for (let y = 0; y < height; y += 1) {
    const filter = inflated[cursor]
    cursor += 1
    const row = y * stride
    const previous = (y - 1) * stride
    for (let x = 0; x < stride; x += 1) {
      const raw = inflated[cursor + x]
      const left = x >= channels ? pixels[row + x - channels] : 0
      const up = y > 0 ? pixels[previous + x] : 0
      const upLeft = y > 0 && x >= channels ? pixels[previous + x - channels] : 0
      let value
      switch (filter) {
        case 0:
          value = raw
          break
        case 1:
          value = raw + left
          break
        case 2:
          value = raw + up
          break
        case 3:
          value = raw + ((left + up) >> 1)
          break
        case 4: {
          const estimate = left + up - upLeft
          const distanceLeft = Math.abs(estimate - left)
          const distanceUp = Math.abs(estimate - up)
          const distanceUpLeft = Math.abs(estimate - upLeft)
          const predictor = distanceLeft <= distanceUp && distanceLeft <= distanceUpLeft
            ? left
            : distanceUp <= distanceUpLeft ? up : upLeft
          value = raw + predictor
          break
        }
        default:
          fail(`${source}: unsupported PNG filter ${filter}`)
      }
      pixels[row + x] = value & 0xff
    }
    cursor += stride
  }
  return { width, height, channels, pixels }
}

function toRgba(image) {
  if (image.channels === 4) return image.pixels
  const rgba = Buffer.alloc(image.width * image.height * 4)
  for (let i = 0, j = 0; i < image.pixels.length; i += 3, j += 4) {
    rgba[j] = image.pixels[i]
    rgba[j + 1] = image.pixels[i + 1]
    rgba[j + 2] = image.pixels[i + 2]
    rgba[j + 3] = 255
  }
  return rgba
}

function fitInto(source, targetWidth, targetHeight) {
  const sourceWidth = source.width
  const sourceHeight = source.height
  const scale = Math.min(targetWidth / sourceWidth, targetHeight / sourceHeight)
  const drawWidth = Math.max(1, Math.round(sourceWidth * scale))
  const drawHeight = Math.max(1, Math.round(sourceHeight * scale))
  const boxX = Math.floor((targetWidth - drawWidth) / 2)
  const boxY = Math.floor((targetHeight - drawHeight) / 2)
  return { drawWidth, drawHeight, boxX, boxY }
}

function drawCell(canvas, canvasWidth, image, originX, originY, cell) {
  const rgba = toRgba(image)
  const { drawWidth, drawHeight, boxX, boxY } = fitInto(image, cell, cell)
  for (let y = 0; y < drawHeight; y += 1) {
    const sourceY = Math.min(image.height - 1, Math.floor((y * image.height) / drawHeight))
    const destinationY = originY + boxY + y
    for (let x = 0; x < drawWidth; x += 1) {
      const sourceX = Math.min(image.width - 1, Math.floor((x * image.width) / drawWidth))
      const sourceIndex = (sourceY * image.width + sourceX) * 4
      const destinationIndex = (destinationY * canvasWidth + originX + boxX + x) * 4
      canvas[destinationIndex] = rgba[sourceIndex]
      canvas[destinationIndex + 1] = rgba[sourceIndex + 1]
      canvas[destinationIndex + 2] = rgba[sourceIndex + 2]
      canvas[destinationIndex + 3] = 255
    }
  }
}

function drawDots(canvas, canvasWidth, originX, originY, count) {
  const size = 9
  const gap = 5
  const inset = 16
  for (let index = 0; index < count; index += 1) {
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const target = ((originY + inset + y) * canvasWidth + originX + inset + index * (size + gap) + x) * 4
        canvas[target] = 242
        canvas[target + 1] = 192
        canvas[target + 2] = 114
        canvas[target + 3] = 255
      }
    }
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buffer) {
  let crc = 0xffffffff
  for (let i = 0; i < buffer.length; i += 1) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([length, body, crc])
}

function encodePng(width, height, rgba) {
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 6
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function parseHex(value) {
  const clean = value.padStart(6, '0').slice(-6)
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ]
}

function main() {
  const options = parseCli(process.argv.slice(2))
  const background = parseHex(options.bg)
  const count = options.paths.length
  const columns = options.cols > 0 ? Math.max(1, options.cols) : Math.ceil(Math.sqrt(count))
  const rows = Math.ceil(count / columns)
  const width = options.gutter + columns * (options.cell + options.gutter)
  const height = options.gutter + rows * (options.cell + options.gutter)
  const canvas = Buffer.alloc(width * height * 4)
  for (let i = 0; i < canvas.length; i += 4) {
    canvas[i] = background[0]
    canvas[i + 1] = background[1]
    canvas[i + 2] = background[2]
    canvas[i + 3] = 255
  }

  const cells = []
  options.paths.forEach((path, index) => {
    const absolute = resolve(path)
    const image = decodePng(readFileSync(absolute), absolute)
    const column = index % columns
    const row = Math.floor(index / columns)
    const originX = options.gutter + column * (options.cell + options.gutter)
    const originY = options.gutter + row * (options.cell + options.gutter)
    drawCell(canvas, width, image, originX, originY, options.cell)
    drawDots(canvas, width, originX, originY, index + 1)
    cells.push({ label: options.labels[index], index: index + 1, path: absolute, width: image.width, height: image.height })
  })

  const out = resolve(options.out)
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, encodePng(width, height, canvas))
  process.stdout.write(`CONTACT_SHEET ${JSON.stringify({ path: out, width, height, columns, rows, cells })}\n`)
}

main()
