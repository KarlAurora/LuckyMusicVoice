import { promises as fs } from 'node:fs'
import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'

import type { Context } from '@luckylillia-dev/plugin-sdk'

import {
  DEFAULT_CUSTOM_METING_API,
  PRESET_FULL_METING_APIS,
  PRESET_TRIAL_METING_APIS,
} from './config.js'
import type {
  ApiProbeItem,
  MusicVoiceConfig,
  NetEasePodcastResponse,
  NetEaseSearchResponse,
  PluginLogger,
  PodcastResolveResult,
  SearchRequestMode,
  SongData,
  SongSourceResult,
} from './types.js'

const SEARCH_TIMEOUT_MS = 5_000
const SOURCE_TIMEOUT_MS = 5_000
const PROBE_TIMEOUT_MS = 6_000
const DOWNLOAD_TIMEOUT_MS = 20_000
const AUDIO_STREAM_TIMEOUT_MS = 15_000
const MAX_DOWNLOAD_MB = 64
const BYTES_PER_MIB = 1024 * 1024
const MAX_DOWNLOAD_BYTES = MAX_DOWNLOAD_MB * BYTES_PER_MIB
const PROXY_URL = 'https://web-proxy.apifox.cn/api/v1/request'
const PROXY_REQUEST_BODY = '{}'
const NETEASE_WEB_SEARCH_URL = 'http://music.163.com/api/search/get/web'
const NETEASE_SEARCH_TYPE_SONG = '1'
const NETEASE_PODCAST_DETAIL_URL = 'https://music.163.com/api/dj/program/detail'
const NETEASE_PODCAST_HOSTS = new Set(['163.com', 'music.163.com'])
const NETEASE_REFERER_HEADERS: Readonly<Record<string, string>> = {
  'User-Agent': 'Mozilla/5.0',
  Referer: 'https://music.163.com/',
}
const REQUEST_TIMEOUT_REASON = 'music-voice-request-timeout'
const DEFAULT_AUDIO_EXTENSION = '.mp3'
const TEMP_AUDIO_FILE_PREFIX = 'llmv-'
const TEMP_FILE_RANDOM_BYTES = 8
const DIGITS_ONLY_REGEX = /^\d+$/

/** Default audio MIME type when upstream headers are absent or generic. */
export const DEFAULT_AUDIO_MIME = 'audio/mpeg'
/** Default NetEase track ID (`晴天`) used by the WebUI Meting node speed probe. */
export const DEFAULT_PROBE_SONG_ID = 186016

interface RequestCandidate {
  label: string
  run: (signal: AbortSignal) => Promise<string>
}

interface RaceResult<T> {
  value: T
  label: string
  latencyMs: number
}

interface RaceRequestsOptions<T> {
  candidates: RequestCandidate[]
  timeoutMs: number
  parser: (content: string) => T | null
  description: string
  logger: PluginLogger
  isEmpty?: (value: T) => boolean
}

interface ResolvedMetingSource {
  resolvedUrl: string | null
  contentType: string | null
}

interface SongFileDownload {
  filePath: string
  extension: string
}

/**
 * Sentinel error indicating a candidate returned structurally valid data with no results.
 * Racing treats this as a soft failure so other candidates (e.g. proxy) can still succeed.
 */
class EmptyResultError extends Error {
  constructor(description: string) {
    super(`${description} 返回空结果`)
    this.name = 'EmptyResultError'
  }
}

/** Extracts a concise human-readable error message from an unknown thrown value. */
export function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function getHostLabel(targetUrl: string): string {
  try {
    return new URL(targetUrl).host
  } catch {
    return targetUrl
  }
}

function normalizeHttpUrl(candidate: string): string | null {
  const trimmed = candidate.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? trimmed : null
  } catch {
    return null
  }
}

function createTimeout(ctx: Context, controller: AbortController, timeoutMs: number): () => void {
  const triggerAbort = () => controller.abort(REQUEST_TIMEOUT_REASON)
  const cordisTimeout = (
    ctx as {
      timer?: { timeout?: (cb: () => void, delay: number) => () => void }
      timeout?: (cb: () => void, delay: number) => () => void
    }
  )
  const timeoutFn =
    typeof cordisTimeout.timer?.timeout === 'function'
      ? () => cordisTimeout.timer!.timeout!(triggerAbort, timeoutMs)
      : typeof cordisTimeout.timeout === 'function'
        ? () => cordisTimeout.timeout!(triggerAbort, timeoutMs)
        : null

  if (timeoutFn) {
    try {
      return timeoutFn()
    } catch {
      // Fall back to global timer if context was already disposed mid-request.
    }
  }

  const timer = globalThis.setTimeout(triggerAbort, timeoutMs)
  return () => globalThis.clearTimeout(timer)
}

