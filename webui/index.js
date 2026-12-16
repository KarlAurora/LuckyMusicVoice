// Plain ES module, no build step: React and the SDK come from the WebUI's import map.
import { createElement as h, useCallback, useEffect, useRef, useState } from 'react'
import {
  Icon,
  SchemaSettings,
  SelectInput,
  StatusNotice,
  usePluginContext,
} from '@luckylillia-dev/plugin-sdk/webui'

const API_BASE = '/api/lucky-music-voice'
const POLL_STATUS_MS = 8_000
const POLL_DASHBOARD_MS = 10_000
const MS_PER_SECOND = 1_000
const SECONDS_PER_MINUTE = 60
const EMPTY_DURATION_TEXT = '--:--'
const DEFAULT_PROBE_SONG_ID = '186016'
const CONSOLE_PAGE_ORDER = 55
const DASHBOARD_CARD_ORDER = 65

const API = {
  STATUS: `${API_BASE}/status`,
  HISTORY: `${API_BASE}/history`,
  HISTORY_CLEAR: `${API_BASE}/history/clear`,
  RATE_LIMIT_CLEAR: `${API_BASE}/rate-limit/clear`,
  LOGS: `${API_BASE}/logs`,
  LOGS_CLEAR: `${API_BASE}/logs/clear`,
  SEARCH: `${API_BASE}/search`,
  RESOLVE: `${API_BASE}/resolve`,
  PROBE_APIS: `${API_BASE}/probe-apis`,
  PREVIEW_IMAGE: `${API_BASE}/preview-image`,
  SEND_TEST: `${API_BASE}/send-test`,
}

const SEND_MODE_LABELS = {
  audio: '语音 (URL)',
  audiobuffer: '语音 (Buffer)',
  file: '文件',
  video: '视频',
  text: '纯文本直链',
}

const SEND_MODE_OPTIONS = [
  { value: 'audio', label: '语音 (URL) · h.audio' },
  { value: 'audiobuffer', label: '语音 (Buffer) · h.audio' },
  { value: 'file', label: '文件 · h.file' },
  { value: 'video', label: '视频 · h.video' },
  { value: 'text', label: '纯文本直链 · h.text' },
]

const SEARCH_MODE_OPTIONS = [
  { value: '', label: '跟随插件配置' },
  { value: 'parallel', label: '并行竞速（直连 + 代理）' },
  { value: 'direct', label: '仅直连（跟随 LLBot 代理）' },
  { value: 'proxy', label: '仅 Apifox 代理' },
]

const TABS = [
  { id: 'search', label: '搜歌试听与测试' },
  { id: 'probe', label: '音源节点测速' },
  { id: 'history', label: '点歌记录与冷却' },
  { id: 'logs', label: '运行日志' },
]

const SETTINGS_SECTIONS = [
  {
    title: '基础设置',
    description: '指令名称、别名、等待超时与自动撤回/静默策略',
    fields: [
      'commandName',
      'commandAlias',
      'generationTip',
      'recallTargets',
      'silentMessages',
      'waitForTimeout',
    ],
  },
  {
    title: '歌单设置',
    description: '文本歌单、Puppeteer 图片歌单配色及 QQ 官方原生 Markdown 歌单',
    fields: ['listMode', 'preferQQMarkdown', 'textChannel', 'backgroundChannel'],
  },
  {
    title: '进阶设置',
    description: '每页数量、翻页/退出关键词与最大歌曲时长',
    fields: [
      'searchListCount',
      'nextPageCommand',
      'prevPageCommand',
      'exitCommandList',
      'menuExitCommandTip',
      'maxSongDuration',
    ],
  },
  {
    title: '频率限制',
    description: '按用户、频道或平台控制点歌冷却间隔',
    fields: ['enableRateLimit', 'rateLimitScope', 'rateLimitInterval'],
  },
  {
    title: '请求与音源设置',
    description: '预设 Meting API 竞速、自定义后端、试听模式与网易云搜索方式',
    fields: ['type', 'text', 'allowTrialOnly', 'searchRequestMode'],
  },
  {
    title: '调试与开发者选项',
    description: '歌曲返回格式与详细调试日志',
    fields: ['srcToWhat', 'loggerinfo'],
    collapsed: true,
  },
]

const COLORS = {
  green: 'rgb(16,185,129)',
  greenBg: 'rgba(16,185,129,0.15)',
  amber: 'rgb(217,119,6)',
  amberBg: 'rgba(245,158,11,0.16)',
  red: 'rgb(239,68,68)',
  redBg: 'rgba(239,68,68,0.15)',
  blue: 'rgb(59,130,246)',
  blueBg: 'rgba(59,130,246,0.15)',
  purple: 'rgb(139,92,246)',
  purpleBg: 'rgba(139,92,246,0.15)',
  neutralBg: 'rgba(148,163,184,0.15)',
  border: 'var(--border-color, rgba(148,163,184,0.22))',
  surfaceSubtle: 'rgba(148,163,184,0.08)',
}

const PILL_TONE_PALETTES = {
  green: { bg: COLORS.greenBg, fg: COLORS.green },
  amber: { bg: COLORS.amberBg, fg: COLORS.amber },
  red: { bg: COLORS.redBg, fg: COLORS.red },
  blue: { bg: COLORS.blueBg, fg: COLORS.blue },
  purple: { bg: COLORS.purpleBg, fg: COLORS.purple },
  neutral: { bg: COLORS.neutralBg, fg: 'inherit' },
}

