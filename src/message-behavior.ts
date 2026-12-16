import type { MusicVoiceConfig, RecallTarget, SilentMessage } from './types.js'

/** Runtime policy helper for message recall and notice silencing rules. */
export interface MessageBehavior {
  shouldRecall: (target: RecallTarget) => boolean
  shouldSilence: (target: SilentMessage) => boolean
}

/**
 * Creates dynamic recall/silence policy checks backed by the live normalized plugin config.
 */
export function createMessageBehavior(getConfig: () => MusicVoiceConfig): MessageBehavior {
  return {
    shouldRecall: (target) => getConfig().recallTargets.includes(target),
    shouldSilence: (target) => getConfig().silentMessages.includes(target),
  }
}
