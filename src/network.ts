import { promises as fs } from 'node:fs'
import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'

import type { Context } from '@luckylillia-dev/plugin-sdk'

import { PRESET_FULL_METING_APIS, PRESET_TRIAL_METING_APIS } from './config.js'
import type {
  ApiProbeItem,
  NetEasePodcastResponse,
  NetEaseSearchResponse,
  PluginLogger,
  PodcastResolveResult,
  RuntimeConfig,
  SearchRequestMode,
  SongData,
  SongSourceResult,
} from './types.js'

const SEARCH_TIMEOUT_MS = 5000
const SOURCE_TIMEOUT_MS = 5000
const PROBE_TIMEOUT_MS = 6000
const DOWNLOAD_TIMEOUT_MS = 20000
const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024 // 64 MiB safety ceiling
const PROXY_URL = 'https://web-proxy.apifox.cn/api/v1/request'
const REQUEST_TIMEOUT_REASON = 'music-voice-request-timeout'

export const DEFAULT_PROBE_SONG_ID = 186016 // 晴天 (经典测试曲目)

interface RequestCandidate {
  label: string
  run: (signal: AbortSignal) => Promise<string>
}

interface RaceResult<T> {
  value: T
  label: string
  latencyMs: number
}

// 候选请求返回“格式正确但内容为空”（例如空歌曲列表）时标记的错误。
// 空结果不应当作成功，需要继续等待其他候选（如代理）返回。
export class EmptyResultError extends Error {
  constructor(description: string) {
    super(`${description} 返回空结果`)
    this.name = 'EmptyResultError'
  }
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  return String(error)
}

function getHostLabel(targetUrl: string): string {
  try {
    return new URL(targetUrl).host
  } catch {
    return targetUrl
  }
}

function createTimeout(ctx: Context, controller: AbortController, timeoutMs: number): () => void {
  const maybeTimer = (ctx as { setTimeout?: (cb: () => void, delay: number) => () => void }).setTimeout
  if (typeof maybeTimer === 'function') {
    return maybeTimer.call(ctx, () => controller.abort(REQUEST_TIMEOUT_REASON), timeoutMs)
  }
  const timer = globalThis.setTimeout(() => controller.abort(REQUEST_TIMEOUT_REASON), timeoutMs)
  return () => globalThis.clearTimeout(timer)
}

async function httpFetch(ctx: Context, targetUrl: string, init?: RequestInit): Promise<Response> {
  if (ctx.http && typeof ctx.http.fetch === 'function') {
    return await ctx.http.fetch(targetUrl, init)
  }
  return await fetch(targetUrl, init)
}

async function requestText(ctx: Context, targetUrl: string, signal: AbortSignal): Promise<string> {
  const response = await httpFetch(ctx, targetUrl, {
    method: 'GET',
    signal,
  })

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`)
  }

  return await response.text()
}

async function requestTextByProxy(
  ctx: Context,
  targetUrl: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<string> {
  const response = await httpFetch(ctx, PROXY_URL, {
    method: 'POST',
    signal,
    headers: {
      'api-u': targetUrl,
      'api-o0': `method=GET, timings=true, timeout=${timeoutMs}`,
      'Content-Type': 'application/json',
    },
    body: '{}',
  })

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`)
  }

  return await response.text()
}

function buildCandidates(
  ctx: Context,
  targetUrls: string[],
  mode: SearchRequestMode,
  timeoutMs: number,
): RequestCandidate[] {
  return targetUrls.flatMap((targetUrl) => {
    const label = getHostLabel(targetUrl)
    const candidates: RequestCandidate[] = []

    if (mode === 'parallel' || mode === 'direct') {
      candidates.push({
        label: `${label} 直连`,
        run: (signal) => requestText(ctx, targetUrl, signal),
      })
    }

    if (mode === 'parallel' || mode === 'proxy') {
      candidates.push({
        label: `${label} 代理`,
        run: (signal) => requestTextByProxy(ctx, targetUrl, signal, timeoutMs),
      })
    }

    return candidates
  })
}

export function isMediaContentType(contentType: string | null): boolean {
  if (!contentType) {
    return false
  }

  const normalized = contentType.toLowerCase()
  return normalized.startsWith('audio/')
    || normalized.startsWith('video/')
    || normalized.includes('application/octet-stream')
}

