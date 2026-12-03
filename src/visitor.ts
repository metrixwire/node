/**
 * Who sent a request, as far as the request itself says: the client IP, user
 * agent, language, referrer and whatever location / connection hints the CDN
 * or browser attached. Nothing is parsed here — the collector turns this into
 * device, browser, location and network, and drops the IP. Zero-config:
 * collected automatically, switched off with METRIXWIRE_VISITOR=off.
 */
type Get = (name: string) => string | undefined

const clip = (v: string | undefined, max = 512): string | undefined => {
  if (!v) return undefined
  const t = v.trim()
  return t ? t.slice(0, max) : undefined
}
const dec = (v: string | undefined): string | undefined => {
  if (!v) return undefined
  try {
    return decodeURIComponent(v)
  } catch {
    return v
  }
}
const first = (get: Get, ...names: string[]): string | undefined => {
  for (const n of names) {
    const v = clip(get(n))
    if (v) return v
  }
  return undefined
}
const quoted = (v: string | undefined): string | undefined => (v ? v.replace(/^"|"$/g, '') : undefined)
const numeric = (v: string | undefined): number | undefined => {
  if (v === undefined || v === '') return undefined
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}

export function visitorFromHeaders(get: Get, remoteAddr?: string, httpVersion?: string, secure?: boolean): Record<string, unknown> | undefined {
  try {
    const ip =
      first(get, 'cf-connecting-ip', 'true-client-ip', 'x-real-ip', 'fly-client-ip', 'fastly-client-ip', 'x-client-ip')?.split(',')[0] ??
      clip(get('x-forwarded-for'))?.split(',')[0] ??
      remoteAddr
    const ua = clip(get('user-agent'))
    const v: Record<string, unknown> = {
      ip: clip(ip, 64),
      ua,
      acceptLanguage: clip(get('accept-language'), 200),
      referer: clip(get('referer')),
      secure: secure ?? (get('x-forwarded-proto') ? get('x-forwarded-proto')!.split(',')[0].trim() === 'https' : undefined),
      httpVersion,
      dnt: get('dnt') === '1' ? true : undefined,
      saveData: get('save-data') === 'on' ? true : undefined,
      // Location a CDN has already worked out.
      country: first(get, 'cf-ipcountry', 'cloudfront-viewer-country', 'x-vercel-ip-country', 'x-country-code', 'x-appengine-country'),
      region: dec(first(get, 'cf-region', 'cloudfront-viewer-country-region-name', 'x-vercel-ip-country-region', 'x-appengine-region')),
      city: dec(first(get, 'cf-ipcity', 'cloudfront-viewer-city', 'x-vercel-ip-city', 'x-appengine-city')),
      timezone: first(get, 'cf-timezone', 'cloudfront-viewer-time-zone', 'x-vercel-ip-timezone'),
      latitude: numeric(first(get, 'cf-iplatitude', 'cloudfront-viewer-latitude', 'x-vercel-ip-latitude')),
      longitude: numeric(first(get, 'cf-iplongitude', 'cloudfront-viewer-longitude', 'x-vercel-ip-longitude')),
    }
    const type = first(get, 'ect')
    const downlink = numeric(first(get, 'downlink'))
    const rtt = numeric(first(get, 'rtt'))
    if (type || downlink !== undefined || rtt !== undefined) v.connection = { type, downlink, rtt }
    const model = quoted(first(get, 'sec-ch-ua-model'))
    const platform = quoted(first(get, 'sec-ch-ua-platform'))
    const mobile = get('sec-ch-ua-mobile')
    if (model || platform || mobile) {
      v.hints = {
        model,
        platform,
        platformVersion: quoted(first(get, 'sec-ch-ua-platform-version')),
        mobile: mobile === '?1' ? true : mobile === '?0' ? false : undefined,
      }
    }
    for (const k of Object.keys(v)) if (v[k] === undefined) delete v[k]
    return ip || ua ? v : undefined
  } catch {
    return undefined
  }
}

/** From a node:http IncomingMessage. */
export function visitorFromNode(req: any): Record<string, unknown> | undefined {
  const h = req?.headers
  if (!h) return undefined
  return visitorFromHeaders(
    (n) => {
      const x = h[n]
      return Array.isArray(x) ? x[0] : typeof x === 'string' ? x : undefined
    },
    req?.socket?.remoteAddress,
    req?.httpVersion,
    req?.socket?.encrypted ? true : undefined,
  )
}

/** From a fetch Request, plus the server's own view of the peer address when it has one. */
export function visitorFromRequest(req: Request, remoteAddr?: string): Record<string, unknown> | undefined {
  let secure: boolean | undefined
  try {
    secure = new URL(req.url).protocol === 'https:'
  } catch {
    /* relative URL */
  }
  return visitorFromHeaders((n) => req.headers.get(n) ?? undefined, remoteAddr, undefined, secure)
}
