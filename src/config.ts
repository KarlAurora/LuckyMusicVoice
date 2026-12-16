import { Schema } from '@luckylillia-dev/plugin-sdk'
import type { MusicVoiceConfig } from './types.js'

/** Minimum allowed value for positive integer config options. */
export const MIN_POSITIVE_INT = 1
/** Maximum number of tracks returned per search page. */
export const MAX_SEARCH_LIST_COUNT = 50
/** Default CSS foreground color for image song lists. */
export const DEFAULT_TEXT_COLOR = 'rgba(255, 255, 255, 1)'
/** Default CSS background color for image song lists. */
export const DEFAULT_BACKGROUND_COLOR = 'rgba(0, 0, 0, 1)'
/** Fallback custom Meting API endpoint when custom URL is blank. */
export const DEFAULT_CUSTOM_METING_API = 'https://api.qijieya.cn/meting/'

const COMMAND_ALIAS_SPLIT_REGEX = /[\s,，;；]+/

/** Preset Meting APIs verified to return full-length audio streams. */
export const PRESET_FULL_METING_APIS = [
  'https://music.duanjinglin.com/api',
  DEFAULT_CUSTOM_METING_API,
  'https://meting.naihee.com/api',
] as const

/** Preset Meting APIs limited to 30-second trial clips (enabled only when `allowTrialOnly` is true). */
export const PRESET_TRIAL_METING_APIS = [
  'https://met.liiiu.cn/meting/api',
  'https://api-meting.ontus.cn/api',
  'https://service.onlyzyx.com/meting-api/',
  'https://api.honmaple.com/meting',
  'https://meting-api.malinkang.com/api',
  'https://meting.api.cloudchewie.com/api',
  'https://api.moeyao.cn/meting/',
  'https://met.api.xiaoguan.fit/api',
  'https://metingapi.fluolab.cn/api',
] as const

const DEFAULT_CONFIG: MusicVoiceConfig = {
  commandName: 'music',
  commandAlias: '',
  generationTip: '生成语音中...',
  recallTargets: ['generationTip', 'songList'],
  silentMessages: [],
  waitForTimeout: 45,
  listMode: 'text',
  preferQQMarkdown: false,
  textChannel: DEFAULT_TEXT_COLOR,
  backgroundChannel: DEFAULT_BACKGROUND_COLOR,
  searchListCount: 20,
  nextPageCommand: '下一页',
  prevPageCommand: '上一页',
  exitCommandList: ['0', '不听了'],
  menuExitCommandTip: false,
  maxSongDuration: 30,
  enableRateLimit: false,
  rateLimitScope: 'user',
  rateLimitInterval: 60,
  type: 'apis',
  text: DEFAULT_CUSTOM_METING_API,
  allowTrialOnly: false,
  searchRequestMode: 'parallel',
  srcToWhat: 'audio',
  loggerinfo: false,
}

