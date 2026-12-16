import { h, type Session } from '@luckylillia-dev/plugin-sdk'

import type { MessageBehavior } from './message-behavior.js'
import type { MusicVoiceMessages } from './messages.js'
import {
  getErrorMessage,
  resolvePodcastSource,
  resolveSongSource,
  searchNetEase,
} from './network.js'
import {
  buildQQMarkdownSongList,
  canUseQQMarkdown,
  decodeKeyword,
  extractMessageId,
  sendQQMarkdownSongList,
} from './qq-markdown.js'
import { formatSongList, generateSongListImage, SONG_LIST_PLATFORM_TITLE } from './render.js'
import { formatSongTitle, sendSong } from './song-delivery.js'
import type { MusicVoiceRuntimeState } from './state.js'
import type {
  MusicVoiceConfig,
  MusicVoiceContext,
  PluginLogger,
  RateLimitScope,
  SendType,
  SilentMessage,
  SongData,
} from './types.js'

const MS_PER_SECOND = 1_000
const MS_PER_MINUTE = 60_000

/** Dependencies shared between command registration and interactive command flow helpers. */
export interface CommandDependencies {
  logger: PluginLogger
  messageBehavior: MessageBehavior
  messages: MusicVoiceMessages
  state: MusicVoiceRuntimeState
}

/** Resolved track selection ready for duration validation and audio delivery. */
export interface SelectedTrack {
  song: SongData
  podcastSource?: string
  providerLabel?: string
}

interface SongListDeliveryResult {
  hasFailed: boolean
  messageId: string | null
  isMarkdown: boolean
}

type PromptAction =
  | { type: 'timeout' }
  | { type: 'exit' }
  | { type: 'next_page' }
  | { type: 'prev_page' }
  | { type: 'first_page_warning' }
  | { type: 'invalid_number' }
  | { type: 'select'; songIndex: number }

/** Wraps `messageId` in a Satori quote element when present, or returns an empty string. */
export function buildQuoteElement(messageId?: string | null): h | '' {
  return messageId ? h.quote(messageId) : ''
}

/** Resolves the effective search keyword from either raw text or a base64url `-k` callback option. */
export function resolveInputKeyword(rawKeyword?: string, encodedKeyword?: string): string {
  if (typeof encodedKeyword === 'string' && encodedKeyword.length > 0) {
    return decodeKeyword(encodedKeyword)
  }
  return typeof rawKeyword === 'string' ? rawKeyword.trim() : ''
}

/** Computes the rate-limit bucket key for a chat `session` according to `scope`. */
export function buildRateLimitKey(scope: RateLimitScope, session: Session): string {
  switch (scope) {
    case 'channel':
      return `${session.platform}:${session.channelId ?? 'unknown'}`
    case 'platform':
      return session.platform
    case 'user':
      return `${session.platform}:${session.userId ?? 'unknown'}`
  }
}

function extractPlainText(markup: string): string {
  try {
    const elements = h.parse(markup)
    return h
      .select(elements, 'text')
      .map((element) => (typeof element.attrs.content === 'string' ? element.attrs.content : ''))
      .join('')
  } catch {
    return markup
  }
}

/** Best-effort recall of a previously sent message when the bot adapter supports deletion. */
export async function deleteMessageSafely(
  session: Session,
  messageId: string | null,
  logger: PluginLogger,
): Promise<void> {
  if (!messageId || !session.channelId || typeof session.bot.deleteMessage !== 'function') {
    return
  }

  try {
    await session.bot.deleteMessage(session.channelId, messageId)
  } catch (error) {
    logger.debug('撤回消息失败', messageId, error)
  }
}

/** Sends a silenceable notice quoted against `quoteMessageId` unless configured as silent. */
export async function sendNotice(
  session: Session,
  quoteMessageId: string | null,
  key: SilentMessage,
  deps: Pick<CommandDependencies, 'messageBehavior' | 'messages'>,
): Promise<void> {
  if (deps.messageBehavior.shouldSilence(key)) {
    return
  }
  await session.send([buildQuoteElement(quoteMessageId), h.text(deps.messages.getSilentNoticeText(key))])
}

