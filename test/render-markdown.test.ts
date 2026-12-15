import { describe, expect, it, vi } from 'vitest'

import { normalizeConfig } from '../src/config.js'
import { buildQQMarkdownSongList, encodeKeyword } from '../src/qq-markdown.js'
import { buildSongListHtml, formatSongList, generateSongListImage } from '../src/render.js'
import type { MusicVoiceContext, PluginLogger, SongData } from '../src/types.js'

const sampleSongs: SongData[] = [
  { id: 1, name: 'A <script> | B', artists: 'Singer & Co', albumName: 'Album "1"', duration: 180000 },
  { id: 2, name: '晴天', artists: '周杰伦', albumName: '叶惠美', duration: 269000 },
]

function createMockLogger(): PluginLogger {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }
}

describe('render & QQ markdown', () => {
  it('formats song list for both text and HTML-escaped image modes', () => {
    const text = formatSongList(sampleSongs, 'NetEase Music', 0, false)
    expect(text).toContain('NetEase Music:\n1. A <script> | B -- Singer & Co -- Album "1"')
    expect(text).toContain('2. 晴天 -- 周杰伦 -- 叶惠美')

    const html = formatSongList(sampleSongs, 'NetEase Music', 20, true)
    expect(html).toContain('<b>NetEase Music</b>:<br/>')
    expect(html).toContain('21. A &lt;script&gt; | B -- Singer &amp; Co -- Album &quot;1&quot;')
    expect(html).not.toContain('<script>')
  })

  it('builds safe HTML with configured colors', () => {
    const html = buildSongListHtml('<b>NetEase Music</b>', {
      backgroundChannel: '#111827',
      textChannel: '#f9fafb',
    })
    expect(html).toContain('--music-voice-background: #111827;')
    expect(html).toContain('--music-voice-text: #f9fafb;')

    // Injection attempt falls back to defaults
    const safeHtml = buildSongListHtml('list', {
      backgroundChannel: 'black; } body { display: none }',
      textChannel: 'white',
    })
    expect(safeHtml).toContain('--music-voice-background: rgba(0, 0, 0, 1);')
  })

  it('renders song list image via puppeteer.renderHtml or returns null when missing', async () => {
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    const renderHtml = vi.fn(async () => ({ buffer: fakePng, width: 400, height: 300 }))
    const ctxWithPuppeteer = {
      get: (name: string) => (name === 'puppeteer' ? { renderHtml } : undefined),
    } as unknown as MusicVoiceContext

    const img = await generateSongListImage(ctxWithPuppeteer, '<b>list</b>', normalizeConfig(), createMockLogger())
    expect(img?.equals(fakePng)).toBe(true)
    expect(renderHtml).toHaveBeenCalledOnce()

    const ctxWithoutPuppeteer = {
      get: () => undefined,
    } as unknown as MusicVoiceContext
    const missing = await generateSongListImage(ctxWithoutPuppeteer, '<b>list</b>', normalizeConfig(), createMockLogger())
    expect(missing).toBeNull()
  })

  it('builds QQ native Markdown song list with base64url keyword and escaped cells', () => {
    const md = buildQQMarkdownSongList(sampleSongs, '晴天 完整版', 0, 0, { commandName: 'music' })
    const encoded = encodeKeyword('晴天 完整版')

    expect(md).toContain('# 歌单')
    expect(md).toContain('A <script> \\| B')
    expect(md).toContain(encodeURIComponent(`music -n 1 -k ${encoded}`))
    expect(md).toContain(encodeURIComponent(`music -n 1 -F -k ${encoded}`))
    expect(md).toContain(encodeURIComponent(`music -p 2 -k ${encoded}`))
  })
})
