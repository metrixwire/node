import { currentContext, recordSpan } from '../context'

const PATCHED = Symbol.for('metrixwire.postgresjs.patched')
/** Per-query marker (the class-level PATCHED would be inherited by every instance). */
const SEEN = Symbol('metrixwire.postgresjs.seen')

/**
 * Patch postgres.js (the `postgres` package — Drizzle's `drizzle-orm/postgres-js`,
 * Bun/Deno stacks) at its `Query` class. Every query, tagged template or
 * `sql.unsafe()`, is a `Query` whose `handle()` runs exactly once when it is
 * first awaited; that is where the caller's trace context is captured and its
 * resolve/reject are wrapped to record the span.
 *
 * postgres.js ships separate ESM and CJS builds with separate `Query` classes,
 * so the caller patches whichever `query.js` modules the app can load.
 */
export function installPostgresJs(queryModule: any): void {
  const Query = queryModule?.Query
  const proto = Query?.prototype
  if (!proto || proto[PATCHED] || typeof proto.handle !== 'function') return
  proto[PATCHED] = true
  const original = proto.handle

  proto.handle = function patchedHandle(this: any, ...args: any[]) {
    try {
      if (!this.executed && !this[SEEN]) {
        this[SEEN] = true
        const ctx = currentContext()
        const text = queryText(this)
        if (ctx && text) {
          const start = Date.now()
          const resolve = this.resolve
          const reject = this.reject
          this.resolve = (x: any) => {
            record(ctx, text, start, typeof x?.count === 'number' ? x.count : undefined)
            return resolve(x)
          }
          this.reject = (x: any) => {
            record(ctx, text, start)
            return reject(x)
          }
        }
      }
    } catch {
      /* never throw from instrumentation */
    }
    return original.apply(this, args)
  }
}

function record(ctx: any, text: string, start: number, rowCount?: number): void {
  try {
    const meta = typeof rowCount === 'number' && rowCount >= 0 ? { rowCount } : undefined
    recordSpan(ctx, 'db_query', text, Date.now() - start, start, undefined, meta)
  } catch {
    /* swallow */
  }
}

/** The SQL a Query will run: `sql.unsafe(text)` keeps a string, a tagged template its parts. */
function queryText(q: any): string | null {
  const s = q?.strings
  if (typeof s === 'string') return s
  if (Array.isArray(s)) return s.reduce((acc: string, part: string, i: number) => (i ? `${acc}$${i}${part}` : part), '')
  return null
}
