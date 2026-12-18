import { type SourcePlugin } from '@slandr/shared'
import { loadedPlugins } from '../pluginApi/index.js'
import { packageFacts } from './pluginPackage.js'

/**
 * The server's plugins as /source lists them (1.0.0, GET /api/instance/source): each plugin's own name, and what its
 * package.json says (lib/pluginPackage.ts), never a path. Read once: the plugins don't change while the server runs.
 */
let listed: Promise<SourcePlugin[]> | null = null
export function pluginSources(): Promise<SourcePlugin[]> {
  listed ??= loadedPlugins().then((plugins) => Promise.all(plugins.map(async ({ name, spec }) => ({ name, ...(await packageFacts(spec)) }))))
  return listed
}
