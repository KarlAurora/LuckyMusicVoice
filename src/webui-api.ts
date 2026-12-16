import crypto from 'node:crypto'
import type { Context } from '@luckylillia-dev/plugin-sdk'

import { MAX_SEARCH_LIST_COUNT } from './config.js'
import {
  DEFAULT_AUDIO_MIME,
  DEFAULT_PROBE_SONG_ID,
  fetchAudioPreviewStream,
  getErrorMessage,
  matchPodcastUrl,
  probeMetingApis,
  resolvePodcastSource,
  resolveSongSource,
  searchNetEase,
} from './network.js'
import { extractMessageIds } from './qq-markdown.js'
import { formatSongList, generateSongListImage, SONG_LIST_PLATFORM_TITLE } from './render.js'
import { formatSongTitle, sendSongToChannel } from './song-delivery.js'
import type { MusicVoiceRuntimeState } from './state.js'
import type {
  MusicVoiceContext,
  PluginLogger,
  PodcastResolveResult,
  SearchRequestMode,
  SendType,
  SongData,
} from './types.js'

/** HTTP route prefix mounted on LLBot's authenticated WebUI server. */
export const WEBUI_API_PREFIX = '/api/lucky-music-voice'

const AUDIO_STREAM_SUBPATH_PREFIX = '/audio/'
const AUDIO_TOKEN_TTL_MS = 15 * 60 * 1_000
const MAX_AUDIO_TOKENS = 64
const AUDIO_TOKEN_RANDOM_BYTES = 12
const ACCEPT_RANGES_BYTES = 'bytes'
const AUDIO_PREVIEW_CACHE_CONTROL = 'private, max-age=300'

const VALID_SEND_TYPES = new Set<SendType>(['text', 'audio', 'audiobuffer', 'video', 'file'])
const VALID_SEARCH_MODES = new Set<SearchRequestMode>(['parallel', 'direct', 'proxy'])

const DEFAULT_PREVIEW_SONGS: readonly SongData[] = [
  { id: 186016, name: '晴天', artists: '周杰伦', albumName: '叶惠美', duration: 269000 },
  { id: 185811, name: '七里香', artists: '周杰伦', albumName: '七里香', duration: 299000 },
  {
    id: 1859245776,
    name: 'Constant Moderato',
    artists: 'Mitsukiyo',
    albumName: 'Blue Archive OST',
    duration: 151000,
  },
]

interface AudioPreviewTokenEntry {
  url: string
  expiresAt: number
}

interface RouteContext {
  ctx: MusicVoiceContext
  state: MusicVoiceRuntimeState
  logger: PluginLogger
  tokenStore: AudioPreviewTokenStore
}

/**
 * Short-lived opaque token store backing `/api/lucky-music-voice/audio/:token`.
 * Proxies audio through random server-side tokens so browser `<audio>` can play
 * Referer-protected NetEase CDN URLs without exposing an open SSRF proxy.
 */
class AudioPreviewTokenStore {
  private readonly tokens = new Map<string, AudioPreviewTokenEntry>()

  mint(url: string): string {
    this.prune()
    const token = crypto.randomBytes(AUDIO_TOKEN_RANDOM_BYTES).toString('hex')
    this.tokens.set(token, {
      url,
      expiresAt: Date.now() + AUDIO_TOKEN_TTL_MS,
    })
    return token
  }

  resolve(token: string): AudioPreviewTokenEntry | undefined {
    this.prune()
    return this.tokens.get(token)
  }

  private prune(): void {
    const nowMs = Date.now()
    for (const [token, entry] of this.tokens.entries()) {
      if (nowMs > entry.expiresAt) {
        this.tokens.delete(token)
      }
    }
    while (this.tokens.size > MAX_AUDIO_TOKENS) {
      const oldestToken = this.tokens.keys().next().value
      if (!oldestToken) break
      this.tokens.delete(oldestToken)
    }
  }
}

function createJsonOkResponse(payload: unknown, status = 200): Response {
  return Response.json({ success: true, data: payload }, { status })
}

function createJsonErrorResponse(message: string, status = 400): Response {
  return Response.json({ success: false, message }, { status })
}

async function readJsonBody<T>(
  request: Request,
): Promise<{ isOk: true; value: T } | { isOk: false; response: Response }> {
  try {
    const bodyText = await request.text()
    if (!bodyText.trim()) {
      return { isOk: true, value: {} as T }
    }
    const parsed: unknown = JSON.parse(bodyText)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { isOk: false, response: createJsonErrorResponse('请求体必须为 JSON 对象', 400) }
    }
    return { isOk: true, value: parsed as T }
  } catch {
    return { isOk: false, response: createJsonErrorResponse('无效的 JSON 请求体', 400) }
  }
}

