import { promises as fs } from 'node:fs'
import { pathToFileURL } from 'node:url'

import { h, type Bot, type Context, type NeutralResource, type Session } from '@luckylillia-dev/plugin-sdk'

import { downloadSongFile, fetchSongBuffer, normalizeAudioMime } from './network.js'
import type { MusicVoiceConfig, SendType } from './types.js'

const CONTROL_CHARS_REGEX = /[\u0000-\u001f\u007f]/g
const UNSAFE_FILENAME_CHARS_REGEX = /[\\/:*?"<>|]/g
const WHITESPACE_RUN_REGEX = /\s+/g
const MAX_FILENAME_LENGTH = 80
const DEFAULT_AUDIO_BASENAME = 'music'

/** Options governing how a resolved song URL is formatted and delivered. */
export interface SongDeliveryOptions {
  /** Force delivery as an uploaded file attachment (`-F` flag). */
  shouldForceFile: boolean
  /** Display filename without extension when delivering as a file. */
  fileName?: string
  /** Explicit delivery format override (used by WebUI test sends). */
  modeOverride?: SendType
}

type MessageSender = (content: h.Fragment) => Promise<NeutralResource[]>

/** Formats a display/file title combining track name and optional artist string. */
export function formatSongTitle(songName: string, artists?: string): string {
  const trimmedArtists = artists?.trim()
  return trimmedArtists ? `${songName} - ${trimmedArtists}` : songName
}

/** Strips control characters and filesystem-unsafe path symbols from song filenames. */
export function sanitizeFileName(name: string): string {
  const cleaned = name
    .replace(CONTROL_CHARS_REGEX, '')
    .replace(UNSAFE_FILENAME_CHARS_REGEX, '_')
    .replace(WHITESPACE_RUN_REGEX, ' ')
    .trim()

  return [...cleaned].slice(0, MAX_FILENAME_LENGTH).join('')
}

async function sendSongFile(
  ctx: Context,
  send: MessageSender,
  src: string,
  fileName?: string,
): Promise<NeutralResource[]> {
  const { filePath, extension } = await downloadSongFile(ctx, src)

  try {
    // Provide both `name` and `title` for compatibility across NTQQ and QQ Official adapters.
    const baseName = fileName ? sanitizeFileName(fileName) : ''
    const title = `${baseName || DEFAULT_AUDIO_BASENAME}${extension}`
    return await send(h.file(pathToFileURL(filePath).href, { name: title, title }))
  } finally {
    await fs.unlink(filePath).catch(() => {})
  }
}

async function deliverSongWithSender(
  ctx: Context,
  send: MessageSender,
  src: string,
  config: MusicVoiceConfig,
  options: SongDeliveryOptions,
): Promise<{ mode: SendType; messages: NeutralResource[] }> {
  const effectiveMode: SendType = options.shouldForceFile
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

/** Delivers a resolved audio source URL into an active chat `session`. */
export async function sendSong(
  ctx: Context,
  session: Session,
  src: string,
  config: MusicVoiceConfig,
  options: SongDeliveryOptions,
): Promise<{ mode: SendType; messages: NeutralResource[] }> {
  return await deliverSongWithSender(ctx, (content) => session.send(content), src, config, options)
}

/** Delivers a resolved audio source URL directly to a bot channel (used by WebUI test send). */
export async function sendSongToChannel(
  ctx: Context,
  bot: Bot,
  channelId: string,
  src: string,
  config: MusicVoiceConfig,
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