const STYLES = {
  card: { padding: 16, display: 'grid', gap: 12 },
  cardCompact: { padding: 16, display: 'grid', gap: 10 },
  headerCard: { padding: 18, display: 'grid', gap: 14 },
  metricTile: {
    padding: 12,
    borderRadius: 10,
    background: COLORS.surfaceSubtle,
    display: 'grid',
    gap: 6,
  },
  badgeRow: {
    display: 'flex',
    justifyContent: 'space-between',
    padding: '6px 10px',
    borderRadius: 8,
    background: COLORS.surfaceSubtle,
    fontSize: 12,
  },
  input: {
    width: '100%',
    padding: '8px 12px',
    borderRadius: 10,
    border: `1px solid ${COLORS.border}`,
    background: 'transparent',
    color: 'inherit',
    fontSize: 13,
    outline: 'none',
    boxSizing: 'border-box',
  },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: 13 },
  compactTable: { width: '100%', borderCollapse: 'collapse', fontSize: 12 },
  headerRow: { borderBottom: `1px solid ${COLORS.border}`, textAlign: 'left' },
  bodyRow: { borderBottom: `1px solid ${COLORS.border}` },
  cell: { padding: '8px 6px' },
  sectionTitle: { fontWeight: 600, fontSize: 14 },
  rowBetween: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
    flexWrap: 'wrap',
  },
  rowWrap: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  logBox: {
    margin: 0,
    padding: 12,
    borderRadius: 10,
    background: COLORS.surfaceSubtle,
    maxHeight: '55vh',
    overflow: 'auto',
    fontSize: 12,
    lineHeight: 1.55,
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-all',
  },
}

function getErrorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

function formatDuration(durationMs) {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return EMPTY_DURATION_TEXT
  const totalSeconds = Math.floor(durationMs / MS_PER_SECOND)
  const minutes = Math.floor(totalSeconds / SECONDS_PER_MINUTE)
  const seconds = totalSeconds % SECONDS_PER_MINUTE
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

function formatTime(timestamp) {
  if (!timestamp) return '-'
  return new Date(timestamp).toLocaleTimeString('zh-CN', { hour12: false })
}

function formatDateTime(timestamp) {
  if (!timestamp) return '-'
  return new Date(timestamp).toLocaleString('zh-CN', { hour12: false })
}

function formatTrackTitle(name, artists, separator = ' - ') {
  return artists ? `${name}${separator}${artists}` : name
}

function formatSendModeLabel(mode) {
  return SEND_MODE_LABELS[mode] || mode || '-'
}

function getServiceHealthFlags(status) {
  return {
    isSilkReady: Boolean(status?.services?.ffmpeg?.isSilkSupported),
    isPuppeteerReady: Boolean(status?.services?.puppeteer?.isAvailable),
  }
}

function renderApiTierPill(tier) {
  if (tier === 'custom') return h(Pill, { tone: 'purple' }, '自定义')
  if (tier === 'full') return h(Pill, { tone: 'blue' }, '完整音源')
  return h(Pill, { tone: 'amber' }, '30s 试听')
}

function Pill({ tone = 'neutral', children }) {
  const palette = PILL_TONE_PALETTES[tone] || PILL_TONE_PALETTES.neutral
  return h(
    'span',
    {
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        padding: '2px 9px',
        borderRadius: 999,
        fontSize: 12,
        fontWeight: 500,
        background: palette.bg,
        color: palette.fg,
        whiteSpace: 'nowrap',
      },
    },
    children,
  )
}

function HashLink({ page, className = 'btn-glass', children }) {
  const ctx = usePluginContext()
  const href = ctx.pageHref(page)
  return h(
    'a',
    {
      href,
      className,
      style: { textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 6 },
      onClick: (event) => {
        if (href && href.includes('#')) {
          event.preventDefault()
          window.location.hash = href.slice(href.indexOf('#'))
        }
      },
    },
    children,
  )
}

function StatusMetricTile({ label, children }) {
  return h(
    'div',
    { style: STYLES.metricTile },
    h('div', { className: 'text-theme-muted', style: { fontSize: 12 } }, label),
    children,
  )
}

function MetricBadgeListCard({ title, action, items, emptyText, renderRow }) {
  return h(
    'div',
    { className: 'glass-card', style: STYLES.cardCompact },
    h(
      'div',
      { style: STYLES.rowBetween },
      h('span', { style: STYLES.sectionTitle }, title),
      action || null,
    ),
    items.length > 0
      ? h('div', { style: { display: 'grid', gap: 6 } }, items.map(renderRow))
      : h('div', { className: 'text-theme-muted', style: { fontSize: 13 } }, emptyText),
  )
}

function useMusicStatus(intervalMs = POLL_STATUS_MS) {
  const ctx = usePluginContext()
  const [status, setStatus] = useState(null)
  const [error, setError] = useState(null)
  const isMountedRef = useRef(true)

  const refresh = useCallback(async () => {
    try {
      const snapshot = await ctx.api(API.STATUS)
      if (!isMountedRef.current) return
      setStatus(snapshot)
      setError(null)
    } catch (err) {
      if (!isMountedRef.current) return
      setError(getErrorMessage(err))
    }
  }, [ctx])

  useEffect(() => {
    isMountedRef.current = true
    void refresh()
    const timer = setInterval(() => void refresh(), intervalMs)
    return () => {
      isMountedRef.current = false
      clearInterval(timer)
    }
  }, [refresh, intervalMs])

  return { status, error, refresh }
}

