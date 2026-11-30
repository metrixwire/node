/**
 * The SDK's own package directory (".../node" holding src/ or dist/), taken
 * from this module's own frame, so its frames are skipped wherever it is
 * installed — node_modules, Deno's npm cache or a local checkout.
 */
const SDK_DIR: string | undefined = (() => {
  try {
    const line = (new Error().stack ?? '').split('\n').slice(1).find((l) => /:\d+:\d+/.test(l))
    const m = line?.match(/\(?(?:file:\/\/)?((?:\/|[A-Za-z]:\\)[^():]+):\d+:\d+\)?/)
    if (!m) return undefined
    const parts = m[1].split('/')
    return parts.slice(0, -2).join('/') + '/'
  } catch {
    return undefined
  }
})()

/**
 * Best-effort capture of the application `file:line` that triggered a span,
 * skipping frames inside node_modules and the SDK itself. Returns undefined
 * when nothing useful is found. Cheap enough to run per span; never throws.
 */
export function captureSource(): string | undefined {
  const stack = new Error().stack
  if (!stack) return undefined
  const lines = stack.split('\n').slice(1)
  for (const line of lines) {
    if (line.includes('node_modules')) continue
    if (SDK_DIR && line.includes(SDK_DIR)) continue
    if (line.includes('@metrixwire/node')) continue
    if (line.includes('node:') || line.includes('ext:') || line.includes('internal:')) continue // runtime internals (Node, Deno, Bun)
    // Match "(/abs/path/file.ts:12:5)" or "at /abs/path/file.ts:12:5"
    const m = line.match(/\(?(?:file:\/\/)?((?:\/|[A-Za-z]:\\)[^():]+):(\d+):\d+\)?/)
    if (m) {
      const file = m[1].split('/').slice(-2).join('/')
      return `${file}:${m[2]}`
    }
  }
  return undefined
}