async function withRequestTimeout<T>(
  ctx: Context,
  timeoutMs: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController()
  const disposeTimeout = createTimeout(ctx, controller, timeoutMs)
  try {
    return await run(controller.signal)
  } catch (error) {
    if (controller.signal.aborted && controller.signal.reason === REQUEST_TIMEOUT_REASON) {
      throw new Error('请求超时')
    }
    throw error
  } finally {
    disposeTimeout()
  }
}

async function httpFetch(ctx: Context, targetUrl: string, init?: RequestInit): Promise<Response> {
  if (ctx.http && typeof ctx.http.fetch === 'function') {
    return await ctx.http.fetch(targetUrl, init)
  }
  return await fetch(targetUrl, init)
}

async function fetchOkResponse(ctx: Context, targetUrl: string, init?: RequestInit): Promise<Response> {
  const response = await httpFetch(ctx, targetUrl, init)
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new Error(`HTTP ${response.status}`)
  }
  return response
}

function isMediaContentType(contentType: string | null): boolean {
  if (!contentType) return false
  const normalized = contentType.toLowerCase()
  return (
    normalized.startsWith('audio/') ||
    normalized.startsWith('video/') ||
    normalized.includes('application/octet-stream')
  )
}

function assertAudioSizeWithinLimit(byteLength: number): void {
  if (byteLength > MAX_DOWNLOAD_BYTES) {
    throw new Error(`音频文件过大（超过 ${MAX_DOWNLOAD_MB} MB 限制）`)
  }
}

function buildMetingUrl(apiBase: string, songId: number): string {
  const trimmed = apiBase.trim()
  const separator = trimmed.includes('?') ? '&' : '?'
  return `${trimmed}${separator}server=netease&type=url&id=${songId}`
}

async function requestText(ctx: Context, targetUrl: string, signal: AbortSignal): Promise<string> {
  const response = await fetchOkResponse(ctx, targetUrl, { method: 'GET', signal })
  return await response.text()
}

