/**
 * @jamesjiang8280/dsh-client-custom-skin — host half.
 *
 * The live skin itself is entirely browser-side (localStorage). The one thing
 * the browser cannot do on its own is keep preset snapshots across a cleared
 * site-data wipe or share them between machines, so this half owns the
 * skin-preset store: four slots written as JSON plus an optional decoded
 * background media file, kept in a `Preset/` folder beside this file. The
 * browser half talks to it over four routes under `/dsh-custom-skin/presets`.
 */
import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const PACKAGE_ID = 'dsh-client-custom-skin'
export const SETTINGS_NAMESPACE = 'custom-skin'

/** Where preset snapshots live: beside this file, in the plugin folder. */
const PRESET_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'Preset')
/** Fixed number of preset slots. */
export const PRESET_SLOTS = 4
/** Cap for a preset-save request body (a 10 MB video background is ~14 MB base64). */
const PRESET_BODY_CAP = 32 * 1024 * 1024
/** Largest single preference value accepted (keeps stray blobs out of the JSON). */
const PREF_VALUE_CAP = 256 * 1024
/** Longest preset label. */
const LABEL_CAP = 60
/** Media mimes a preset may store, mapped to file extensions. */
const PRESET_MIME_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'video/mp4': 'mp4',
}
const PRESET_EXT_MIME = Object.fromEntries(
  Object.entries(PRESET_MIME_EXT).map(([mime, ext]) => [ext, mime]),
)
/** Largest remote background copied into a preset. */
const BACKGROUND_FETCH_CAP = 64 * 1024 * 1024
/** How long a preset's background download may take. */
const BACKGROUND_FETCH_TIMEOUT_MS = 30000
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }

function normalizeMime(value) {
  const mime = String(value || '').split(';')[0].trim().toLowerCase()
  return mime === 'image/jpg' || mime === 'image/pjpeg' ? 'image/jpeg' : mime
}

/**
 * Download one URL background so a preset owns its media file rather than
 * pointing at the original location. Relative paths must already be resolved
 * by the browser; only http(s) URLs are accepted.
 */
