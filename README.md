# LuckyMusicVoice · 语音点歌

迁移自 [`idranme/koishi-plugin-music-voice`](https://github.com/idranme/koishi-plugin-music-voice)（MIT）的 LuckyLilliaBot 9.x 原生语音点歌插件，完整保留原版全部功能并新增 WebUI 控制台页面。

## 功能特性

- **网易云音乐搜索与多轮交互选歌**：支持分页翻页（`上一页` / `下一页`）、自定义退出指令、超时提示与自动撤回歌单/提示语。
- **快捷参数直达**：支持 `-n <序号>`、`-p <页码>`、`-F`（强制以文件发送）、`-k <base64url编码关键词>`。
- **网易云播客直链解析**：直接发送 `https://music.163.com/dj?id=...` 跳过搜索并解析节目音频。
- **多种歌单展示模式**：
  - 纯文本歌单（零依赖，开箱即用）
  - 图片歌单（可选对接 `@luckylillia-dev/plugin-puppeteer`，支持自定义文字与背景配色）
  - QQ 原生 Markdown 歌单（支持 `message.markdown` 的 QQ 官方机器人，带播放/下载/翻页内联按钮）
- **5 种歌曲交付方式**：语音 URL（`audio`）、语音 Buffer（`audiobuffer`）、文件（`file`）、视频（`video`）、纯文本直链（`text`）。
- **多源并发竞速**：网易云搜索支持直连/Apifox 代理并行竞速（直连跟随 LLBot HTTP 代理配置）；Meting API 支持预设完整音源、30s 试听音源或自定义后端。
- **频率限制与静默策略**：支持按用户 / 频道 / 平台限流，支持精细勾选撤回目标与静默提示。
- **WebUI 控制台页面**：
  - 在线搜歌 / 播客解析 / 内置音频代理试听 / 图片歌单预览 / 一键发送到指定频道测试
  - Meting 音源节点并发测速
  - 点歌历史、命中节点排行与频率限制冷却管理
  - 实时运行日志查看与分组设置页

## 依赖说明

- **发送语音消息**（默认模式）：请安装并启用官方 **`@luckylillia-dev/plugin-ffmpeg`**（1.1.0+，内置 SILK 编码器）。
- **图片歌单模式**（可选）：请安装并启用官方 **`@luckylillia-dev/plugin-puppeteer`**。

## 指令用法

```text
/music 晴天                # 搜索歌曲并进入交互选歌
/music -n 1 晴天           # 直接点播搜索结果第 1 首
/music -n 1 -F 晴天        # 直接以音频文件形式发送第 1 首
/music -p 2 晴天           # 从第 2 页开始展示歌单
/music https://music.163.com/dj?id=123456   # 直接解析网易云播客
```

## 开发与安装

在工作区根目录 `d:\llbot-plugin` 执行：

```bash
npm run typecheck -- LuckyMusicVoice
npm run test -- LuckyMusicVoice
npm run build -- LuckyMusicVoice
npm run validate -- --check-built
npm run deploy -- LuckyMusicVoice
npm run pack -- LuckyMusicVoice
```

## License

MIT + NO CLAUDE License (MITNC-1.0, `LicenseRef-MITNC-1.0`) — 详见 [LICENSE](./LICENSE)（原始上游 `idranme/koishi-plugin-music-voice` 采用 MIT License）。