async function requestTextByProxy(
  ctx: Context,
  targetUrl: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<string> {
  const response = await fetchOkResponse(ctx, PROXY_URL, {
    method: 'POST',
    signal,
    headers: {
      'api-u': targetUrl,
      'api-o0': `method=GET, timings=true, timeout=${timeoutMs}`,
      'Content-Type': 'application/json',
    },
    body: PROXY_REQUEST_BODY,
  })
  return await response.text()
}

function buildSearchCandidates(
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

async function fetchMetingResolvedSource(
  ctx: Context,
  targetUrl: string,
  signal: AbortSignal,
): Promise<ResolvedMetingSource> {
  const response = await fetchOkResponse(ctx, targetUrl, { method: 'GET', signal })
  const contentType = response.headers.get('content-type')

  if (isMediaContentType(contentType)) {
    await response.body?.cancel().catch(() => {})
    return { resolvedUrl: response.url || targetUrl, contentType }
  }

  const responseBody = await response.text()
  return { resolvedUrl: tryParseUrl(responseBody), contentType }
}

function buildDirectSourceCandidates(ctx: Context, targetUrls: string[]): RequestCandidate[] {
  return targetUrls.map((targetUrl) => ({
    label: `${getHostLabel(targetUrl)} 直连`,
    run: async (signal) => {
      const { resolvedUrl } = await fetchMetingResolvedSource(ctx, targetUrl, signal)
      if (!resolvedUrl) {
        throw new Error('返回结果不可用')
      }
      return resolvedUrl
    },
  }))
}

async function executeRaceCandidate<T>(
  ctx: Context,
  candidate: RequestCandidate,
  controller: AbortController,
  options: RaceRequestsOptions<T>,
  startedAt: number,
): Promise<RaceResult<T>> {
  const disposeTimeout = createTimeout(ctx, controller, options.timeoutMs)

  try {
    options.logger.debug(`${options.description} 开始请求`, candidate.label)
    const responseBody = await candidate.run(controller.signal)
    const parsedValue = options.parser(responseBody)

    if (parsedValue === null) {
      throw new Error('返回结果不可用')
    }
    if (options.isEmpty?.(parsedValue)) {
      throw new EmptyResultError(candidate.label)
    }

    const latencyMs = Date.now() - startedAt
    options.logger.debug(`${options.description} 命中`, candidate.label, `${latencyMs}ms`)
    return { value: parsedValue, label: candidate.label, latencyMs }
  } catch (error) {
    if (error instanceof EmptyResultError) {
      options.logger.debug(`${options.description} 返回空结果`, candidate.label)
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
}

/**
 * Races multiple candidate requests via `Promise.any`.
 * Empty results reject with `EmptyResultError` so sibling candidates can still win;
 * once a winner settles (or all fail), every remaining losing AbortController is aborted.
 */
async function raceRequests<T>(
  ctx: Context,
  options: RaceRequestsOptions<T>,
): Promise<RaceResult<T>> {
  if (!options.candidates.length) {
    throw new Error(`${options.description} 没有可用请求。`)
  }

  const startedAt = Date.now()
  const controllers = options.candidates.map(() => new AbortController())
  const tasks = options.candidates.map((candidate, index) =>
    executeRaceCandidate(ctx, candidate, controllers[index], options, startedAt),
  )

  try {
    return await Promise.any(tasks)
  } catch (error) {
    const areAllEmptyResults =
      error instanceof AggregateError &&
      error.errors.length > 0 &&
      error.errors.every((candidateError: unknown) => candidateError instanceof EmptyResultError)

    if (areAllEmptyResults) {
      options.logger.debug(`${options.description} 全部返回空结果`, error.errors.length)
      throw new EmptyResultError(options.description)
    }

    options.logger.error(`${options.description} 全部失败`, error)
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
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

/**
 * Extracts an HTTP(S) audio URL from either plain-text response content or a Meting JSON envelope.
 */
export function tryParseUrl(content: string): string | null {
  const directUrl = normalizeHttpUrl(content)
  if (directUrl) {
    return directUrl
  }

  try {
    const parsed = JSON.parse(content.trim()) as { url?: unknown } | Array<{ url?: unknown }>
    const rawUrl = Array.isArray(parsed) ? parsed[0]?.url : parsed?.url
    return typeof rawUrl === 'string' ? normalizeHttpUrl(rawUrl) : null
  } catch {
    return null
  }
}

/** Maps an upstream audio `Content-Type` header to a safe file extension (default `.mp3`). */
export function resolveExtension(contentType: string | null): string {
  if (!contentType) return DEFAULT_AUDIO_EXTENSION
  const normalized = contentType.toLowerCase()
  if (normalized.includes('audio/mpeg')) return '.mp3'
  if (normalized.includes('audio/mp4') || normalized.includes('audio/aac') || normalized.includes('audio/x-m4a')) {
    return '.m4a'
  }
  if (normalized.includes('audio/wav') || normalized.includes('audio/x-wav')) return '.wav'
  if (normalized.includes('audio/flac') || normalized.includes('audio/x-flac')) return '.flac'
  if (normalized.includes('audio/ogg')) return '.ogg'
  return DEFAULT_AUDIO_EXTENSION
}

/** Normalizes an upstream `Content-Type` header to a bare audio/video MIME type. */
export function normalizeAudioMime(contentType: string | null): string {
  if (!contentType) return DEFAULT_AUDIO_MIME
  const baseMime = contentType.split(';')[0]?.trim().toLowerCase()
  if (baseMime && (baseMime.startsWith('audio/') || baseMime.startsWith('video/'))) {
    return baseMime
  }
  return DEFAULT_AUDIO_MIME
}

async function fetchArrayBuffer(
  ctx: Context,
  targetUrl: string,
  timeoutMs: number,
): Promise<{ buffer: Buffer; contentType: string | null }> {
  return await withRequestTimeout(ctx, timeoutMs, async (signal) => {
    const response = await fetchOkResponse(ctx, targetUrl, { method: 'GET', signal })
    const declaredLength = Number(response.headers.get('content-length') ?? '0')
    if (declaredLength > MAX_DOWNLOAD_BYTES) {
      await response.body?.cancel().catch(() => {})
      assertAudioSizeWithinLimit(declaredLength)
    }

    const arrayBuffer = await response.arrayBuffer()
    assertAudioSizeWithinLimit(arrayBuffer.byteLength)

    return {
      buffer: Buffer.from(arrayBuffer),
      contentType: response.headers.get('content-type'),
    }
  })
}

/**
 * Searches NetEase Cloud Music tracks using direct/proxy/parallel racing according to config.
 */
export async function searchNetEase(
  ctx: Context,
  config: MusicVoiceConfig,
  keyword: string,
  limit: number,
  offset: number,
  logger: PluginLogger,
  modeOverride?: SearchRequestMode,
): Promise<SongData[]> {
  const searchParams = new URLSearchParams({
    csrf_token: '',
    hlpretag: '',
    hlposttag: '',
    s: keyword,
    type: NETEASE_SEARCH_TYPE_SONG,
    offset: String(offset),
    total: 'true',
    limit: String(limit),
  })
  const searchApiUrl = `${NETEASE_WEB_SEARCH_URL}?${searchParams.toString()}`
  const requestMode = modeOverride ?? config.searchRequestMode

  let winningResponse: RaceResult<NetEaseSearchResponse>
  try {
    winningResponse = await raceRequests(ctx, {
      candidates: buildSearchCandidates(ctx, [searchApiUrl], requestMode, SEARCH_TIMEOUT_MS),
      timeoutMs: SEARCH_TIMEOUT_MS,
      parser: parseSearchResponse,
      description: '网易云搜索',
      logger,
      isEmpty: (parsed) => !parsed.result?.songs?.length,
    })
  } catch (error) {
    if (error instanceof EmptyResultError) {
      return []
    }
    throw error
  }

  // Guaranteed non-empty by the `isEmpty` guard inside `raceRequests`.
  const songs = winningResponse.value.result!.songs!
  return songs.map<SongData>((song) => ({
    id: song.id,
    name: song.name,
    artists: (song.artists ?? [])
      .map((artist) => artist.name ?? '')
      .filter(Boolean)
      .join('/'),
    albumName: song.album?.name ?? '',
    duration: song.duration ?? 0,
  }))
}

/**
 * Races configured Meting API endpoints to resolve a playable audio URL for `songId`.
 */
export async function resolveSongSource(
  ctx: Context,
  config: MusicVoiceConfig,
  songId: number,
  logger: PluginLogger,
): Promise<SongSourceResult> {
  const presetApis = config.allowTrialOnly ? PRESET_TRIAL_METING_APIS : PRESET_FULL_METING_APIS
  const targetUrls =
    config.type === 'apis'
      ? presetApis.map((api) => buildMetingUrl(api, songId))
      : [buildMetingUrl(config.text || DEFAULT_CUSTOM_METING_API, songId)]

  const winningResponse = await raceRequests(ctx, {
    candidates: buildDirectSourceCandidates(ctx, targetUrls),
    timeoutMs: SOURCE_TIMEOUT_MS,
    parser: (resolvedUrl) => resolvedUrl,
    description: '歌曲直链获取',
    logger,
  })

  return {
    url: winningResponse.value,
    providerLabel: winningResponse.label,
    latencyMs: winningResponse.latencyMs,
  }
}

function parsePodcastProgramId(input: string): string | null {
  const normalizedUrl = normalizeHttpUrl(input)
  if (!normalizedUrl) return null

  const parsed = new URL(normalizedUrl)
  if (!NETEASE_PODCAST_HOSTS.has(parsed.hostname.toLowerCase())) {
    return null
  }
  if (parsed.pathname !== '/dj' && parsed.pathname !== '/program') {
    return null
  }

  const programId = parsed.searchParams.get('id')
  return programId && DIGITS_ONLY_REGEX.test(programId) ? programId : null
}

/**
 * Validates whether `keyword` is a NetEase DJ/podcast URL with a numeric program ID.
 * Returns the trimmed URL if valid, otherwise `null`.
 */
export function matchPodcastUrl(keyword: string): string | null {
  const trimmed = keyword.trim()
  return parsePodcastProgramId(trimmed) ? trimmed : null
}

/**
 * Resolves a NetEase DJ/podcast program URL into its backing song ID, metadata, and audio source URL.
 */
export async function resolvePodcastSource(
  ctx: Context,
  config: MusicVoiceConfig,
  podcastUrl: string,
  logger: PluginLogger,
): Promise<PodcastResolveResult> {
  const programId = parsePodcastProgramId(podcastUrl)
  if (!programId) {
    throw new Error('网易云播客链接缺少有效的节目 ID')
  }

  const podcastPayload = await withRequestTimeout(ctx, SOURCE_TIMEOUT_MS, async (signal) => {
    const response = await httpFetch(
      ctx,
      `${NETEASE_PODCAST_DETAIL_URL}?id=${programId}`,
      {
        signal,
        headers: NETEASE_REFERER_HEADERS,
      },
    )
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw new Error(`节目详情 HTTP ${response.status}`)
    }
    return (await response.json()) as NetEasePodcastResponse
  })

  const songId = podcastPayload.program?.mainSong?.id
  if (!songId) {
    throw new Error('节目详情中没有找到音频 ID')
  }

  logger.debug('网易云播客节目已解析', { programId, songId })

  const resolved = await resolveSongSource(ctx, config, songId, logger)
  const title = podcastPayload.program?.name || podcastPayload.program?.mainSong?.name || '网易云播客'

  return {
    source: resolved.url,
    duration: podcastPayload.program?.mainSong?.duration ?? podcastPayload.program?.duration ?? 0,
    songId,
    title,
    providerLabel: resolved.providerLabel,
  }
}

/**
 * Opens an upstream audio stream with NetEase Referer headers for the WebUI preview proxy,
 * propagating both client disconnect cancellation (`clientSignal`) and a connection timeout.
 */
export async function fetchAudioPreviewStream(
  ctx: Context,
  targetUrl: string,
  rangeHeader: string | null,
  clientSignal?: AbortSignal,
): Promise<Response> {
  const headers: Record<string, string> = { ...NETEASE_REFERER_HEADERS }
  if (rangeHeader) {
    headers.Range = rangeHeader
  }

  const timeoutSignal = AbortSignal.timeout(AUDIO_STREAM_TIMEOUT_MS)
  const combinedSignal = clientSignal
    ? AbortSignal.any([clientSignal, timeoutSignal])
    : timeoutSignal

  return await httpFetch(ctx, targetUrl, {
    method: 'GET',
    headers,
    signal: combinedSignal,
  })
}

/** Downloads an audio URL into an in-memory Buffer within the safety size limit. */
export async function fetchSongBuffer(
  ctx: Context,
  targetUrl: string,
): Promise<{ buffer: Buffer; contentType: string | null }> {
  return await fetchArrayBuffer(ctx, targetUrl, DOWNLOAD_TIMEOUT_MS)
}

/** Downloads an audio URL to a temporary file on disk for `h.file` delivery. */
export async function downloadSongFile(ctx: Context, targetUrl: string): Promise<SongFileDownload> {
  const downloadedAudio = await fetchArrayBuffer(ctx, targetUrl, DOWNLOAD_TIMEOUT_MS)
  const extension = resolveExtension(downloadedAudio.contentType)
  const filename = `${TEMP_AUDIO_FILE_PREFIX}${crypto.randomBytes(TEMP_FILE_RANDOM_BYTES).toString('hex')}${extension}`
  const filePath = path.join(os.tmpdir(), filename)

  await fs.writeFile(filePath, downloadedAudio.buffer)
  return { filePath, extension }
}

async function probeSingleApi(
  ctx: Context,
  api: string,
  tier: ApiProbeItem['tier'],
  songId: number,
): Promise<ApiProbeItem> {
  const startedAt = Date.now()
  const targetUrl = buildMetingUrl(api, songId)

  try {
    const { resolvedUrl, contentType } = await withRequestTimeout(ctx, PROBE_TIMEOUT_MS, (signal) =>
      fetchMetingResolvedSource(ctx, targetUrl, signal),
    )

    if (!resolvedUrl) {
      return {
        api,
        tier,
        isOk: false,
        latencyMs: Date.now() - startedAt,
        contentType,
        error: '返回内容中未解析到有效音频 URL',
      }
    }

    return {
      api,
      tier,
      isOk: true,
      latencyMs: Date.now() - startedAt,
      resolvedUrl,
      contentType,
    }
  } catch (error) {
    return {
      api,
      tier,
      isOk: false,
      latencyMs: Date.now() - startedAt,
      error: getErrorMessage(error),
    }
  }
}

/**
 * Concurrently probes preset full/trial Meting APIs plus the configured custom API for connectivity.
 */
export async function probeMetingApis(
  ctx: Context,
  config: MusicVoiceConfig,
  songId = DEFAULT_PROBE_SONG_ID,
): Promise<ApiProbeItem[]> {
  const targets: Array<{ api: string; tier: ApiProbeItem['tier'] }> = [
    ...PRESET_FULL_METING_APIS.map((api) => ({ api, tier: 'full' as const })),
    ...PRESET_TRIAL_METING_APIS.map((api) => ({ api, tier: 'trial' as const })),
  ]

  if (config.text && !targets.some((target) => target.api === config.text)) {
    targets.unshift({ api: config.text, tier: 'custom' })
  }

  return await Promise.all(
    targets.map((target) => probeSingleApi(ctx, target.api, target.tier, songId)),
  )
}