async function requestSource(ctx: Context, targetUrl: string, signal: AbortSignal): Promise<string> {
  const response = await httpFetch(ctx, targetUrl, {
    method: 'GET',
    signal,
  })

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`)
  }

  if (isMediaContentType(response.headers.get('content-type'))) {
    await response.body?.cancel()
    return response.url || targetUrl
  }

  return await response.text()
}

function buildDirectCandidates(ctx: Context, targetUrls: string[]): RequestCandidate[] {
  return targetUrls.map((targetUrl) => ({
    label: `${getHostLabel(targetUrl)} 直连`,
    run: (signal) => requestSource(ctx, targetUrl, signal),
  }))
}

async function raceRequests<T>(
  ctx: Context,
  candidates: RequestCandidate[],
  timeoutMs: number,
  parser: (content: string) => T | null,
  description: string,
  logger: PluginLogger,
  isEmpty?: (value: T) => boolean,
): Promise<RaceResult<T>> {
  if (!candidates.length) {
    throw new Error(`${description} 没有可用请求。`)
  }

  const startedAt = Date.now()
  const controllers = candidates.map(() => new AbortController())
  const tasks = candidates.map(async (candidate, index) => {
    const controller = controllers[index]
    const disposeTimeout = createTimeout(ctx, controller, timeoutMs)

    try {
      logger.debug(`${description} 开始请求`, candidate.label)
      const raw = await candidate.run(controller.signal)
      const parsed = parser(raw)

      if (parsed === null) {
        throw new Error('返回结果不可用')
      }

      if (isEmpty?.(parsed)) {
        throw new EmptyResultError(candidate.label)
      }

      const latencyMs = Date.now() - startedAt
      logger.debug(`${description} 命中`, candidate.label, `${latencyMs}ms`)
      return { value: parsed, label: candidate.label, latencyMs }
    } catch (error) {
      if (error instanceof EmptyResultError) {
        logger.debug(`${description} 返回空结果`, candidate.label)
        throw error
      }

      if (controller.signal.aborted && controller.signal.reason === REQUEST_TIMEOUT_REASON) {
        throw new Error(`${candidate.label} 请求超时`)
      }

      if (controller.signal.aborted) {
        throw new Error(`${candidate.label} 已取消`)
      }

      throw new Error(`${candidate.label} 请求失败：${getErrorMessage(error)}`)
    } finally {
      disposeTimeout()
    }
  })

  try {
    return await Promise.any(tasks)
  } catch (error) {
    if (
      error instanceof AggregateError
      && error.errors.length > 0
      && error.errors.every((item: unknown) => item instanceof EmptyResultError)
    ) {
      logger.debug(`${description} 全部返回空结果`, error.errors.length)
      throw new EmptyResultError(description)
    }

    logger.error(`${description} 全部失败`, error)
    throw error
  } finally {
    for (const controller of controllers) {
      controller.abort()
    }
  }
}

function parseSearchResponse(content: string): NetEaseSearchResponse | null {
  try {
    const parsed = JSON.parse(content) as NetEaseSearchResponse
    if (!parsed || typeof parsed !== 'object') {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

export function tryParseUrl(content: string): string | null {
  const trimmed = content.trim()
  if (!trimmed) {
    return null
  }

  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return trimmed
    }
  } catch {
    // 忽略，继续尝试解析 JSON。
  }

  try {
    const parsed = JSON.parse(trimmed) as { url?: unknown } | Array<{ url?: unknown }>
    const rawUrl = Array.isArray(parsed) ? parsed[0]?.url : parsed?.url
    if (typeof rawUrl !== 'string') {
      return null
    }

    const normalized = rawUrl.trim()
    const url = new URL(normalized)
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      return normalized
    }
  } catch {
    return null
  }

  return null
}

export function resolveExtension(contentType: string | null): string {
  if (!contentType) {
    return '.mp3'
  }
  const normalized = contentType.toLowerCase()
  if (normalized.includes('audio/mpeg')) return '.mp3'
  if (normalized.includes('audio/mp4') || normalized.includes('audio/aac') || normalized.includes('audio/x-m4a')) return '.m4a'
  if (normalized.includes('audio/wav') || normalized.includes('audio/x-wav')) return '.wav'
  if (normalized.includes('audio/flac') || normalized.includes('audio/x-flac')) return '.flac'
  if (normalized.includes('audio/ogg')) return '.ogg'
  return '.mp3'
}

export function normalizeAudioMime(contentType: string | null): string {
  if (!contentType) return 'audio/mpeg'
  const base = contentType.split(';')[0]?.trim().toLowerCase()
  if (base && (base.startsWith('audio/') || base.startsWith('video/'))) {
    return base
  }
  return 'audio/mpeg'
}

async function fetchArrayBuffer(
  ctx: Context,
  targetUrl: string,
  timeoutMs: number,
): Promise<{ buffer: Buffer; contentType: string | null }> {
  const controller = new AbortController()
  const disposeTimeout = createTimeout(ctx, controller, timeoutMs)

  try {
    const response = await httpFetch(ctx, targetUrl, {
      method: 'GET',
      signal: controller.signal,
    })

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }

    const declaredLength = Number(response.headers.get('content-length') ?? '0')
    if (Number.isFinite(declaredLength) && declaredLength > MAX_DOWNLOAD_BYTES) {
      await response.body?.cancel()
      throw new Error(`音频文件过大（超过 ${Math.round(MAX_DOWNLOAD_BYTES / 1024 / 1024)} MB 限制）`)
    }

    const arrayBuffer = await response.arrayBuffer()
    if (arrayBuffer.byteLength > MAX_DOWNLOAD_BYTES) {
      throw new Error(`音频文件过大（超过 ${Math.round(MAX_DOWNLOAD_BYTES / 1024 / 1024)} MB 限制）`)
    }

    return {
      buffer: Buffer.from(arrayBuffer),
      contentType: response.headers.get('content-type'),
    }
  } finally {
    disposeTimeout()
    controller.abort()
  }
}

export function buildMetingUrl(apiBase: string, songId: number): string {
  const trimmed = apiBase.trim()
  const separator = trimmed.includes('?') ? '&' : '?'
  return `${trimmed}${separator}server=netease&type=url&id=${songId}`
}

export async function searchNetEase(
  ctx: Context,
  config: RuntimeConfig,
  keyword: string,
  limit: number,
  offset: number,
  logger: PluginLogger,
  modeOverride?: SearchRequestMode,
): Promise<SongData[]> {
  const searchApiUrl = `http://music.163.com/api/search/get/web?csrf_token=hlpretag=&hlposttag=&s=${encodeURIComponent(keyword)}&type=1&offset=${offset}&total=true&limit=${limit}`
  const requestMode = modeOverride ?? config.searchRequestMode
  let raced: RaceResult<NetEaseSearchResponse>

  try {
    raced = await raceRequests(
      ctx,
      buildCandidates(ctx, [searchApiUrl], requestMode, SEARCH_TIMEOUT_MS),
      SEARCH_TIMEOUT_MS,
      parseSearchResponse,
      '网易云搜索',
      logger,
      (parsed) => !parsed.result?.songs?.length,
    )
  } catch (error) {
    if (error instanceof EmptyResultError) {
      return []
    }
    throw error
  }

  const songs = raced.value.result?.songs ?? []
  return songs.map<SongData>((song) => ({
    id: song.id,
    name: song.name,
    artists: (song.artists ?? []).map((artist) => artist.name).join('/'),
    albumName: song.album?.name ?? '',
    duration: song.duration ?? 0,
  }))
}