/** Records a completed or failed chat music request in runtime telemetry. */
export function recordChatRequest(
  deps: Pick<CommandDependencies, 'state'>,
  params: {
    session: Session
    keyword: string
    deliveryMode: SendType
    startedAt: number
    status: 'ok' | 'error'
    song?: SongData
    providerLabel?: string
    error?: string
  },
): void {
  deps.state.recordRequest({
    source: 'chat',
    platform: params.session.platform,
    channelId: params.session.channelId ?? '',
    userId: params.session.userId ?? '',
    keyword: params.keyword,
    songId: params.song?.id,
    songName: params.song?.name,
    artists: params.song?.artists,
    deliveryMode: params.deliveryMode,
    providerLabel: params.providerLabel,
    latencyMs: Date.now() - params.startedAt,
    status: params.status,
    error: params.error,
  })
}

async function sendSongList(
  ctx: MusicVoiceContext,
  session: Session,
  config: MusicVoiceConfig,
  keyword: string,
  currentPage: number,
  songs: SongData[],
  startIndex: number,
  quoteId: string | null,
  deps: Pick<CommandDependencies, 'logger' | 'messages'>,
): Promise<SongListDeliveryResult> {
  if (config.preferQQMarkdown && canUseQQMarkdown(session)) {
    try {
      const markdown = buildQQMarkdownSongList(songs, keyword, currentPage, startIndex, config)
      const messageId = await sendQQMarkdownSongList(session, markdown, deps.logger)
      return { hasFailed: false, messageId, isMarkdown: true }
    } catch (error) {
      deps.logger.warn(
        `QQ 原生 Markdown 歌单发送失败，已回退为${config.listMode === 'image' ? '图片' : '文本'}歌单。`,
        error,
      )
    }
  }

  const exitCommandTip = config.menuExitCommandTip
    ? deps.messages.formatExitCommandTip(config.exitCommandList.join(', '))
    : ''

  if (config.listMode === 'image') {
    const listText = formatSongList(songs, SONG_LIST_PLATFORM_TITLE, startIndex, true)
    const imageBuffer = await generateSongListImage(ctx, listText, config, deps.logger)
    if (!imageBuffer) {
      return { hasFailed: true, messageId: null, isMarkdown: false }
    }

    const promptMessage = deps.messages.formatImageListPrompt(exitCommandTip, config.waitForTimeout)
    const sentMessages = await session.send([
      buildQuoteElement(quoteId),
      h.image(imageBuffer, 'image/png'),
      h.text(promptMessage),
    ])
    return { hasFailed: false, messageId: extractMessageId(sentMessages), isMarkdown: false }
  }

  const listText = formatSongList(songs, SONG_LIST_PLATFORM_TITLE, startIndex, false)
  const promptMessage = deps.messages.formatTextListPrompt(listText, exitCommandTip, config.waitForTimeout)
  const sentMessages = await session.send([buildQuoteElement(quoteId), h.text(promptMessage)])
  return { hasFailed: false, messageId: extractMessageId(sentMessages), isMarkdown: false }
}

/** Resolves a validated NetEase DJ/podcast URL into a `SelectedTrack`, notifying cleanly on failure. */
export async function resolvePodcastSelection(
  ctx: MusicVoiceContext,
  session: Session,
  config: MusicVoiceConfig,
  podcastUrl: string,
  deliveryMode: SendType,
  startedAt: number,
  originalMessageId: string | null,
  deps: CommandDependencies,
): Promise<SelectedTrack | null> {
  try {
    const podcast = await resolvePodcastSource(ctx, config, podcastUrl, deps.logger)
    return {
      podcastSource: podcast.source,
      providerLabel: podcast.providerLabel,
      song: {
        id: podcast.songId,
        name: podcast.title,
        artists: '',
        albumName: '',
        duration: podcast.duration,
      },
    }
  } catch (error) {
    deps.logger.warn('解析网易云播客失败', error)
    recordChatRequest(deps, {
      session,
      keyword: podcastUrl,
      deliveryMode,
      startedAt,
      status: 'error',
      error: getErrorMessage(error),
    })
    await sendNotice(session, originalMessageId, 'getSongFailed', deps)
    return null
  }
}

