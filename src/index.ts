import type { Context } from '@luckylillia-dev/plugin-sdk'

import { registerMusicVoiceCommand } from './command.js'
import { Config, normalizeConfig } from './config.js'
import { createPluginLogger } from './logger.js'
import { createMessageBehavior } from './message-behavior.js'
import { createMessages } from './messages.js'
import { MusicVoiceRuntimeState } from './state.js'
import type { MusicVoiceConfig, MusicVoiceContext } from './types.js'
import { registerWebUIApi } from './webui-api.js'

export const name = 'music-voice'

export const inject = ['bots', 'commands', 'http', 'timer'] as const

export { Config, normalizeConfig }
export type { MusicVoiceConfig }

export function apply(ctx: Context, rawConfig: Partial<MusicVoiceConfig> = {}): void {
  const musicCtx = ctx as MusicVoiceContext
  const state = new MusicVoiceRuntimeState(normalizeConfig(rawConfig))
  const logger = createPluginLogger(ctx, state)
  const messageBehavior = createMessageBehavior(() => state.config)
  const messages = createMessages(() => state.config)

  let commandHandle = registerMusicVoiceCommand(musicCtx, {
    logger,
    messageBehavior,
    messages,
    state,
  })

  ctx.on('internal/update', (nextConfig: Partial<MusicVoiceConfig>) => {
    const prevName = state.config.commandName
    const prevAlias = state.config.commandAlias
    state.updateConfig(normalizeConfig(nextConfig))
    if (state.config.commandName !== prevName || state.config.commandAlias !== prevAlias) {
      commandHandle.dispose()
      commandHandle = registerMusicVoiceCommand(musicCtx, {
        logger,
        messageBehavior,
        messages,
        state,
      })
    }
    logger.info('插件配置已热更新')
  })

  const ffmpeg = ctx.get('ffmpeg')
  if ((state.config.srcToWhat === 'audio' || state.config.srcToWhat === 'audiobuffer') && typeof ffmpeg?.silkVersion !== 'function') {
    logger.warn('未检测到支持 SILK 的 @luckylillia-dev/plugin-ffmpeg（1.1.0+），发送语音消息时可能失败；请在插件市场安装并启用 FFmpeg 插件。')
  }

  if (state.config.listMode === 'image' && !ctx.get('puppeteer')) {
    logger.warn('当前已配置图片歌单模式，但未检测到 @luckylillia-dev/plugin-puppeteer 服务，请安装并启用后重试。')
  }

  registerWebUIApi(ctx, state, logger)

  logger.info(
    `LuckyMusicVoice 已启动（指令: ${state.config.commandName}, 歌单: ${state.config.listMode}, 发送: ${state.config.srcToWhat}）`,
  )
}