export async function resolveSongSource(
  ctx: Context,
  config: RuntimeConfig,
  songId: number,
  logger: PluginLogger,
): Promise<SongSourceResult> {
  const presetApis = config.allowTrialOnly
    ? PRESET_TRIAL_METING_APIS
    : PRESET_FULL_METING_APIS
  const targetUrls = config.type === 'apis'
    ? presetApis.map((api) => buildMetingUrl(api, songId))
    : [buildMetingUrl(config.text || PRESET_FULL_METING_APIS[1], songId)]

  const raced = await raceRequests(
    ctx,
    buildDirectCandidates(ctx, targetUrls),
    SOURCE_TIMEOUT_MS,
    tryParseUrl,
    '歌曲直链获取',
    logger,
  )

  return {
    url: raced.value,
    providerLabel: raced.label,
    latencyMs: raced.latencyMs,
  }
}

export function matchPodcastUrl(keyword: string): string | null {
  const matched = keyword.trim().match(/^https?:\/\/(?:music\.)?163\.com\/dj\?[^\s]*\bid=\d+[^\s]*/i)
  return matched ? matched[0] : null
}

export async function resolvePodcastSource(
  ctx: Context,
  config: RuntimeConfig,
  podcastUrl: string,
  logger: PluginLogger,
): Promise<PodcastResolveResult> {
  const url = new URL(podcastUrl)
  const programId = url.searchParams.get('id')

  if (!programId || !/^\d+$/.test(programId)) {
    throw new Error('网易云播客链接缺少有效的节目 ID')
  }

  const controller = new AbortController()
  const disposeTimeout = createTimeout(ctx, controller, SOURCE_TIMEOUT_MS)

  try {
    const response = await httpFetch(
      ctx,
      `https://music.163.com/api/dj/program/detail?id=${programId}`,
      {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0',
          Referer: 'https://music.163.com/',
        },
      },
    )

    if (!response.ok) {
      throw new Error(`节目详情 HTTP ${response.status}`)
    }

    const data = (await response.json()) as NetEasePodcastResponse
    const songId = data.program?.mainSong?.id

    if (!songId) {
      throw new Error('节目详情中没有找到音频 ID')
    }

    logger.debug('网易云播客节目已解析', { programId, songId })

    const resolved = await resolveSongSource(ctx, config, songId, logger)
    const title = data.program?.name || data.program?.mainSong?.name || '网易云播客'

    return {
      source: resolved.url,
      duration: data.program?.mainSong?.duration ?? data.program?.duration ?? 0,
      songId,
      title,
      providerLabel: resolved.providerLabel,
    }
  } finally {
    disposeTimeout()
    controller.abort()
  }
}

