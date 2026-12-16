import type { Context } from '@luckylillia-dev/plugin-sdk'

import { registerMusicVoiceCommand, type CommandDependencies } from './command.js'
import { Config, normalizeConfig } from './config.js'
import { createPluginLogger } from './logger.js'
import { createMessageBehavior } from './message-behavior.js'
import { createMessages } from './messages.js'
import { warnMissingOptionalServices } from './services.js'
import { MusicVoiceRuntimeState } from './state.js'
import type { MusicVoiceConfig, MusicVoiceContext } from './types.js'
import { registerWebUIApi } from './webui-api.js'

export const name = 'music-voice'

export const inject = ['bots', 'commands', 'http', 'timer'] as const

export { Config, normalizeConfig }
export type { MusicVoiceConfig }

/**
 * Cordis / LuckyLilliaBot entry point for LuckyMusicVoice.
 * Registers the music search/playback command, live config hot-reload handler,
 * optional service diagnostics, and authenticated WebUI console API routes.
 */
export function apply(ctx: Context, rawConfig: Partial<MusicVoiceConfig> = {}): void {
  const musicCtx = ctx as MusicVoiceContext
  const state = new MusicVoiceRuntimeState(normalizeConfig(rawConfig))
  const logger = createPluginLogger(ctx, state)
  const commandDeps: CommandDependencies = {
    logger,
    messageBehavior: createMessageBehavior(() => state.config),
    messages: createMessages(() => state.config),
    state,
  }

  let commandHandle = registerMusicVoiceCommand(musicCtx, commandDeps)

  ctx.effect(() => () => {
    commandHandle.dispose()
  })

  ctx.on('internal/update', (nextConfig: Partial<MusicVoiceConfig>) => {
    const previousName = state.config.commandName
    const previousAlias = state.config.commandAlias
    state.updateConfig(normalizeConfig(nextConfig))

    if (state.config.commandName !== previousName || state.config.commandAlias !== previousAlias) {
      commandHandle.dispose()
      commandHandle = registerMusicVoiceCommand(musicCtx, commandDeps)
    }

    warnMissingOptionalServices(musicCtx, state.config, logger)
    logger.info('插件配置已热更新')
  })

  warnMissingOptionalServices(musicCtx, state.config, logger)
  registerWebUIApi(ctx, state, logger)

  logger.info(
    `LuckyMusicVoice 已启动（指令: ${state.config.commandName}, 歌单: ${state.config.listMode}, 发送: ${state.config.srcToWhat}）`,
  )
}