function OverviewHeader({ status, onRefresh }) {
  const config = status?.config
  const services = status?.services
  const stats = status?.stats
  const { isSilkReady, isPuppeteerReady } = getServiceHealthFlags(status)
  const commandDisplay = config
    ? `/${config.commandName}${config.commandAlias ? ` (${config.commandAlias})` : ''}`
    : '-'

  return h(
    'div',
    { className: 'glass-card', style: STYLES.headerCard },
    h(
      'div',
      { style: STYLES.rowBetween },
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
        h(Icon, { name: 'music', size: 22 }),
        h(
          'div',
          null,
          h('div', { style: { fontSize: 16, fontWeight: 600 } }, 'LuckyMusicVoice · 语音点歌控制台'),
          h(
            'div',
            { className: 'text-theme-muted', style: { fontSize: 12 } },
            `指令 ${commandDisplay} · 歌单 ${config?.listMode === 'image' ? '图片' : '纯文本'}${config?.preferQQMarkdown ? ' + QQ Markdown' : ''} · 返回 ${formatSendModeLabel(config?.srcToWhat)}`,
          ),
        ),
      ),
      h(
        'div',
        { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
        h('button', { type: 'button', className: 'btn-glass', onClick: onRefresh }, '刷新状态'),
        h(HashLink, { page: 'settings', className: 'btn-primary' }, '打开设置'),
      ),
    ),
    h(
      'div',
      { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 } },
      h(
        StatusMetricTile,
        { label: 'FFmpeg / SILK 语音转码' },
        h(
          'div',
          { style: STYLES.rowWrap },
          h(Pill, { tone: isSilkReady ? 'green' : 'amber' }, isSilkReady ? 'SILK 就绪' : '未就绪'),
          h(
            'span',
            { style: { fontSize: 12 } },
            services?.ffmpeg?.silkVersion || (services?.ffmpeg?.isAvailable ? '旧版无 SILK' : '未安装'),
          ),
        ),
      ),
      h(
        StatusMetricTile,
        { label: 'Puppeteer 图片歌单' },
        h(
          'div',
          { style: STYLES.rowWrap },
          h(Pill, { tone: isPuppeteerReady ? 'green' : 'neutral' }, isPuppeteerReady ? '服务可用' : '未安装'),
          h(
            'span',
            { style: { fontSize: 12 } },
            isPuppeteerReady ? (services.puppeteer.isRunning ? '浏览器运行中' : '按需启动') : '可选',
          ),
        ),
      ),
      h(
        StatusMetricTile,
        { label: '点歌统计（本次运行）' },
        h(
          'div',
          { style: { fontSize: 14, fontWeight: 600 } },
          `${stats?.totalSuccess ?? 0} 成功 / ${stats?.totalErrors ?? 0} 失败`,
        ),
      ),
      h(
        StatusMetricTile,
        { label: '音源后端与在线账号' },
        h(
          'div',
          { style: STYLES.rowWrap },
          h(
            Pill,
            { tone: 'blue' },
            config?.type === 'custom' ? '自定义 API' : (config?.allowTrialOnly ? '预设试听' : '预设完整'),
          ),
          h('span', { style: { fontSize: 12 } }, `${status?.bots?.length ?? 0} 个 Bot`),
        ),
      ),
    ),
  )
}

function SearchToolbarCard({
  keyword,
  onKeywordChange,
  searchMode,
  onSearchModeChange,
  isSearching,
  isPreviewingImage,
  searchError,
  previewImageError,
  previewImageUrl,
  onSearch,
  onPreviewImage,
  onClosePreview,
}) {
  return h(
    'div',
    { className: 'glass-card', style: STYLES.card },
    h('div', { style: STYLES.sectionTitle }, '网易云搜歌 / 播客解析'),
    h(
      'form',
      {
        style: { display: 'grid', gridTemplateColumns: 'minmax(200px, 1fr) 210px auto auto', gap: 8, alignItems: 'center' },
        onSubmit: (event) => {
          event.preventDefault()
          void onSearch(1)
        },
      },
      h('input', {
        type: 'text',
        style: STYLES.input,
        placeholder: '输入歌名 / 歌手，或粘贴网易云播客链接 (https://music.163.com/dj?id=...)',
        value: keyword,
        onChange: (event) => onKeywordChange(event.target.value),
      }),
      h(SelectInput, {
        value: searchMode,
        options: SEARCH_MODE_OPTIONS,
        onChange: onSearchModeChange,
      }),
      h('button', { type: 'submit', className: 'btn-primary', disabled: isSearching }, isSearching ? '搜索中…' : '搜索'),
      h(
        'button',
        { type: 'button', className: 'btn-glass', disabled: isPreviewingImage, onClick: onPreviewImage },
        isPreviewingImage ? '渲染中…' : '预览图片歌单',
      ),
    ),
    searchError ? h('div', { style: { color: COLORS.red, fontSize: 12 } }, searchError) : null,
    previewImageError ? h('div', { style: { color: COLORS.amber, fontSize: 12 } }, previewImageError) : null,
    previewImageUrl
      ? h(
          'div',
          { style: { display: 'grid', gap: 8, padding: 12, borderRadius: 10, border: `1px solid ${COLORS.border}` } },
          h(
            'div',
            { style: STYLES.rowBetween },
            h('span', { style: { fontSize: 12, fontWeight: 600 } }, 'Puppeteer 图片歌单渲染预览'),
            h('button', { type: 'button', className: 'btn-glass', onClick: onClosePreview }, '收起预览'),
          ),
          h('img', {
            src: previewImageUrl,
            alt: '歌单图片预览',
            style: { maxWidth: '100%', maxHeight: 420, objectFit: 'contain', borderRadius: 8 },
          }),
        )
      : null,
  )
}

