import crypto from 'node:crypto'
import type { Context } from '@luckylillia-dev/plugin-sdk'

import {
  DEFAULT_PROBE_SONG_ID,
  getErrorMessage,
  matchPodcastUrl,
  probeMetingApis,
  resolvePodcastSource,
  resolveSongSource,
  searchNetEase,
} from './network.js'
import { formatSongList, generateSongListImage } from './render.js'
import { sendSongToChannel } from './song-delivery.js'
import type { MusicVoiceRuntimeState } from './state.js'
import type {
  MusicVoiceContext,
  PluginLogger,
  SearchRequestMode,
  SendType,
  SongData,
} from './types.js'

export const WEBUI_API_PREFIX = '/api/lucky-music-voice'
const AUDIO_TOKEN_TTL_MS = 15 * 60 * 1000
const MAX_AUDIO_TOKENS = 64

interface AudioPreviewTokenEntry {
  url: string
  expiresAt: number
}

const VALID_SEND_TYPES = new Set<SendType>(['text', 'audio', 'audiobuffer', 'video', 'file'])
const VALID_SEARCH_MODES = new Set<SearchRequestMode>(['parallel', 'direct', 'proxy'])

function jsonOk(data: unknown, status = 200): Response {
  return Response.json({ success: true, data }, { status })
}

function jsonErr(message: string, status = 400): Response {
  return Response.json({ success: false, message }, { status })
}

async function readJsonBody<T>(
  request: Request,
): Promise<{ ok: true; value: T } | { ok: false; response: Response }> {
  try {
    const text = await request.text()
    if (!text.trim()) {
      return { ok: true, value: {} as T }
    }
    return { ok: true, value: JSON.parse(text) as T }
  } catch {
    return { ok: false, response: jsonErr('无效的 JSON 请求体', 400) }
  }
}

function extractSubPath(pathname: string): string {
  const idx = pathname.indexOf(WEBUI_API_PREFIX)
  if (idx < 0) return pathname
  const rest = pathname.slice(idx + WEBUI_API_PREFIX.length)
  return rest || '/'
}

