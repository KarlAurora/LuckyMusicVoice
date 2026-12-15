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
const POLL_STATUS_MS = 8000
const POLL_DASHBOARD_MS = 10000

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

const INPUT_STYLE = {
  width: '100%',
  padding: '8px 12px',
  borderRadius: 10,
  border: `1px solid ${COLORS.border}`,
  background: 'transparent',
  color: 'inherit',
  fontSize: 13,
  outline: 'none',
  boxSizing: 'border-box',
}

function getErr(err) {
  return err instanceof Error ? err.message : String(err)
}

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '--:--'
  const totalSec = Math.floor(ms / 1000)
  const min = Math.floor(totalSec / 60)
  const sec = totalSec % 60
  return `${min}:${String(sec).padStart(2, '0')}`
}

function formatTime(ts) {
  if (!ts) return '-'
  const d = new Date(ts)
  return d.toLocaleTimeString('zh-CN', { hour12: false })
}

function formatDateTime(ts) {
  if (!ts) return '-'
  const d = new Date(ts)
  return d.toLocaleString('zh-CN', { hour12: false })
}

function Pill({ tone = 'neutral', children }) {
  const palette = {
    green: { bg: COLORS.greenBg, fg: COLORS.green },
    amber: { bg: COLORS.amberBg, fg: COLORS.amber },
    red: { bg: COLORS.redBg, fg: COLORS.red },
    blue: { bg: COLORS.blueBg, fg: COLORS.blue },
    purple: { bg: COLORS.purpleBg, fg: COLORS.purple },
    neutral: { bg: COLORS.neutralBg, fg: 'inherit' },
  }[tone] || { bg: COLORS.neutralBg, fg: 'inherit' }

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

function useMusicStatus(intervalMs = POLL_STATUS_MS) {
  const ctx = usePluginContext()
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(true)
  const mounted = useRef(true)

  const refresh = useCallback(async () => {
    try {
      const res = await ctx.api(API.STATUS)
      if (!mounted.current) return
      setData(res)
      setError(null)
    } catch (err) {
      if (!mounted.current) return
      setError(getErr(err))
    } finally {
      if (mounted.current) setLoading(false)
    }
  }, [ctx])

  useEffect(() => {
    mounted.current = true
    void refresh()
    const timer = setInterval(() => void refresh(), intervalMs)
    return () => {
      mounted.current = false
      clearInterval(timer)
    }
  }, [refresh, intervalMs])

  return { data, error, loading, refresh }
}

function OverviewHeader({ status, onRefresh }) {
  const cfg = status?.config
  const services = status?.services
  const stats = status?.stats

  const silkReady = Boolean(services?.ffmpeg?.silkSupported)
  const puppeteerReady = Boolean(services?.puppeteer?.available)
  const cmdDisplay = cfg ? `/${cfg.commandName}${cfg.commandAlias ? ` (${cfg.commandAlias})` : ''}` : '-'

  return h(
    'div',
    { className: 'glass-card', style: { padding: 18, display: 'grid', gap: 14 } },
    h(
      'div',
      { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' } },
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
        h(Icon, { name: 'music', size: 22 }),
        h('div', null,
          h('div', { style: { fontSize: 16, fontWeight: 600 } }, 'LuckyMusicVoice · 语音点歌控制台'),
          h('div', { className: 'text-theme-muted', style: { fontSize: 12 } },
            `指令 ${cmdDisplay} · 歌单 ${cfg?.listMode === 'image' ? '图片' : '纯文本'}${cfg?.preferQQMarkdown ? ' + QQ Markdown' : ''} · 返回 ${SEND_MODE_LABELS[cfg?.srcToWhat] || cfg?.srcToWhat || '-'}`,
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
        'div',
        { style: { padding: 12, borderRadius: 10, background: COLORS.surfaceSubtle, display: 'grid', gap: 6 } },
        h('div', { className: 'text-theme-muted', style: { fontSize: 12 } }, 'FFmpeg / SILK 语音转码'),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
          h(Pill, { tone: silkReady ? 'green' : 'amber' }, silkReady ? 'SILK 就绪' : '未就绪'),
          h('span', { style: { fontSize: 12 } }, services?.ffmpeg?.silkVersion || (services?.ffmpeg?.available ? '旧版无 SILK' : '未安装')),
        ),
      ),
      h(
        'div',
        { style: { padding: 12, borderRadius: 10, background: COLORS.surfaceSubtle, display: 'grid', gap: 6 } },
        h('div', { className: 'text-theme-muted', style: { fontSize: 12 } }, 'Puppeteer 图片歌单'),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
          h(Pill, { tone: puppeteerReady ? 'green' : 'neutral' }, puppeteerReady ? '服务可用' : '未安装'),
          h('span', { style: { fontSize: 12 } }, puppeteerReady ? (services.puppeteer.running ? '浏览器运行中' : '按需启动') : '可选'),
        ),
      ),
      h(
        'div',
        { style: { padding: 12, borderRadius: 10, background: COLORS.surfaceSubtle, display: 'grid', gap: 6 } },
        h('div', { className: 'text-theme-muted', style: { fontSize: 12 } }, '点歌统计（本次运行）'),
        h('div', { style: { fontSize: 14, fontWeight: 600 } },
          `${stats?.totalSuccess ?? 0} 成功 / ${stats?.totalErrors ?? 0} 失败`,
        ),
      ),
      h(
        'div',
        { style: { padding: 12, borderRadius: 10, background: COLORS.surfaceSubtle, display: 'grid', gap: 6 } },
        h('div', { className: 'text-theme-muted', style: { fontSize: 12 } }, '音源后端与在线账号'),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
          h(Pill, { tone: 'blue' }, cfg?.type === 'custom' ? '自定义 API' : (cfg?.allowTrialOnly ? '预设试听' : '预设完整')),
          h('span', { style: { fontSize: 12 } }, `${status?.bots?.length ?? 0} 个 Bot`),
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
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState(null)

  const [resolvingId, setResolvingId] = useState(null)
  const [audition, setAudition] = useState(null)

  const [targetBotSid, setTargetBotSid] = useState('')
  const [targetChannelId, setTargetChannelId] = useState('')
  const [sendMode, setSendMode] = useState('audio')
  const [sendingId, setSendingId] = useState(null)

  const [previewingImage, setPreviewingImage] = useState(false)
  const [previewImageUrl, setPreviewImageUrl] = useState(null)
  const [previewImageError, setPreviewImageError] = useState(null)

  const bots = status?.bots ?? []

  useEffect(() => {
    if (!targetBotSid && bots.length > 0) {
      setTargetBotSid(bots[0].sid)
    }
  }, [bots, targetBotSid])

  useEffect(() => {
    if (status?.config?.srcToWhat) {
      setSendMode(status.config.srcToWhat)
    }
  }, [status?.config?.srcToWhat])

  const runSearch = useCallback(async (targetPage = 1) => {
    const trimmed = keyword.trim()
    if (!trimmed) {
      ctx.toast('请输入歌名、歌手或网易云播客链接', 'warning')
      return
    }
    setSearching(true)
    setSearchError(null)
    try {
      const res = await ctx.api(API.SEARCH, {
        method: 'POST',
        body: {
          keyword: trimmed,
          page: targetPage,
          limit: status?.config?.searchListCount ?? 20,
          searchRequestMode: searchMode || undefined,
        },
      })

      if (res.kind === 'podcast' && res.podcast) {
        setSongs([])
        setPage(1)
        setAudition({
          songId: res.podcast.songId,
          name: res.podcast.title,
          artists: '网易云播客',
          url: res.podcast.url,
          previewUrl: ctx.authUrl(res.podcast.previewPath),
          providerLabel: res.podcast.providerLabel,
          latencyMs: 0,
          podcastUrl: trimmed,
        })
        ctx.toast('已解析网易云播客音频，可直接试听或发送测试')
      } else {
        setSongs(res.songs ?? [])
        setPage(res.page ?? targetPage)
        setStartIndex(res.startIndex ?? 0)
        if (!res.songs?.length) {
          setSearchError('未搜索到匹配歌曲，请尝试更换关键词或切换搜索请求模式。')
        }
      }
    } catch (err) {
      setSearchError(getErr(err))
    } finally {
      setSearching(false)
    }
  }, [ctx, keyword, searchMode, status?.config?.searchListCount])

  const resolveAndPlay = useCallback(async (song) => {
    setResolvingId(song.id)
    try {
      const res = await ctx.api(API.RESOLVE, {
        method: 'POST',
        body: { songId: song.id },
      })
      setAudition({
        songId: song.id,
        name: song.name,
        artists: song.artists,
        albumName: song.albumName,
        url: res.url,
        previewUrl: ctx.authUrl(res.previewPath),
        providerLabel: res.providerLabel,
        latencyMs: res.latencyMs,
      })
      ctx.toast(`音源解析成功（${res.providerLabel} · ${res.latencyMs}ms）`)
    } catch (err) {
      ctx.toast(`解析失败：${getErr(err)}`, 'error')
    } finally {
      setResolvingId(null)
    }
  }, [ctx])

  const sendTestSong = useCallback(async (item) => {
    if (!targetBotSid || !targetChannelId.trim()) {
      ctx.toast('请先在右侧/下方填写目标机器人与群号/频道 ID', 'warning')
      return
    }
    setSendingId(item.songId ?? item.id)
    try {
      const res = await ctx.api(API.SEND_TEST, {
        method: 'POST',
        body: {
          botSid: targetBotSid,
          channelId: targetChannelId.trim(),
          songId: item.songId ?? item.id,
          podcastUrl: item.podcastUrl,
          songName: item.name,
          artists: item.artists,
          mode: sendMode,
        },
      })
      ctx.toast(`已发送（${SEND_MODE_LABELS[res.mode] || res.mode} · ${res.latencyMs}ms）`)
      onSent?.()
    } catch (err) {
      ctx.toast(getErr(err), 'error')
    } finally {
      setSendingId(null)
    }
  }, [ctx, targetBotSid, targetChannelId, sendMode, onSent])

  const previewListImage = useCallback(async () => {
    setPreviewingImage(true)
    setPreviewImageError(null)
    try {
      const res = await ctx.api(API.PREVIEW_IMAGE, {
        method: 'POST',
        body: {
          songs: songs.length > 0 ? songs : undefined,
          startIndex,
        },
      })
      setPreviewImageUrl(res.dataUrl)
    } catch (err) {
      setPreviewImageUrl(null)
      setPreviewImageError(getErr(err))
    } finally {
      setPreviewingImage(false)
    }
  }, [ctx, songs, startIndex])

  const botOptions = bots.length > 0
    ? bots.map((b) => ({ value: b.sid, label: `${b.platform} · ${b.name || b.selfId} (${b.selfId})` }))
    : [{ value: '', label: '暂无在线 Bot' }]

  return h(
    'div',
    { style: { display: 'grid', gap: 16 } },
    // 搜索条卡片
    h(
      'div',
      { className: 'glass-card', style: { padding: 16, display: 'grid', gap: 12 } },
      h('div', { style: { fontWeight: 600, fontSize: 14 } }, '网易云搜歌 / 播客解析'),
      h(
        'form',
        {
          style: { display: 'grid', gridTemplateColumns: 'minmax(200px, 1fr) 210px auto auto', gap: 8, alignItems: 'center' },
          onSubmit: (e) => {
            e.preventDefault()
            void runSearch(1)
          },
        },
        h('input', {
          type: 'text',
          style: INPUT_STYLE,
          placeholder: '输入歌名 / 歌手，或粘贴网易云播客链接 (https://music.163.com/dj?id=...)',
          value: keyword,
          onChange: (e) => setKeyword(e.target.value),
        }),
        h(SelectInput, {
          value: searchMode,
          options: SEARCH_MODE_OPTIONS,
          onChange: setSearchMode,
        }),
        h('button', { type: 'submit', className: 'btn-primary', disabled: searching }, searching ? '搜索中…' : '搜索'),
        h('button', { type: 'button', className: 'btn-glass', disabled: previewingImage, onClick: previewListImage },
          previewingImage ? '渲染中…' : '预览图片歌单',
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
              { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
              h('span', { style: { fontSize: 12, fontWeight: 600 } }, 'Puppeteer 图片歌单渲染预览'),
              h('button', { type: 'button', className: 'btn-glass', onClick: () => setPreviewImageUrl(null) }, '收起预览'),
            ),
            h('img', {
              src: previewImageUrl,
              alt: '歌单图片预览',
              style: { maxWidth: '100%', maxHeight: 420, objectFit: 'contain', borderRadius: 8 },
            }),
          )
        : null,
    ),

    // 试听与测试发送面板
    h(
      'div',
      { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 } },
      // 播放器卡片
      h(
        'div',
        { className: 'glass-card', style: { padding: 16, display: 'grid', gap: 10 } },
        h('div', { style: { fontWeight: 600, fontSize: 14 } }, '音源试听'),
        audition
          ? h(
              'div',
              { style: { display: 'grid', gap: 8 } },
              h('div', { style: { fontWeight: 600, fontSize: 14 } },
                `${audition.name}${audition.artists ? ` — ${audition.artists}` : ''}`,
              ),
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
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'btn-glass',
                    onClick: () => {
                      navigator.clipboard?.writeText(audition.url)
                      ctx.toast('已复制音频直链')
                    },
                  },
                  '复制直链',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'btn-primary',
                    disabled: sendingId === audition.songId,
                    onClick: () => void sendTestSong(audition),
                  },
                  sendingId === audition.songId ? '发送中…' : '发送到目标频道',
                ),
              ),
              h('div', {
                className: 'text-theme-muted',
                style: { fontSize: 11, wordBreak: 'break-all' },
              }, audition.url),
            )
          : h('div', { className: 'text-theme-muted', style: { fontSize: 13 } },
              '搜索歌曲后点击任意条目的「试听」，即可通过后端代理安全播放并检查解析直链。',
            ),
      ),

      // 测试发送目标配置卡片
      h(
        'div',
        { className: 'glass-card', style: { padding: 16, display: 'grid', gap: 10 } },
        h('div', { style: { fontWeight: 600, fontSize: 14 } }, '测试发送目标'),
        h('div', { style: { display: 'grid', gap: 6 } },
          h('label', { className: 'text-theme-muted', style: { fontSize: 12 } }, '发送账号（Bot）'),
          h(SelectInput, {
            value: targetBotSid,
            options: botOptions,
            onChange: setTargetBotSid,
            disabled: bots.length === 0,
          }),
        ),
        h('div', { style: { display: 'grid', gap: 6 } },
          h('label', { className: 'text-theme-muted', style: { fontSize: 12 } }, '目标群号 / 频道 ID（私聊可填 private:QQ号）'),
          h('input', {
            type: 'text',
            style: INPUT_STYLE,
            placeholder: '例如 123456789 或 private:10001',
            value: targetChannelId,
            onChange: (e) => setTargetChannelId(e.target.value),
          }),
        ),
        h('div', { style: { display: 'grid', gap: 6 } },
          h('label', { className: 'text-theme-muted', style: { fontSize: 12 } }, '本次测试发送格式'),
          h(SelectInput, {
            value: sendMode,
            options: SEND_MODE_OPTIONS,
            onChange: setSendMode,
          }),
        ),
      ),
    ),

    // 搜索结果列表
    songs.length > 0
      ? h(
          'div',
          { className: 'glass-card', style: { padding: 16, display: 'grid', gap: 12 } },
          h(
            'div',
            { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 } },
            h('div', { style: { fontWeight: 600, fontSize: 14 } }, `搜索结果 · 第 ${page} 页（共 ${songs.length} 首）`),
            h(
              'div',
              { style: { display: 'flex', gap: 8 } },
              h('button', {
                type: 'button',
                className: 'btn-glass',
                disabled: searching || page <= 1,
                onClick: () => void runSearch(page - 1),
              }, '上一页'),
              h('button', {
                type: 'button',
                className: 'btn-glass',
                disabled: searching,
                onClick: () => void runSearch(page + 1),
              }, '下一页'),
            ),
          ),
          h(
            'div',
            { style: { overflowX: 'auto' } },
            h(
              'table',
              { style: { width: '100%', borderCollapse: 'collapse', fontSize: 13 } },
              h(
                'thead',
                null,
                h(
                  'tr',
                  { style: { borderBottom: `1px solid ${COLORS.border}`, textAlign: 'left' } },
                  h('th', { style: { padding: '8px 6px', width: 48 } }, '#'),
                  h('th', { style: { padding: '8px 6px' } }, '歌曲'),
                  h('th', { style: { padding: '8px 6px' } }, '歌手'),
                  h('th', { style: { padding: '8px 6px' } }, '专辑'),
                  h('th', { style: { padding: '8px 6px', width: 70 } }, '时长'),
                  h('th', { style: { padding: '8px 6px', width: 160 } }, '操作'),
                ),
              ),
              h(
                'tbody',
                null,
                songs.map((song, idx) =>
                  h(
                    'tr',
                    { key: song.id, style: { borderBottom: `1px solid ${COLORS.border}` } },
                    h('td', { style: { padding: '8px 6px' } }, startIndex + idx + 1),
                    h('td', { style: { padding: '8px 6px', fontWeight: 500 } }, song.name),
                    h('td', { style: { padding: '8px 6px' } }, song.artists || '-'),
                    h('td', { className: 'text-theme-muted', style: { padding: '8px 6px' } }, song.albumName || '-'),
                    h('td', { className: 'text-theme-muted', style: { padding: '8px 6px' } }, formatDuration(song.duration)),
                    h(
                      'td',
                      { style: { padding: '8px 6px', display: 'flex', gap: 6, flexWrap: 'wrap' } },
                      h('button', {
                        type: 'button',
                        className: 'btn-glass',
                        disabled: resolvingId === song.id,
                        onClick: () => void resolveAndPlay(song),
                      }, resolvingId === song.id ? '解析中…' : '试听'),
                      h('button', {
                        type: 'button',
                        className: 'btn-primary',
                        disabled: sendingId === song.id,
                        onClick: () => void sendTestSong(song),
                      }, sendingId === song.id ? '发送中…' : '发送'),
                    ),
                  ),
                ),
              ),
            ),
          ),
        )
      : null,
  )
}

