/**
 * Zero-config entry point: importing this module initializes the SDK from the
 * environment (METRIXWIRE_KEY / METRIXWIRE_ENDPOINT / METRIXWIRE_ENABLED), so
 * it can be loaded before the application with no code change:
 *
 *   deno run --preload npm:@metrixwire/node/auto main.ts
 *   bun --preload @metrixwire/node/auto index.ts      (or bunfig.toml: preload)
 *   node --import @metrixwire/node/auto server.js
 */
import { MetrixWire } from './client'

MetrixWire.init()
