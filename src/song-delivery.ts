import { promises as fs } from 'node:fs'
import { pathToFileURL } from 'node:url'

import { h, type Bot, type Context, type NeutralResource, type Session } from '@luckylillia-dev/plugin-sdk'

import { downloadSongFile, fetchSongBuffer, normalizeAudioMime } from './network.js'
import type { RuntimeConfig, SendType } from './types.js'

export interface SongDeliveryOptions {
  forceFile: boolean
  /** 以文件形式发送时用于展示的文件名（不含扩展名）。 */
  fileName?: string
  /** 覆盖默认发送格式（用于 WebUI 测试发送等场景）。 */
  modeOverride?: SendType
}

export type MessageSender = (content: h.Fragment) => Promise<NeutralResource[]>

// 清理文件名中不安全的字符，避免歌名里的路径符号等导致上传失败。
export function sanitizeFileName(name: string): string {
  const cleaned = name
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()

  return [...cleaned].slice(0, 80).join('')
}

async function sendSongFile(
  ctx: Context,
  send: MessageSender,
  src: string,
  fileName?: string,
): Promise<NeutralResource[]> {
  const { filePath, extension } = await downloadSongFile(ctx, src)

  try {
    // 后缀名由 MIME 推断；title 与 name 同时携带，兼容 NTQQ 与 QQ 官方机器人适配器。
    const baseName = fileName ? sanitizeFileName(fileName) : ''
    const title = `${baseName || 'music'}${extension}`
    return await send(h.file(pathToFileURL(filePath).href, { name: title, title }))
  } finally {
    await fs.unlink(filePath).catch(() => {})
  }
}

export async function deliverSongWithSender(
  ctx: Context,
  send: MessageSender,
  src: string,
  config: RuntimeConfig,
  options: SongDeliveryOptions,
): Promise<{ mode: SendType; messages: NeutralResource[] }> {
  const effectiveMode: SendType = options.forceFile
    ? 'file'
    : (options.modeOverride ?? config.srcToWhat)

  switch (effectiveMode) {
    case 'text':
      return { mode: effectiveMode, messages: await send(h.text(src)) }
    case 'audio':
      return { mode: effectiveMode, messages: await send(h.audio(src)) }
    case 'audiobuffer': {
      const { buffer, contentType } = await fetchSongBuffer(ctx, src)
      return {
        mode: effectiveMode,
        messages: await send(h.audio(buffer, normalizeAudioMime(contentType))),
      }
    }
    case 'video':
      return { mode: effectiveMode, messages: await send(h.video(src)) }
    case 'file':
      return {
        mode: effectiveMode,
        messages: await sendSongFile(ctx, send, src, options.fileName),
      }
  }
}

export async function sendSong(
  ctx: Context,
  session: Session,
  src: string,
  config: RuntimeConfig,
  options: SongDeliveryOptions,
): Promise<{ mode: SendType; messages: NeutralResource[] }> {
  return await deliverSongWithSender(
    ctx,
    (content) => session.send(content),
    src,
    config,
    options,
  )
}

export async function sendSongToChannel(
  ctx: Context,
  bot: Bot,
  channelId: string,
  src: string,
  config: RuntimeConfig,
  options: SongDeliveryOptions,
): Promise<{ mode: SendType; messages: NeutralResource[] }> {
  return await deliverSongWithSender(
    ctx,
    (content) => bot.sendMessage(channelId, content),
    src,
    config,
    options,
  )
}