/** Schemastery configuration schema registered with LuckyLilliaBot. */
export const Config: Schema<MusicVoiceConfig> = Schema.object({
  // 基础设置
  commandName: Schema.string()
    .description('使用的指令名称')
    .default(DEFAULT_CONFIG.commandName),
  commandAlias: Schema.string()
    .description('指令别名（多个别名可用逗号或空格分隔，例如：点歌, 网易云）')
    .default(DEFAULT_CONFIG.commandAlias),
  generationTip: Schema.string()
    .description('生成语音时返回的文字提示内容（留空则不发送提示）')
    .default(DEFAULT_CONFIG.generationTip),
  recallTargets: Schema.array(
    Schema.union([
      Schema.const('generationTip').description('生成提示语（生成语音中...）'),
      Schema.const('songList').description('歌单消息'),
    ]),
  )
    .role('checkbox')
    .default([...DEFAULT_CONFIG.recallTargets])
    .description('勾选后会在流程结束时撤回对应消息'),
  silentMessages: Schema.array(
    Schema.union([
      Schema.const('promptTimeout').description('超时提示（输入超时，已取消点歌）'),
      Schema.const('exitPrompt').description('退出提示（已退出歌曲选择）'),
      Schema.const('invalidNumber').description('序号错误提示（输入序号错误，已退出歌曲选择）'),
      Schema.const('durationExceeded').description('时长超限提示（歌曲时长超出限制）'),
      Schema.const('getSongFailed').description('获取失败提示（获取歌曲失败，请稍后再试）'),
    ]),
  )
    .role('checkbox')
    .default([...DEFAULT_CONFIG.silentMessages])
    .description('勾选后不会发送对应提示消息'),
  waitForTimeout: Schema.natural()
    .min(MIN_POSITIVE_INT)
    .step(1)
    .description('等待用户选择歌曲序号的最长时间（秒）')
    .default(DEFAULT_CONFIG.waitForTimeout),

  // 歌单设置
  listMode: Schema.union([
    Schema.const('text').description('纯文本歌单'),
    Schema.const('image').description('图片歌单（需要 @luckylillia-dev/plugin-puppeteer 服务）'),
  ])
    .role('radio')
    .description('歌单发送模式')
    .default(DEFAULT_CONFIG.listMode),
  preferQQMarkdown: Schema.boolean()
    .description('是否在支持原生 Markdown 的 QQ 官方机器人平台优先发送原生 Markdown 歌单')
    .default(DEFAULT_CONFIG.preferQQMarkdown),
  textChannel: Schema.string()
    .description('图片歌单的文字颜色（CSS 颜色，例如 rgba(255, 255, 255, 1) 或 #ffffff）')
    .default(DEFAULT_CONFIG.textChannel),
  backgroundChannel: Schema.string()
    .description('图片歌单的背景颜色（CSS 颜色，例如 rgba(0, 0, 0, 1) 或 #111827）')
    .default(DEFAULT_CONFIG.backgroundChannel),

  // 进阶设置
  searchListCount: Schema.natural()
    .min(MIN_POSITIVE_INT)
    .max(MAX_SEARCH_LIST_COUNT)
    .step(1)
    .description('每页搜索结果列表数量')
    .default(DEFAULT_CONFIG.searchListCount),
  nextPageCommand: Schema.string()
    .description('翻页指令：下一页')
    .default(DEFAULT_CONFIG.nextPageCommand),
  prevPageCommand: Schema.string()
    .description('翻页指令：上一页')
    .default(DEFAULT_CONFIG.prevPageCommand),
  exitCommandList: Schema.array(Schema.string())
    .role('table')
    .description('退出选择指令列表')
    .default([...DEFAULT_CONFIG.exitCommandList]),
  menuExitCommandTip: Schema.boolean()
    .description('是否在歌单后面补充退出提示')
    .default(DEFAULT_CONFIG.menuExitCommandTip),
  maxSongDuration: Schema.natural()
    .min(MIN_POSITIVE_INT)
    .step(1)
    .description('歌曲最大时长（分钟）')
    .default(DEFAULT_CONFIG.maxSongDuration),

  // 频率限制
  enableRateLimit: Schema.boolean()
    .description('是否启用频率限制')
    .default(DEFAULT_CONFIG.enableRateLimit),
  rateLimitScope: Schema.union([
    Schema.const('user').description('按单个用户限制'),
    Schema.const('channel').description('按单个频道/群限制'),
    Schema.const('platform').description('按单个平台限制'),
  ])
    .description('频率限制范围（启用频率限制后生效）')
    .default(DEFAULT_CONFIG.rateLimitScope),
  rateLimitInterval: Schema.natural()
    .min(MIN_POSITIVE_INT)
    .step(1)
    .description('频率限制间隔（秒，启用频率限制后生效）')
    .default(DEFAULT_CONFIG.rateLimitInterval),

  // 请求设置
  type: Schema.union([
    Schema.const('apis').description('预设 Meting API 竞速'),
    Schema.const('custom').description('自定义 Meting API'),
  ])
    .description('获取音乐直链的后端模式')
    .default(DEFAULT_CONFIG.type),
  text: Schema.string()
    .default(DEFAULT_CONFIG.text)
    .description('自定义 Meting API 地址（选择“自定义 Meting API”时生效）')
    .role('link'),
  allowTrialOnly: Schema.boolean()
    .description('开启后预设模式仅使用只返回 30 秒试听版本的 API')
    .default(DEFAULT_CONFIG.allowTrialOnly),
  searchRequestMode: Schema.union([
    Schema.const('parallel').description('并行请求（直连 + 代理竞速）'),
    Schema.const('direct').description('直连（跟随 LLBot HTTP 代理设置）'),
    Schema.const('proxy').description('Apifox 中转代理'),
  ])
    .role('radio')
    .description('网易云搜索请求模式')
    .default(DEFAULT_CONFIG.searchRequestMode),

  // 调试与开发者选项
  srcToWhat: Schema.union([
    Schema.const('text').description('文本直链 h.text'),
    Schema.const('audio').description('语音（URL）h.audio'),
    Schema.const('audiobuffer').description('语音（Buffer 下载后发送）h.audio'),
    Schema.const('video').description('视频 h.video'),
    Schema.const('file').description('文件 h.file'),
  ])
    .role('radio')
    .default(DEFAULT_CONFIG.srcToWhat)
    .description('歌曲信息返回格式'),
  loggerinfo: Schema.boolean()
    .default(DEFAULT_CONFIG.loggerinfo)
    .description('调试日志模式（在日志与控制台输出详细调试信息）'),
})