function ApiProbeTab() {
  const ctx = usePluginContext()
  const [songId, setSongId] = useState('186016')
  const [probing, setProbing] = useState(false)
  const [report, setReport] = useState(null)

  const runProbe = useCallback(async () => {
    setProbing(true)
    try {
      const res = await ctx.api(API.PROBE_APIS, {
        method: 'POST',
        body: { songId: Number(songId) || 186016 },
      })
      setReport(res)
      const okCount = (res.results ?? []).filter((r) => r.ok).length
      ctx.toast(`测速完成：${okCount}/${res.results?.length ?? 0} 个节点可用`)
    } catch (err) {
      ctx.toast(`测速失败：${getErr(err)}`, 'error')
    } finally {
      setProbing(false)
    }
  }, [ctx, songId])

  const tierLabel = (tier) => {
    if (tier === 'custom') return h(Pill, { tone: 'purple' }, '自定义')
    if (tier === 'full') return h(Pill, { tone: 'blue' }, '完整音源')
    return h(Pill, { tone: 'amber' }, '30s 试听')
  }

  return h(
    'div',
    { className: 'glass-card', style: { padding: 16, display: 'grid', gap: 14 } },
    h(
      'div',
      { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' } },
      h('div', null,
        h('div', { style: { fontWeight: 600, fontSize: 14 } }, 'Meting 音源节点并发测速'),
        h('div', { className: 'text-theme-muted', style: { fontSize: 12 } },
          '检测预设完整音源、30s 试听音源及当前自定义 Meting API 的连通性与响应延迟',
        ),
      ),
      h(
        'div',
        { style: { display: 'flex', gap: 8, alignItems: 'center' } },
        h('input', {
          type: 'text',
          style: { ...INPUT_STYLE, width: 140 },
          placeholder: '测试歌曲 ID',
          value: songId,
          onChange: (e) => setSongId(e.target.value),
        }),
        h('button', { type: 'button', className: 'btn-primary', disabled: probing, onClick: runProbe },
          probing ? '探测中…' : '开始测速',
        ),
      ),
    ),
    report
      ? h(
          'div',
          { style: { overflowX: 'auto' } },
          h('div', { className: 'text-theme-muted', style: { fontSize: 12, marginBottom: 8 } },
            `测试曲目 ID: ${report.songId} · 探测时间: ${formatDateTime(report.probedAt)}`,
          ),
          h(
            'table',
            { style: { width: '100%', borderCollapse: 'collapse', fontSize: 13 } },
            h(
              'thead',
              null,
              h(
                'tr',
                { style: { borderBottom: `1px solid ${COLORS.border}`, textAlign: 'left' } },
                h('th', { style: { padding: '8px 6px' } }, '类型'),
                h('th', { style: { padding: '8px 6px' } }, 'API 地址'),
                h('th', { style: { padding: '8px 6px', width: 90 } }, '状态'),
                h('th', { style: { padding: '8px 6px', width: 90 } }, '耗时'),
                h('th', { style: { padding: '8px 6px' } }, '结果 / 错误信息'),
              ),
            ),
            h(
              'tbody',
              null,
              (report.results ?? []).map((item) =>
                h(
                  'tr',
                  { key: `${item.tier}-${item.api}`, style: { borderBottom: `1px solid ${COLORS.border}` } },
                  h('td', { style: { padding: '8px 6px' } }, tierLabel(item.tier)),
                  h('td', { style: { padding: '8px 6px', wordBreak: 'break-all' } }, item.api),
                  h('td', { style: { padding: '8px 6px' } },
                    h(Pill, { tone: item.ok ? 'green' : 'red' }, item.ok ? '可用' : '失败'),
                  ),
                  h('td', { style: { padding: '8px 6px' } }, `${item.latencyMs} ms`),
                  h('td', {
                    className: 'text-theme-muted',
                    style: { padding: '8px 6px', fontSize: 12, wordBreak: 'break-all' },
                  }, item.ok ? (item.contentType || item.resolvedUrl || 'OK') : (item.error || '未知错误')),
                ),
              ),
            ),
          ),
        )
      : h('div', { className: 'text-theme-muted', style: { fontSize: 13 } }, '点击「开始测速」检查各个 Meting API 节点的可用状态。'),
  )
}

function HistoryAndRateLimitTab({ refreshTrigger }) {
  const ctx = usePluginContext()
  const [data, setData] = useState({ history: [], rateLimits: [], apiHits: [] })
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    try {
      const res = await ctx.api(API.HISTORY)
      setData(res)
    } catch (err) {
      ctx.toast(`加载记录失败：${getErr(err)}`, 'error')
    } finally {
      setLoading(false)
    }
  }, [ctx])

  useEffect(() => {
    void load()
  }, [load, refreshTrigger])

  const clearHistory = async () => {
    await ctx.api(API.HISTORY_CLEAR, { method: 'POST' })
    ctx.toast('已清空点歌历史')
    void load()
  }

  const clearRateLimits = async () => {
    const res = await ctx.api(API.RATE_LIMIT_CLEAR, { method: 'POST' })
    ctx.toast(`已清除 ${res.clearedCount ?? 0} 条冷却记录`)
    void load()
  }

  return h(
    'div',
    { style: { display: 'grid', gap: 16 } },
    h(
      'div',
      { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16 } },
      // 活跃冷却
      h(
        'div',
        { className: 'glass-card', style: { padding: 16, display: 'grid', gap: 10 } },
        h(
          'div',
          { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
          h('span', { style: { fontWeight: 600, fontSize: 14 } }, `活跃频率限制 (${data.rateLimits.length})`),
          h('button', { type: 'button', className: 'btn-glass', onClick: clearRateLimits }, '清空冷却'),
        ),
        data.rateLimits.length > 0
          ? h(
              'div',
              { style: { display: 'grid', gap: 6 } },
              data.rateLimits.map((rl) =>
                h(
                  'div',
                  {
                    key: rl.key,
                    style: {
                      display: 'flex',
                      justifyContent: 'space-between',
                      padding: '6px 10px',
                      borderRadius: 8,
                      background: COLORS.surfaceSubtle,
                      fontSize: 12,
                    },
                  },
                  h('span', null, rl.key),
                  h(Pill, { tone: 'amber' }, `剩余 ${rl.remainingSeconds}s`),
                ),
              ),
            )
          : h('div', { className: 'text-theme-muted', style: { fontSize: 13 } }, '当前无冷却中的对象。'),
      ),

      // 命中节点排行
      h(
        'div',
        { className: 'glass-card', style: { padding: 16, display: 'grid', gap: 10 } },
        h('span', { style: { fontWeight: 600, fontSize: 14 } }, '音源命中统计'),
        data.apiHits.length > 0
          ? h(
              'div',
              { style: { display: 'grid', gap: 6 } },
              data.apiHits.map((hit) =>
                h(
                  'div',
                  {
                    key: hit.label,
                    style: {
                      display: 'flex',
                      justifyContent: 'space-between',
                      padding: '6px 10px',
                      borderRadius: 8,
                      background: COLORS.surfaceSubtle,
                      fontSize: 12,
                    },
                  },
                  h('span', null, hit.label),
                  h(Pill, { tone: 'green' }, `${hit.successCount} 次`),
                ),
              ),
            )
          : h('div', { className: 'text-theme-muted', style: { fontSize: 13 } }, '暂无命中统计数据。'),
      ),
    ),

    // 最近点歌记录
    h(
      'div',
      { className: 'glass-card', style: { padding: 16, display: 'grid', gap: 12 } },
      h(
        'div',
        { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 } },
        h('span', { style: { fontWeight: 600, fontSize: 14 } }, `最近点歌记录 (${data.history.length})`),
        h(
          'div',
          { style: { display: 'flex', gap: 8 } },
          h('button', { type: 'button', className: 'btn-glass', onClick: load }, '刷新'),
          h('button', { type: 'button', className: 'btn-glass', onClick: clearHistory }, '清空记录'),
        ),
      ),
      loading
        ? h('div', { className: 'text-theme-muted', style: { fontSize: 13 } }, '加载中…')
        : data.history.length === 0
          ? h('div', { className: 'text-theme-muted', style: { fontSize: 13 } }, '暂无点歌记录。')
          : h(
              'div',
              { style: { overflowX: 'auto' } },
              h(
                'table',
                { style: { width: '100%', borderCollapse: 'collapse', fontSize: 12 } },
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    { style: { borderBottom: `1px solid ${COLORS.border}`, textAlign: 'left' } },
                    h('th', { style: { padding: '8px 6px' } }, '时间'),
                    h('th', { style: { padding: '8px 6px' } }, '来源 / 平台'),
                    h('th', { style: { padding: '8px 6px' } }, '歌曲 / 关键词'),
                    h('th', { style: { padding: '8px 6px' } }, '格式'),
                    h('th', { style: { padding: '8px 6px' } }, '音源节点'),
                    h('th', { style: { padding: '8px 6px' } }, '耗时'),
                    h('th', { style: { padding: '8px 6px' } }, '结果'),
                  ),
                ),
                h(
                  'tbody',
                  null,
                  data.history.map((item) =>
                    h(
                      'tr',
                      { key: item.id, style: { borderBottom: `1px solid ${COLORS.border}` } },
                      h('td', { style: { padding: '8px 6px', whiteSpace: 'nowrap' } }, formatTime(item.timestamp)),
                      h('td', { style: { padding: '8px 6px' } },
                        h(Pill, { tone: item.source === 'webui' ? 'purple' : 'blue' },
                          `${item.source === 'webui' ? '控制台' : '聊天'} · ${item.platform}`,
                        ),
                      ),
                      h('td', { style: { padding: '8px 6px' } },
                        item.songName
                          ? `${item.songName}${item.artists ? ` - ${item.artists}` : ''}`
                          : item.keyword,
                      ),
                      h('td', { style: { padding: '8px 6px' } }, SEND_MODE_LABELS[item.deliveryMode] || item.deliveryMode),
                      h('td', { className: 'text-theme-muted', style: { padding: '8px 6px' } }, item.providerLabel || '-'),
                      h('td', { style: { padding: '8px 6px', whiteSpace: 'nowrap' } }, `${item.latencyMs} ms`),
                      h('td', { style: { padding: '8px 6px' } },
                        item.status === 'ok'
                          ? h(Pill, { tone: 'green' }, '成功')
                          : h('span', { style: { color: COLORS.red } }, item.error || '失败'),
                      ),
                    ),
                  ),
                ),
              ),
            ),
    ),
  )
}

