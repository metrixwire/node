import { currentContext } from '../context'
import { toExceptionMeta } from '../trace'
import type { ExceptionMeta } from '../types'

const PATCHED = Symbol.for('metrixwire.console.patched')

/**
 * Remember the first error logged with `console.error` during a request.
 *
 * Frameworks catch a handler's exception before it reaches the server — to
 * render an error page or a JSON 500 — and log it on the way: SvelteKit's
 * default `handleError`, Express's final handler, Next.js, Nuxt and most
 * hand-written `catch (e) { console.error(e); return 500 }` blocks. Without
 * this the trace only says "500", with no exception and no stack. The error is
 * attached only if the request then ends with a 5xx (see trace.ts).
 */
export function installConsole(): void {
  const target = console as any
  const original = target.error
  if (typeof original !== 'function' || original[PATCHED]) return

  const patched = function (this: unknown, ...args: unknown[]) {
    try {
      const ctx = currentContext()
      if (ctx && !ctx.loggedError) {
        const found = fromLogArgs(args)
        if (found) ctx.loggedError = { ...found, handled: true }
      }
    } catch {
      /* never let instrumentation break logging */
    }
    return original.apply(this, args)
  }
  ;(patched as any)[PATCHED] = true
  target.error = patched
}

/** `TypeError: message\n    at …` as printed by `console.error(err.stack)` (Express). */
const STACK_TEXT = /^([A-Za-z_$][\w$.]*(?:Error|Exception)[\w$]*):\s?(.*)\n\s+at\s/m

function fromLogArgs(args: unknown[]): ExceptionMeta | undefined {
  for (const a of args) {
    if (a instanceof Error) return toExceptionMeta(a)
    if (a && typeof a === 'object' && typeof (a as any).stack === 'string' && typeof (a as any).message === 'string') {
      return toExceptionMeta(a)
    }
  }
  for (const a of args) {
    if (typeof a !== 'string') continue
    const m = a.match(STACK_TEXT)
    if (m) {
      const stack = a.slice(m.index).split('\n').slice(0, 8).join('\n')
      return { type: m[1], message: m[2], stack }
    }
  }
  return undefined
}