/** Handles direct `-n <serialNumber>` selection without opening an interactive prompt loop. */
export async function selectSongBySerialNumber(
  ctx: MusicVoiceContext,
  session: Session,
  config: MusicVoiceConfig,
  keyword: string,
  rawSerialNumber: unknown,
  quoteId: string | null,
  deps: CommandDependencies,
): Promise<{ selection?: SelectedTrack; immediateReply?: string }> {
  const serialNumber = Number(rawSerialNumber)
  if (!Number.isInteger(serialNumber) || serialNumber < 1) {
    await sendNotice(session, quoteId, 'invalidNumber', deps)
    return {}
  }

  const pageSize = config.searchListCount
  const pageOffset = Math.floor((serialNumber - 1) / pageSize) * pageSize

  let pageSongs: SongData[]
  try {
    pageSongs = await searchNetEase(ctx, config, keyword, pageSize, pageOffset, deps.logger)
  } catch (error) {
    deps.logger.warn('获取网易云歌曲列表失败', error)
    return { immediateReply: deps.messages.getSongListErrorText() }
  }

  if (!pageSongs.length) {
    return { immediateReply: deps.messages.getInvalidKeywordText() }
  }

  const pageStart = pageOffset + 1
  const pageEnd = pageOffset + pageSongs.length
  if (serialNumber < pageStart || serialNumber > pageEnd) {
    await sendNotice(session, quoteId, 'invalidNumber', deps)
    return {}
  }

  return { selection: { song: pageSongs[serialNumber - pageStart] } }
}

function parsePromptAction(
  rawInput: string | null | undefined,
  currentPage: number,
  pageSongCount: number,
  pageSize: number,
  config: MusicVoiceConfig,
): PromptAction {
  if (rawInput == null) {
    return { type: 'timeout' }
  }

  const trimmedInput = extractPlainText(rawInput).trim()
  if (config.exitCommandList.includes(trimmedInput)) {
    return { type: 'exit' }
  }
  if (trimmedInput === config.nextPageCommand) {
    return { type: 'next_page' }
  }
  if (trimmedInput === config.prevPageCommand) {
    return currentPage > 0 ? { type: 'prev_page' } : { type: 'first_page_warning' }
  }

  const serialNumber = Number(trimmedInput)
  const selectStartIndex = currentPage * pageSize + 1
  const selectEndIndex = currentPage * pageSize + pageSongCount
  if (!Number.isInteger(serialNumber) || serialNumber < selectStartIndex || serialNumber > selectEndIndex) {
    return { type: 'invalid_number' }
  }

  return { type: 'select', songIndex: serialNumber - selectStartIndex }
}

/**
 * Runs the paginated interactive song list prompt loop until the user selects a track,
 * exits, times out, or receives a QQ native Markdown card.
 */
export async function selectSongInteractively(
  ctx: MusicVoiceContext,
  session: Session,
  config: MusicVoiceConfig,
  keyword: string,
  initialPage: number,
  originalMessageId: string | null,
  deps: CommandDependencies,
): Promise<{ selection?: SelectedTrack; songListMessageId: string | null; immediateReply?: string }> {
  let currentPage = initialPage
  let quoteId = originalMessageId
  let songListMessageId: string | null = null
  const pageSize = config.searchListCount

  const recallSongListIfNeeded = async () => {
    if (deps.messageBehavior.shouldRecall('songList')) {
      await deleteMessageSafely(session, songListMessageId, deps.logger)
      songListMessageId = null
    }
  }

  while (true) {
    let pageSongs: SongData[]
    try {
      pageSongs = await searchNetEase(ctx, config, keyword, pageSize, currentPage * pageSize, deps.logger)
    } catch (error) {
      deps.logger.warn('获取网易云歌曲列表失败', error)
      return { songListMessageId, immediateReply: deps.messages.getSongListErrorText() }
    }

    if (!pageSongs.length) {
      if (currentPage === 0) {
        return { songListMessageId, immediateReply: deps.messages.getInvalidKeywordText() }
      }
      await session.send([buildQuoteElement(quoteId), h.text(deps.messages.getNoMoreSongsText())])
      currentPage--
      continue
    }

    await recallSongListIfNeeded()

    const songListResult = await sendSongList(
      ctx,
      session,
      config,
      keyword,
      currentPage,
      pageSongs,
      currentPage * pageSize,
      quoteId,
      deps,
    )
    if (songListResult.hasFailed) {
      return { songListMessageId, immediateReply: deps.messages.getImageGenerationFailedText() }
    }

    songListMessageId = songListResult.messageId
    // Keep quoting the user's original message when the song list will be recalled later.
    if (!deps.messageBehavior.shouldRecall('songList') && songListMessageId) {
      quoteId = songListMessageId
    }
    // Markdown buttons resume interaction through `-n` / `-p` command callbacks instead of `session.prompt`.
    if (songListResult.isMarkdown) {
      return { songListMessageId }
    }

    const rawInput = await session.prompt(config.waitForTimeout * MS_PER_SECOND)
    const action = parsePromptAction(rawInput, currentPage, pageSongs.length, pageSize, config)

    switch (action.type) {
      case 'timeout':
        await recallSongListIfNeeded()
        await sendNotice(session, originalMessageId, 'promptTimeout', deps)
        return { songListMessageId }
      case 'exit':
        await recallSongListIfNeeded()
        await sendNotice(session, originalMessageId, 'exitPrompt', deps)
        return { songListMessageId }
      case 'invalid_number':
        await recallSongListIfNeeded()
        await sendNotice(session, originalMessageId, 'invalidNumber', deps)
        return { songListMessageId }
      case 'next_page':
        currentPage++
        continue
      case 'prev_page':
        currentPage--
        continue
      case 'first_page_warning':
        await session.send([buildQuoteElement(quoteId), h.text(deps.messages.getAlreadyOnFirstPageText())])
        continue
      case 'select':
        return {
          selection: { song: pageSongs[action.songIndex] },
          songListMessageId,
        }
    }
  }
}

