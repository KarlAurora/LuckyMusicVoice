import crypto from 'node:crypto'
import { canBotUseQQMarkdown, inspectRuntimeServices } from './services.js'
import type {
  LogEntry,
  MusicVoiceConfig,
  MusicVoiceContext,
  RequestHistoryEntry,
} from './types.js'

const MAX_HISTORY_ENTRIES = 60
const MAX_LOG_ENTRIES = 200
const MAX_RATE_LIMIT_ENTRIES = 512
const HISTORY_ID_RANDOM_BYTES = 6
const MS_PER_SECOND = 1_000

/** View model for an active rate-limit cooldown entry in the WebUI console. */
export interface RateLimitEntryView {
  key: string
  lastUsedAt: number
  remainingSeconds: number
}

/** Aggregated success statistics for a winning Meting source node. */
export interface ApiHitStat {
  label: string
  successCount: number
  lastUsedAt: number
}

/**
 * Holds mutable in-memory runtime state for LuckyMusicVoice: live normalized config,
 * bounded rate-limit cooldowns, request telemetry history, API hit counters, and log buffer.
 */
export class MusicVoiceRuntimeState {
  public config: MusicVoiceConfig
  public readonly startedAt = Date.now()

  private readonly rateLimitMap = new Map<string, number>()
  private readonly history: RequestHistoryEntry[] = []
  private readonly logs: LogEntry[] = []
  private readonly apiHits = new Map<string, ApiHitStat>()
  private logSeq = 0
  private totalSuccess = 0
  private totalErrors = 0

  constructor(initialConfig: MusicVoiceConfig) {
    this.config = initialConfig
  }

  /** Replaces the active runtime configuration after a hot-reload update. */
  updateConfig(nextConfig: MusicVoiceConfig): void {
    this.config = nextConfig
  }

  /** Appends a formatted log entry to the bounded in-memory WebUI log ring buffer. */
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

  /** Returns a shallow copy of recent in-memory log entries. */
  getLogs(): LogEntry[] {
    return [...this.logs]
  }

  /** Clears the in-memory WebUI log buffer. */
  clearLogs(): void {
    this.logs.length = 0
  }

  /** Records a completed chat or WebUI song request and updates success/error/node counters. */
  recordRequest(entry: Omit<RequestHistoryEntry, 'id' | 'timestamp'>): RequestHistoryEntry {
    const historyEntry: RequestHistoryEntry = {
      id: crypto.randomBytes(HISTORY_ID_RANDOM_BYTES).toString('hex'),
      timestamp: Date.now(),
      ...entry,
    }
    this.history.unshift(historyEntry)
    if (this.history.length > MAX_HISTORY_ENTRIES) {
      this.history.length = MAX_HISTORY_ENTRIES
    }
    if (historyEntry.status === 'ok') {
      this.totalSuccess++
      if (historyEntry.providerLabel) {
        const currentStat = this.apiHits.get(historyEntry.providerLabel) ?? {
          label: historyEntry.providerLabel,
          successCount: 0,
          lastUsedAt: 0,
        }
        currentStat.successCount++
        currentStat.lastUsedAt = historyEntry.timestamp
        this.apiHits.set(historyEntry.providerLabel, currentStat)
      }
    } else {
      this.totalErrors++
    }
    return historyEntry
  }

  /** Returns recent song request history entries ordered newest first. */
  getHistory(): RequestHistoryEntry[] {
    return [...this.history]
  }

  /** Clears recorded request history, totals, and per-node hit counters. */
  clearHistory(): void {
    this.history.length = 0
    this.totalSuccess = 0
    this.totalErrors = 0
    this.apiHits.clear()
  }

  /** Returns per-node Meting API hit stats sorted by descending success count. */
  getApiStats(): ApiHitStat[] {
    return [...this.apiHits.values()].sort((a, b) => b.successCount - a.successCount)
  }

  /**
   * Returns remaining cooldown seconds for `key`, or `0` if `key` is not currently rate-limited.
   * Automatically deletes expired entries on access to prevent unbounded growth in headless mode.
   */
  getRateLimitRemainingSeconds(key: string, nowMs = Date.now()): number {
    const lastUsedAt = this.rateLimitMap.get(key)
    if (lastUsedAt === undefined) {
      return 0
    }
    const remaining = Math.ceil(
      this.config.rateLimitInterval - (nowMs - lastUsedAt) / MS_PER_SECOND,
    )
    if (remaining <= 0) {
      this.rateLimitMap.delete(key)
      return 0
    }
    return remaining
  }

  /**
   * Marks `key` as having just consumed a rate-limited request, pruning expired entries
   * and enforcing an upper bound on tracked keys.
   */
  consumeRateLimit(key: string, nowMs = Date.now()): void {
    if (this.rateLimitMap.size >= MAX_RATE_LIMIT_ENTRIES) {
      this.pruneExpiredRateLimits(nowMs)
    }
    if (this.rateLimitMap.has(key)) {
      this.rateLimitMap.delete(key)
    } else if (this.rateLimitMap.size >= MAX_RATE_LIMIT_ENTRIES) {
      const oldestKey = this.rateLimitMap.keys().next().value
      if (oldestKey !== undefined) {
        this.rateLimitMap.delete(oldestKey)
      }
    }
    this.rateLimitMap.set(key, nowMs)
  }

  /** Returns all currently active cooldown entries sorted by longest remaining duration first. */
  getActiveRateLimits(nowMs = Date.now()): RateLimitEntryView[] {
    const activeEntries: RateLimitEntryView[] = []
    for (const [key, lastUsedAt] of this.rateLimitMap.entries()) {
      const remainingSeconds = Math.ceil(
        this.config.rateLimitInterval - (nowMs - lastUsedAt) / MS_PER_SECOND,
      )
      if (remainingSeconds > 0) {
        activeEntries.push({ key, lastUsedAt, remainingSeconds })
      } else {
        this.rateLimitMap.delete(key)
      }
    }
    return activeEntries.sort((a, b) => b.remainingSeconds - a.remainingSeconds)
  }

  /** Clears all active rate-limit cooldown entries and returns the count cleared. */
  clearRateLimits(): number {
    const clearedCount = this.rateLimitMap.size
    this.rateLimitMap.clear()
    return clearedCount
  }

  /** Builds the full runtime status snapshot served by `/api/lucky-music-voice/status`. */
  getStatusSnapshot(ctx: MusicVoiceContext) {
    const bots = [...ctx.bots].map((bot) => ({
      sid: bot.sid,
      platform: bot.platform,
      selfId: bot.selfId,
      status: bot.status,
      name: typeof bot.user?.name === 'string' ? bot.user.name : bot.selfId,
      canUseMarkdown: canBotUseQQMarkdown(bot),
      canDeleteMessage: typeof bot.deleteMessage === 'function',
    }))

    return {
      startedAt: this.startedAt,
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / MS_PER_SECOND),
      config: {
        commandName: this.config.commandName,
        commandAlias: this.config.commandAlias,
        listMode: this.config.listMode,
        preferQQMarkdown: this.config.preferQQMarkdown,
        srcToWhat: this.config.srcToWhat,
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
      services: inspectRuntimeServices(ctx),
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

  private pruneExpiredRateLimits(nowMs: number): void {
    const intervalMs = this.config.rateLimitInterval * MS_PER_SECOND
    for (const [key, lastUsedAt] of this.rateLimitMap.entries()) {
      if (nowMs - lastUsedAt >= intervalMs) {
        this.rateLimitMap.delete(key)
      }
    }
  }
}
