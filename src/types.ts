import type { Context } from '@luckylillia-dev/plugin-sdk'

export type RecallTarget = 'generationTip' | 'songList'

export type SilentMessage =
  | 'promptTimeout'
  | 'exitPrompt'
  | 'invalidNumber'
  | 'durationExceeded'
  | 'getSongFailed'

export type RateLimitScope = 'user' | 'channel' | 'platform'

export type RequestMode = 'apis' | 'custom'

export type SearchRequestMode = 'parallel' | 'direct' | 'proxy'

export type SendType = 'text' | 'audio' | 'audiobuffer' | 'video' | 'file'

export type ListMode = 'text' | 'image'

export interface MusicVoiceConfig {
  commandName: string
  commandAlias: string
  generationTip: string
  recallTargets: RecallTarget[]
  silentMessages: SilentMessage[]
  waitForTimeout: number
  listMode: ListMode
  preferQQMarkdown: boolean
  textChannel: string
  backgroundChannel: string
  searchListCount: number
  nextPageCommand: string
  prevPageCommand: string
  exitCommandList: string[]
  menuExitCommandTip: boolean
  maxSongDuration: number
  enableRateLimit: boolean
  rateLimitScope: RateLimitScope
  rateLimitInterval: number
  type: RequestMode
  text: string
  allowTrialOnly: boolean
  searchRequestMode: SearchRequestMode
  srcToWhat: SendType
  loggerinfo: boolean
}

export type RuntimeConfig = MusicVoiceConfig

export interface SongData {
  id: number
  name: string
  artists: string
  albumName: string
  duration: number
  lrc?: string
}

export interface NetEaseSearchResponse {
  result?: {
    songs?: NetEaseSongItem[]
  }
}

export interface NetEaseSongItem {
  id: number
  name: string
  artists: Array<{ name: string }>
  album: { name: string }
  duration: number
}

export interface NetEasePodcastResponse {
  program?: {
    name?: string
    mainSong?: { id?: number; name?: string; duration?: number }
    duration?: number
  }
}

export interface PodcastResolveResult {
  source: string
  duration: number
  songId: number
  title: string
  providerLabel: string
}

export interface SongSourceResult {
  url: string
  providerLabel: string
  latencyMs: number
}

export interface ApiProbeItem {
  api: string
  tier: 'full' | 'trial' | 'custom'
  ok: boolean
  latencyMs: number
  resolvedUrl?: string
  contentType?: string | null
  error?: string
}

export interface RequestHistoryEntry {
  id: string
  timestamp: number
  source: 'chat' | 'webui'
  platform: string
  channelId: string
  userId: string
  keyword: string
  songId?: number
  songName?: string
  artists?: string
  deliveryMode: SendType
  providerLabel?: string
  latencyMs: number
  status: 'ok' | 'error'
  error?: string
}

export interface LogEntry {
  id: number
  timestamp: number
  level: 'debug' | 'info' | 'warn' | 'error'
  message: string
}

export interface PluginLogger {
  debug: (...args: unknown[]) => void
  info: (message: string, ...args: unknown[]) => void
  warn: (message: string, error?: unknown) => void
  error: (message: string, error?: unknown) => void
}

/**
 * Minimal typed surface of `@luckylillia-dev/plugin-puppeteer` so we don't require it at build/install time.
 */
export interface PuppeteerShot {
  buffer: Buffer
  width: number
  height: number
}

export interface PuppeteerPageLike {
  setContent(html: string, options?: Record<string, unknown>): Promise<void>
  $(selector: string): Promise<{ screenshot(options?: Record<string, unknown>): Promise<Uint8Array | Buffer> } | null>
  close(): Promise<void>
}

export interface PuppeteerApiLike {
  renderHtml?: (
    html: string,
    options?: {
      selector?: string
      background?: string
      width?: number
      maxHeight?: number
      scale?: number
      padding?: number
      timeout?: number
      pruneBrokenImages?: boolean
    },
  ) => Promise<PuppeteerShot | null>
  withPage?: <T>(fn: (page: PuppeteerPageLike) => Promise<T>, options?: Record<string, unknown>) => Promise<T>
  page?: (options?: Record<string, unknown>) => Promise<PuppeteerPageLike>
  status?: () => {
    running: boolean
    executablePath: string | null
    activePages: number
    queuedPages: number
  }
}

export type MusicVoiceContext = Context & {
  puppeteer?: PuppeteerApiLike
}
