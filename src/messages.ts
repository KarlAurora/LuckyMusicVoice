import type { MusicVoiceConfig, SilentMessage } from './types.js'

const SILENT_NOTICE_TEXTS: Record<SilentMessage, string> = {
  promptTimeout: '输入超时，已取消点歌。',
  exitPrompt: '已退出歌曲选择。',
  invalidNumber: '序号输入错误，已退出歌曲选择。',
  durationExceeded: '歌曲持续时间超出限制。',
  getSongFailed: '获取歌曲失败，请稍后再试。',
}

const STATIC_PROMPT_TEXTS = {
  songListError: '无法获取歌曲列表，请稍后再试。',
  invalidKeyword: '无法获取歌曲列表，请尝试更换关键词。',
  imageGenerationFailed: '生成图片歌单失败，请检查 puppeteer 服务是否正常。',
  noMoreSongs: '没有更多歌曲了。',
  alreadyOnFirstPage: '已经是第一页了。',
} as const

/** Localized chat reply templates bound to the live plugin configuration. */
export interface MusicVoiceMessages {
  formatMissingKeywordHelp: () => string
  getSongListErrorText: () => string
  getInvalidKeywordText: () => string
  formatExitCommandTip: (commands: string) => string
  getImageGenerationFailedText: () => string
  formatImageListPrompt: (exitTip: string, timeoutSeconds: number) => string
  formatTextListPrompt: (listText: string, exitTip: string, timeoutSeconds: number) => string
  getNoMoreSongsText: () => string
  getAlreadyOnFirstPageText: () => string
  formatRateLimitNotice: (remainingSeconds: number) => string
  getSilentNoticeText: (key: SilentMessage) => string
}

/**
 * Creates message template formatters backed by the current normalized plugin config.
 */
export function createMessages(getConfig: () => MusicVoiceConfig): MusicVoiceMessages {
  return {
    formatMissingKeywordHelp: () =>
      `请输入歌曲相关信息。\n示例：/${getConfig().commandName} 蔚蓝档案`,
    getSongListErrorText: () => STATIC_PROMPT_TEXTS.songListError,
    getInvalidKeywordText: () => STATIC_PROMPT_TEXTS.invalidKeyword,
    formatExitCommandTip: (commands) => `退出选择请发送 [${commands}] 中的任意内容\n\n`,
    getImageGenerationFailedText: () => STATIC_PROMPT_TEXTS.imageGenerationFailed,
    formatImageListPrompt: (exitTip, timeoutSeconds) =>
      `${exitTip}请在 ${timeoutSeconds} 秒内，\n输入歌曲对应的序号。`,
    formatTextListPrompt: (listText, exitTip, timeoutSeconds) =>
      `${listText}\n\n${exitTip}请在 ${timeoutSeconds} 秒内，\n输入歌曲对应的序号。`,
    getNoMoreSongsText: () => STATIC_PROMPT_TEXTS.noMoreSongs,
    getAlreadyOnFirstPageText: () => STATIC_PROMPT_TEXTS.alreadyOnFirstPage,
    formatRateLimitNotice: (remainingSeconds) =>
      `操作过于频繁，请在 ${remainingSeconds} 秒后再试。`,
    getSilentNoticeText: (key) => SILENT_NOTICE_TEXTS[key],
  }
}
