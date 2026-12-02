/**
 * DeepSeek Harness Host plugin: Blender 3D Studio.
 *
 * Registers four tools that wrap the repository's shared Blender engine, so the
 * agent can build, measure, light and audit 3D assets without composing shell
 * commands. The engine itself lives in tools/blender/ and stays usable by
 * Codex, Claude Code, ZCode and Antigravity without this plugin.
 */

import { resolveSettings } from './lib/blender.js'
import { createTools } from './lib/tools.js'

export const name = 'dsh-3d-studio'
export const inject = ['tools']

export function apply(ctx, config = {}) {
  const settings = resolveSettings(config ?? {})
  for (const tool of createTools(settings)) {
    ctx.effect(() => ctx.tools.register(tool))
  }
}
