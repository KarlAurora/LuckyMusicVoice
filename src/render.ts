import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { DEFAULT_BACKGROUND_COLOR, DEFAULT_TEXT_COLOR } from './config.js'
import { getPuppeteerService } from './services.js'
import type {
  MusicVoiceConfig,
  MusicVoiceContext,
  PluginLogger,
  PuppeteerPageLike,
  SongData,
} from './types.js'

/** Default platform header displayed at the top of rendered song lists. */
export const SONG_LIST_PLATFORM_TITLE = 'NetEase Music'

const SONG_LIST_SELECTOR = '#song-list'
const TEMPLATE_STYLE_PLACEHOLDER = '<!-- MUSIC_VOICE_RUNTIME_STYLE -->'
const TEMPLATE_CONTENT_PLACEHOLDER = '<!-- MUSIC_VOICE_CONTENT -->'
const UNSAFE_CSS_VALUE_REGEX = /[;{}<>]/

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const TEMPLATE_CANDIDATES = [
  path.resolve(__dirname, '../data/song-list.html'),
  path.resolve(process.cwd(), 'data/song-list.html'),
]

let cachedTemplate: string | null = null

function loadSongListTemplate(): string {
  if (cachedTemplate !== null) {
    return cachedTemplate
  }

  for (const candidate of TEMPLATE_CANDIDATES) {
    if (existsSync(candidate)) {
      cachedTemplate = readFileSync(candidate, 'utf8')
      return cachedTemplate
    }
  }

  throw new Error('找不到歌单图片模板文件 (data/song-list.html)。')
}

function escapeHtml(content: string): string {
  return content
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function sanitizeCssColor(value: string | undefined, fallback: string): string {
  const trimmed = (value ?? '').trim()
  if (!trimmed || UNSAFE_CSS_VALUE_REGEX.test(trimmed)) {
    return fallback
  }
  return trimmed
}

function prepareSongListHtml(
  listText: string,
  config: Pick<MusicVoiceConfig, 'backgroundChannel' | 'textChannel'>,
): { html: string; backgroundColor: string } {
  const backgroundColor = sanitizeCssColor(config.backgroundChannel, DEFAULT_BACKGROUND_COLOR)
  const textColor = sanitizeCssColor(config.textChannel, DEFAULT_TEXT_COLOR)

  const runtimeStyle = [
    '<style id="music-voice-runtime-style">',
    ':root {',
    `  --music-voice-background: ${backgroundColor};`,
    `  --music-voice-text: ${textColor};`,
    '}',
    '</style>',
  ].join('\n')

  const html = loadSongListTemplate()
    .replace(TEMPLATE_STYLE_PLACEHOLDER, runtimeStyle)
    .replace(TEMPLATE_CONTENT_PLACEHOLDER, listText)

  return { html, backgroundColor }
}

async function captureSongListScreenshot(
  page: PuppeteerPageLike,
  html: string,
): Promise<Buffer | null> {
  await page.setContent(html)
  const songListElement = await page.$(SONG_LIST_SELECTOR)
  if (!songListElement) return null
  const screenshotBytes = await songListElement.screenshot({})
  return Buffer.from(screenshotBytes)
}

/**
 * Formats a page of search results for either plain-text delivery or HTML-escaped image rendering.
 */
export function formatSongList(
  songs: SongData[],
  platform: string = SONG_LIST_PLATFORM_TITLE,
  startIndex = 0,
  isImageMode = false,
): string {
  const prefix = isImageMode ? `<b>${escapeHtml(platform)}</b>:<br/>` : `${platform}:\n`
  const separator = isImageMode ? '<br/>' : '\n'
  const formattedLines = songs
    .map((song, index) => {
      const line = `${index + startIndex + 1}. ${song.name} -- ${song.artists} -- ${song.albumName}`
      return isImageMode ? escapeHtml(line) : line
    })
    .join(separator)

  return `${prefix}${formattedLines}`
}

/**
 * Injects sanitized runtime CSS color variables and song-list markup into `data/song-list.html`.
 */
export function buildSongListHtml(
  listText: string,
  config: Pick<MusicVoiceConfig, 'backgroundChannel' | 'textChannel'>,
): string {
  return prepareSongListHtml(listText, config).html
}

/**
 * Renders the HTML song list into a PNG Buffer using the optional Puppeteer service,
 * returning `null` if Puppeteer is absent or rendering fails.
 */
export async function generateSongListImage(
  ctx: MusicVoiceContext,
  listText: string,
  config: Pick<MusicVoiceConfig, 'backgroundChannel' | 'textChannel'>,
  logger: PluginLogger,
): Promise<Buffer | null> {
  const puppeteer = getPuppeteerService(ctx)
  if (!puppeteer) {
    logger.warn(
      'puppeteer 服务未启用，无法生成图片歌单（请安装并启用 @luckylillia-dev/plugin-puppeteer）。',
    )
    return null
  }

  const { html, backgroundColor } = prepareSongListHtml(listText, config)

  try {
    if (typeof puppeteer.renderHtml === 'function') {
      const shot = await puppeteer.renderHtml(html, {
        selector: SONG_LIST_SELECTOR,
        background: backgroundColor,
        pruneBrokenImages: false,
      })
      return shot ? Buffer.from(shot.buffer) : null
    }

    if (typeof puppeteer.withPage === 'function') {
      return await puppeteer.withPage((page) => captureSongListScreenshot(page, html))
    }

    if (typeof puppeteer.page === 'function') {
      const page = await puppeteer.page()
      try {
        return await captureSongListScreenshot(page, html)
      } finally {
        await page.close()
      }
    }

    logger.warn('检测到 puppeteer 服务，但未提供可用的 renderHtml / withPage / page 接口。')
    return null
  } catch (error) {
    logger.error('渲染图片歌单失败', error)
    return null
  }
}
