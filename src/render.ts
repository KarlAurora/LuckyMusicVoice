import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import type {
  MusicVoiceContext,
  PluginLogger,
  PuppeteerApiLike,
  RuntimeConfig,
  SongData,
} from './types.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const templateCandidates = [
  path.resolve(__dirname, '../data/song-list.html'),
  path.resolve(process.cwd(), 'data/song-list.html'),
]

let cachedTemplate: string | null = null

function loadSongListTemplate(): string {
  if (cachedTemplate !== null) {
    return cachedTemplate
  }

  for (const candidate of templateCandidates) {
    if (existsSync(candidate)) {
      cachedTemplate = readFileSync(candidate, 'utf8')
      return cachedTemplate
    }
  }

  throw new Error('找不到歌单图片模板文件 (data/song-list.html)。')
}

export function escapeHtml(content: string): string {
  return content
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function sanitizeCssColor(value: string | undefined, fallback: string): string {
  const trimmed = (value ?? '').trim()
  if (!trimmed || /[;{}<>]/.test(trimmed)) {
    return fallback
  }
  return trimmed
}

export function formatSongList(
  data: SongData[],
  platform: string,
  startIndex: number,
  imageMode: boolean,
): string {
  const prefix = imageMode ? `<b>${escapeHtml(platform)}</b>:<br/>` : `${platform}:\n`
  const separator = imageMode ? '<br/>' : '\n'
  const formatted = data
    .map((song, index) => {
      const line = `${index + startIndex + 1}. ${song.name} -- ${song.artists} -- ${song.albumName}`
      return imageMode ? escapeHtml(line) : line
    })
    .join(separator)

  return `${prefix}${formatted}`
}

export function buildSongListHtml(
  listText: string,
  config: Pick<RuntimeConfig, 'backgroundChannel' | 'textChannel'>,
): string {
  const background = sanitizeCssColor(config.backgroundChannel, 'rgba(0, 0, 0, 1)')
  const text = sanitizeCssColor(config.textChannel, 'rgba(255, 255, 255, 1)')

  const runtimeStyle = [
    '<style id="music-voice-runtime-style">',
    ':root {',
    `  --music-voice-background: ${background};`,
    `  --music-voice-text: ${text};`,
    '}',
    '</style>',
  ].join('\n')

  return loadSongListTemplate()
    .replace('<!-- MUSIC_VOICE_RUNTIME_STYLE -->', runtimeStyle)
    .replace('<!-- MUSIC_VOICE_CONTENT -->', listText)
}

function getPuppeteerService(ctx: MusicVoiceContext): PuppeteerApiLike | undefined {
  return (ctx.get('puppeteer') as PuppeteerApiLike | undefined) ?? ctx.puppeteer
}

export async function generateSongListImage(
  ctx: MusicVoiceContext,
  listText: string,
  config: Pick<RuntimeConfig, 'backgroundChannel' | 'textChannel'>,
  logger: PluginLogger,
): Promise<Buffer | null> {
  const puppeteer = getPuppeteerService(ctx)
  if (!puppeteer) {
    logger.warn('puppeteer 服务未启用，无法生成图片歌单（请安装并启用 @luckylillia-dev/plugin-puppeteer）。')
    return null
  }

  const content = buildSongListHtml(listText, config)
  const background = sanitizeCssColor(config.backgroundChannel, 'rgba(0, 0, 0, 1)')

  try {
    if (typeof puppeteer.renderHtml === 'function') {
      const shot = await puppeteer.renderHtml(content, {
        selector: '#song-list',
        background,
        pruneBrokenImages: false,
      })
      return shot ? Buffer.from(shot.buffer) : null
    }

    if (typeof puppeteer.withPage === 'function') {
      return await puppeteer.withPage(async (page) => {
        await page.setContent(content)
        const list = await page.$('#song-list')
        if (!list) return null
        const raw = await list.screenshot({})
        return Buffer.from(raw)
      })
    }

    if (typeof puppeteer.page === 'function') {
      const page = await puppeteer.page()
      try {
        await page.setContent(content)
        const list = await page.$('#song-list')
        if (!list) return null
        const raw = await list.screenshot({})
        return Buffer.from(raw)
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