/**
 * Validates song duration, consumes rate-limit cooldown, resolves Meting URL if needed,
 * delivers the track, recalls temporary messages, and records request telemetry.
 */
export async function deliverSelectedTrack(
  ctx: MusicVoiceContext,
  session: Session,
  config: MusicVoiceConfig,
  params: {
    keyword: string
    selection: SelectedTrack
    shouldForceFile: boolean
    startedAt: number
    originalMessageId: string | null
    songListMessageId: string | null
    rateLimitKey: string | null
  },
  deps: CommandDependencies,
): Promise<void> {
  const { selection, originalMessageId } = params
  let activeSongListMessageId = params.songListMessageId

  const recallSongListIfNeeded = async () => {
    if (deps.messageBehavior.shouldRecall('songList')) {
      await deleteMessageSafely(session, activeSongListMessageId, deps.logger)
      activeSongListMessageId = null
    }
  }

  if (selection.song.duration > config.maxSongDuration * MS_PER_MINUTE) {
    await recallSongListIfNeeded()
    await sendNotice(session, originalMessageId, 'durationExceeded', deps)
    return
  }

  // Consume cooldown only once an actual song delivery starts so QQ Markdown pagination & play callbacks never self-deadlock.
  if (params.rateLimitKey) {
    deps.state.consumeRateLimit(params.rateLimitKey)
  }

  let tipMessageId: string | null = null
  if (config.generationTip) {
    const tipMessages = await session.send([
      buildQuoteElement(originalMessageId),
      h.text(config.generationTip),
    ])
    tipMessageId = extractMessageId(tipMessages)
  }

  const recallTemporaryMessages = async () => {
    if (deps.messageBehavior.shouldRecall('generationTip')) {
      await deleteMessageSafely(session, tipMessageId, deps.logger)
    }
    await recallSongListIfNeeded()
  }

  const deliveryMode: SendType = params.shouldForceFile ? 'file' : config.srcToWhat
  let providerLabel = selection.providerLabel

  try {
    let sourceUrl = selection.podcastSource
    if (!sourceUrl) {
      const resolved = await resolveSongSource(ctx, config, selection.song.id, deps.logger)
      sourceUrl = resolved.url
      providerLabel = resolved.providerLabel
    }

    deps.logger.debug('选中歌曲', selection.song)
    deps.logger.debug('歌曲直链', sourceUrl)
    deps.logger.debug('发送类型', deliveryMode)

    await sendSong(ctx, session, sourceUrl, config, {
      shouldForceFile: params.shouldForceFile,
      fileName: formatSongTitle(selection.song.name, selection.song.artists),
    })

    await recallTemporaryMessages()
    recordChatRequest(deps, {
      session,
      keyword: params.keyword,
      song: selection.song,
      deliveryMode,
      providerLabel,
      startedAt: params.startedAt,
      status: 'ok',
    })
  } catch (error) {
    await recallTemporaryMessages()
    deps.logger.error('获取歌曲详情或发送语音失败', error)
    recordChatRequest(deps, {
      session,
      keyword: params.keyword,
      song: selection.song,
      deliveryMode,
      providerLabel,
      startedAt: params.startedAt,
      status: 'error',
      error: getErrorMessage(error),
    })
    await sendNotice(session, originalMessageId, 'getSongFailed', deps)
  }
}
