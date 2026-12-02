/**
 * Process plumbing for the Blender Studio tools.
 *
 * Everything here is a thin, deterministic wrapper over two repository scripts:
 *   tools/blender/blender_studio.py   (scene facts, QA renders, art direction)
 *   tools/blender/contact_sheet.mjs   (four renders -> one image)
 *
 * Keeping the engine in the repository means Codex, Claude Code, ZCode and
 * Antigravity can run the exact same commands without this plugin.
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import { auditGlb } from './glb.js'

const OUTPUT_LIMIT = 20000

export function resolveSettings(config = {}) {
  const repoRoot = config.repoRoot ? resolve(config.repoRoot) : resolve(import.meta.dirname, '..', '..', '..')
  return {
    repoRoot,
    outRoot: config.outRoot ? resolve(repoRoot, config.outRoot) : join(repoRoot, 'scratch', '3d-qa'),
    presetsDir: config.presetsDir
      ? resolve(repoRoot, config.presetsDir)
      : join(repoRoot, 'tools', 'blender', 'style-presets'),
    studioScript: join(repoRoot, 'tools', 'blender', 'blender_studio.py'),
    contactScript: join(repoRoot, 'tools', 'blender', 'contact_sheet.mjs'),
    blenderPath: resolveBlenderPath(config.blenderPath),
    timeoutMs: Number(config.timeoutMs) > 0 ? Number(config.timeoutMs) : 300000,
  }
}

function resolveBlenderPath(configured) {
  const candidates = [
    configured,
    process.env.BLENDER_BIN,
    'C:\\Program Files\\Blender Foundation\\Blender 4.5\\blender.exe',
    'C:\\Program Files\\Blender Foundation\\Blender 4.4\\blender.exe',
    '/Applications/Blender.app/Contents/MacOS/Blender',
    'blender',
  ].filter((candidate) => typeof candidate === 'string' && candidate.trim() !== '')
  for (const candidate of candidates) {
    if (candidate === 'blender') return candidate
    if (existsSync(candidate)) return candidate
  }
  return 'blender'
}

export function runProcess(command, args, options = {}) {
  return new Promise((resolvePromise) => {
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 300000
    let child
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: options.env ?? process.env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      resolvePromise({ code: -1, stdout: '', stderr: String(error?.message ?? error), timedOut: false, aborted: false, spawnError: true })
      return
    }
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let aborted = false
    const append = (current, chunk) => {
      const next = current + chunk
      return next.length > OUTPUT_LIMIT ? next.slice(-OUTPUT_LIMIT) : next
    }
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk) => { stdout = append(stdout, chunk) })
    child.stderr?.on('data', (chunk) => { stderr = append(stderr, chunk) })
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)
    const onAbort = () => {
      aborted = true
      child.kill('SIGKILL')
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    const settle = (code, spawnError) => {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      resolvePromise({ code, stdout, stderr, timedOut, aborted, spawnError })
    }
    child.on('error', (error) => {
      stderr = append(stderr, `\n[spawn] ${error.message}`)
      settle(-1, true)
    })
    child.on('close', (code) => settle(code ?? -1, false))
  })
}

function parseStudioMarker(stdout) {
  const lines = stdout.split(/\r?\n/).filter((line) => line.startsWith('STUDIO_JSON '))
  if (lines.length === 0) return null
  try {
    return JSON.parse(lines[lines.length - 1].slice('STUDIO_JSON '.length))
  } catch {
    return null
  }
}

export function resolveArtifact(settings, path) {
  if (typeof path !== 'string' || path.trim() === '') throw new Error('a file path is required')
  const absolute = resolve(settings.repoRoot, path)
  if (!existsSync(absolute)) throw new Error(`file not found: ${absolute}`)
  return absolute
}

export function listPresets(presetsDir) {
  if (!existsSync(presetsDir)) return []
  return readdirSync(presetsDir)
    .filter((entry) => entry.endsWith('.json'))
    .map((entry) => {
      try {
        const preset = JSON.parse(readFileSync(join(presetsDir, entry), 'utf8'))
        return {
          id: preset.id ?? basename(entry, '.json'),
          label: preset.label ?? preset.id ?? basename(entry, '.json'),
          intent: preset.intent ?? '',
          repoSafe: preset.repoSafe !== false,
          palette: preset.palette ?? {},
          camera: preset.camera ?? {},
          render: preset.render ?? {},
          materials: preset.materials ?? [],
        }
      } catch {
        return null
      }
    })
    .filter(Boolean)
    .sort((a, b) => a.label.localeCompare(b.label))
}

function slug(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'asset'
}

function assertPresetId(preset) {
  if (typeof preset !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(preset)) {
    throw new Error(`invalid preset id "${preset}"; expected lowercase kebab-case`)
  }
}

async function buildContactSheet(settings, outDir, res, renders) {
  const order = ['front', 'side', 'top', 'three_quarter', 'exploded', 'back']
  const entries = order
    .filter((name) => typeof renders[name] === 'string' && existsSync(renders[name]))
    .map((name) => `${name}=${renders[name]}`)
  if (entries.length < 2) return null
  const sheetPath = join(outDir, 'contact-sheet.png')
  const cell = Math.max(240, Math.min(640, Number(res) || 640))
  const args = [settings.contactScript, '--out', sheetPath, '--cell', String(cell), '--gutter', '16', ...entries]
  const electron = process.versions.electron !== undefined
  const attempt = async (command, env) => runProcess(command, args, {
    cwd: settings.repoRoot,
    timeoutMs: 120000,
    env,
  })
  let result = await attempt(process.execPath, electron ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' } : process.env)
  if (result.code !== 0 && electron) {
    result = await attempt('node', process.env)
  }
  if (result.code !== 0 || !existsSync(sheetPath)) return null
  return sheetPath
}

export async function inspectAsset(settings, options = {}, exec = {}) {
  const input = resolveArtifact(settings, options.input)
  const outDir = options.outDir
    ? resolve(settings.repoRoot, options.outDir)
    : join(settings.outRoot, slug(basename(input, extname(input))))
  const res = Number(options.res) > 0 ? Math.round(Number(options.res)) : 768
  const views = typeof options.views === 'string' && options.views.trim() !== '' ? options.views.trim() : 'front,side,top,three_quarter'
  const timeoutMs = Number(options.timeoutSec) > 0 ? Number(options.timeoutSec) * 1000 : settings.timeoutMs
  mkdirSync(outDir, { recursive: true })

  const args = ['report', '--input', input, '--out-dir', outDir, '--res', String(res), '--views', views]
  if (options.parts) args.push('--parts', resolveArtifact(settings, options.parts))
  if (Number(options.explode) > 0) args.push('--explode', String(Number(options.explode)))
  if (options.preset) {
    assertPresetId(options.preset)
    const presetPath = join(settings.presetsDir, `${options.preset}.json`)
    if (!existsSync(presetPath)) throw new Error(`unknown style preset "${options.preset}"`)
    args.push('--preset-json', presetPath)
  }

  const run = await runProcess(settings.blenderPath, ['--background', '-noaudio', '--python', settings.studioScript, '--', ...args], {
    cwd: settings.repoRoot,
    timeoutMs,
    signal: exec.signal,
  })
  const reportPath = join(outDir, 'studio-report.json')
  if (run.code !== 0 || !existsSync(reportPath)) {
    const reason = run.timedOut ? `Blender timed out after ${Math.round(timeoutMs / 1000)}s` : `Blender exited with code ${run.code}`
    throw new Error(`${reason}. ${run.stderr.split(/\r?\n/).filter(Boolean).slice(-8).join(' | ')}`)
  }
  const report = JSON.parse(readFileSync(reportPath, 'utf8'))
  const contactSheet = options.contactSheet === false || views === 'none'
    ? null
    : await buildContactSheet(settings, outDir, res, report.renders?.paths ?? {})
  const glb = extname(input).toLowerCase() === '.glb'
    ? auditGlb(input, { maxTriangles: Number(options.maxTriangles) || undefined, maxSizeKB: Number(options.maxSizeKB) || undefined })
    : null
  return { input, outDir, reportPath, report, contactSheet, glb, log: run.stdout.split(/\r?\n/).filter((line) => line.startsWith('[studio]') || line.startsWith('  WARN')) }
}

export async function runBuild(settings, options = {}, exec = {}) {
  if (typeof options.script !== 'string' || options.script.trim() === '') throw new Error('script is required')
  const script = resolveArtifact(settings, options.script)
  if (extname(script).toLowerCase() !== '.py') throw new Error('script must be a .py file')
  const argv = Array.isArray(options.argv) ? options.argv.filter((value) => typeof value === 'string') : []
  const timeoutMs = Number(options.timeoutSec) > 0 ? Number(options.timeoutSec) * 1000 : Math.max(settings.timeoutMs, 600000)
  const started = Date.now()
  const run = await runProcess(
    settings.blenderPath,
    ['--background', '-noaudio', '--python-exit-code', '1', '--python', script, '--', ...argv],
    { cwd: settings.repoRoot, timeoutMs, signal: exec.signal },
  )
  const payload = parseStudioMarker(run.stdout)
  return {
    ok: run.code === 0,
    script,
    argv,
    exitCode: run.code,
    durationMs: Date.now() - started,
    timedOut: run.timedOut,
    stdout: run.stdout,
    stderr: run.stderr,
    studio: payload,
  }
}

export async function applyStyle(settings, options = {}, exec = {}) {
  assertPresetId(options.preset)
  const presetsDir = options.presetsDir ? resolve(settings.repoRoot, options.presetsDir) : settings.presetsDir
  const presetPath = join(presetsDir, `${options.preset}.json`)
  if (!existsSync(presetPath)) {
    const available = listPresets(presetsDir).map((preset) => preset.id)
    throw new Error(`unknown style preset "${options.preset}". Available: ${available.join(', ')}`)
  }
  const input = resolveArtifact(settings, options.input)
  const base = slug(basename(input, extname(input)))
  const savePath = options.save
    ? resolve(settings.repoRoot, options.save)
    : join(settings.outRoot, 'styled', `${base}-${options.preset}.blend`)
  const previewPath = options.preview === false
    ? null
    : typeof options.preview === 'string'
      ? resolve(settings.repoRoot, options.preview)
      : join(settings.outRoot, 'styled', `${base}-${options.preset}.png`)
  const args = ['style', '--input', input, '--preset-json', presetPath, '--save', savePath]
  if (previewPath) args.push('--preview', previewPath)
  const run = await runProcess(settings.blenderPath, ['--background', '-noaudio', '--python', settings.studioScript, '--', ...args], {
    cwd: settings.repoRoot,
    timeoutMs: settings.timeoutMs,
    signal: exec.signal,
  })
  if (run.code !== 0) {
    throw new Error(`Blender style failed with code ${run.code}. ${run.stderr.split(/\r?\n/).filter(Boolean).slice(-8).join(' | ')}`)
  }
  const payload = parseStudioMarker(run.stdout)
  return { input, preset: options.preset, save: savePath, preview: previewPath, studio: payload, log: run.stdout.split(/\r?\n/).filter((line) => line.startsWith('[studio]')) }
}