function AuditionPlayerCard({ audition, sendingId, onCopyUrl, onSend }) {
  return h(
    'div',
    { className: 'glass-card', style: STYLES.cardCompact },
    h('div', { style: STYLES.sectionTitle }, '音源试听'),
    audition
      ? h(
          'div',
          { style: { display: 'grid', gap: 8 } },
          h('div', { style: STYLES.sectionTitle }, formatTrackTitle(audition.name, audition.artists, ' — ')),
          h(
            'div',
            { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
            h(Pill, { tone: 'green' }, audition.providerLabel || '已解析'),
            audition.latencyMs ? h(Pill, { tone: 'blue' }, `${audition.latencyMs} ms`) : null,
            h('span', { className: 'text-theme-muted', style: { fontSize: 12 } }, `ID: ${audition.songId}`),
          ),
          h('audio', {
            key: audition.previewUrl,
            controls: true,
            src: audition.previewUrl,
            style: { width: '100%' },
          }),
          h(
            'div',
            { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
            h('button', { type: 'button', className: 'btn-glass', onClick: () => void onCopyUrl(audition.url) }, '复制直链'),
            h(
              'button',
              {
                type: 'button',
                className: 'btn-primary',
                disabled: sendingId === audition.songId,
                onClick: () => void onSend(audition),
              },
              sendingId === audition.songId ? '发送中…' : '发送到目标频道',
            ),
          ),
          h('div', { className: 'text-theme-muted', style: { fontSize: 11, wordBreak: 'break-all' } }, audition.url),
        )
      : h(
          'div',
          { className: 'text-theme-muted', style: { fontSize: 13 } },
          '搜索歌曲后点击任意条目的「试听」，即可通过后端代理安全播放并检查解析直链。',
        ),
  )
}

function TestDeliveryTargetCard({
  bots,
  targetBotSid,
  onTargetBotChange,
  targetChannelId,
  onTargetChannelChange,
  sendMode,
  onSendModeChange,
}) {
  const botOptions =
    bots.length > 0
      ? bots.map((bot) => ({ value: bot.sid, label: `${bot.platform} · ${bot.name || bot.selfId} (${bot.selfId})` }))
      : [{ value: '', label: '暂无在线 Bot' }]

  return h(
    'div',
    { className: 'glass-card', style: STYLES.cardCompact },
    h('div', { style: STYLES.sectionTitle }, '测试发送目标'),
    h(
      'div',
      { style: { display: 'grid', gap: 6 } },
      h('label', { className: 'text-theme-muted', style: { fontSize: 12 } }, '发送账号（Bot）'),
      h(SelectInput, {
        value: targetBotSid,
        options: botOptions,
        onChange: onTargetBotChange,
        disabled: bots.length === 0,
      }),
    ),
    h(
      'div',
      { style: { display: 'grid', gap: 6 } },
      h('label', { className: 'text-theme-muted', style: { fontSize: 12 } }, '目标群号 / 频道 ID（私聊可填 private:QQ号）'),
      h('input', {
        type: 'text',
        style: STYLES.input,
        placeholder: '例如 123456789 或 private:10001',
        value: targetChannelId,
        onChange: (event) => onTargetChannelChange(event.target.value),
      }),
    ),
    h(
      'div',
      { style: { display: 'grid', gap: 6 } },
      h('label', { className: 'text-theme-muted', style: { fontSize: 12 } }, '本次测试发送格式'),
      h(SelectInput, {
        value: sendMode,
        options: SEND_MODE_OPTIONS,
        onChange: onSendModeChange,
      }),
    ),
  )
}

function SongResultsTableCard({
  songs,
  page,
  startIndex,
  isSearching,
  resolvingId,
  sendingId,
  onPageChange,
  onPlaySong,
  onSendSong,
}) {
  if (songs.length === 0) return null

  return h(
    'div',
    { className: 'glass-card', style: STYLES.card },
    h(
      'div',
      { style: STYLES.rowBetween },
      h('div', { style: STYLES.sectionTitle }, `搜索结果 · 第 ${page} 页（共 ${songs.length} 首）`),
      h(
        'div',
        { style: { display: 'flex', gap: 8 } },
        h(
          'button',
          { type: 'button', className: 'btn-glass', disabled: isSearching || page <= 1, onClick: () => void onPageChange(page - 1) },
          '上一页',
        ),
        h(
          'button',
          { type: 'button', className: 'btn-glass', disabled: isSearching, onClick: () => void onPageChange(page + 1) },
          '下一页',
        ),
      ),
    ),
    h(
      'div',
      { style: { overflowX: 'auto' } },
      h(
        'table',
        { style: STYLES.table },
        h(
          'thead',
          null,
          h(
            'tr',
            { style: STYLES.headerRow },
            h('th', { style: { ...STYLES.cell, width: 48 } }, '#'),
            h('th', { style: STYLES.cell }, '歌曲'),
            h('th', { style: STYLES.cell }, '歌手'),
            h('th', { style: STYLES.cell }, '专辑'),
            h('th', { style: { ...STYLES.cell, width: 70 } }, '时长'),
            h('th', { style: { ...STYLES.cell, width: 160 } }, '操作'),
          ),
        ),
        h(
          'tbody',
          null,
          songs.map((song, index) =>
            h(
              'tr',
              { key: song.id, style: STYLES.bodyRow },
              h('td', { style: STYLES.cell }, startIndex + index + 1),
              h('td', { style: { ...STYLES.cell, fontWeight: 500 } }, song.name),
              h('td', { style: STYLES.cell }, song.artists || '-'),
              h('td', { className: 'text-theme-muted', style: STYLES.cell }, song.albumName || '-'),
              h('td', { className: 'text-theme-muted', style: STYLES.cell }, formatDuration(song.duration)),
              h(
                'td',
                { style: { ...STYLES.cell, display: 'flex', gap: 6, flexWrap: 'wrap' } },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'btn-glass',
                    disabled: resolvingId === song.id,
                    onClick: () => void onPlaySong(song),
                  },
                  resolvingId === song.id ? '解析中…' : '试听',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'btn-primary',
                    disabled: sendingId === song.id,
                    onClick: () => void onSendSong(song),
                  },
                  sendingId === song.id ? '发送中…' : '发送',
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  )
}

function SearchAndAuditionTab({ status, onSent }) {
  const ctx = usePluginContext()
  const [keyword, setKeyword] = useState('')
  const [searchMode, setSearchMode] = useState('')
  const [page, setPage] = useState(1)
  const [songs, setSongs] = useState([])
  const [startIndex, setStartIndex] = useState(0)
  const [isSearching, setIsSearching] = useState(false)
  const [searchError, setSearchError] = useState(null)

  const [resolvingId, setResolvingId] = useState(null)
  const [audition, setAudition] = useState(null)

  const [targetBotSid, setTargetBotSid] = useState('')
  const [targetChannelId, setTargetChannelId] = useState('')
  const [sendMode, setSendMode] = useState('audio')
  const [sendingId, setSendingId] = useState(null)

  const [isPreviewingImage, setIsPreviewingImage] = useState(false)
  const [previewImageUrl, setPreviewImageUrl] = useState(null)
  const [previewImageError, setPreviewImageError] = useState(null)

  const bots = status?.bots ?? []

  useEffect(() => {
    if (bots.length === 0) {
      if (targetBotSid) setTargetBotSid('')
      return
    }
    if (!bots.some((bot) => bot.sid === targetBotSid)) {
      setTargetBotSid(bots[0].sid)
    }
  }, [bots, targetBotSid])

  useEffect(() => {
    if (status?.config?.srcToWhat) {
      setSendMode(status.config.srcToWhat)
    }
  }, [status?.config?.srcToWhat])

  const runSearch = useCallback(
    async (targetPage = 1) => {
      const trimmedKeyword = keyword.trim()
      if (!trimmedKeyword) {
        ctx.toast('请输入歌名、歌手或网易云播客链接', 'warning')
        return
      }
      setIsSearching(true)
      setSearchError(null)
      setPreviewImageUrl(null)
      setPreviewImageError(null)
      try {
        const searchResult = await ctx.api(API.SEARCH, {
          method: 'POST',
          body: {
            keyword: trimmedKeyword,
            page: targetPage,
            limit: status?.config?.searchListCount,
            searchRequestMode: searchMode || undefined,
          },
        })

        if (searchResult.kind === 'podcast' && searchResult.podcast) {
          setSongs([])
          setPage(1)
          setAudition({
            songId: searchResult.podcast.songId,
            name: searchResult.podcast.title,
            artists: '网易云播客',
            url: searchResult.podcast.url,
            previewUrl: ctx.authUrl(searchResult.podcast.previewPath),
            providerLabel: searchResult.podcast.providerLabel,
            latencyMs: 0,
            podcastUrl: trimmedKeyword,
          })
          ctx.toast('已解析网易云播客音频，可直接试听或发送测试')
        } else {
          const nextSongs = searchResult.songs ?? []
          setSongs(nextSongs)
          setPage(searchResult.page ?? targetPage)
          setStartIndex(searchResult.startIndex ?? 0)
          if (!nextSongs.length) {
            setSearchError('未搜索到匹配歌曲，请尝试更换关键词或切换搜索请求模式。')
          }
        }
      } catch (err) {
        setSearchError(getErrorMessage(err))
      } finally {
        setIsSearching(false)
      }
    },
    [ctx, keyword, searchMode, status?.config?.searchListCount],
  )

  const resolveAndPlay = useCallback(
    async (song) => {
      setResolvingId(song.id)
      try {
        const resolvedAudio = await ctx.api(API.RESOLVE, {
          method: 'POST',
          body: { songId: song.id },
        })
        setAudition({
          songId: song.id,
          name: song.name,
          artists: song.artists,
          url: resolvedAudio.url,
          previewUrl: ctx.authUrl(resolvedAudio.previewPath),
          providerLabel: resolvedAudio.providerLabel,
          latencyMs: resolvedAudio.latencyMs,
        })
        ctx.toast(`音源解析成功（${resolvedAudio.providerLabel} · ${resolvedAudio.latencyMs}ms）`)
      } catch (err) {
        ctx.toast(`解析失败：${getErrorMessage(err)}`, 'error')
      } finally {
        setResolvingId(null)
      }
    },
    [ctx],
  )

  const copyAudioUrl = useCallback(
    async (url) => {
      if (!navigator.clipboard?.writeText) {
        ctx.toast('当前浏览器环境不支持自动复制（非 HTTPS），请手动选中下方直链复制', 'warning')
        return
      }
      try {
        await navigator.clipboard.writeText(url)
        ctx.toast('已复制音频直链')
      } catch (err) {
        ctx.toast(`复制失败：${getErrorMessage(err)}`, 'error')
      }
    },
    [ctx],
  )

  const sendTestSong = useCallback(
    async (trackTarget) => {
      if (!targetBotSid || !targetChannelId.trim()) {
        ctx.toast('请先在右侧/下方填写目标机器人与群号/频道 ID', 'warning')
        return
      }
      const targetId = trackTarget.songId ?? trackTarget.id
      setSendingId(targetId)
      try {
        const sendResult = await ctx.api(API.SEND_TEST, {
          method: 'POST',
          body: {
            botSid: targetBotSid,
            channelId: targetChannelId.trim(),
            songId: targetId,
            podcastUrl: trackTarget.podcastUrl,
            songName: trackTarget.name,
            artists: trackTarget.artists,
            mode: sendMode,
          },
        })
        ctx.toast(`已发送（${formatSendModeLabel(sendResult.mode)} · ${sendResult.latencyMs}ms）`)
        onSent?.()
      } catch (err) {
        ctx.toast(getErrorMessage(err), 'error')
      } finally {
        setSendingId(null)
      }
    },
    [ctx, targetBotSid, targetChannelId, sendMode, onSent],
  )

  const previewListImage = useCallback(async () => {
    setIsPreviewingImage(true)
    setPreviewImageError(null)
    try {
      const previewResult = await ctx.api(API.PREVIEW_IMAGE, {
        method: 'POST',
        body: {
          songs: songs.length > 0 ? songs : undefined,
          startIndex,
        },
      })
      setPreviewImageUrl(previewResult.dataUrl)
    } catch (err) {
      setPreviewImageUrl(null)
      setPreviewImageError(getErrorMessage(err))
    } finally {
      setIsPreviewingImage(false)
    }
  }, [ctx, songs, startIndex])

  return h(
    'div',
    { style: { display: 'grid', gap: 16 } },
    h(SearchToolbarCard, {
      keyword,
      onKeywordChange: setKeyword,
      searchMode,
      onSearchModeChange: setSearchMode,
      isSearching,
      isPreviewingImage,
      searchError,
      previewImageError,
      previewImageUrl,
      onSearch: runSearch,
      onPreviewImage: previewListImage,
      onClosePreview: () => setPreviewImageUrl(null),
    }),
    h(
      'div',
      { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 } },
      h(AuditionPlayerCard, {
        audition,
        sendingId,
        onCopyUrl: copyAudioUrl,
        onSend: sendTestSong,
      }),
      h(TestDeliveryTargetCard, {
        bots,
        targetBotSid,
        onTargetBotChange: setTargetBotSid,
        targetChannelId,
        onTargetChannelChange: setTargetChannelId,
        sendMode,
        onSendModeChange: setSendMode,
      }),
    ),
    h(SongResultsTableCard, {
      songs,
      page,
      startIndex,
      isSearching,
      resolvingId,
      sendingId,
      onPageChange: runSearch,
      onPlaySong: resolveAndPlay,
      onSendSong: sendTestSong,
    }),
  )
}

function ApiProbeTab() {
  const ctx = usePluginContext()
  const [songId, setSongId] = useState(DEFAULT_PROBE_SONG_ID)
  const [isProbing, setIsProbing] = useState(false)
  const [report, setReport] = useState(null)

  const runProbe = useCallback(async () => {
    setIsProbing(true)
    try {
      const parsedId = Number(songId)
      const probeReport = await ctx.api(API.PROBE_APIS, {
        method: 'POST',
        body: Number.isInteger(parsedId) && parsedId > 0 ? { songId: parsedId } : {},
      })
      setReport(probeReport)
      const results = probeReport.results ?? []
      const okCount = results.filter((probeItem) => probeItem.isOk).length
      ctx.toast(`测速完成：${okCount}/${results.length} 个节点可用`)
    } catch (err) {
      ctx.toast(`测速失败：${getErrorMessage(err)}`, 'error')
    } finally {
      setIsProbing(false)
    }
  }, [ctx, songId])

  return h(
    'div',
    { className: 'glass-card', style: { padding: 16, display: 'grid', gap: 14 } },
    h(
      'div',
      { style: STYLES.rowBetween },
      h(
        'div',
        null,
        h('div', { style: STYLES.sectionTitle }, 'Meting 音源节点并发测速'),
        h(
          'div',
          { className: 'text-theme-muted', style: { fontSize: 12 } },
          '检测预设完整音源、30s 试听音源及当前自定义 Meting API 的连通性与响应延迟',
        ),
      ),
      h(
        'div',
        { style: { display: 'flex', gap: 8, alignItems: 'center' } },
        h('input', {
          type: 'text',
          style: { ...STYLES.input, width: 140 },
          placeholder: '测试歌曲 ID',
          value: songId,
          onChange: (event) => setSongId(event.target.value),
        }),
        h(
          'button',
          { type: 'button', className: 'btn-primary', disabled: isProbing, onClick: runProbe },
          isProbing ? '探测中…' : '开始测速',
        ),
      ),
    ),
    report
      ? h(
          'div',
          { style: { overflowX: 'auto' } },
          h(
            'div',
            { className: 'text-theme-muted', style: { fontSize: 12, marginBottom: 8 } },
            `测试曲目 ID: ${report.songId} · 探测时间: ${formatDateTime(report.probedAt)}`,
          ),
          h(
            'table',
            { style: STYLES.table },
            h(
              'thead',
              null,
              h(
                'tr',
                { style: STYLES.headerRow },
                h('th', { style: STYLES.cell }, '类型'),
                h('th', { style: STYLES.cell }, 'API 地址'),
                h('th', { style: { ...STYLES.cell, width: 90 } }, '状态'),
                h('th', { style: { ...STYLES.cell, width: 90 } }, '耗时'),
                h('th', { style: STYLES.cell }, '结果 / 错误信息'),
              ),
            ),
            h(
              'tbody',
              null,
              (report.results ?? []).map((probeItem) =>
                h(
                  'tr',
                  { key: `${probeItem.tier}-${probeItem.api}`, style: STYLES.bodyRow },
                  h('td', { style: STYLES.cell }, renderApiTierPill(probeItem.tier)),
                  h('td', { style: { ...STYLES.cell, wordBreak: 'break-all' } }, probeItem.api),
                  h(
                    'td',
                    { style: STYLES.cell },
                    h(Pill, { tone: probeItem.isOk ? 'green' : 'red' }, probeItem.isOk ? '可用' : '失败'),
                  ),
                  h('td', { style: STYLES.cell }, `${probeItem.latencyMs} ms`),
                  h(
                    'td',
                    {
                      className: 'text-theme-muted',
                      style: { ...STYLES.cell, fontSize: 12, wordBreak: 'break-all' },
                    },
                    probeItem.isOk
                      ? (probeItem.contentType || probeItem.resolvedUrl || 'OK')
                      : (probeItem.error || '未知错误'),
                  ),
                ),
              ),
            ),
          ),
        )
      : h('div', { className: 'text-theme-muted', style: { fontSize: 13 } }, '点击「开始测速」检查各个 Meting API 节点的可用状态。'),
  )
}

function RequestHistoryTableCard({ entries, isLoading, onRefresh, onClear }) {
  let bodyContent
  if (isLoading) {
    bodyContent = h('div', { className: 'text-theme-muted', style: { fontSize: 13 } }, '加载中…')
  } else if (entries.length === 0) {
    bodyContent = h('div', { className: 'text-theme-muted', style: { fontSize: 13 } }, '暂无点歌记录。')
  } else {
    bodyContent = h(
      'div',
      { style: { overflowX: 'auto' } },
      h(
        'table',
        { style: STYLES.compactTable },
        h(
          'thead',
          null,
          h(
            'tr',
            { style: STYLES.headerRow },
            h('th', { style: STYLES.cell }, '时间'),
            h('th', { style: STYLES.cell }, '来源 / 平台'),
            h('th', { style: STYLES.cell }, '歌曲 / 关键词'),
            h('th', { style: STYLES.cell }, '格式'),
            h('th', { style: STYLES.cell }, '音源节点'),
            h('th', { style: STYLES.cell }, '耗时'),
            h('th', { style: STYLES.cell }, '结果'),
          ),
        ),
        h(
          'tbody',
          null,
          entries.map((entry) =>
            h(
              'tr',
              { key: entry.id, style: STYLES.bodyRow },
              h('td', { style: { ...STYLES.cell, whiteSpace: 'nowrap' } }, formatTime(entry.timestamp)),
              h(
                'td',
                { style: STYLES.cell },
                h(
                  Pill,
                  { tone: entry.source === 'webui' ? 'purple' : 'blue' },
                  `${entry.source === 'webui' ? '控制台' : '聊天'} · ${entry.platform}`,
                ),
              ),
              h(
                'td',
                { style: STYLES.cell },
                entry.songName ? formatTrackTitle(entry.songName, entry.artists) : entry.keyword,
              ),
              h('td', { style: STYLES.cell }, formatSendModeLabel(entry.deliveryMode)),
              h('td', { className: 'text-theme-muted', style: STYLES.cell }, entry.providerLabel || '-'),
              h('td', { style: { ...STYLES.cell, whiteSpace: 'nowrap' } }, `${entry.latencyMs} ms`),
              h(
                'td',
                { style: STYLES.cell },
                entry.status === 'ok'
                  ? h(Pill, { tone: 'green' }, '成功')
                  : h('span', { style: { color: COLORS.red } }, entry.error || '失败'),
              ),
            ),
          ),
        ),
      ),
    )
  }

  return h(
    'div',
    { className: 'glass-card', style: STYLES.card },
    h(
      'div',
      { style: STYLES.rowBetween },
      h('span', { style: STYLES.sectionTitle }, `最近点歌记录 (${entries.length})`),
      h(
        'div',
        { style: { display: 'flex', gap: 8 } },
        h('button', { type: 'button', className: 'btn-glass', onClick: onRefresh }, '刷新'),
        h('button', { type: 'button', className: 'btn-glass', onClick: onClear }, '清空记录'),
      ),
    ),
    bodyContent,
  )
}

function HistoryAndRateLimitTab({ refreshTrigger }) {
  const ctx = usePluginContext()
  const [historyData, setHistoryData] = useState({ history: [], rateLimits: [], apiHits: [] })
  const [isLoading, setIsLoading] = useState(true)

  const loadHistoryData = useCallback(async () => {
    try {
      const historySnapshot = await ctx.api(API.HISTORY)
      setHistoryData(historySnapshot)
    } catch (err) {
      ctx.toast(`加载记录失败：${getErrorMessage(err)}`, 'error')
    } finally {
      setIsLoading(false)
    }
  }, [ctx])

  useEffect(() => {
    void loadHistoryData()
  }, [loadHistoryData, refreshTrigger])

  const clearHistory = async () => {
    try {
      await ctx.api(API.HISTORY_CLEAR, { method: 'POST' })
      ctx.toast('已清空点歌历史')
      await loadHistoryData()
    } catch (err) {
      ctx.toast(`清空历史失败：${getErrorMessage(err)}`, 'error')
    }
  }

  const clearRateLimits = async () => {
    try {
      const clearResult = await ctx.api(API.RATE_LIMIT_CLEAR, { method: 'POST' })
      ctx.toast(`已清除 ${clearResult.clearedCount ?? 0} 条冷却记录`)
      await loadHistoryData()
    } catch (err) {
      ctx.toast(`清空冷却失败：${getErrorMessage(err)}`, 'error')
    }
  }

  return h(
    'div',
    { style: { display: 'grid', gap: 16 } },
    h(
      'div',
      { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16 } },
      h(MetricBadgeListCard, {
        title: `活跃频率限制 (${historyData.rateLimits.length})`,
        action: h('button', { type: 'button', className: 'btn-glass', onClick: clearRateLimits }, '清空冷却'),
        items: historyData.rateLimits,
        emptyText: '当前无冷却中的对象。',
        renderRow: (rateLimit) =>
          h(
            'div',
            { key: rateLimit.key, style: STYLES.badgeRow },
            h('span', null, rateLimit.key),
            h(Pill, { tone: 'amber' }, `剩余 ${rateLimit.remainingSeconds}s`),
          ),
      }),
      h(MetricBadgeListCard, {
        title: '音源命中统计',
        items: historyData.apiHits,
        emptyText: '暂无命中统计数据。',
        renderRow: (hit) =>
          h(
            'div',
            { key: hit.label, style: STYLES.badgeRow },
            h('span', null, hit.label),
            h(Pill, { tone: 'green' }, `${hit.successCount} 次`),
          ),
      }),
    ),
    h(RequestHistoryTableCard, {
      entries: historyData.history,
      isLoading,
      onRefresh: loadHistoryData,
      onClear: clearHistory,
    }),
  )
}

function LogsTab() {
  const ctx = usePluginContext()
  const [logs, setLogs] = useState([])

  const loadLogs = useCallback(async () => {
    try {
      const logsPayload = await ctx.api(API.LOGS)
      setLogs(logsPayload.logs ?? [])
    } catch (err) {
      ctx.toast(`读取日志失败：${getErrorMessage(err)}`, 'error')
    }
  }, [ctx])

  useEffect(() => {
    void loadLogs()
  }, [loadLogs])

  const clearLogs = async () => {
    try {
      await ctx.api(API.LOGS_CLEAR, { method: 'POST' })
      setLogs([])
      ctx.toast('已清空运行日志')
    } catch (err) {
      ctx.toast(`清空日志失败：${getErrorMessage(err)}`, 'error')
    }
  }

  return h(
    'div',
    { className: 'glass-card', style: STYLES.card },
    h(
      'div',
      { style: STYLES.rowBetween },
      h('span', { style: STYLES.sectionTitle }, `插件运行日志 (${logs.length})`),
      h(
        'div',
        { style: { display: 'flex', gap: 8 } },
        h('button', { type: 'button', className: 'btn-glass', onClick: loadLogs }, '刷新'),
        h('button', { type: 'button', className: 'btn-glass', onClick: clearLogs }, '清空'),
      ),
    ),
    h(
      'pre',
      { style: STYLES.logBox },
      logs.length > 0
        ? logs
            .map((entry) => `[${formatTime(entry.timestamp)}] [${entry.level.toUpperCase()}] ${entry.message}`)
            .join('\n')
        : '暂无日志（可在设置中开启「调试日志模式」查看详细请求与竞速过程）。',
    ),
  )
}

function MusicVoiceConsolePage() {
  const { status, error, refresh } = useMusicStatus(POLL_STATUS_MS)
  const [activeTab, setActiveTab] = useState('search')
  const [historyTick, setHistoryTick] = useState(0)

  const { isSilkReady, isPuppeteerReady } = getServiceHealthFlags(status)
  const shouldWarnMissingSilk =
    Boolean(status) &&
    (status.config.srcToWhat === 'audio' || status.config.srcToWhat === 'audiobuffer') &&
    !isSilkReady
  const shouldWarnMissingPuppeteer =
    Boolean(status) && status.config.listMode === 'image' && !isPuppeteerReady

  return h(
    'div',
    { style: { display: 'grid', gap: 16 } },
    error ? h(StatusNotice, null, `连接语音点歌插件后端失败：${error}`) : null,
    shouldWarnMissingSilk
      ? h(
          StatusNotice,
          null,
          '当前发送模式为语音，但未检测到支持 SILK 的 @luckylillia-dev/plugin-ffmpeg（1.1.0+），请安装并启用 FFmpeg 插件。',
        )
      : null,
    shouldWarnMissingPuppeteer
      ? h(
          StatusNotice,
          { action: '修改设置', page: 'settings' },
          '当前已选择图片歌单模式，但未检测到 @luckylillia-dev/plugin-puppeteer 服务，请安装 Puppeteer 插件或切回纯文本歌单。',
        )
      : null,
    h(OverviewHeader, { status, onRefresh: refresh }),
    h(
      'div',
      { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
      TABS.map((tab) =>
        h(
          'button',
          {
            key: tab.id,
            type: 'button',
            className: activeTab === tab.id ? 'btn-primary' : 'btn-glass',
            onClick: () => setActiveTab(tab.id),
          },
          tab.label,
        ),
      ),
    ),
    activeTab === 'search'
      ? h(SearchAndAuditionTab, {
          status,
          onSent: () => {
            setHistoryTick((tick) => tick + 1)
            void refresh()
          },
        })
      : null,
    activeTab === 'probe' ? h(ApiProbeTab) : null,
    activeTab === 'history' ? h(HistoryAndRateLimitTab, { refreshTrigger: historyTick }) : null,
    activeTab === 'logs' ? h(LogsTab) : null,
  )
}

function MusicVoiceSettingsPage() {
  return h(SchemaSettings, {
    sections: SETTINGS_SECTIONS,
  })
}

function MusicVoiceDashboardCard() {
  const { status, error } = useMusicStatus(POLL_DASHBOARD_MS)

  if (error) {
    return h('div', { className: 'text-theme-muted', style: { fontSize: 13 } }, `状态获取失败：${error}`)
  }
  if (!status) {
    return h('div', { className: 'text-theme-muted', style: { fontSize: 13 } }, '加载中…')
  }

  const { isSilkReady, isPuppeteerReady } = getServiceHealthFlags(status)

  return h(
    'div',
    { style: { display: 'grid', gap: 10, fontSize: 13 } },
    h(
      'div',
      { style: STYLES.rowWrap },
      h(Pill, { tone: isSilkReady ? 'green' : 'amber' }, isSilkReady ? 'SILK 就绪' : '缺少 FFmpeg SILK'),
      h(Pill, { tone: isPuppeteerReady ? 'blue' : 'neutral' }, isPuppeteerReady ? 'Puppeteer 可用' : '纯文本歌单'),
    ),
    h(
      'div',
      { className: 'text-theme-muted', style: { fontSize: 12 } },
      `指令 /${status.config.commandName} · 发送 ${formatSendModeLabel(status.config.srcToWhat)} · 已成功点歌 ${status.stats.totalSuccess} 次`,
    ),
    h(
      'div',
      { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
      h(HashLink, { page: 'console', className: 'btn-primary' }, '打开控制台'),
      h(HashLink, { page: 'settings', className: 'btn-glass' }, '插件设置'),
    ),
  )
}

/** @param {import('@luckylillia-dev/plugin-sdk/webui').WebUIContext} ctx */
export default function apply(ctx) {
  ctx.page({
    id: 'console',
    title: '语音点歌',
    icon: 'music',
    order: CONSOLE_PAGE_ORDER,
    component: MusicVoiceConsolePage,
  })
  ctx.page({
    id: 'settings',
    title: '语音点歌设置',
    icon: 'settings',
    component: MusicVoiceSettingsPage,
    settings: true,
  })
  ctx.slot('dashboard.cards', {
    id: 'music-voice-status',
    title: '语音点歌',
    icon: 'music',
    size: 'normal',
    order: DASHBOARD_CARD_ORDER,
    component: MusicVoiceDashboardCard,
  })
}