export async function fetchSongBuffer(
  ctx: Context,
  targetUrl: string,
): Promise<{ buffer: Buffer; contentType: string | null }> {
  return await fetchArrayBuffer(ctx, targetUrl, DOWNLOAD_TIMEOUT_MS)
}

export interface SongFileDownload {
  filePath: string
  /** 按响应 MIME 推断出的扩展名，例如 .mp3。 */
  extension: string
}

export async function downloadSongFile(ctx: Context, targetUrl: string): Promise<SongFileDownload> {
  const result = await fetchArrayBuffer(ctx, targetUrl, DOWNLOAD_TIMEOUT_MS)
  const extension = resolveExtension(result.contentType)
  const filename = `llmv-${crypto.randomBytes(8).toString('hex')}${extension}`
  const filePath = path.join(os.tmpdir(), filename)

  await fs.writeFile(filePath, result.buffer)
  return { filePath, extension }
}

async function probeSingleApi(
  ctx: Context,
  api: string,
  tier: ApiProbeItem['tier'],
  songId: number,
): Promise<ApiProbeItem> {
  const startedAt = Date.now()
  const controller = new AbortController()
  const disposeTimeout = createTimeout(ctx, controller, PROBE_TIMEOUT_MS)
  const targetUrl = buildMetingUrl(api, songId)

  try {
    const response = await httpFetch(ctx, targetUrl, {
      method: 'GET',
      signal: controller.signal,
    })

    if (!response.ok) {
      return {
        api,
        tier,
        ok: false,
        latencyMs: Date.now() - startedAt,
        error: `HTTP ${response.status}`,
      }
    }

    const contentType = response.headers.get('content-type')
    if (isMediaContentType(contentType)) {
      await response.body?.cancel()
      return {
        api,
        tier,
        ok: true,
        latencyMs: Date.now() - startedAt,
        resolvedUrl: response.url || targetUrl,
        contentType,
      }
    }

    const body = await response.text()
    const resolvedUrl = tryParseUrl(body)
    if (!resolvedUrl) {
      return {
        api,
        tier,
        ok: false,
        latencyMs: Date.now() - startedAt,
        contentType,
        error: '返回内容中未解析到有效音频 URL',
      }
    }

    return {
      api,
      tier,
      ok: true,
      latencyMs: Date.now() - startedAt,
      resolvedUrl,
      contentType,
    }
  } catch (error) {
    const timedOut = controller.signal.aborted && controller.signal.reason === REQUEST_TIMEOUT_REASON
    return {
      api,
      tier,
      ok: false,
      latencyMs: Date.now() - startedAt,
      error: timedOut ? '请求超时' : getErrorMessage(error),
    }
  } finally {
    disposeTimeout()
    controller.abort()
  }
}

export async function probeMetingApis(
  ctx: Context,
  config: RuntimeConfig,
  songId = DEFAULT_PROBE_SONG_ID,
): Promise<ApiProbeItem[]> {
  const targets: Array<{ api: string; tier: ApiProbeItem['tier'] }> = [
    ...PRESET_FULL_METING_APIS.map((api) => ({ api, tier: 'full' as const })),
    ...PRESET_TRIAL_METING_APIS.map((api) => ({ api, tier: 'trial' as const })),
  ]

  const customApi = config.text?.trim()
  if (customApi && !targets.some((item) => item.api === customApi)) {
    targets.unshift({ api: customApi, tier: 'custom' })
  }

  return await Promise.all(targets.map((item) => probeSingleApi(ctx, item.api, item.tier, songId)))
}
