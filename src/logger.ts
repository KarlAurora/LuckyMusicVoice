import type { Context } from '@luckylillia-dev/plugin-sdk'
import type { MusicVoiceRuntimeState } from './state.js'
import type { PluginLogger } from './types.js'

const LOGGER_SCOPE = 'music-voice'

function formatLogArgument(arg: unknown): string {
  if (arg instanceof Error) {
    return arg.name && arg.name !== 'Error' ? `${arg.name}: ${arg.message}` : arg.message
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

/**
 * Creates a scoped plugin logger that writes to both Cordis logs and the in-memory WebUI log ring buffer.
 */
export function createPluginLogger(
  ctx: Context,
  state: MusicVoiceRuntimeState,
): PluginLogger {
  const logger = ctx.logger(LOGGER_SCOPE)

  const recordAndEmitErrorLevel = (level: 'warn' | 'error', message: string, error?: unknown) => {
    const formatted = error === undefined ? message : `${message}: ${formatLogArgument(error)}`
    state.recordLog(level, formatted)
    if (error === undefined) {
      logger[level](message)
      return
    }
    logger[level](message, error)
  }

  return {
    debug: (...args) => {
      if (!state.config.loggerinfo) return
      const text = args.map(formatLogArgument).join(' ')
      state.recordLog('debug', text)
      // Emit via host INFO level so LLBot's default INFO log filter surfaces plugin debug traces.
      logger.info(text)
    },
    info: (message, ...args) => {
      const text = args.length ? `${message} ${args.map(formatLogArgument).join(' ')}` : message
      state.recordLog('info', text)
      logger.info(text)
    },
    warn: (message, error) => recordAndEmitErrorLevel('warn', message, error),
    error: (message, error) => recordAndEmitErrorLevel('error', message, error),
  }
}
