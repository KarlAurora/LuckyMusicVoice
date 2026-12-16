import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@luckylillia-dev/plugin-sdk'

import { normalizeConfig } from '../src/config.js'
import {
  matchPodcastUrl,
  normalizeAudioMime,
  probeMetingApis,
  resolveExtension,
  resolvePodcastSource,
  resolveSongSource,
  searchNetEase,
  tryParseUrl,
} from '../src/network.js'
import { sanitizeFileName } from '../src/song-delivery.js'
import { createMockLogger } from './helpers.js'

function createMockCtx(fetchImpl: (url: string | URL, init?: RequestInit) => Promise<Response>): Context {
  return {
    http: {
      fetch: fetchImpl,
    },
  } as unknown as Context
}

describe('network helpers', () => {
  it('parses direct URL, JSON object URL, and JSON array URL', () => {
    expect(tryParseUrl('https://cdn.example.com/a.mp3')).toBe('https://cdn.example.com/a.mp3')
    expect(tryParseUrl('{"url":"https://cdn.example.com/b.mp3"}')).toBe('https://cdn.example.com/b.mp3')
    expect(tryParseUrl('[{"url":"https://cdn.example.com/c.flac"}]')).toBe('https://cdn.example.com/c.flac')
    expect(tryParseUrl('not a url')).toBeNull()
    expect(tryParseUrl('ftp://invalid.example.com/a.mp3')).toBeNull()
  })

  it('resolves file extensions and normalizes audio MIME types', () => {
    expect(resolveExtension('audio/mpeg; charset=utf-8')).toBe('.mp3')
    expect(resolveExtension('audio/mp4')).toBe('.m4a')
    expect(resolveExtension('audio/flac')).toBe('.flac')
    expect(resolveExtension('audio/wav')).toBe('.wav')
    expect(resolveExtension(null)).toBe('.mp3')

    expect(normalizeAudioMime('audio/flac; charset=binary')).toBe('audio/flac')
    expect(normalizeAudioMime('application/octet-stream')).toBe('audio/mpeg')
    expect(normalizeAudioMime(null)).toBe('audio/mpeg')
  })

  it('matches NetEase podcast URLs and sanitizes filenames', () => {
    expect(matchPodcastUrl('https://music.163.com/dj?id=25243123&userid=1')).toBe(
      'https://music.163.com/dj?id=25243123&userid=1',
    )
    expect(matchPodcastUrl('https://music.163.com/dj?id=123abc')).toBeNull()
    expect(matchPodcastUrl('https://evil.example.com/dj?id=123')).toBeNull()
    expect(matchPodcastUrl('晴天')).toBeNull()
    expect(sanitizeFileName('A/B:C*D? "E" <F>|G')).toBe('A_B_C_D_ _E_ _F__G')
  })

  it('races direct and proxy search and ignores empty results from one candidate', async () => {
    const fetchMock = vi.fn(async (url: string | URL) => {
      const urlStr = String(url)
      if (urlStr.includes('web-proxy.apifox.cn')) {
        return new Response(
          JSON.stringify({
            result: {
              songs: [
                {
                  id: 186016,
                  name: '晴天',
                  artists: [{ name: '周杰伦' }],
                  album: { name: '叶惠美' },
                  duration: 269000,
                },
              ],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      // Direct returns empty songs list -> should be treated as EmptyResultError so proxy wins
      return new Response(JSON.stringify({ result: { songs: [] } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })

    const ctx = createMockCtx(fetchMock)
    const songs = await searchNetEase(
      ctx,
      normalizeConfig({ searchRequestMode: 'parallel' }),
      '晴天',
      10,
      0,
      createMockLogger(),
    )

    expect(songs).toHaveLength(1)
    expect(songs[0]).toMatchObject({
      id: 186016,
      name: '晴天',
      artists: '周杰伦',
      albumName: '叶惠美',
      duration: 269000,
    })
  })

  it('returns empty array when all search candidates return empty lists and encodes query params cleanly', async () => {
    let capturedUrl = ''
    const ctx = createMockCtx(async (url) => {
      capturedUrl = String(url)
      return new Response(JSON.stringify({ result: { songs: [] } }), { status: 200 })
    })
    const songs = await searchNetEase(
      ctx,
      normalizeConfig({ searchRequestMode: 'direct' }),
      '不存在的歌曲xyz',
      10,
      0,
      createMockLogger(),
    )
    expect(songs).toEqual([])
    const parsed = new URL(capturedUrl)
    expect(parsed.searchParams.get('csrf_token')).toBe('')
    expect(parsed.searchParams.get('hlpretag')).toBe('')
    expect(parsed.searchParams.get('s')).toBe('不存在的歌曲xyz')
  })

  it('resolves song source from media redirect response or JSON payload', async () => {
    const ctx = createMockCtx(async (url) => {
      const urlStr = String(url)
      if (urlStr.includes('custom.meting.test')) {
        return new Response(JSON.stringify({ url: 'https://m7.music.126.net/song.mp3' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response('', { status: 500 })
    })

    const resolved = await resolveSongSource(
      ctx,
      normalizeConfig({ type: 'custom', text: 'https://custom.meting.test/api' }),
      186016,
      createMockLogger(),
    )
    expect(resolved.url).toBe('https://m7.music.126.net/song.mp3')
    expect(resolved.providerLabel).toContain('custom.meting.test')
  })

  it('resolves NetEase podcast program detail and audio URL', async () => {
    const ctx = createMockCtx(async (url) => {
      const urlStr = String(url)
      if (urlStr.includes('/api/dj/program/detail')) {
        return new Response(
          JSON.stringify({
            program: {
              name: '夜谈播客第1期',
              mainSong: { id: 998877, duration: 120000 },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({ url: 'https://cdn.example.com/podcast.mp3' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })

    const result = await resolvePodcastSource(
      ctx,
      normalizeConfig({ type: 'custom', text: 'https://custom.meting.test/api' }),
      'https://music.163.com/dj?id=123456',
      createMockLogger(),
    )

    expect(result.songId).toBe(998877)
    expect(result.title).toBe('夜谈播客第1期')
    expect(result.source).toBe('https://cdn.example.com/podcast.mp3')
  })

  it('probes preset and custom Meting APIs concurrently', async () => {
    const ctx = createMockCtx(async (url) => {
      const urlStr = String(url)
      if (urlStr.includes('custom.meting.test')) {
        return new Response(JSON.stringify({ url: 'https://cdn.example.com/ok.mp3' }), { status: 200 })
      }
      return new Response('down', { status: 503 })
    })

    const report = await probeMetingApis(
      ctx,
      normalizeConfig({ type: 'custom', text: 'https://custom.meting.test/api' }),
      186016,
    )

    expect(report[0]).toMatchObject({
      api: 'https://custom.meting.test/api',
      tier: 'custom',
      isOk: true,
      resolvedUrl: 'https://cdn.example.com/ok.mp3',
    })
    expect(report.some((item) => item.tier === 'full' && !item.isOk)).toBe(true)
    expect(report.some((item) => item.tier === 'trial' && !item.isOk)).toBe(true)
  })
})