function extractSubPath(pathname: string): string {
  const prefixIndex = pathname.indexOf(WEBUI_API_PREFIX)
  if (prefixIndex < 0) return pathname
  return pathname.slice(prefixIndex + WEBUI_API_PREFIX.length) || '/'
}

function buildPodcastPreviewPayload(
  podcast: PodcastResolveResult,
  tokenStore: AudioPreviewTokenStore,
) {
  const token = tokenStore.mint(podcast.source)
  return {
    songId: podcast.songId,
    title: podcast.title,
    duration: podcast.duration,
    url: podcast.source,
    providerLabel: podcast.providerLabel,
    previewPath: `${WEBUI_API_PREFIX}${AUDIO_STREAM_SUBPATH_PREFIX}${token}`,
  }
}

async function handleSearchRoute(request: Request, routeCtx: RouteContext): Promise<Response> {
  const bodyResult = await readJsonBody<{
    keyword?: string
    page?: number
    limit?: number
    searchRequestMode?: SearchRequestMode
  }>(request)
  if (!bodyResult.isOk) return bodyResult.response

  const keyword = String(bodyResult.value.keyword ?? '').trim()
  if (!keyword) {
    return createJsonErrorResponse('请输入搜索关键词或网易云播客链接', 400)
  }

  const podcastUrl = matchPodcastUrl(keyword)
  if (podcastUrl) {
    const podcast = await resolvePodcastSource(routeCtx.ctx, routeCtx.state.config, podcastUrl, routeCtx.logger)
    return createJsonOkResponse({
      kind: 'podcast',
      podcast: buildPodcastPreviewPayload(podcast, routeCtx.tokenStore),
      songs: [],
      page: 1,
      limit: 1,
    })
  }

  const page = Math.max(1, Math.floor(Number(bodyResult.value.page) || 1))
  const limit = Math.min(
    MAX_SEARCH_LIST_COUNT,
    Math.max(1, Math.floor(Number(bodyResult.value.limit) || routeCtx.state.config.searchListCount)),
  )
  const modeOverride =
    bodyResult.value.searchRequestMode && VALID_SEARCH_MODES.has(bodyResult.value.searchRequestMode)
      ? bodyResult.value.searchRequestMode
      : undefined
  const startIndex = (page - 1) * limit

  const songs = await searchNetEase(
    routeCtx.ctx,
    routeCtx.state.config,
    keyword,
    limit,
    startIndex,
    routeCtx.logger,
    modeOverride,
  )

  return createJsonOkResponse({
    kind: 'songs',
    keyword,
    page,
    limit,
    startIndex,
    songs,
  })
}

async function handleResolveRoute(request: Request, routeCtx: RouteContext): Promise<Response> {
  const bodyResult = await readJsonBody<{ songId?: number; podcastUrl?: string }>(request)
  if (!bodyResult.isOk) return bodyResult.response

  if (bodyResult.value.podcastUrl) {
    const validatedPodcastUrl = matchPodcastUrl(String(bodyResult.value.podcastUrl))
    if (!validatedPodcastUrl) {
      return createJsonErrorResponse('请提供有效的网易云播客链接', 400)
    }
    const podcast = await resolvePodcastSource(
      routeCtx.ctx,
      routeCtx.state.config,
      validatedPodcastUrl,
      routeCtx.logger,
    )
    return createJsonOkResponse(buildPodcastPreviewPayload(podcast, routeCtx.tokenStore))
  }

  const songId = Number(bodyResult.value.songId)
  if (!Number.isInteger(songId) || songId <= 0) {
    return createJsonErrorResponse('请提供有效的歌曲 ID', 400)
  }

  const resolved = await resolveSongSource(routeCtx.ctx, routeCtx.state.config, songId, routeCtx.logger)
  const token = routeCtx.tokenStore.mint(resolved.url)
  return createJsonOkResponse({
    songId,
    url: resolved.url,
    providerLabel: resolved.providerLabel,
    latencyMs: resolved.latencyMs,
    previewPath: `${WEBUI_API_PREFIX}${AUDIO_STREAM_SUBPATH_PREFIX}${token}`,
  })
}

