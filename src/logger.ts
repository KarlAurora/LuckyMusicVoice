import type { Context } from '@luckylillia-dev/plugin-sdk'
import type { MusicVoiceRuntimeState } from './state.js'
import type { PluginLogger } from './types.js'

function formatArg(arg: unknown): string {
  if (arg instanceof Error) {
    return arg.stack ? `${arg.message} (${arg.name})` : arg.message
  }
  if (typeof arg === 'string') {
    return arg
  }
  try {
    return JSON.stringify(arg)
  } catch {
    return String(arg)
  }
}

export function createPluginLogger(
  ctx: Context,
  state: MusicVoiceRuntimeState,
): PluginLogger {
  const logger = ctx.logger('music-voice')

  return {
    debug: (...args) => {
      if (!state.config.loggerinfo) return
      const text = args.map(formatArg).join(' ')
      state.recordLog('debug', text)
      logger.info(text)
    },
    info: (message, ...args) => {
      const text = args.length ? `${message} ${args.map(formatArg).join(' ')}` : message
      state.recordLog('info', text)
      logger.info(text)
    },
    warn: (message, error) => {
      const text = error === undefined ? message : `${message}: ${formatArg(error)}`
      state.recordLog('warn', text)
      if (error === undefined) {
        logger.warn(message)
        return
      }
      logger.warn(message, error)
    },
    error: (message, error) => {
      const text = error === undefined ? message : `${message}: ${formatArg(error)}`
      state.recordLog('error', text)
      if (error === undefined) {
        logger.error(message)
        return
      }
      logger.error(message, error)
    },
  }
}
