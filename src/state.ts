import crypto from 'node:crypto'
import type {
  LogEntry,
  MusicVoiceContext,
  RequestHistoryEntry,
  RuntimeConfig,
  SendType,
} from './types.js'

const MAX_HISTORY_ENTRIES = 60
const MAX_LOG_ENTRIES = 200

export interface RateLimitEntryView {
  key: string
  lastUsedAt: number
  remainingSeconds: number
}

export interface ApiHitStat {
  label: string
  successCount: number
  lastUsedAt: number
}

export class MusicVoiceRuntimeState {
  public config: RuntimeConfig
  public readonly startedAt = Date.now()
  public readonly rateLimitMap = new Map<string, number>()

  private readonly history: RequestHistoryEntry[] = []
  private readonly logs: LogEntry[] = []
  private readonly apiHits = new Map<string, ApiHitStat>()
  private logSeq = 0
  private totalSuccess = 0
  private totalErrors = 0

  constructor(initialConfig: RuntimeConfig) {
    this.config = initialConfig
  }

  updateConfig(next: RuntimeConfig): void {
    this.config = next
  }

  recordLog(level: LogEntry['level'], message: string): void {
    this.logs.push({
      id: ++this.logSeq,
      timestamp: Date.now(),
      level,
      message,
    })
    if (this.logs.length > MAX_LOG_ENTRIES) {
      this.logs.splice(0, this.logs.length - MAX_LOG_ENTRIES)
    }
  }

  getLogs(): LogEntry[] {
    return [...this.logs]
  }

  clearLogs(): void {
    this.logs.length = 0
  }

  recordRequest(entry: Omit<RequestHistoryEntry, 'id' | 'timestamp'>): RequestHistoryEntry {
    const full: RequestHistoryEntry = {
      id: crypto.randomBytes(6).toString('hex'),
      timestamp: Date.now(),
      ...entry,
    }
    this.history.unshift(full)
    if (this.history.length > MAX_HISTORY_ENTRIES) {
      this.history.length = MAX_HISTORY_ENTRIES
    }
    if (full.status === 'ok') {
      this.totalSuccess++
      if (full.providerLabel) {
        const current = this.apiHits.get(full.providerLabel) ?? {
          label: full.providerLabel,
          successCount: 0,
          lastUsedAt: 0,
        }
        current.successCount++
        current.lastUsedAt = full.timestamp
        this.apiHits.set(full.providerLabel, current)
      }
    } else {
      this.totalErrors++
    }
    return full
  }

  getHistory(): RequestHistoryEntry[] {
    return [...this.history]
  }

  clearHistory(): void {
    this.history.length = 0
    this.totalSuccess = 0
    this.totalErrors = 0
    this.apiHits.clear()
  }

  getApiStats(): ApiHitStat[] {
    return [...this.apiHits.values()].sort((a, b) => b.successCount - a.successCount)
  }

  getActiveRateLimits(): RateLimitEntryView[] {
    const now = Date.now()
    const interval = this.config.rateLimitInterval ?? 60
    const active: RateLimitEntryView[] = []
    for (const [key, lastUsedAt] of this.rateLimitMap.entries()) {
      const remaining = Math.ceil(interval - (now - lastUsedAt) / 1000)
      if (remaining > 0) {
        active.push({ key, lastUsedAt, remainingSeconds: remaining })
      } else {
        this.rateLimitMap.delete(key)
      }
    }
    return active.sort((a, b) => b.remainingSeconds - a.remainingSeconds)
  }

  clearRateLimits(): number {
    const count = this.rateLimitMap.size
    this.rateLimitMap.clear()
    return count
  }

  getStatusSnapshot(ctx: MusicVoiceContext) {
    const ffmpeg = ctx.get('ffmpeg')
    const puppeteer = ctx.get('puppeteer') as MusicVoiceContext['puppeteer']
    const silkVersion = typeof ffmpeg?.silkVersion === 'function' ? ffmpeg.silkVersion() : null
    const ffmpegVersion = typeof ffmpeg?.version === 'function' ? ffmpeg.version() : null
    const puppeteerStatus = typeof puppeteer?.status === 'function' ? puppeteer.status() : null

    const bots = [...ctx.bots].map((bot) => ({
      sid: bot.sid,
      platform: bot.platform,
      selfId: bot.selfId,
      status: bot.status,
      name: typeof bot.user?.name === 'string' ? bot.user.name : bot.selfId,
      supportsMarkdown: bot.features.includes('message.markdown'),
      supportsDelete: typeof bot.deleteMessage === 'function',
    }))

    return {
      startedAt: this.startedAt,
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
      config: {
        commandName: this.config.commandName,
        commandAlias: this.config.commandAlias,
        listMode: this.config.listMode,
        preferQQMarkdown: this.config.preferQQMarkdown,
        srcToWhat: this.config.srcToWhat as SendType,
        type: this.config.type,
        customApi: this.config.text,
        allowTrialOnly: this.config.allowTrialOnly,
        searchRequestMode: this.config.searchRequestMode,
        searchListCount: this.config.searchListCount,
        waitForTimeout: this.config.waitForTimeout,
        maxSongDuration: this.config.maxSongDuration,
        enableRateLimit: this.config.enableRateLimit,
        rateLimitScope: this.config.rateLimitScope,
        rateLimitInterval: this.config.rateLimitInterval,
        recallTargets: this.config.recallTargets,
        silentMessages: this.config.silentMessages,
        textChannel: this.config.textChannel,
        backgroundChannel: this.config.backgroundChannel,
        loggerinfo: this.config.loggerinfo,
      },
      services: {
        ffmpeg: {
          available: Boolean(ffmpeg),
          version: ffmpegVersion,
          silkSupported: Boolean(silkVersion),
          silkVersion,
        },
        puppeteer: {
          available: Boolean(puppeteer),
          running: puppeteerStatus?.running ?? false,
          executablePath: puppeteerStatus?.executablePath ?? null,
          activePages: puppeteerStatus?.activePages ?? 0,
          queuedPages: puppeteerStatus?.queuedPages ?? 0,
        },
      },
      bots,
      stats: {
        totalRequests: this.totalSuccess + this.totalErrors,
        totalSuccess: this.totalSuccess,
        totalErrors: this.totalErrors,
        activeRateLimits: this.getActiveRateLimits().length,
        recentCount: this.history.length,
        apiHits: this.getApiStats(),
      },
    }
  }
}
