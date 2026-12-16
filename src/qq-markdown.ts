import { h, internalOf, type NeutralResource, type Session } from '@luckylillia-dev/plugin-sdk'

import { canBotUseQQMarkdown } from './services.js'
import type { MusicVoiceConfig, PluginLogger, SongData } from './types.js'

const QQ_INLINE_CMD_URL = 'mqqapi://aio/inlinecmd'
const QQ_MARKDOWN_MSG_TYPE = 2
const QQ_GUILD_CHANNEL_PREFIX = 'qqguild:'
const MARKDOWN_FEATURE_FLAG = 'message.markdown'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function pickStringId(record: Record<string, unknown>): string | null {
  if (typeof record.id === 'string' && record.id) return record.id
  if (typeof record.message_id === 'string' && record.message_id) return record.message_id
  return null
}

function getNestedValue(source: unknown, paths: string[]): unknown {
  let current: unknown = source
  for (const key of paths) {
    if (!isRecord(current) || !(key in current)) {
      return undefined
    }
    current = current[key]
  }
  return current
}

function escapeMarkdownCell(content: string): string {
  return content
    .replaceAll('\r', ' ')
    .replaceAll('\n', ' ')
    .replaceAll('|', '\\|')
}

function buildInlineCommand(
  command: string,
  args: string[],
  shouldAutoEnter: boolean,
): string {
  const fullCommand = [command, ...args].join(' ')
  return `${QQ_INLINE_CMD_URL}?command=${encodeURIComponent(fullCommand)}&enter=${shouldAutoEnter ? 'true' : 'false'}&reply=false`
}

/**
 * Encodes a search keyword as base64url for QQ Markdown inline-command button callbacks,
 * avoiding repeated shell/URL escaping of spaces and punctuation.
 */
export function encodeKeyword(content: string): string {
  return Buffer.from(content, 'utf8').toString('base64url')
}

/** Decodes a base64url keyword produced by `encodeKeyword`. */
export function decodeKeyword(encoded: string): string {
  return Buffer.from(encoded, 'base64url').toString('utf8').trim()
}

/**
 * Extracts the last sent message ID from Satori `NeutralResource[]` or raw adapter send responses.
 */
export function extractMessageId(result: unknown): string | null {
  if (typeof result === 'string') {
    return result || null
  }

  if (Array.isArray(result)) {
    const last = result.at(-1)
    if (typeof last === 'string') return last || null
    return isRecord(last) ? pickStringId(last) : null
  }

  if (!isRecord(result)) {
    return null
  }

  const directId = pickStringId(result)
  if (directId) return directId

  return isRecord(result.data) ? pickStringId(result.data) : null
}

/** Extracts all non-empty string message IDs from a `NeutralResource[]` delivery result. */
export function extractMessageIds(messages: NeutralResource[]): string[] {
  return messages
    .map((message) => (typeof message?.id === 'string' && message.id ? message.id : null))
    .filter((id): id is string => id !== null)
}

/** Reports whether the current session's bot supports QQ native Markdown song list delivery. */
export function canUseQQMarkdown(session: Session): boolean {
  return canBotUseQQMarkdown(session.bot)
}

/**
 * Builds a QQ native Markdown table song list with inline-command play/download/pagination buttons.
 */
export function buildQQMarkdownSongList(
  songs: SongData[],
  keyword: string,
  currentPage: number,
  startIndex: number,
  config: Pick<MusicVoiceConfig, 'commandName'>,
): string {
  const commandName = config.commandName
  const encodedKeyword = encodeKeyword(keyword)
  // Pass [''] to append a trailing space (`music `) with enter=false so users can type a new query immediately.
  const retryLink = buildInlineCommand(commandName, [''], false)
  const prevPageLink = buildInlineCommand(
    commandName,
    ['-p', String(Math.max(currentPage, 1)), '-k', encodedKeyword],
    true,
  )
  const nextPageLink = buildInlineCommand(
    commandName,
    ['-p', String(currentPage + 2), '-k', encodedKeyword],
    true,
  )

  const rows = songs.map((song, index) => {
    const serialNumber = startIndex + index + 1
    const playLink = buildInlineCommand(commandName, ['-n', String(serialNumber), '-k', encodedKeyword], true)
    const downloadLink = buildInlineCommand(commandName, ['-n', String(serialNumber), '-F', '-k', encodedKeyword], true)
    return `|[播放](${playLink})|[下载](${downloadLink})|${escapeMarkdownCell(song.name)}|${escapeMarkdownCell(song.artists)}|`
  })

  return [
    '# 歌单',
    '',
    '|播放|下载|歌曲名称|歌手|',
    '|---|---|---|---|',
    ...rows,
    '',
    `|[上一页](${prevPageLink})|[下一页](${nextPageLink})|`,
    '|---|---|',
    `|[再次点歌](${retryLink})| |`,
  ].join('\n')
}

/**
 * Sends a QQ native Markdown song list via LLBot's standard `<markdown>` element,
 * falling back to raw QQ Official adapter APIs when the feature flag is not declared.
 */
export async function sendQQMarkdownSongList(
  session: Session,
  markdown: string,
  logger: PluginLogger,
): Promise<string | null> {
  // Prefer LLBot's standard <markdown> element so the QQ adapter injects msg_type and passive referrer automatically.
  if (session.bot.features.includes(MARKDOWN_FEATURE_FLAG)) {
    const sentMessages: NeutralResource[] = await session.send(h('markdown', { content: markdown }))
    return extractMessageId(sentMessages)
  }

  const qqInternal = internalOf(session.bot, 'qq')
  if (!qqInternal) {
    throw new Error('当前平台不支持 QQ 原生 Markdown 歌单发送')
  }

  const interactionId = getNestedValue(session.event, ['_data', 'id'])
  const payload = {
    msg_type: QQ_MARKDOWN_MSG_TYPE,
    msg_id: session.messageId ?? undefined,
    event_id: typeof interactionId === 'string' ? interactionId : undefined,
    markdown: { content: markdown },
  }

  const channelId = session.channelId
  const guildId = session.guildId ?? session.event.guild?.id
  const userId = session.userId ?? session.event.user?.id

  if (guildId && channelId && channelId.startsWith(QQ_GUILD_CHANNEL_PREFIX) && qqInternal.guild?.sendMessage) {
    const rawChannelId = channelId.slice(QQ_GUILD_CHANNEL_PREFIX.length)
    return extractMessageId(await qqInternal.guild.sendMessage(rawChannelId, payload))
  }

  if (guildId && channelId && qqInternal.group?.sendMessage) {
    return extractMessageId(await qqInternal.group.sendMessage(channelId, payload))
  }

  if (userId && qqInternal.group?.sendPrivateMessage) {
    return extractMessageId(await qqInternal.group.sendPrivateMessage(userId, payload))
  }

  logger.warn('当前会话没有可用的 QQ 原生 Markdown 发送目标。')
  return null
}
