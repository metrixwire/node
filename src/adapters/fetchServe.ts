import { als, type TraceContext } from '../context'
import type { MetrixWireClient } from '../client'
import { captureException, finishActiveTrace, safeHeap } from '../trace'
import { visitorFromRequest } from '../visitor'

const PATCHED = Symbol.for('metrixwire.fetchServe.patched')

/**
 * Deno and Bun serve fetch-style handlers (`(Request) => Response`) that never
 * touch node:http, so the http.Server patch cannot see them. `Deno.serve` and
 * `Bun.serve` are patched instead: every handler they are given — including
 * Hono's and Elysia's `app.fetch` and Bun's per-route handlers — runs inside a
 * trace, so the db/http/cache adapters attribute their spans to the request.
 */
export function installFetchServers(client: MetrixWireClient): void {
  const g = globalThis as any
  try {
    if (typeof g.Deno?.serve === 'function' && !g.Deno.serve[PATCHED]) patchDenoServe(client, g.Deno)
  } catch {
    /* leave Deno.serve untouched */
  }
  try {
    if (typeof g.Bun?.serve === 'function' && !g.Bun.serve[PATCHED]) patchBunServe(client, g.Bun)
  } catch {
    /* leave Bun.serve untouched */
  }
}

/** Deno.serve(handler) · Deno.serve(options, handler) · Deno.serve({ handler, ... }) */
function patchDenoServe(client: MetrixWireClient, Deno: any): void {
  const original = Deno.serve
  const patched = function serve(this: any, ...args: any[]) {
    try {
      if (typeof args[0] === 'function') {
        args[0] = traced(client, args[0])
      } else if (typeof args[1] === 'function') {
        args[1] = traced(client, args[1])
      } else if (args[0] && typeof args[0].handler === 'function') {
        args[0] = { ...args[0], handler: traced(client, args[0].handler) }
      }
    } catch {
      /* serve unchanged */
    }
    return original.apply(this, args)
  }
  ;(patched as any)[PATCHED] = true
  Deno.serve = patched
}

/** Bun.serve({ fetch, routes }) — routes may map to handlers or per-method handlers. */
function patchBunServe(client: MetrixWireClient, Bun: any): void {
  const original = Bun.serve
  const patched = function serve(this: any, options: any, ...rest: any[]) {
    try {
      if (options && typeof options === 'object') {
        const next: any = { ...options }
        if (typeof options.fetch === 'function') next.fetch = traced(client, options.fetch)
        if (options.routes && typeof options.routes === 'object') {
          next.routes = {}
          for (const [pattern, value] of Object.entries<any>(options.routes)) {
            if (typeof value === 'function') {
              next.routes[pattern] = traced(client, value, pattern)
            } else if (value && typeof value === 'object' && !(value instanceof Response)) {
              const methods: any = {}
              for (const [m, h] of Object.entries<any>(value)) methods[m] = typeof h === 'function' ? traced(client, h, pattern) : h
              next.routes[pattern] = methods
            } else {
              next.routes[pattern] = value // static responses are served by Bun itself
            }
          }
        }
        options = next
      }
    } catch {
      /* serve unchanged */
    }
    return original.call(this, options, ...rest)
  }
  ;(patched as any)[PATCHED] = true
  Bun.serve = patched
}

/** Wrap a fetch handler so each call runs in its own trace. */
function traced(client: MetrixWireClient, handler: (...a: any[]) => any, pattern?: string) {
  if ((handler as any)[PATCHED]) return handler
  const wrapped = function (this: any, req: Request, ...rest: any[]) {
    if (!client.config?.enabled || als.getStore() || !(req instanceof Request)) return handler.call(this, req, ...rest)
    const method = req.method || 'GET'
    const ctx: TraceContext = { route: pattern ? `${method} ${pattern}` : '', method, startedAt: Date.now(), spans: [] }
    if (client.isVisitorCaptureOn()) ctx.visitor = visitorFromRequest(req, peerAddress(req, rest[0]))
    const startHeap = safeHeap()
    const end = (status: number, responseBytes = 0) => {
      if (!ctx.route) ctx.route = `${method} ${pathOf(req)}`
      finishActiveTrace(client, ctx, { startHeap, statusCode: status, responseBytes })
    }
    return als.run(ctx, () => {
      let result: any
      try {
        result = handler.call(this, req, ...rest)
      } catch (err) {
        captureException(err)
        end(500)
        throw err
      }
      if (result && typeof result.then === 'function') {
        return result.then(
          (res: any) => respond(res, end),
          (err: any) => {
            captureException(err)
            end(500)
            throw err
          },
        )
      }
      return respond(result, end)
    })
  }
  ;(wrapped as any)[PATCHED] = true
  return wrapped
}

/**
 * Close the trace for a Response. A declared Content-Length is the size; a
 * body without one is counted as it streams out (the trace then closes when
 * the body ends, or when the client goes away).
 */
function respond(res: any, end: (status: number, bytes?: number) => void): any {
  try {
    if (!(res instanceof Response)) {
      end(200)
      return res
    }
    const header = res.headers.get('content-length')
    const declared = header === null ? NaN : Number(header)
    if (!res.body || res.status === 101 || Number.isFinite(declared)) {
      end(res.status, Number.isFinite(declared) ? declared : 0)
      return res
    }
    let bytes = 0
    let done = false
    const finish = () => {
      if (!done) {
        done = true
        end(res.status, bytes)
      }
    }
    const counted = res.body.pipeThrough(
      new TransformStream({
        transform(chunk: any, controller) {
          bytes += chunk?.byteLength ?? 0
          controller.enqueue(chunk)
        },
        flush: finish,
      }),
    )
    // A client that disconnects cancels the stream: close the trace then.
    const reader = counted.getReader()
    const body = new ReadableStream({
      async pull(controller) {
        const { value, done: last } = await reader.read()
        if (last) {
          finish()
          controller.close()
        } else {
          controller.enqueue(value)
        }
      },
      cancel(reason) {
        finish()
        return reader.cancel(reason)
      },
    })
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers })
  } catch {
    end(res?.status ?? 200)
    return res
  }
}

function pathOf(req: Request): string {
  try {
    return new URL(req.url).pathname || '/'
  } catch {
    return '/'
  }
}

/** The socket peer, from whichever server object this runtime hands the handler (Bun's `server`, Deno's `info`). */
function peerAddress(req: Request, second: any): string | undefined {
  try {
    const bun = second?.requestIP?.(req)?.address
    if (typeof bun === 'string') return bun
    const deno = second?.remoteAddr?.hostname
    return typeof deno === 'string' ? deno : undefined
  } catch {
    return undefined
  }
}
