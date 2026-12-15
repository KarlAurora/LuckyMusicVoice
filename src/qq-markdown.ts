import { h, internalOf, type NeutralResource, type Session } from '@luckylillia-dev/plugin-sdk'

import type { PluginLogger, RuntimeConfig, SongData } from './types.js'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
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

export function encodeKeyword(content: string): string {
  // 使用 base64url 缩短按钮参数，避免关键词被反复转义。
  return Buffer.from(content, 'utf8').toString('base64url')
}

function buildInlineCommand(command: string, args: string[], enter: boolean): string {
  const fullCommand = [command, ...args].join(' ')
  return `mqqapi://aio/inlinecmd?command=${encodeURIComponent(fullCommand)}&enter=${enter ? 'true' : 'false'}&reply=false`
}

function extractMessageId(result: unknown): string | null {
  if (typeof result === 'string') {
    return result
  }

  if (Array.isArray(result)) {
    const last = result.at(-1)
    if (typeof last === 'string') return last
    if (isRecord(last) && typeof last.id === 'string') return last.id
    return null
  }

  if (!isRecord(result)) {
    return null
  }

  if (typeof result.id === 'string') return result.id
  if (typeof result.message_id === 'string') return result.message_id

  const data = result.data
  if (!isRecord(data)) return null
  if (typeof data.id === 'string') return data.id
  if (typeof data.message_id === 'string') return data.message_id
  return null
}

export function supportsQQMarkdown(session: Session): boolean {
  return session.bot.features.includes('message.markdown') || session.platform === 'qq'
}

export function buildQQMarkdownSongList(
  songs: SongData[],
  keyword: string,
  currentPage: number,
  startIndex: number,
  config: Pick<RuntimeConfig, 'commandName'>,
): string {
  const commandName = config.commandName || 'music'
  const encodedKeyword = encodeKeyword(keyword)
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

  const lines = [
    '# 歌单',
    '',
    '|播放|下载|歌曲名称|歌手|',
    '|---|---|---|---|',
    ...rows,
    '',
    `|[上一页](${prevPageLink})|[下一页](${nextPageLink})|`,
    '|---|---|',
    `|[再次点歌](${retryLink})| |`,
  ]

  return lines.join('\n')
}

export async function sendQQMarkdownSongList(
  session: Session,
  markdown: string,
  logger: PluginLogger,
): Promise<string | null> {
  // 优先走 LLBot 标准 <markdown> 扩展元素：内置 qq 官方适配器会自动封装 msg_type: 2 与被动回复 referrer。
  if (session.bot.features.includes('message.markdown')) {
    const sent: NeutralResource[] = await session.send(h('markdown', { content: markdown }))
    return extractMessageId(sent)
  }

  // 兜底：若 qq 平台未声明 message.markdown，但存在 internal.group / internal.guild 接口，尝试原始发送。
  const qqInternal = internalOf(session.bot, 'qq')
  if (!qqInternal) {
    throw new Error('当前平台不支持 QQ 原生 Markdown 歌单发送')
  }

  const interactionId = getNestedValue(session.event, ['_data', 'id'])
  const payload = {
    msg_type: 2,
    msg_id: session.messageId ?? undefined,
    event_id: typeof interactionId === 'string' ? interactionId : undefined,
    markdown: { content: markdown },
  }

  const channelId = session.channelId
  const guildId = session.guildId ?? session.event.guild?.id
  const userId = session.userId ?? session.event.user?.id

  if (guildId && channelId) {
    if (channelId.startsWith('qqguild:') && qqInternal.guild?.sendMessage) {
      const rawChannelId = channelId.slice('qqguild:'.length)
      const result = await qqInternal.guild.sendMessage(rawChannelId, payload)
      return extractMessageId(result)
    }

    if (qqInternal.group?.sendMessage) {
      const result = await qqInternal.group.sendMessage(channelId, payload)
      return extractMessageId(result)
    }
  }

  if (userId && qqInternal.group?.sendPrivateMessage) {
    const result = await qqInternal.group.sendPrivateMessage(userId, payload)
    return extractMessageId(result)
  }

  logger.warn('当前会话没有可用的 QQ 原生 Markdown 发送目标。')
  return null
}
