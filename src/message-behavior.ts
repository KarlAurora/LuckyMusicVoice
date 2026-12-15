import type { RecallTarget, RuntimeConfig, SilentMessage } from './types.js'

export interface MessageBehavior {
  shouldRecall: (target: RecallTarget) => boolean
  shouldSilence: (target: SilentMessage) => boolean
}

const DEFAULT_RECALL_TARGETS: RecallTarget[] = ['generationTip', 'songList']

export function createMessageBehavior(getConfig: () => RuntimeConfig): MessageBehavior {
  return {
    shouldRecall: (target) => {
      const targets = getConfig().recallTargets ?? DEFAULT_RECALL_TARGETS
      return targets.includes(target)
    },
    shouldSilence: (target) => {
      const silenced = getConfig().silentMessages ?? []
      return silenced.includes(target)
    },
  }
}
