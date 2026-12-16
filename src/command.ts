import type { Command } from '@luckylillia-dev/plugin-sdk'

import {
  buildRateLimitKey,
  deliverSelectedTrack,
  resolveInputKeyword,
  resolvePodcastSelection,
  selectSongBySerialNumber,
  selectSongInteractively,
  type CommandDependencies,
  type SelectedTrack,
} from './command-flow.js'
import { parseCommandAliases } from './config.js'
import { matchPodcastUrl } from './network.js'
import type { MusicVoiceContext, SendType } from './types.js'

export type { CommandDependencies }

/**
 * Registers the primary music search/playback command (`music [keyword:text]`) and configured aliases.
 */
export function registerMusicVoiceCommand(
  ctx: MusicVoiceContext,
  deps: CommandDependencies,
): Command {
  const initialConfig = deps.state.config
  const commandName = initialConfig.commandName
  const aliases = parseCommandAliases(initialConfig.commandAlias, commandName)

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
    const startedAt = Date.now()
    const keyword = resolveInputKeyword(rawKeyword, options.encodedKeyword)

    if (!keyword) {
      return deps.messages.formatMissingKeywordHelp()
    }

    const rateLimitKey = config.enableRateLimit
      ? buildRateLimitKey(config.rateLimitScope, session)
      : null
    if (rateLimitKey) {
      const remainingSeconds = deps.state.getRateLimitRemainingSeconds(rateLimitKey)
      if (remainingSeconds > 0) {
        return deps.messages.formatRateLimitNotice(remainingSeconds)
      }
    }

    deps.logger.debug('收到点歌请求', session.stripped.content)

    const originalMessageId = session.messageId ?? null
    const shouldForceFile = Boolean(options.file)
    const deliveryMode: SendType = shouldForceFile ? 'file' : config.srcToWhat

    let selection: SelectedTrack | undefined
    let songListMessageId: string | null = null

    const podcastUrl = matchPodcastUrl(keyword)
    if (podcastUrl) {
      const resolvedPodcast = await resolvePodcastSelection(
        ctx,
        session,
        config,
        podcastUrl,
        deliveryMode,
        startedAt,
        originalMessageId,
        deps,
      )
      if (!resolvedPodcast) return
      selection = resolvedPodcast
    } else if (options.number !== undefined) {
      const directResult = await selectSongBySerialNumber(
        ctx,
        session,
        config,
        keyword,
        options.number,
        originalMessageId,
        deps,
      )
      if (directResult.immediateReply) return directResult.immediateReply
      selection = directResult.selection
    } else {
      const requestedPage =
        typeof options.page === 'number' && Number.isInteger(options.page) && options.page > 0
          ? options.page - 1
          : 0
      const interactiveResult = await selectSongInteractively(
        ctx,
        session,
        config,
        keyword,
        requestedPage,
        originalMessageId,
        deps,
      )
      if (interactiveResult.immediateReply) return interactiveResult.immediateReply
      selection = interactiveResult.selection
      songListMessageId = interactiveResult.songListMessageId
    }

    if (!selection) return

    await deliverSelectedTrack(
      ctx,
      session,
      config,
      {
        keyword,
        selection,
        shouldForceFile,
        startedAt,
        originalMessageId,
        songListMessageId,
        rateLimitKey,
      },
      deps,
    )
  })

  return cmd
}