async function fetchBackgroundMedia(sourceUrl) {
  let parsed
  try {
    parsed = new URL(sourceUrl)
  } catch {
    throw new Error('invalid background URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('background URL must be http(s)')
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), BACKGROUND_FETCH_TIMEOUT_MS)
  try {
    const response = await fetch(parsed, { redirect: 'follow', signal: controller.signal })
    if (!response.ok) throw new Error(`background fetch failed: ${response.status}`)
    const declared = Number(response.headers.get('content-length') || 0)
    if (declared > BACKGROUND_FETCH_CAP) throw new Error('background media too large')
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.length === 0) throw new Error('empty media payload')
    if (bytes.length > BACKGROUND_FETCH_CAP) throw new Error('background media too large')
    let mime = normalizeMime(response.headers.get('content-type'))
    if (!PRESET_MIME_EXT[mime]) {
      const ext = parsed.pathname.split('.').pop().toLowerCase()
      mime = PRESET_EXT_MIME[ext] || mime
    }
    if (!PRESET_MIME_EXT[mime]) throw new Error(`unsupported media type: ${mime || 'unknown'}`)
    return { mime, base64: bytes.toString('base64') }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Read one JSON request body with a hard byte cap.
 * @param request - incoming node request.
 * @param cap - maximum accepted bytes.
 * @returns the parsed body, or {} for an empty body.
 */
async function readJsonBody(request, cap = PRESET_BODY_CAP) {
  const chunks = []
  let total = 0
  for await (const chunk of request) {
    total += chunk.length
    if (total > cap) throw new Error('request body too large')
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  return raw === '' ? {} : JSON.parse(raw)
}

/** Create the Preset directory when missing. */
async function ensurePresetDir() {
  await mkdir(PRESET_DIR, { recursive: true })
}

/** Parse a slot number; returns null unless it is one of the fixed slots. */
function parseSlot(value) {
  const slot = Number(value)
  return Number.isInteger(slot) && slot >= 1 && slot <= PRESET_SLOTS ? slot : null
}

/**
 * Read all preset slots; missing slots come back as empty placeholders so the
 * UI can always render a stable grid.
 * @returns the slots.
 */
export async function listPresets() {
  await ensurePresetDir()
  const slots = []
  for (let slot = 1; slot <= PRESET_SLOTS; slot += 1) {
    try {
      const raw = await readFile(join(PRESET_DIR, `preset-${slot}.json`), 'utf8')
      const data = JSON.parse(raw)
      slots.push({
        slot,
        saved: true,
        label: typeof data.label === 'string' ? data.label : '',
        savedAt: Number(data.savedAt) || 0,
        prefs: data.prefs && typeof data.prefs === 'object' ? data.prefs : {},
        media: data.media && typeof data.media === 'object' ? data.media : null,
      })
    } catch {
      slots.push({ slot, saved: false, label: '', savedAt: 0, prefs: {}, media: null })
    }
  }
  return slots
}

/**
 * Write one preset slot: the JSON snapshot plus, when the captured background
 * was an inline data URL, the decoded media file beside it.
 * @param slot - 1..PRESET_SLOTS.
 * @param label - user-facing name, truncated to LABEL_CAP chars.
 * @param prefs - string-valued skin preferences (image/kind already stripped).
 * @param media - {mime, base64} when the background was inline media.
 * @param backgroundUrl - http(s) URL of a background to download into the slot.
 */
export async function savePreset(slot, label, prefs, media, backgroundUrl) {
  await ensurePresetDir()
  let effectiveMedia = media
  if (!effectiveMedia && typeof backgroundUrl === 'string' && backgroundUrl.trim() !== '') {
    effectiveMedia = await fetchBackgroundMedia(backgroundUrl.trim())
  }
  const cleanPrefs = {}
  for (const [key, value] of Object.entries(prefs && typeof prefs === 'object' ? prefs : {})) {
    if (typeof key === 'string' && key !== '' && typeof value === 'string' && value.length <= PREF_VALUE_CAP) {
      cleanPrefs[key] = value
    }
  }

  let mediaInfo = null
  if (effectiveMedia && typeof effectiveMedia === 'object' && typeof effectiveMedia.mime === 'string' && typeof effectiveMedia.base64 === 'string') {
    const mime = normalizeMime(effectiveMedia.mime)
    const ext = PRESET_MIME_EXT[mime]
    if (!ext) throw new Error(`unsupported media type: ${effectiveMedia.mime}`)
    const bytes = Buffer.from(effectiveMedia.base64, 'base64')
    if (bytes.length === 0) throw new Error('empty media payload')
    const file = `preset-${slot}.${ext}`
    await writeFile(join(PRESET_DIR, file), bytes)
    // Drop any previous media of the same slot with a different extension.
    try {
      const names = await readdir(PRESET_DIR)
      for (const name of names) {
        if (name.startsWith(`preset-${slot}.`) && name !== file) {
          await unlink(join(PRESET_DIR, name)).catch(() => {})
        }
      }
    } catch {
      // best-effort cleanup
    }
    mediaInfo = { file, mime }
  } else {
    // No media in this snapshot: a stale media file from an earlier save of
    // the same slot must not be served for the new, media-less preset.
    try {
      const names = await readdir(PRESET_DIR)
      for (const name of names) {
        if (name.startsWith(`preset-${slot}.`) && name !== `preset-${slot}.json`) {
          await unlink(join(PRESET_DIR, name)).catch(() => {})
        }
      }
    } catch {
      // best-effort cleanup
    }
  }

  // A slot with its own media must not also carry the old URL; otherwise the
  // original location would keep overriding the preset's file.
  if (mediaInfo) {
    delete cleanPrefs.image
    delete cleanPrefs.kind
  }

  const record = {
    version: 1,
    slot,
    label: String(label || '').slice(0, LABEL_CAP),
    savedAt: Date.now(),
    prefs: cleanPrefs,
    media: mediaInfo,
  }
  await writeFile(join(PRESET_DIR, `preset-${slot}.json`), JSON.stringify(record, null, 2))
  return record
}

/** Remove one preset slot's JSON and any media file. */
export async function clearPreset(slot) {
  try {
    const names = await readdir(PRESET_DIR)
    for (const name of names) {
      if (name.startsWith(`preset-${slot}.`)) {
        await unlink(join(PRESET_DIR, name)).catch(() => {})
      }
    }
  } catch {
    // nothing to clear
  }
}

/** Resolve the media file recorded for one slot, or null when it has none. */
async function readPresetMedia(slot) {
  let names
  try {
    names = await readdir(PRESET_DIR)
  } catch {
    return null
  }
  // Only media files — the slot's JSON snapshot must never be served.
  const file = names.find((name) => name.startsWith(`preset-${slot}.`) && name !== `preset-${slot}.json`)
  if (!file) return null
  const ext = file.slice(file.lastIndexOf('.') + 1)
  const bytes = await readFile(join(PRESET_DIR, file))
  return { bytes, mime: PRESET_EXT_MIME[ext] || 'application/octet-stream' }
}

function sendJson(response, status, payload) {
  response.writeHead(status, JSON_HEADERS)
  response.end(JSON.stringify(payload))
}

function rejectMethod(response) {
  response.writeHead(405, { 'cache-control': 'no-store' })
  response.end()
}

export const inject = ['webServer']

export function apply(ctx) {
  // Preset storage: list / save / clear the slots and serve their background
  // media. All state lives in the plugin's own Preset/ directory.
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/dsh-custom-skin/presets',
        handler: async (request, response) => {
          if (request.method !== 'GET') return rejectMethod(response)
          try {
            sendJson(response, 200, { presets: await listPresets() })
          } catch (err) {
            sendJson(response, 500, { ok: false, message: String(err?.message ?? err) })
          }
        },
      }),
    'custom-skin: presets list route',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/dsh-custom-skin/presets/save',
        handler: async (request, response) => {
          if (request.method !== 'POST') return rejectMethod(response)
          try {
            const body = await readJsonBody(request)
            const slot = parseSlot(body.slot)
            if (slot === null) {
              return sendJson(response, 400, { ok: false, message: `slot must be 1..${PRESET_SLOTS}` })
            }
            await savePreset(slot, body.label, body.prefs, body.media, body.backgroundUrl)
            sendJson(response, 200, { ok: true, slot })
          } catch (err) {
            sendJson(response, 400, { ok: false, message: String(err?.message ?? err) })
          }
        },
      }),
    'custom-skin: presets save route',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/dsh-custom-skin/presets/clear',
        handler: async (request, response) => {
          if (request.method !== 'POST') return rejectMethod(response)
          try {
            const body = await readJsonBody(request)
            const slot = parseSlot(body.slot)
            if (slot === null) {
              return sendJson(response, 400, { ok: false, message: `slot must be 1..${PRESET_SLOTS}` })
            }
            await clearPreset(slot)
            sendJson(response, 200, { ok: true, slot })
          } catch (err) {
            sendJson(response, 400, { ok: false, message: String(err?.message ?? err) })
          }
        },
      }),
    'custom-skin: presets clear route',
  )

  // Serve one slot's stored background media (image or short video).
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'prefix',
        path: '/dsh-custom-skin/preset-media',
        handler: async (request, response) => {
          if (request.method !== 'GET' && request.method !== 'HEAD') return rejectMethod(response)
          try {
            const pathname = new URL(request.url || '/', 'http://x').pathname
            const match = /^\/dsh-custom-skin\/preset-media\/(\d+)$/.exec(pathname)
            const slot = match ? parseSlot(match[1]) : null
            if (slot === null) {
              response.writeHead(404, { 'cache-control': 'no-store' })
              return response.end()
            }
            const media = await readPresetMedia(slot)
            if (!media) {
              response.writeHead(404, { 'cache-control': 'no-store' })
              return response.end()
            }
            response.writeHead(200, {
              'cache-control': 'no-store',
              'content-type': media.mime,
              'content-length': String(media.bytes.length),
            })
            response.end(request.method === 'HEAD' ? undefined : media.bytes)
          } catch {
            response.writeHead(500, { 'cache-control': 'no-store' })
            response.end()
          }
        },
      }),
    'custom-skin: preset media route',
  )
}