function stripUndefinedFields(input?: Partial<MusicVoiceConfig>): Partial<MusicVoiceConfig> {
  if (!input) return {}
  const definedEntries: Partial<MusicVoiceConfig> = {}
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) {
      ;(definedEntries as Record<string, unknown>)[key] = value
    }
  }
  return definedEntries
}

/**
 * Normalizes a partial plugin config once at the entry/update boundary so downstream
 * modules can trust trimmed strings, non-empty defaults, and array invariants.
 */
export function normalizeConfig(input?: Partial<MusicVoiceConfig>): MusicVoiceConfig {
  const merged: MusicVoiceConfig = {
    ...DEFAULT_CONFIG,
    ...stripUndefinedFields(input),
  }

  return {
    ...merged,
    commandName: merged.commandName.trim() || DEFAULT_CONFIG.commandName,
    commandAlias: merged.commandAlias.trim(),
    generationTip: merged.generationTip.trim(),
    textChannel: merged.textChannel.trim() || DEFAULT_TEXT_COLOR,
    backgroundChannel: merged.backgroundChannel.trim() || DEFAULT_BACKGROUND_COLOR,
    nextPageCommand: merged.nextPageCommand.trim() || DEFAULT_CONFIG.nextPageCommand,
    prevPageCommand: merged.prevPageCommand.trim() || DEFAULT_CONFIG.prevPageCommand,
    text: merged.text.trim(),
    recallTargets: Array.isArray(input?.recallTargets)
      ? [...input.recallTargets]
      : [...DEFAULT_CONFIG.recallTargets],
    silentMessages: Array.isArray(input?.silentMessages)
      ? [...input.silentMessages]
      : [...DEFAULT_CONFIG.silentMessages],
    exitCommandList: Array.isArray(input?.exitCommandList)
      ? input.exitCommandList.map((entry) => String(entry).trim()).filter(Boolean)
      : [...DEFAULT_CONFIG.exitCommandList],
  }
}

/**
 * Splits a delimiter-separated alias string into unique command aliases,
 * excluding duplicates and the primary `commandName` (case-insensitively).
 */
export function parseCommandAliases(commandAlias: string, commandName: string): string[] {
  const seen = new Set<string>([commandName.toLowerCase()])
  const aliases: string[] = []
  for (const part of commandAlias.split(COMMAND_ALIAS_SPLIT_REGEX)) {
    const trimmed = part.trim()
    const normalizedKey = trimmed.toLowerCase()
    if (!trimmed || seen.has(normalizedKey)) continue
    seen.add(normalizedKey)
    aliases.push(trimmed)
  }
  return aliases
}