function LogsTab() {
  const ctx = usePluginContext()
  const [logs, setLogs] = useState([])

  const load = useCallback(async () => {
    try {
      const res = await ctx.api(API.LOGS)
      setLogs(res.logs ?? [])
    } catch (err) {
      ctx.toast(`读取日志失败：${getErr(err)}`, 'error')
    }
  }, [ctx])

  useEffect(() => {
    void load()
  }, [load])

  const clear = async () => {
    await ctx.api(API.LOGS_CLEAR, { method: 'POST' })
    setLogs([])
    ctx.toast('已清空运行日志')
  }

  return h(
    'div',
    { className: 'glass-card', style: { padding: 16, display: 'grid', gap: 12 } },
    h(
      'div',
      { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
      h('span', { style: { fontWeight: 600, fontSize: 14 } }, `插件运行日志 (${logs.length})`),
      h(
        'div',
        { style: { display: 'flex', gap: 8 } },
        h('button', { type: 'button', className: 'btn-glass', onClick: load }, '刷新'),
        h('button', { type: 'button', className: 'btn-glass', onClick: clear }, '清空'),
      ),
    ),
    h(
      'pre',
      {
        style: {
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
      },
      logs.length > 0
        ? logs
            .map((entry) => `[${formatTime(entry.timestamp)}] [${entry.level.toUpperCase()}] ${entry.message}`)
            .join('\n')
        : '暂无日志（可在设置中开启「调试日志模式」查看详细请求与竞速过程）。',
    ),
  )
}

function MusicVoiceConsolePage() {
  const { data: status, error, refresh } = useMusicStatus(POLL_STATUS_MS)
  const [activeTab, setActiveTab] = useState('search')
  const [historyTick, setHistoryTick] = useState(0)

  const needsSilk = status && (status.config.srcToWhat === 'audio' || status.config.srcToWhat === 'audiobuffer') && !status.services.ffmpeg.silkSupported
  const needsPuppeteer = status && status.config.listMode === 'image' && !status.services.puppeteer.available

  return h(
    'div',
    { style: { display: 'grid', gap: 16 } },
    error ? h(StatusNotice, null, `连接语音点歌插件后端失败：${error}`) : null,
    needsSilk
      ? h(StatusNotice, null, '当前发送模式为语音，但未检测到支持 SILK 的 @luckylillia-dev/plugin-ffmpeg（1.1.0+），请安装并启用 FFmpeg 插件。')
      : null,
    needsPuppeteer
      ? h(StatusNotice, { action: '修改设置', page: 'settings' }, '当前已选择图片歌单模式，但未检测到 @luckylillia-dev/plugin-puppeteer 服务，请安装 Puppeteer 插件或切回纯文本歌单。')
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
            setHistoryTick((n) => n + 1)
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
  const { data: status, error } = useMusicStatus(POLL_DASHBOARD_MS)

  if (error) {
    return h('div', { className: 'text-theme-muted', style: { fontSize: 13 } }, `状态获取失败：${error}`)
  }

  if (!status) {
    return h('div', { className: 'text-theme-muted', style: { fontSize: 13 } }, '加载中…')
  }

  const silkReady = Boolean(status.services?.ffmpeg?.silkSupported)
  const puppeteerReady = Boolean(status.services?.puppeteer?.available)

  return h(
    'div',
    { style: { display: 'grid', gap: 10, fontSize: 13 } },
    h(
      'div',
      { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
      h(Pill, { tone: silkReady ? 'green' : 'amber' }, silkReady ? 'SILK 就绪' : '缺少 FFmpeg SILK'),
      h(Pill, { tone: puppeteerReady ? 'blue' : 'neutral' }, puppeteerReady ? 'Puppeteer 可用' : '纯文本歌单'),
    ),
    h('div', { className: 'text-theme-muted', style: { fontSize: 12 } },
      `指令 /${status.config.commandName} · 发送 ${SEND_MODE_LABELS[status.config.srcToWhat] || status.config.srcToWhat} · 已成功点歌 ${status.stats.totalSuccess} 次`,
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
    order: 55,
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
    order: 65,
    component: MusicVoiceDashboardCard,
  })
}