async function handleAudioStreamRoute(
  request: Request,
  subPath: string,
  routeCtx: RouteContext,
): Promise<Response> {
  const token = subPath.slice(AUDIO_STREAM_SUBPATH_PREFIX.length)
  const entry = routeCtx.tokenStore.resolve(token)
  if (!entry) {
    return createJsonErrorResponse('试听链接已过期或无效，请重新解析歌曲', 404)
  }

  const upstream = await fetchAudioPreviewStream(
    routeCtx.ctx,
    entry.url,
    request.headers.get('range'),
    request.signal,
  )
  if (!upstream.ok) {
    await upstream.body?.cancel().catch(() => {})
    return createJsonErrorResponse(`上游音频源返回 HTTP ${upstream.status}`, 502)
  }

  const headers = new Headers()
  headers.set('Content-Type', upstream.headers.get('content-type') || DEFAULT_AUDIO_MIME)
  const contentLength = upstream.headers.get('content-length')
  if (contentLength) headers.set('Content-Length', contentLength)
  const contentRange = upstream.headers.get('content-range')
  if (contentRange) headers.set('Content-Range', contentRange)
  headers.set('Accept-Ranges', upstream.headers.get('accept-ranges') || ACCEPT_RANGES_BYTES)
  headers.set('Cache-Control', AUDIO_PREVIEW_CACHE_CONTROL)

  return new Response(upstream.body, {
    status: upstream.status,
    headers,
  })
}

async function handleProbeApisRoute(request: Request, routeCtx: RouteContext): Promise<Response> {
  const bodyResult = await readJsonBody<{ songId?: number }>(request)
  if (!bodyResult.isOk) return bodyResult.response

  const rawId = Number(bodyResult.value.songId)
  const songId = Number.isInteger(rawId) && rawId > 0 ? rawId : DEFAULT_PROBE_SONG_ID
  const results = await probeMetingApis(routeCtx.ctx, routeCtx.state.config, songId)
  return createJsonOkResponse({ songId, probedAt: Date.now(), results })
}

async function handlePreviewImageRoute(request: Request, routeCtx: RouteContext): Promise<Response> {
  const bodyResult = await readJsonBody<{
    songs?: SongData[]
    startIndex?: number
    textChannel?: string
    backgroundChannel?: string
  }>(request)
  if (!bodyResult.isOk) return bodyResult.response

  const songs: SongData[] =
    Array.isArray(bodyResult.value.songs) && bodyResult.value.songs.length > 0
      ? bodyResult.value.songs
      : [...DEFAULT_PREVIEW_SONGS]

  const startIndex = Math.max(0, Math.floor(Number(bodyResult.value.startIndex) || 0))
  const listText = formatSongList(songs, SONG_LIST_PLATFORM_TITLE, startIndex, true)
  const buffer = await generateSongListImage(
    routeCtx.ctx,
    listText,
    {
      textChannel: bodyResult.value.textChannel ?? routeCtx.state.config.textChannel,
      backgroundChannel: bodyResult.value.backgroundChannel ?? routeCtx.state.config.backgroundChannel,
    },
    routeCtx.logger,
  )

  if (!buffer) {
    return createJsonErrorResponse(
      '生成图片歌单失败：请先安装并启用 @luckylillia-dev/plugin-puppeteer 服务',
      503,
    )
  }

  return createJsonOkResponse({
    dataUrl: `data:image/png;base64,${buffer.toString('base64')}`,
    bytes: buffer.byteLength,
  })
}

async function handleSendTestRoute(request: Request, routeCtx: RouteContext): Promise<Response> {
  const bodyResult = await readJsonBody<{
    botSid?: string
    channelId?: string
    songId?: number
    podcastUrl?: string
    songName?: string
    artists?: string
    mode?: SendType
  }>(request)
  if (!bodyResult.isOk) return bodyResult.response

  const botSid = String(bodyResult.value.botSid ?? '').trim()
  const channelId = String(bodyResult.value.channelId ?? '').trim()
  if (!botSid || !channelId) {
    return createJsonErrorResponse('请选择目标机器人账号并填写频道/群 ID', 400)
  }

  const bot = routeCtx.ctx.bots.get(botSid)
  if (!bot) {
    return createJsonErrorResponse(`找不到在线机器人账号：${botSid}`, 404)
  }

  const deliveryMode =
    bodyResult.value.mode && VALID_SEND_TYPES.has(bodyResult.value.mode)
      ? bodyResult.value.mode
      : routeCtx.state.config.srcToWhat
  const startedAt = Date.now()

  let resolvedUrl: string
  let providerLabel: string
  let songId = Number(bodyResult.value.songId) || 0
  let songName = String(bodyResult.value.songName ?? '').trim()
  const artists = String(bodyResult.value.artists ?? '').trim()

  if (bodyResult.value.podcastUrl) {
    const validatedPodcastUrl = matchPodcastUrl(String(bodyResult.value.podcastUrl))
    if (!validatedPodcastUrl) {
      return createJsonErrorResponse('请提供有效的网易云播客链接', 400)
    }
    const podcast = await resolvePodcastSource(
      routeCtx.ctx,
      routeCtx.state.config,
      validatedPodcastUrl,
      routeCtx.logger,
    )
    resolvedUrl = podcast.source
    providerLabel = podcast.providerLabel
    songId = podcast.songId
    songName = songName || podcast.title
  } else {
    if (!Number.isInteger(songId) || songId <= 0) {
      return createJsonErrorResponse('请提供有效的歌曲 ID 或播客链接', 400)
    }
    const resolved = await resolveSongSource(routeCtx.ctx, routeCtx.state.config, songId, routeCtx.logger)
    resolvedUrl = resolved.url
    providerLabel = resolved.providerLabel
  }

  const fallbackTitle = songName || `song-${songId}`
  const recordTelemetry = (status: 'ok' | 'error', modeUsed: SendType, error?: string) => {
    routeCtx.state.recordRequest({
      source: 'webui',
      platform: bot.platform,
      channelId,
      userId: 'webui',
      keyword: songName || String(songId),
      songId,
      songName: songName || `ID:${songId}`,
      artists,
      deliveryMode: modeUsed,
      providerLabel,
      latencyMs: Date.now() - startedAt,
      status,
      error,
    })
  }

  try {
    const delivered = await sendSongToChannel(routeCtx.ctx, bot, channelId, resolvedUrl, routeCtx.state.config, {
      shouldForceFile: deliveryMode === 'file',
      modeOverride: deliveryMode,
      fileName: formatSongTitle(fallbackTitle, artists),
    })

    const latencyMs = Date.now() - startedAt
    recordTelemetry('ok', delivered.mode)

    return createJsonOkResponse({
      mode: delivered.mode,
      url: resolvedUrl,
      providerLabel,
      latencyMs,
      messageIds: extractMessageIds(delivered.messages),
    })
  } catch (error) {
    const message = getErrorMessage(error)
    recordTelemetry('error', deliveryMode, message)
    return createJsonErrorResponse(`发送失败：${message}`, 500)
  }
}

