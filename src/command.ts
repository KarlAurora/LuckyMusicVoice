import { h, type Command, type NeutralResource, type Session } from '@luckylillia-dev/plugin-sdk'

import { parseCommandAliases } from './config.js'
import type { MessageBehavior } from './message-behavior.js'
import type { MusicVoiceMessages } from './messages.js'
import {
  getErrorMessage,
  matchPodcastUrl,
  resolvePodcastSource,
  resolveSongSource,
  searchNetEase,
} from './network.js'
import { buildQQMarkdownSongList, sendQQMarkdownSongList, supportsQQMarkdown } from './qq-markdown.js'
import { formatSongList, generateSongListImage } from './render.js'
import { sendSong } from './song-delivery.js'
import type { MusicVoiceRuntimeState } from './state.js'
import type {
  MusicVoiceContext,
  PluginLogger,
  RateLimitScope,
  RuntimeConfig,
  SilentMessage,
  SongData,
} from './types.js'

interface CommandDependencies {
  logger: PluginLogger
  messageBehavior: MessageBehavior
  messages: MusicVoiceMessages
  state: MusicVoiceRuntimeState
}

function quote(messageId?: string | null): h | '' {
  return messageId ? h.quote(messageId) : ''
}

function getLastMessageId(messages: NeutralResource[] | undefined): string | null {
  if (!Array.isArray(messages) || !messages.length) return null
  const last = messages.at(-1)
  if (!last || typeof last !== 'object') return null
  const id = (last as { id?: unknown }).id
  return typeof id === 'string' && id ? id : null
}

function extractPlainText(markup: string): string {
  try {
    const elements = h.parse(markup)
    return h
      .select(elements, 'text')
      .map((el) => (typeof el.attrs.content === 'string' ? el.attrs.content : ''))
      .join('')
  } catch {
    return markup
  }
}

function getRateLimitKey(scope: RateLimitScope | undefined, session: Session): string {
  switch (scope) {
    case 'channel':
      return `${session.platform}:${session.channelId ?? 'unknown'}`
    case 'platform':
      return session.platform
    case 'user':
    default:
      return `${session.platform}:${session.userId ?? 'unknown'}`
  }
}