export function createWebUIApiHandler(
  ctx: MusicVoiceContext,
  state: MusicVoiceRuntimeState,
  logger: PluginLogger,
) {
  const audioTokens = new Map<string, AudioPreviewTokenEntry>()

  const pruneTokens = () => {
    const now = Date.now()
    for (const [token, entry] of audioTokens.entries()) {
      if (now > entry.expiresAt) {
        audioTokens.delete(token)
      }
    }
    while (audioTokens.size > MAX_AUDIO_TOKENS) {
      const oldest = audioTokens.keys().next().value
      if (!oldest) break
      audioTokens.delete(oldest)
    }
  }

  const mintAudioToken = (url: string): string => {
    pruneTokens()
    const token = crypto.randomBytes(12).toString('hex')
    audioTokens.set(token, {
      url,
      expiresAt: Date.now() + AUDIO_TOKEN_TTL_MS,
    })
    return token
  }

  const fetchUpstream = async (targetUrl: string, rangeHeader: string | null): Promise<Response> => {
    const headers: Record<string, string> = {
      'User-Agent': 'Mozilla/5.0',
      Referer: 'https://music.163.com/',
    }
    if (rangeHeader) {
      headers.Range = rangeHeader
    }
    if (ctx.http && typeof ctx.http.fetch === 'function') {
      return await ctx.http.fetch(targetUrl, { method: 'GET', headers })
    }
    return await fetch(targetUrl, { method: 'GET', headers })
  }

  return {
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url)
      const subPath = extractSubPath(url.pathname)
      const method = request.method.toUpperCase()

      try {
        if (method === 'GET' && subPath === '/status') {
          return jsonOk(state.getStatusSnapshot(ctx))
        }

        if (method === 'GET' && subPath === '/history') {
          return jsonOk({
            history: state.getHistory(),
            rateLimits: state.getActiveRateLimits(),
            apiHits: state.getApiStats(),
          })
        }

        if (method === 'POST' && subPath === '/history/clear') {
          state.clearHistory()
          return jsonOk({ cleared: true })
        }

        if (method === 'POST' && subPath === '/rate-limit/clear') {
          const clearedCount = state.clearRateLimits()
          return jsonOk({ clearedCount })
        }

        if (method === 'GET' && subPath === '/logs') {
          return jsonOk({ logs: state.getLogs() })
        }

        if (method === 'POST' && subPath === '/logs/clear') {
          state.clearLogs()
          return jsonOk({ cleared: true })
        }

        if (method === 'POST' && subPath === '/search') {
          const parsed = await readJsonBody<{
            keyword?: string
            page?: number
            limit?: number
            searchRequestMode?: SearchRequestMode
          }>(request)
          if (!parsed.ok) return parsed.response

          const keyword = String(parsed.value.keyword ?? '').trim()
          if (!keyword) {
            return jsonErr('请输入搜索关键词或网易云播客链接', 400)
          }

          const podcastUrl = matchPodcastUrl(keyword)
          if (podcastUrl) {
            const podcast = await resolvePodcastSource(ctx, state.config, podcastUrl, logger)
            const token = mintAudioToken(podcast.source)
            return jsonOk({
              kind: 'podcast',
              podcast: {
                songId: podcast.songId,
                title: podcast.title,
                duration: podcast.duration,
                url: podcast.source,
                providerLabel: podcast.providerLabel,
                previewPath: `${WEBUI_API_PREFIX}/audio/${token}`,
              },
              songs: [],
              page: 1,
              limit: 1,
            })
          }

          const page = Math.max(1, Math.floor(Number(parsed.value.page) || 1))
          const limit = Math.min(50, Math.max(1, Math.floor(Number(parsed.value.limit) || state.config.searchListCount)))
          const modeOverride = parsed.value.searchRequestMode && VALID_SEARCH_MODES.has(parsed.value.searchRequestMode)
            ? parsed.value.searchRequestMode
            : undefined

          const songs = await searchNetEase(
            ctx,
            state.config,
            keyword,
            limit,
            (page - 1) * limit,
            logger,
            modeOverride,
          )

          return jsonOk({
            kind: 'songs',
            keyword,
            page,
            limit,
            startIndex: (page - 1) * limit,
            songs,
          })
        }

        if (method === 'POST' && subPath === '/resolve') {
          const parsed = await readJsonBody<{ songId?: number; podcastUrl?: string }>(request)
          if (!parsed.ok) return parsed.response

          if (parsed.value.podcastUrl) {
            const podcast = await resolvePodcastSource(ctx, state.config, parsed.value.podcastUrl, logger)
            const token = mintAudioToken(podcast.source)
            return jsonOk({
              songId: podcast.songId,
              title: podcast.title,
              duration: podcast.duration,
              url: podcast.source,
              providerLabel: podcast.providerLabel,
              previewPath: `${WEBUI_API_PREFIX}/audio/${token}`,
            })
          }

          const songId = Number(parsed.value.songId)
          if (!Number.isInteger(songId) || songId <= 0) {
            return jsonErr('请提供有效的歌曲 ID', 400)
          }

          const resolved = await resolveSongSource(ctx, state.config, songId, logger)
          const token = mintAudioToken(resolved.url)
          return jsonOk({
            songId,
            url: resolved.url,
            providerLabel: resolved.providerLabel,
            latencyMs: resolved.latencyMs,
            previewPath: `${WEBUI_API_PREFIX}/audio/${token}`,
          })
        }

        if (method === 'GET' && subPath.startsWith('/audio/')) {
          pruneTokens()
          const token = subPath.slice('/audio/'.length)
          const entry = audioTokens.get(token)
          if (!entry) {
            return jsonErr('试听链接已过期或无效，请重新解析歌曲', 404)
          }

          const upstream = await fetchUpstream(entry.url, request.headers.get('range'))
          if (!upstream.ok && upstream.status !== 206) {
            return jsonErr(`上游音频源返回 HTTP ${upstream.status}`, 502)
          }

          const headers = new Headers()
          headers.set('Content-Type', upstream.headers.get('content-type') || 'audio/mpeg')
          const contentLength = upstream.headers.get('content-length')
          if (contentLength) headers.set('Content-Length', contentLength)
          const contentRange = upstream.headers.get('content-range')
          if (contentRange) headers.set('Content-Range', contentRange)
          headers.set('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes')
          headers.set('Cache-Control', 'private, max-age=300')

          return new Response(upstream.body, {
            status: upstream.status,
            headers,
          })
        }

        if (method === 'POST' && subPath === '/probe-apis') {
          const parsed = await readJsonBody<{ songId?: number }>(request)
          if (!parsed.ok) return parsed.response

          const rawId = Number(parsed.value.songId)
          const songId = Number.isInteger(rawId) && rawId > 0 ? rawId : DEFAULT_PROBE_SONG_ID
          const results = await probeMetingApis(ctx, state.config, songId)
          return jsonOk({ songId, probedAt: Date.now(), results })
        }

        if (method === 'POST' && subPath === '/preview-image') {
          const parsed = await readJsonBody<{
            songs?: SongData[]
            startIndex?: number
            textChannel?: string
            backgroundChannel?: string
          }>(request)
          if (!parsed.ok) return parsed.response

          const songs: SongData[] =
            Array.isArray(parsed.value.songs) && parsed.value.songs.length > 0
              ? parsed.value.songs
              : [
                  { id: 186016, name: '晴天', artists: '周杰伦', albumName: '叶惠美', duration: 269000 },
                  { id: 185811, name: '七里香', artists: '周杰伦', albumName: '七里香', duration: 299000 },
                  { id: 1859245776, name: 'Constant Moderato', artists: 'Mitsukiyo', albumName: 'Blue Archive OST', duration: 151000 },
                ]

          const startIndex = Math.max(0, Math.floor(Number(parsed.value.startIndex) || 0))
          const listText = formatSongList(songs, 'NetEase Music', startIndex, true)
          const buffer = await generateSongListImage(
            ctx,
            listText,
            {
              textChannel: parsed.value.textChannel ?? state.config.textChannel,
              backgroundChannel: parsed.value.backgroundChannel ?? state.config.backgroundChannel,
            },
            logger,
          )

          if (!buffer) {
            return jsonErr('生成图片歌单失败：请先安装并启用 @luckylillia-dev/plugin-puppeteer 服务', 503)
          }

          return jsonOk({
            dataUrl: `data:image/png;base64,${buffer.toString('base64')}`,
            bytes: buffer.byteLength,
          })
        }

        if (method === 'POST' && subPath === '/send-test') {
          const parsed = await readJsonBody<{
            botSid?: string
            channelId?: string
            songId?: number
            podcastUrl?: string
            songName?: string
            artists?: string
            mode?: SendType
          }>(request)
          if (!parsed.ok) return parsed.response

          const botSid = String(parsed.value.botSid ?? '').trim()
          const channelId = String(parsed.value.channelId ?? '').trim()
          if (!botSid || !channelId) {
            return jsonErr('请选择目标机器人账号并填写频道/群 ID', 400)
          }

          const bot = ctx.bots.get(botSid)
          if (!bot) {
            return jsonErr(`找不到在线机器人账号：${botSid}`, 404)
          }

          const modeOverride = parsed.value.mode && VALID_SEND_TYPES.has(parsed.value.mode)
            ? parsed.value.mode
            : state.config.srcToWhat
          const startedAt = Date.now()

          let resolvedUrl: string
          let providerLabel: string
          let songId = Number(parsed.value.songId) || 0
          let songName = String(parsed.value.songName ?? '').trim()
          const artists = String(parsed.value.artists ?? '').trim()

          if (parsed.value.podcastUrl) {
            const podcast = await resolvePodcastSource(ctx, state.config, parsed.value.podcastUrl, logger)
            resolvedUrl = podcast.source
            providerLabel = podcast.providerLabel
            songId = podcast.songId
            songName = songName || podcast.title
          } else {
            if (!Number.isInteger(songId) || songId <= 0) {
              return jsonErr('请提供有效的歌曲 ID 或播客链接', 400)
            }
            const resolved = await resolveSongSource(ctx, state.config, songId, logger)
            resolvedUrl = resolved.url
            providerLabel = resolved.providerLabel
          }

          const fileName = artists ? `${songName || `song-${songId}`} - ${artists}` : (songName || `song-${songId}`)

          try {
            const delivered = await sendSongToChannel(ctx, bot, channelId, resolvedUrl, state.config, {
              forceFile: modeOverride === 'file',
              modeOverride,
              fileName,
            })

            const latencyMs = Date.now() - startedAt
            state.recordRequest({
              source: 'webui',
              platform: bot.platform,
              channelId,
              userId: 'webui',
              keyword: songName || String(songId),
              songId,
              songName: songName || `ID:${songId}`,
              artists,
              deliveryMode: delivered.mode,
              providerLabel,
              latencyMs,
              status: 'ok',
            })

            return jsonOk({
              mode: delivered.mode,
              url: resolvedUrl,
              providerLabel,
              latencyMs,
              messageIds: delivered.messages
                .map((m) => (typeof m?.id === 'string' ? m.id : null))
                .filter(Boolean),
            })
          } catch (error) {
            const message = getErrorMessage(error)
            state.recordRequest({
              source: 'webui',
              platform: bot.platform,
              channelId,
              userId: 'webui',
              keyword: songName || String(songId),
              songId,
              songName: songName || `ID:${songId}`,
              artists,
              deliveryMode: modeOverride,
              providerLabel,
              latencyMs: Date.now() - startedAt,
              status: 'error',
              error: message,
            })
            return jsonErr(`发送失败：${message}`, 500)
          }
        }

        return jsonErr(`未知接口路径：${method} ${subPath}`, 404)
      } catch (error) {
        logger.error(`WebUI API 处理失败 (${method} ${subPath})`, error)
        return jsonErr(getErrorMessage(error), 500)
      }
    },
  }
}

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