/**
 * Builds the Fetch API handler serving LuckyMusicVoice's WebUI console endpoints.
 */
export function createWebUIApiHandler(
  ctx: MusicVoiceContext,
  state: MusicVoiceRuntimeState,
  logger: PluginLogger,
) {
  const routeCtx: RouteContext = {
    ctx,
    state,
    logger,
    tokenStore: new AudioPreviewTokenStore(),
  }

  const exactRoutes: Record<string, (request: Request) => Response | Promise<Response>> = {
    'GET /status': () => createJsonOkResponse(state.getStatusSnapshot(ctx)),
    'GET /history': () =>
      createJsonOkResponse({
        history: state.getHistory(),
        rateLimits: state.getActiveRateLimits(),
        apiHits: state.getApiStats(),
      }),
    'POST /history/clear': () => {
      state.clearHistory()
      return createJsonOkResponse({ isCleared: true })
    },
    'POST /rate-limit/clear': () => createJsonOkResponse({ clearedCount: state.clearRateLimits() }),
    'GET /logs': () => createJsonOkResponse({ logs: state.getLogs() }),
    'POST /logs/clear': () => {
      state.clearLogs()
      return createJsonOkResponse({ isCleared: true })
    },
    'POST /search': (request) => handleSearchRoute(request, routeCtx),
    'POST /resolve': (request) => handleResolveRoute(request, routeCtx),
    'POST /probe-apis': (request) => handleProbeApisRoute(request, routeCtx),
    'POST /preview-image': (request) => handlePreviewImageRoute(request, routeCtx),
    'POST /send-test': (request) => handleSendTestRoute(request, routeCtx),
  }

  return {
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url)
      const subPath = extractSubPath(url.pathname)
      const method = request.method.toUpperCase()

      try {
        const handler = exactRoutes[`${method} ${subPath}`]
        if (handler) {
          return await handler(request)
        }

        if (method === 'GET' && subPath.startsWith(AUDIO_STREAM_SUBPATH_PREFIX)) {
          return await handleAudioStreamRoute(request, subPath, routeCtx)
        }

        return createJsonErrorResponse(`未知接口路径：${method} ${subPath}`, 404)
      } catch (error) {
        logger.error(`WebUI API 处理失败 (${method} ${subPath})`, error)
        return createJsonErrorResponse(getErrorMessage(error), 500)
      }
    },
  }
}

/**
 * Mounts LuckyMusicVoice's WebUI console API routes once `webuiServer` is available.
 */
export function registerWebUIApi(
  ctx: Context,
  state: MusicVoiceRuntimeState,
  logger: PluginLogger,
): void {
  ctx.inject(['webuiServer'], (subCtx) => {
    const handler = createWebUIApiHandler(subCtx as MusicVoiceContext, state, logger)
    const dispose = subCtx.webuiServer.route(WEBUI_API_PREFIX, handler)
    logger.info(`WebUI 控制台 API 已挂载：${WEBUI_API_PREFIX}`)
    subCtx.effect(() => () => {
      dispose()
    })
  })
}
