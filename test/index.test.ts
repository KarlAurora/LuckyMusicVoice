import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestApp, type TestApp } from '@luckylillia-dev/plugin-sdk/testing'

import * as MusicVoicePlugin from '../src/index.js'
import { Config, name, normalizeConfig } from '../src/index.js'
import { createPluginLogger } from '../src/logger.js'
import { MusicVoiceRuntimeState } from '../src/state.js'
import type { MusicVoiceContext } from '../src/types.js'
import { createWebUIApiHandler, WEBUI_API_PREFIX } from '../src/webui-api.js'

const PAGE_1_SONGS = [
  {
    id: 186016,
    name: '晴天',
    artists: [{ name: '周杰伦' }],
    album: { name: '叶惠美' },
    duration: 269000,
  },
  {
    id: 185811,
    name: '七里香',
    artists: [{ name: '周杰伦' }],
    album: { name: '七里香' },
    duration: 299000,
  },
  {
    id: 999999,
    name: '超长交响曲',
    artists: [{ name: '乐团' }],
    album: { name: '交响集' },
    duration: 45 * 60 * 1000,
  },
]

const PAGE_2_SONGS = [
  {
    id: 200001,
    name: '稻香',
    artists: [{ name: '周杰伦' }],
    album: { name: '魔杰座' },
    duration: 223000,
  },
]

