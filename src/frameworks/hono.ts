import { captureException, setRoute } from '../trace'

/**
 * Optional Hono middleware. The trace is already opened — by `Deno.serve` /
 * `Bun.serve` on Deno and Bun, by the http.Server patch on Node — so this only
 * names it after the matched route (`GET /users/:id`) and records the error
 * Hono turned into a 500. Register it first: `app.use(honoMiddleware())`.
 */
export function honoMiddleware() {
  return async function metrixwireHono(c: any, next: () => Promise<void>): Promise<void> {
    try {
      await next()
    } finally {
      try {
        // After next(), routePath is the path of the handler that ran last.
        const pattern = c?.req?.routePath
        if (typeof pattern === 'string' && pattern && pattern !== '/*' && pattern !== '*') {
          setRoute(`${c.req.method} ${pattern}`)
        }
        if (c?.error) captureException(c.error)
      } catch {
        /* swallow */
      }
    }
  }
}
