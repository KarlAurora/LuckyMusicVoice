import type { RuntimeConfig, SilentMessage } from './types.js'

export interface MusicVoiceMessages {
  nokeyword: () => string
  songlisterror: () => string
  invalidKeyword: () => string
  exitCommandTip: (commands: string) => string
  imageGenerationFailed: () => string
  imageListPrompt: (exitTip: string, timeoutSeconds: number) => string
  textListPrompt: (listText: string, exitTip: string, timeoutSeconds: number) => string
  promptTimeout: () => string
  exitPrompt: () => string
  invalidNumber: () => string
  durationExceeded: () => string
  getSongFailed: () => string
  noMoreSongs: () => string
  alreadyOnFirstPage: () => string
  rateLimitExceeded: (remainingSeconds: number) => string
  noticeByKey: (key: SilentMessage) => string
}

export function createMessages(getConfig: () => RuntimeConfig): MusicVoiceMessages {
  const noticeMap: Record<SilentMessage, () => string> = {
    promptTimeout: () => '输入超时，已取消点歌。',
    exitPrompt: () => '已退出歌曲选择。',
    invalidNumber: () => '序号输入错误，已退出歌曲选择。',
    durationExceeded: () => '歌曲持续时间超出限制。',
    getSongFailed: () => '获取歌曲失败，请稍后再试。',
  }

  return {
    nokeyword: () => {
      const cmd = getConfig().commandName || 'music'
      return `请输入歌曲相关信息。\n示例：/${cmd} 蔚蓝档案`
    },
    songlisterror: () => '无法获取歌曲列表，请稍后再试。',
    invalidKeyword: () => '无法获取歌曲列表，请尝试更换关键词。',
    exitCommandTip: (commands) => `退出选择请发送 [${commands}] 中的任意内容\n\n`,
    imageGenerationFailed: () => '生成图片歌单失败，请检查 puppeteer 服务是否正常。',
    imageListPrompt: (exitTip, timeoutSeconds) => `${exitTip}请在 ${timeoutSeconds} 秒内，\n输入歌曲对应的序号。`,
    textListPrompt: (listText, exitTip, timeoutSeconds) =>
      `${listText}\n\n${exitTip}请在 ${timeoutSeconds} 秒内，\n输入歌曲对应的序号。`,
    promptTimeout: noticeMap.promptTimeout,
    exitPrompt: noticeMap.exitPrompt,
    invalidNumber: noticeMap.invalidNumber,
    durationExceeded: noticeMap.durationExceeded,
    getSongFailed: noticeMap.getSongFailed,
    noMoreSongs: () => '没有更多歌曲了。',
    alreadyOnFirstPage: () => '已经是第一页了。',
    rateLimitExceeded: (remainingSeconds) => `操作过于频繁，请在 ${remainingSeconds} 秒后再试。`,
    noticeByKey: (key) => noticeMap[key](),
  }
}
