import type { Context } from '@luckylillia-dev/plugin-sdk'

/** Message types eligible for automatic recall once song delivery completes. */
export type RecallTarget = 'generationTip' | 'songList'

/** Non-critical prompt notices that can be silenced via plugin configuration. */
export type SilentMessage =
  | 'promptTimeout'
  | 'exitPrompt'
  | 'invalidNumber'
  | 'durationExceeded'
  | 'getSongFailed'

/** Granularity of per-command rate limiting. */
export type RateLimitScope = 'user' | 'channel' | 'platform'

/** Meting backend selection mode (`apis` races presets; `custom` targets a single URL). */
export type RequestMode = 'apis' | 'custom'

/** Strategy for NetEase search requests (`parallel` races direct + Apifox proxy). */
export type SearchRequestMode = 'parallel' | 'direct' | 'proxy'

/** Output delivery format for resolved songs. */
export type SendType = 'text' | 'audio' | 'audiobuffer' | 'video' | 'file'

/** Rendering format for interactive search song lists. */
export type ListMode = 'text' | 'image'

/**
 * Persisted plugin configuration schema stored in LLBot `plugins.json`.
 * Outer schema keys preserve backward compatibility with existing user configs.
 */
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

/** Normalized track entry returned by NetEase search or podcast resolution. */
export interface SongData {
  id: number
  name: string
  artists: string
  albumName: string
  duration: number
}

/** Raw untrusted NetEase search response envelope. */
export interface NetEaseSearchResponse {
  result?: {
    songs?: NetEaseSongItem[]
  }
}

/** Raw untrusted NetEase search track item (external fields may be absent). */
export interface NetEaseSongItem {
  id: number
  name: string
  artists?: Array<{ name?: string }>
  album?: { name?: string }
  duration?: number
}

/** Raw untrusted NetEase podcast program detail response. */
export interface NetEasePodcastResponse {
  program?: {
    name?: string
    mainSong?: { id?: number; name?: string; duration?: number }
    duration?: number
  }
}

/** Resolved audio metadata for a NetEase DJ / podcast URL. */
export interface PodcastResolveResult {
  source: string
  duration: number
  songId: number
  title: string
  providerLabel: string
}

/** Winning Meting audio source URL along with race telemetry. */
export interface SongSourceResult {
  url: string
  providerLabel: string
  latencyMs: number
}

/** Connectivity and latency report for a single probed Meting endpoint. */
export interface ApiProbeItem {
  api: string
  tier: 'full' | 'trial' | 'custom'
  isOk: boolean
  latencyMs: number
  resolvedUrl?: string
  contentType?: string | null
  error?: string
}

/** Single recorded chat or WebUI song request entry. */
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

/** In-memory log line surfaced in the WebUI Logs tab. */
export interface LogEntry {
  id: number
  timestamp: number
  level: 'debug' | 'info' | 'warn' | 'error'
  message: string
}

/** Scoped plugin logger that forwards to Cordis and captures WebUI log history. */
export interface PluginLogger {
  debug: (...args: unknown[]) => void
  info: (message: string, ...args: unknown[]) => void
  warn: (message: string, error?: unknown) => void
  error: (message: string, error?: unknown) => void
}

/** Minimal typed surface of `@luckylillia-dev/plugin-puppeteer` screenshot result. */
export interface PuppeteerShot {
  buffer: Buffer
  width: number
  height: number
}

/** Minimal typed surface of a Puppeteer page handle. */
export interface PuppeteerPageLike {
  setContent(html: string, options?: Record<string, unknown>): Promise<void>
  $(selector: string): Promise<{ screenshot(options?: Record<string, unknown>): Promise<Uint8Array | Buffer> } | null>
  close(): Promise<void>
}

/** Minimal typed surface of optional `@luckylillia-dev/plugin-puppeteer` service. */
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

/** Cordis Context augmented with optional runtime services used by LuckyMusicVoice. */
export type MusicVoiceContext = Context & {
  puppeteer?: PuppeteerApiLike
}
