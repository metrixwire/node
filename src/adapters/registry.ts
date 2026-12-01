import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { MetrixWireClient } from '../client'
import { installPg } from './pg'
import { installMysql2 } from './mysql2'
import { installHttp } from './http'
import { installRedis } from './redis'
import { installHttpServer } from './server'
import { installBullMQ } from './bullmq'
import { installFetchServers } from './fetchServe'
import { installPostgresJs } from './postgresjs'
import { installConsole } from './console'

// Resolve optional integrations relative to the host app's working directory,
// which is where its pg/mysql2 live. Works in both ESM and CJS output.
const appRequire = createRequire(join(process.cwd(), 'noop.js'))

/**
 * Bun installs a missing package on the fly when it is required outside a
 * project with node_modules, so probing an optional integration there would
 * download it. On Bun, only packages already on disk are probed.
 */
function installedOnDisk(name: string): boolean {
  let dir = process.cwd()
  for (;;) {
    if (existsSync(join(dir, 'node_modules', name, 'package.json'))) return true
    const parent = dirname(dir)
    if (parent === dir) return false
    dir = parent
  }
}

function safeRequire<T = any>(name: string): T | null {
  if (typeof (globalThis as any).Bun !== 'undefined' && !installedOnDisk(name)) return null
  try {
    return appRequire(name) as T
  } catch {
    try {
      // Fall back to the SDK's own resolution (hoisted node_modules).
      return require(name) as T
    } catch {
      return null
    }
  }
}

/**
 * Directory of an installed package, without loading it. Resolves the entry
 * point and walks up to its package.json (an `exports` map may hide
 * `name/package.json` itself).
 */
function packageDir(name: string): string | null {
  if (typeof (globalThis as any).Bun !== 'undefined' && !installedOnDisk(name)) return null
  try {
    let dir = dirname(appRequire.resolve(name))
    for (;;) {
      const pkg = join(dir, 'package.json')
      if (existsSync(pkg) && JSON.parse(readFileSync(pkg, 'utf8')).name === name) return dir
      const parent = dirname(dir)
      if (parent === dir) return null
      dir = parent
    }
  } catch {
    return null
  }
}

let installed = false

/**
 * Auto-detect installed libraries and patch the ones that are present. This is
 * the whole zero-config story: one call and every request, query, HTTP call,
 * cache op and queue job is instrumented — no framework middleware to register.
 * Idempotent.
 */
export function installAll(client: MetrixWireClient): void {
  if (installed) return
  installed = true

  // Universal request tracing: opens a trace for every http/https request,
  // across Express, Koa, NestJS, Hapi, Fastify's core and bare http.
  installHttpServer(client)

  // Deno.serve / Bun.serve: fetch-style servers that bypass node:http (Hono,
  // Elysia, Oak, Fresh, bare handlers).
  installFetchServers(client)

  // Outbound HTTP: covers fetch, axios, got, node-fetch (all ride http/https).
  installHttp()

  // Errors the framework catches and logs before answering 500.
  installConsole()

  const pg = safeRequire('pg')
  if (pg) installPg(pg)

  // postgres.js: the CJS build via require, the ESM build (what `import postgres`
  // loads on Node, Bun and Deno) via import() of the same file the app resolves.
  const postgresDir = packageDir('postgres')
  if (postgresDir) {
    try {
      installPostgresJs(appRequire(join(postgresDir, 'cjs', 'src', 'query.js')))
    } catch {
      /* no CJS build in this version */
    }
    const esm = join(postgresDir, 'src', 'query.js')
    if (existsSync(esm)) {
      import(pathToFileURL(esm).href).then(installPostgresJs, () => {})
    }
  }

  const mysql2 = safeRequire('mysql2')
  if (mysql2) installMysql2(mysql2)

  // ioredis: cache spans (meta.kind='cache') for the slow_cache_op detector.
  const ioredis = safeRequire('ioredis')
  if (ioredis) installRedis(ioredis)

  // BullMQ: trace each processed job as its own trace.
  const bullmq = safeRequire('bullmq')
  if (bullmq) installBullMQ(bullmq, client)

  // Prisma has its own query engine → instrument per-client via
  // `instrumentPrisma(client)` (see adapters/prisma.ts); no global patch here.
}