function installMockHttp(app: TestApp) {
  const fetchSpy = vi.fn(async (url: string | URL, _init?: RequestInit) => {
    const urlStr = String(url)

    if (urlStr.includes('music.163.com/api/search/get/web')) {
      const parsed = new URL(urlStr)
      const offset = Number(parsed.searchParams.get('offset') ?? '0')
      const keyword = parsed.searchParams.get('s') ?? ''
      if (keyword === '空结果测试') {
        return new Response(JSON.stringify({ result: { songs: [] } }), { status: 200 })
      }
      const songs = offset === 0 ? PAGE_1_SONGS : offset === 3 ? PAGE_2_SONGS : []
      return new Response(JSON.stringify({ result: { songs } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }

    if (urlStr.includes('music.163.com/api/dj/program/detail')) {
      return new Response(
        JSON.stringify({
          program: {
            name: '深夜电台',
            mainSong: { id: 777666, duration: 180000 },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }

    if (urlStr.includes('meting.mock.local')) {
      const parsed = new URL(urlStr)
      const id = parsed.searchParams.get('id')
      return new Response(JSON.stringify({ url: `https://audio.mock.local/${id}.mp3` }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }

    if (urlStr.includes('audio.mock.local')) {
      return new Response(new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00]), {
        status: 200,
        headers: { 'content-type': 'audio/mpeg', 'content-length': '5' },
      })
    }

    return new Response('not mocked', { status: 404 })
  })

  ;(app.ctx.http as { fetch: typeof fetch }).fetch = fetchSpy as unknown as typeof fetch
  return fetchSpy
}

let activeApp: TestApp | null = null

afterEach(async () => {
  if (activeApp) {
    await activeApp.dispose()
    activeApp = null
  }
})

describe('LuckyMusicVoice integration', () => {
  it('exports plugin metadata and valid default schema', () => {
    expect(name).toBe('music-voice')
    const cfg = Config({})
    expect(cfg.commandName).toBe('music')
    expect(cfg.listMode).toBe('text')
    expect(cfg.srcToWhat).toBe('audio')
    expect(cfg.recallTargets).toEqual(['generationTip', 'songList'])
  })

  it('supports direct -n selection, alias, -F file delivery, and podcast URLs', async () => {
    const app = await createTestApp()
    activeApp = app
    installMockHttp(app)

    await app.ctx.plugin(MusicVoicePlugin, {
      commandName: 'music',
      commandAlias: '点歌',
      type: 'custom',
      text: 'https://meting.mock.local/api',
      searchRequestMode: 'direct',
      searchListCount: 3,
      srcToWhat: 'audio',
    })

    const bot = app.bot({ platform: 'ntqq', selfId: '10000' })
    const deleted: string[] = []
    bot.deleteMessage = vi.fn(async (_channelId: string, msgId: string) => {
      deleted.push(msgId)
    })

    // Missing keyword
    const emptyReplies = await bot.receive('/music')
    expect(emptyReplies.join('\n')).toContain('请输入歌曲相关信息')

    // Direct -n selection via alias
    const directReplies = await bot.receive('/点歌 -n 1 晴天', { guildId: 'g1', userId: 'u1' })
    expect(directReplies.some((m) => m.includes('生成语音中'))).toBe(true)
    expect(directReplies.some((m) => m.includes('<audio') && m.includes('https://audio.mock.local/186016.mp3'))).toBe(true)
    expect(deleted.length).toBeGreaterThanOrEqual(1)

    // Direct -F file delivery
    const fileReplies = await bot.receive('/music -n 2 -F 晴天', { guildId: 'g1', userId: 'u1' })
    const fileMsg = fileReplies.find((m) => m.includes('<file'))
    expect(fileMsg).toBeDefined()
    expect(fileMsg).toContain('七里香 - 周杰伦.mp3')

    // Podcast URL direct delivery
    const podcastReplies = await bot.receive('/music https://music.163.com/dj?id=555', { guildId: 'g1', userId: 'u1' })
    expect(podcastReplies.some((m) => m.includes('https://audio.mock.local/777666.mp3'))).toBe(true)
  })

  it('supports interactive pagination, selection, exit, duration limit, and rate limit', async () => {
    const app = await createTestApp()
    activeApp = app
    installMockHttp(app)

    await app.ctx.plugin(MusicVoicePlugin, {
      commandName: 'music',
      type: 'custom',
      text: 'https://meting.mock.local/api',
      searchRequestMode: 'direct',
      searchListCount: 3,
      maxSongDuration: 30,
      enableRateLimit: true,
      rateLimitScope: 'user',
      rateLimitInterval: 60,
    })

    const bot = app.bot({ platform: 'ntqq', selfId: '10001' })

    // Start interactive search without awaiting completion yet (it awaits session.prompt)
    const flowPromise = bot.receive('/music 晴天', { guildId: 'g1', userId: 'u2' })
    await new Promise((r) => setTimeout(r, 30))

    // Next page -> should list 稻香 (#4)
    await bot.receive('下一页', { guildId: 'g1', userId: 'u2' })
    await new Promise((r) => setTimeout(r, 30))

    // Select #4
    await bot.receive('4', { guildId: 'g1', userId: 'u2' })
    await flowPromise

    const sentTexts = bot.sent.map((m) => m.content)
    expect(sentTexts.some((m) => m.includes('1. 晴天 -- 周杰伦 -- 叶惠美'))).toBe(true)
    expect(sentTexts.some((m) => m.includes('4. 稻香 -- 周杰伦 -- 魔杰座'))).toBe(true)
    expect(sentTexts.some((m) => m.includes('https://audio.mock.local/200001.mp3'))).toBe(true)

    // Same user immediately blocked by rate limit
    const rateLimited = await bot.receive('/music 晴天', { guildId: 'g1', userId: 'u2' })
    expect(rateLimited.join('')).toContain('操作过于频繁')

    // Different user triggers duration exceeded (#3 is 45 min > 30 min)
    const tooLong = await bot.receive('/music -n 3 晴天', { guildId: 'g1', userId: 'u3' })
    expect(tooLong.join('')).toContain('歌曲持续时间超出限制')

    // Different user exits interactively
    const exitFlow = bot.receive('/music 晴天', { guildId: 'g1', userId: 'u4' })
    await new Promise((r) => setTimeout(r, 30))
    await bot.receive('不听了', { guildId: 'g1', userId: 'u4' })
    await exitFlow
    expect(bot.sent.at(-1)?.content).toContain('已退出歌曲选择')
  })

  it('uses QQ native Markdown song list and decodes -k callback on markdown-capable bots', async () => {
    const app = await createTestApp()
    activeApp = app
    installMockHttp(app)

    await app.ctx.plugin(MusicVoicePlugin, {
      commandName: 'music',
      type: 'custom',
      text: 'https://meting.mock.local/api',
      searchRequestMode: 'direct',
      searchListCount: 3,
      preferQQMarkdown: true,
    })

    const qqBot = app.bot({
      platform: 'qq',
      selfId: 'qq-bot-1',
      features: ['message.markdown'],
    })

    const mdReplies = await qqBot.receive('/music 晴天', { guildId: 'g-qq', userId: 'u-qq' })
    expect(mdReplies.some((m) => m.includes('<markdown') && m.includes('mqqapi://aio/inlinecmd'))).toBe(true)

    const encoded = Buffer.from('晴天', 'utf8').toString('base64url')
    const cbReplies = await qqBot.receive(`/music -n 1 -k ${encoded}`, { guildId: 'g-qq', userId: 'u-qq' })
    expect(cbReplies.some((m) => m.includes('https://audio.mock.local/186016.mp3'))).toBe(true)
  })

  it('does not self-deadlock QQ Markdown pagination/play callbacks when rate limit is enabled', async () => {
    const app = await createTestApp()
    activeApp = app
    installMockHttp(app)

    await app.ctx.plugin(MusicVoicePlugin, {
      commandName: 'music',
      type: 'custom',
      text: 'https://meting.mock.local/api',
      searchRequestMode: 'direct',
      searchListCount: 3,
      preferQQMarkdown: true,
      enableRateLimit: true,
      rateLimitScope: 'user',
      rateLimitInterval: 60,
    })

    const qqBot = app.bot({
      platform: 'qq',
      selfId: 'qq-bot-rl',
      features: ['message.markdown'],
    })

    const encoded = Buffer.from('晴天', 'utf8').toString('base64url')
    // Step 1: initial song list does not consume rate limit
    const page1 = await qqBot.receive('/music 晴天', { guildId: 'g-qq', userId: 'u-rl' })
    expect(page1.some((m) => m.includes('<markdown'))).toBe(true)

    // Step 2: pagination callback is NOT blocked
    const page2 = await qqBot.receive(`/music -p 2 -k ${encoded}`, { guildId: 'g-qq', userId: 'u-rl' })
    expect(page2.some((m) => m.includes('稻香'))).toBe(true)

    // Step 3: play callback delivers song and consumes rate limit
    const playReplies = await qqBot.receive(`/music -n 1 -k ${encoded}`, { guildId: 'g-qq', userId: 'u-rl' })
    expect(playReplies.some((m) => m.includes('https://audio.mock.local/186016.mp3'))).toBe(true)

    // Step 4: immediate subsequent request IS blocked by rate limit
    const blocked = await qqBot.receive('/music 晴天', { guildId: 'g-qq', userId: 'u-rl' })
    expect(blocked.join('')).toContain('操作过于频繁')
  })

  it('honors silentMessages for podcast failures and preserves defaults on undefined config fields', async () => {
    const normalized = normalizeConfig({ searchListCount: undefined, waitForTimeout: undefined })
    expect(normalized.searchListCount).toBe(20)
    expect(normalized.waitForTimeout).toBe(45)

    const app = await createTestApp()
    activeApp = app
    ;(app.ctx.http as { fetch: typeof fetch }).fetch = vi.fn(
      async () => new Response('boom', { status: 500 }),
    ) as unknown as typeof fetch

    await app.ctx.plugin(MusicVoicePlugin, {
      commandName: 'music',
      silentMessages: ['getSongFailed'],
    })

    const bot = app.bot({ platform: 'ntqq', selfId: '10009' })
    const replies = await bot.receive('/music https://music.163.com/dj?id=555', {
      guildId: 'g1',
      userId: 'u-silent',
    })
    expect(replies).toEqual([])
  })

  it('serves WebUI console API endpoints (status, search, resolve, audio proxy, probe, preview, send-test, history, logs)', async () => {
    const app = await createTestApp()
    activeApp = app
    installMockHttp(app)

    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])
    ;(app.ctx as MusicVoiceContext).puppeteer = {
      renderHtml: vi.fn(async () => ({ buffer: fakePng, width: 320, height: 240 })),
      status: () => ({ running: true, executablePath: '/usr/bin/chrome', activePages: 0, queuedPages: 0 }),
    }
    const origGet = app.ctx.get.bind(app.ctx)
    ;(app.ctx as unknown as { get: (k: string) => unknown }).get = (key: string) => {
      if (key === 'puppeteer') return (app.ctx as MusicVoiceContext).puppeteer
      return origGet(key as never)
    }

    const bot = app.bot({ platform: 'ntqq', selfId: '20001' })
    const state = new MusicVoiceRuntimeState(
      normalizeConfig({
        type: 'custom',
        text: 'https://meting.mock.local/api',
        searchRequestMode: 'direct',
        searchListCount: 3,
      }),
    )
    const logger = createPluginLogger(app.ctx, state)
    const handler = createWebUIApiHandler(app.ctx as MusicVoiceContext, state, logger)

    const callApi = async (subPath: string, method = 'GET', body?: unknown) => {
      const res = await handler.fetch(
        new Request(`http://127.0.0.1${WEBUI_API_PREFIX}${subPath}`, {
          method,
          headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
          body: body !== undefined ? JSON.stringify(body) : undefined,
        }),
      )
      return { res, json: await res.json() }
    }

    // 1. Status
    const statusResp = await callApi('/status')
    expect(statusResp.res.status).toBe(200)
    expect(statusResp.json.success).toBe(true)
    expect(statusResp.json.data.bots).toHaveLength(1)
    expect(statusResp.json.data.services.puppeteer.isAvailable).toBe(true)

    // 2. Search
    const searchResp = await callApi('/search', 'POST', { keyword: '晴天', page: 1 })
    expect(searchResp.json.success).toBe(true)
    expect(searchResp.json.data.songs).toHaveLength(3)

    // 3. Resolve & proxy audio stream
    const resolveResp = await callApi('/resolve', 'POST', { songId: 186016 })
    expect(resolveResp.json.success).toBe(true)
    expect(resolveResp.json.data.url).toBe('https://audio.mock.local/186016.mp3')
    const previewPath: string = resolveResp.json.data.previewPath

    const audioRes = await handler.fetch(new Request(`http://127.0.0.1${previewPath}`))
    expect(audioRes.status).toBe(200)
    expect(audioRes.headers.get('content-type')).toContain('audio/mpeg')
    expect((await audioRes.arrayBuffer()).byteLength).toBe(5)

    // 3b. Reject invalid podcast URL on /resolve and /send-test with HTTP 400
    const badPodcastResolve = await callApi('/resolve', 'POST', { podcastUrl: 'https://evil.example/dj?id=123' })
    expect(badPodcastResolve.res.status).toBe(400)
    expect(badPodcastResolve.json.success).toBe(false)

    // 4. Preview image
    const previewResp = await callApi('/preview-image', 'POST', {})
    expect(previewResp.json.success).toBe(true)
    expect(previewResp.json.data.dataUrl).toMatch(/^data:image\/png;base64,/)

    // 5. Send test to bot channel
    const sendResp = await callApi('/send-test', 'POST', {
      botSid: bot.sid,
      channelId: 'g-webui',
      songId: 186016,
      songName: '晴天',
      artists: '周杰伦',
      mode: 'audio',
    })
    expect(sendResp.json.success).toBe(true)
    expect(bot.sent.some((m) => m.channelId === 'g-webui' && m.content.includes('186016.mp3'))).toBe(true)

    // 6. History & clear
    const histResp = await callApi('/history')
    expect(histResp.json.data.history).toHaveLength(1)
    expect(histResp.json.data.history[0].source).toBe('webui')

    await callApi('/history/clear', 'POST')
    const histAfter = await callApi('/history')
    expect(histAfter.json.data.history).toHaveLength(0)

    // 7. Logs & rate-limit clear
    logger.info('test log entry')
    const logsResp = await callApi('/logs')
    expect(logsResp.json.data.logs.some((l: { message: string }) => l.message.includes('test log entry'))).toBe(true)
    await callApi('/logs/clear', 'POST')
    const logsAfter = await callApi('/logs')
    expect(logsAfter.json.data.logs).toHaveLength(0)
  })
})
