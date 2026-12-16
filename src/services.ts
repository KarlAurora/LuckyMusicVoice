import type { Bot } from '@luckylillia-dev/plugin-sdk'
import type { MusicVoiceConfig, MusicVoiceContext, PluginLogger, PuppeteerApiLike } from './types.js'

const QQ_PLATFORM_ID = 'qq'
const MARKDOWN_FEATURE_FLAG = 'message.markdown'

/** Snapshot of optional host services (`ffmpeg` and `puppeteer`) inspected at runtime. */
export interface RuntimeServicesSnapshot {
  ffmpeg: {
    isAvailable: boolean
    version: string | null
    isSilkSupported: boolean
    silkVersion: string | null
  }
  puppeteer: {
    isAvailable: boolean
    isRunning: boolean
    executablePath: string | null
    activePages: number
    queuedPages: number
  }
}

/** Resolves the optional Puppeteer service safely via Cordis `ctx.get`. */
export function getPuppeteerService(ctx: MusicVoiceContext): PuppeteerApiLike | undefined {
  return ctx.get('puppeteer') as PuppeteerApiLike | undefined
}

/** Resolves the optional FFmpeg service from Cordis `ctx.get`. */
export function getFfmpegService(ctx: MusicVoiceContext) {
  return ctx.get('ffmpeg')
}

/** Reports whether `bot` can render QQ native Markdown cards via `<markdown>` or raw QQ adapter APIs. */
export function canBotUseQQMarkdown(bot: Pick<Bot, 'features' | 'platform'>): boolean {
  return bot.features.includes(MARKDOWN_FEATURE_FLAG) || bot.platform === QQ_PLATFORM_ID
}

/** Inspects optional FFmpeg/SILK and Puppeteer runtime services for WebUI status reporting. */
export function inspectRuntimeServices(ctx: MusicVoiceContext): RuntimeServicesSnapshot {
  const ffmpeg = getFfmpegService(ctx)
  const puppeteer = getPuppeteerService(ctx)
  const silkVersion = typeof ffmpeg?.silkVersion === 'function' ? ffmpeg.silkVersion() : null
  const ffmpegVersion = typeof ffmpeg?.version === 'function' ? ffmpeg.version() : null
  const puppeteerStatus = typeof puppeteer?.status === 'function' ? puppeteer.status() : null

  return {
    ffmpeg: {
      isAvailable: Boolean(ffmpeg),
      version: ffmpegVersion,
      isSilkSupported: Boolean(silkVersion),
      silkVersion,
    },
    puppeteer: {
      isAvailable: Boolean(puppeteer),
      isRunning: puppeteerStatus?.running ?? false,
      executablePath: puppeteerStatus?.executablePath ?? null,
      activePages: puppeteerStatus?.activePages ?? 0,
      queuedPages: puppeteerStatus?.queuedPages ?? 0,
    },
  }
}

/** Logs actionable warnings when current plugin config depends on a missing optional service. */
export function warnMissingOptionalServices(
  ctx: MusicVoiceContext,
  config: MusicVoiceConfig,
  logger: PluginLogger,
): void {
  const services = inspectRuntimeServices(ctx)
  const isVoiceMode = config.srcToWhat === 'audio' || config.srcToWhat === 'audiobuffer'
  if (isVoiceMode && !services.ffmpeg.isSilkSupported) {
    logger.warn(
      '未检测到支持 SILK 的 @luckylillia-dev/plugin-ffmpeg（1.1.0+），发送语音消息时可能失败；请在插件市场安装并启用 FFmpeg 插件。',
    )
  }

  if (config.listMode === 'image' && !services.puppeteer.isAvailable) {
    logger.warn(
      '当前已配置图片歌单模式，但未检测到 @luckylillia-dev/plugin-puppeteer 服务，请安装并启用后重试。',
    )
  }
}