async function deleteMessageSafely(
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

async function sendNotice(
  session: Session,
  originalMessageId: string | null,
  key: SilentMessage,
  messageBehavior: MessageBehavior,
  messages: MusicVoiceMessages,
): Promise<void> {
  if (messageBehavior.shouldSilence(key)) {
    return
  }

  await session.send([quote(originalMessageId), h.text(messages.noticeByKey(key))])
}

async function sendSongList(
  ctx: MusicVoiceContext,
  session: Session,
  config: RuntimeConfig,
  keyword: string,
  currentPage: number,
  songs: SongData[],
  startIndex: number,
  quoteId: string | null,
  logger: PluginLogger,
  messages: MusicVoiceMessages,
) {
  if (config.preferQQMarkdown && supportsQQMarkdown(session)) {
    try {
      const markdown = buildQQMarkdownSongList(songs, keyword, currentPage, startIndex, config)
      const messageId = await sendQQMarkdownSongList(session, markdown, logger)
      return { failed: false, messageId, isMarkdown: true }
    } catch (error) {
      logger.warn(
        `QQ 原生 Markdown 歌单发送失败，已回退为${config.listMode === 'image' ? '图片' : '文本'}歌单。`,
        error,
      )
    }
  }

  if (config.listMode === 'image') {
    const listText = formatSongList(songs, 'NetEase Music', startIndex, true)
    const exitCommandTip = config.menuExitCommandTip
      ? messages.exitCommandTip(config.exitCommandList.join(', '))
      : ''
    const imageBuffer = await generateSongListImage(ctx, listText, config, logger)

    if (!imageBuffer) {
      return { failed: true, messageId: null as string | null, isMarkdown: false }
    }

    const promptMessage = messages.imageListPrompt(exitCommandTip, config.waitForTimeout)
    const sent = await session.send([
      quote(quoteId),
      h.image(imageBuffer, 'image/png'),
      h.text(promptMessage),
    ])

    return { failed: false, messageId: getLastMessageId(sent), isMarkdown: false }
  }

  const listText = formatSongList(songs, 'NetEase Music', startIndex, false)
  const exitCommandTip = config.menuExitCommandTip
    ? messages.exitCommandTip(config.exitCommandList.join(', '))
    : ''
  const promptMessage = messages.textListPrompt(listText, exitCommandTip, config.waitForTimeout)
  const sent = await session.send([quote(quoteId), h.text(promptMessage)])

  return { failed: false, messageId: getLastMessageId(sent), isMarkdown: false }
}

export function registerMusicVoiceCommand(
  ctx: MusicVoiceContext,
  deps: CommandDependencies,
): Command {
  const initialConfig = deps.state.config
  const commandName = initialConfig.commandName || 'music'
  const aliases = parseCommandAliases(initialConfig.commandAlias || '', commandName)

  const cmd = ctx
    .command(`${commandName} [keyword:text]`, '搜索歌曲并播放网易云音乐')
    .option('number', '-n <number:number> 歌曲序号')
    .option('page', '-p <page:number> 页码')
    .option('encodedKeyword', '-k <keyword:string> 编码关键词')
    .option('file', '-F 发送为文件')

  if (aliases.length > 0) {
    cmd.alias(...aliases)
  }

  cmd.action(async ({ session, options }, rawKeyword?: string) => {
    const config = deps.state.config
    const requestStart = Date.now()
    let keyword = typeof rawKeyword === 'string' ? rawKeyword.trim() : ''

    if (typeof options.encodedKeyword === 'string' && options.encodedKeyword.length > 0) {
      keyword = Buffer.from(options.encodedKeyword, 'base64url').toString('utf8').trim()
    }

    if (!keyword) {
      return deps.messages.nokeyword()
    }

    if (config.enableRateLimit) {
      const now = Date.now()
      const rateLimitKey = getRateLimitKey(config.rateLimitScope, session)
      const lastUseTime = deps.state.rateLimitMap.get(rateLimitKey)
      const rateLimitInterval = config.rateLimitInterval ?? 60

      if (lastUseTime) {
        const remainingTime = rateLimitInterval - (now - lastUseTime) / 1000
        if (remainingTime > 0) {
          return deps.messages.rateLimitExceeded(Math.ceil(remainingTime))
        }
      }

      deps.state.rateLimitMap.set(rateLimitKey, now)
    }

    deps.logger.debug('收到点歌请求', session.stripped.content)

    const originalMessageId = session.messageId ?? null
    let quoteId = session.messageId ?? null
    let songListMessageId: string | null = null
    let selected: SongData | undefined
    let podcastSource: string | null = null
    let providerLabel: string | undefined

    const cleanupSongList = async () => {
      if (deps.messageBehavior.shouldRecall('songList')) {
        await deleteMessageSafely(session, songListMessageId, deps.logger)
        songListMessageId = null
      }
    }

    // 识别网易云播客链接并跳过普通搜索流程。
    const podcastUrl = matchPodcastUrl(keyword)
    if (podcastUrl) {
      try {
        const podcast = await resolvePodcastSource(ctx, config, podcastUrl, deps.logger)
        podcastSource = podcast.source
        providerLabel = podcast.providerLabel
        selected = {
          id: podcast.songId,
          name: podcast.title,
          artists: '',
          albumName: '',
          duration: podcast.duration,
        }
      } catch (error) {
        deps.logger.warn('解析网易云播客失败', error)
        deps.state.recordRequest({
          source: 'chat',
          platform: session.platform,
          channelId: session.channelId ?? '',
          userId: session.userId ?? '',
          keyword,
          deliveryMode: options.file ? 'file' : config.srcToWhat,
          latencyMs: Date.now() - requestStart,
          status: 'error',
          error: getErrorMessage(error),
        })
        return deps.messages.getSongFailed()
      }
    }

    let neteaseData: SongData[] = []
    const requestedPage =
      typeof options.page === 'number' && Number.isInteger(options.page) && options.page > 0
        ? options.page - 1
        : 0

    if (options.number !== undefined && !podcastSource) {
      const serialNumber = Number(options.number)

      if (!Number.isInteger(serialNumber) || serialNumber < 1) {
        if (deps.messageBehavior.shouldSilence('invalidNumber')) {
          return
        }
        return [quote(quoteId), h.text(deps.messages.invalidNumber())]
      }

      const pageSize = config.searchListCount
      const pageIndex = Math.floor((serialNumber - 1) / pageSize)
      const pageOffset = pageIndex * pageSize

      try {
        neteaseData = await searchNetEase(ctx, config, keyword, pageSize, pageOffset, deps.logger)
      } catch (error) {
        deps.logger.warn('获取网易云歌曲列表失败', error)
        return deps.messages.songlisterror()
      }

      if (!neteaseData.length) {
        return deps.messages.invalidKeyword()
      }

      const pageStart = pageOffset + 1
      const pageEnd = pageOffset + neteaseData.length

      if (serialNumber < pageStart || serialNumber > pageEnd) {
        if (deps.messageBehavior.shouldSilence('invalidNumber')) {
          return
        }
        return [quote(quoteId), h.text(deps.messages.invalidNumber())]
      }

      selected = neteaseData[serialNumber - pageStart]
    } else if (!podcastSource) {
      let currentPage = requestedPage
      const pageSize = config.searchListCount

      while (true) {
        try {
          neteaseData = await searchNetEase(
            ctx,
            config,
            keyword,
            pageSize,
            currentPage * pageSize,
            deps.logger,
          )
        } catch (error) {
          deps.logger.warn('获取网易云歌曲列表失败', error)
          return deps.messages.songlisterror()
        }

        if (!neteaseData.length) {
          if (currentPage === 0) {
            return deps.messages.invalidKeyword()
          }

          await session.send([quote(quoteId), h.text(deps.messages.noMoreSongs())])
          currentPage--
          continue
        }

        await cleanupSongList()

        const listStartIndex = currentPage * pageSize
        const songListResult = await sendSongList(
          ctx,
          session,
          config,
          keyword,
          currentPage,
          neteaseData,
          listStartIndex,
          quoteId,
          deps.logger,
          deps.messages,
        )

        if (songListResult.failed) {
          return deps.messages.imageGenerationFailed()
        }

        songListMessageId = songListResult.messageId
        // 若歌单会在结束时撤回，引用保持在用户原消息，避免引用已撤回消息。
        if (!deps.messageBehavior.shouldRecall('songList') && songListMessageId) {
          quoteId = songListMessageId
        }

        // Markdown 菜单通过按钮参数继续交互，不进入 prompt。
        if (songListResult.isMarkdown) {
          return
        }

        const rawInput = await session.prompt(config.waitForTimeout * 1000)

        if (rawInput === undefined || rawInput === null) {
          await cleanupSongList()
          await sendNotice(session, originalMessageId, 'promptTimeout', deps.messageBehavior, deps.messages)
          return
        }

        const trimmedInput = extractPlainText(rawInput).trim()

        if (config.exitCommandList.includes(trimmedInput)) {
          await cleanupSongList()
          await sendNotice(session, originalMessageId, 'exitPrompt', deps.messageBehavior, deps.messages)
          return
        }

        if (trimmedInput === config.nextPageCommand.trim()) {
          currentPage++
          continue
        }

        if (trimmedInput === config.prevPageCommand.trim()) {
          if (currentPage > 0) {
            currentPage--
            continue
          }

          await session.send([quote(quoteId), h.text(deps.messages.alreadyOnFirstPage())])
          continue
        }

        const serialNumber = Number(trimmedInput)
        const selectStartIndex = currentPage * pageSize + 1
        const selectEndIndex = currentPage * pageSize + neteaseData.length

        if (!Number.isInteger(serialNumber) || serialNumber < selectStartIndex || serialNumber > selectEndIndex) {
          await cleanupSongList()
          await sendNotice(session, originalMessageId, 'invalidNumber', deps.messageBehavior, deps.messages)
          return
        }

        selected = neteaseData[serialNumber - selectStartIndex]
        break
      }
    }

    if (!selected) {
      return
    }

    if (selected.duration > config.maxSongDuration * 60 * 1000) {
      await cleanupSongList()
      await sendNotice(session, originalMessageId, 'durationExceeded', deps.messageBehavior, deps.messages)
      return
    }

    let tipMessageId: string | null = null
    if (config.generationTip.trim()) {
      const tipSent = await session.send([quote(originalMessageId), h.text(config.generationTip)])
      tipMessageId = getLastMessageId(tipSent)
    }

    const cleanupFinishedMessages = async () => {
      if (deps.messageBehavior.shouldRecall('generationTip')) {
        await deleteMessageSafely(session, tipMessageId, deps.logger)
      }
      await cleanupSongList()
    }

    const effectiveMode = options.file ? 'file' : config.srcToWhat
    try {
      let src = podcastSource
      if (!src) {
        const resolved = await resolveSongSource(ctx, config, selected.id, deps.logger)
        src = resolved.url
        providerLabel = resolved.providerLabel
      }

      deps.logger.debug('选中歌曲', selected)
      deps.logger.debug('歌曲直链', src)
      deps.logger.debug('发送类型', effectiveMode)

      await sendSong(ctx, session, src, config, {
        forceFile: Boolean(options.file),
        fileName: selected.artists ? `${selected.name} - ${selected.artists}` : selected.name,
      })

      await cleanupFinishedMessages()

      deps.state.recordRequest({
        source: 'chat',
        platform: session.platform,
        channelId: session.channelId ?? '',
        userId: session.userId ?? '',
        keyword,
        songId: selected.id,
        songName: selected.name,
        artists: selected.artists,
        deliveryMode: effectiveMode,
        providerLabel,
        latencyMs: Date.now() - requestStart,
        status: 'ok',
      })
    } catch (error) {
      await cleanupFinishedMessages()
      deps.logger.error('获取歌曲详情或发送语音失败', error)
      deps.state.recordRequest({
        source: 'chat',
        platform: session.platform,
        channelId: session.channelId ?? '',
        userId: session.userId ?? '',
        keyword,
        songId: selected.id,
        songName: selected.name,
        artists: selected.artists,
        deliveryMode: effectiveMode,
        providerLabel,
        latencyMs: Date.now() - requestStart,
        status: 'error',
        error: getErrorMessage(error),
      })
      await sendNotice(session, originalMessageId, 'getSongFailed', deps.messageBehavior, deps.messages)
    }
  })

  return cmd
}
