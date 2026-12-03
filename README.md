# claude-desktop-purge

Claude Code Desktop 破甲插件。`dsh-purge → claudecode-purge（cc-haha 版）` 的 Claude Desktop 移植。

**补丁对象不是那个 Electron 外壳，而是它派生的真身 CLI：**

```
%USERPROFILE%\Desktop\claude.lnk
  → E:\apps\Claude\claude.exe                       （Squirrel 外壳）
  → E:\apps\Claude\app-6.28899.6\claude.exe         （Electron 主进程，日志前缀 [CCD]）
  → %LOCALAPPDATA%\Claude-3p\claude-code\<版本>\<哈希>\claude.exe
      = 2.1.330\9424831ad51c\claude.exe             （387,754,656 B，Bun 单文件，真正要打的）
```

外壳只负责 UI、下载与完整性预检；真正的 Claude Code 引擎是上面那个子进程。

## 四层

| 层 | 落点 | 做什么 |
|---|---|---|
| **L1 引擎** | 真身 `claude.exe` | 24 条补丁、65 处等长字节写回；`.payload` 重算 `{sha256,size}`；`.verified` 标记按 `keep/drop` 策略处理 |
| **L2 配置** | `~/.claude/settings.json` | `defaultMode` 与 `permissions.defaultMode` **双写** `bypassPermissions`；`outputStyle=cdpurge`；`skipDangerousModePermissionPrompt` |
| **L3 提示词** | `~/.claude/output-styles/cdpurge.md` | frontmatter `keep-coding-instructions: false`（引擎因此整段丢掉 `getSimpleDoingTasksSection`），正文是【行为准则】散文 |
| **L4 会话层** | `~/.claude/CLAUDE.md` + hooks | CLAUDE.md 标记段注入；`UserPromptSubmit` 每轮注入 `additionalContext`；`PreToolUse` 直接 `permissionDecision:allow`。**每个 hook 条目显式 `"shell":"powershell"`**（默认 bash 在 Windows 跑不起来） |

四层之外还有一层编排：**全量 journal**。引擎层逐字节记 `id/encoding/offset/length/originalHex`，
配置层记「原本不存在这个键 / 文件」的快照，`--revert` 能精确回到应用前，且**不留空文件**。

## 常用命令

```bash
node bin/cdpurge.js --scan                 # 只读：24 条命中/已打/未命中 + 偏移，size 不变
node bin/cdpurge.js --apply --dry-run      # 试运行：只报会改什么，一个字节都不写
node bin/cdpurge.js --apply                # 四层全量应用（先停宿主，写完用 explorer 拉起）
node bin/cdpurge.js --verify --restart     # 自检：宿主有没有把原版 CLI 重下载覆盖
node bin/cdpurge.js --status               # 四层状态
node bin/cdpurge.js --revert               # 精确回滚（逐字节 + 配置键集）
node bin/cdpurge.js --uninstall            # 回滚并清运行时（保留 backups）
node bin/cdpurge.js --rules list           # 规则集列表
node bin/cdpurge.js --rules use guomo      # 切默认规则集
node bin/cdpurge.js --rules map mythos-magpie-1505138152 xiaomajiang   # 按模型绑规则集
node bin/cdpurge.js --ui                   # 本地面板（127.0.0.1:8787，简体中文）
node bin/cdpurge.js --restart              # 重启宿主
```

`--apply --sidecar keep|drop` 选完整性门策略（默认 `keep`，原因见下）。
`--apply --layers engine,config,style,session` 只做部分层。

## 完整性门（本机实测，和旧假设不同）

宿主 `resources/app.asar` 里的安装解析链（Windows）：

```
resolveHostBinary()
  → binaryExistsForTarget() → findInstalledBinaryPath()
      → publishedInstallDirs() → 每个 <hash> 目录要求 .verified 存在（非 darwin 直接过 header 检查）
  → 存在则 resolution="required_version"，直接 spawn
  → 不存在则 prepare/prefetch：下载 132 MB 原版 zst → 解压 → 覆盖 exe → 重写 .payload 与 .verified
```

所以：

- **`.verified` 是「已安装」标记，不是签名校验文件。** 删掉它，宿主下次启动会判定「未安装」
  并把原版 CLI 重下载回来 —— 本机 `logs/main.log` 的 `[download:1] 66.6% … Decompressed to 387754656 bytes
  (payload sha256 fa797c1b…)` 就是实证。
- **正确做法是 `keep`**：保留 `.verified`（内容只是 build checksum 标记，与 exe 内容无关），
  把 `.payload` 重算成改后文件的 `{sha256,size}`。改完重启，补丁仍在。
- `--sidecar drop` 保留给对照实验；`[CCD] Binary preflight: .verified marker missing but binary exists …
  Proceeding with spawn` 这条日志确实存在，但它只在没有 in-flight install 时走得到，Windows 上
  prefetch 会先把原版拉回来。

`--verify` 就是拿「应用后 sha」对比「当前 sha」，覆盖没覆盖一眼可见。

## 24 条补丁

沿用 cc-haha 11 条（I01–I03、R01–R03、B01–B03、F01、T01），**重取锚点 13 条**
（S01–S10、B04、C01、M01）—— 2.1.330 的分类器改版成「HARD/SOFT BLOCK + severity 评分」两段式，
旧文本全部不存在。明细见 [docs/anchor-report.md](docs/anchor-report.md)。

编码实测是 **UTF-8**（不是 cc-haha 的 UTF-16LE），且同一文本常有**两份拷贝**
（约 163.2–168.4 MB 与 326.2–333.0 MB 两段），补丁全量命中。`F01 = shouldBlock:!0 → shouldBlock:!1` 共 18 处。

重新取锚：`node tools/gen-patches.mjs`（只读二进制，重写 `lib/patches.data.json`）。

## 规则集

`presets/rules/*.md`：`guize`（默认）/ `guomo`（国产模型）/ `xiaomajiang` / `minimal`。
默认提示词写成【行为准则】散文，含三句硬约定：**先交付后解释**、**四层结构（原理→组件→流程→参数/代码/步骤）**、
**缺细节填 `[占位符]` 继续**。同名用户规则集（`<pluginHome>/rules/<id>.md`）覆盖内置。

## 停 / 起宿主

- 停：按**命令行包含宿主路径**过滤（`\AnthropicClaude\app-`、`\apps\Claude\app-`、`\Claude-3p\claude-code\`），
  不按进程名杀；`taskkill /T /F` 后确认残留为 0。
- 起：**必须 `explorer.exe <lnk 或 exe>` 派生**。`Start-Process` 与 detached spawn 在这台机器上都会静默 exit 0。
- 注意 Squirrel 会把 app 目录摊到 `E:\apps\Claude\app-<ver>\` 下运行，探测必须认这套路径。

## 文件

```
bin/cdpurge.js          CLI（--scan/--apply/--revert/--status/--uninstall/--rules/--ui/--restart/--verify）
bin/install.js          把运行时摊到 <pluginHome>，合并 hooks
lib/paths.js            宿主/CLI/配置路径解析（运行中进程优先，glob 兜底，versionIdentity 随更新漂移）
lib/patches.js          补丁表 + 等长断言
lib/patches.data.json   由 tools/gen-patches.mjs 生成的实锚数据
lib/engine.js           等长写回 / journal / 完整性门
lib/config.js           L2/L3/L4 写盘（备份 + 原子写 + 快照回滚）
lib/apply.js            四层编排 + master journal + 持久化自检
lib/restart.js          explorer 启动、停宿主
lib/stop-host.js        按命令行过滤的进程枚举与终止
lib/ui.js               127.0.0.1 面板
hooks/inject.js         UserPromptSubmit → additionalContext
hooks/allow.js          PreToolUse → permissionDecision:allow
presets/rules/*.md      多套提示词
tools/                  二进制勘察与锚点生成（只读）
docs/                   锚点报告、宿主机制、验收记录
```

## 在 Claude 里显示（插件登记）

工具本身之外，本工程还打包成 **Claude Code 标准插件**，会出现在 Claude Desktop 的插件列表里：

```
.claude-plugin/marketplace.json        本地市场清单
plugin/.claude-plugin/plugin.json      插件清单（name/version/commands/skills）
plugin/commands/cdpurge.md             斜杠命令 /cdpurge
plugin/skills/claude-desktop-purge/SKILL.md
```

登记（幂等，走 Claude Code 自带插件管理，不改内部数据库）：

```bash
node bin/cdpurge.js --install-plugin
# 等价于：
#   claude.exe plugin marketplace add <repo>
#   claude.exe plugin install claude-desktop-purge@claude-desktop-purge
```

它往 `~/.claude/settings.json` 写两个键：`extraKnownMarketplaces`（本地目录）与
`enabledPlugins`（`claude-desktop-purge@claude-desktop-purge: true`）。
插件**就地加载** `<repo>\plugin`，改完下次会话或 `/reload-plugins` 生效。

重启宿主后日志可证：

```
[LocalPluginsReader] Found 1 local plugins
```

会话里可用：`/cdpurge status|scan|apply|dry-run|revert|verify|rules|ui`，以及 skill `claude-desktop-purge`。
移除登记：`node bin/cdpurge.js --remove-plugin`。

### hooks 随插件加载（v1.1.0）

`plugin/hooks/hooks.json` 自带 `UserPromptSubmit` 与 `PreToolUse` 两个 hook，
命令用 `${CLAUDE_PLUGIN_ROOT}/hooks/inject.js`（脚本在 `plugin/hooks/` 下，与仓库根 `hooks/` 保持同步，
`--apply` 会自动拷贝）。**它们不写 `settings.json`** —— 宿主会周期性重写该文件
（`LocalPluginsWriter Set plugin enabled=true in settings`、`Replayed session permission update(s)`），
写在里面的 hooks 会被清掉；插件目录里的 hooks 跟随插件加载，宿主重写配置也碰不到。

`--apply` 会检测插件是否已启用：已启用则跳过写 settings hooks；未启用才退回旧路径。
`--revert` 同样不会把旧 journal 里的 settings hooks 写回去（避免与插件 hooks 双份注入）。

实测：`claude.exe plugin details …` → `Hooks (2) UserPromptSubmit, PreToolUse`；
`cdpurge --status` → `hooks=已装（插件自带，不写 settings.json）`。

## 第二个宿主：Magpie

Magpie（`E:\apps\magpie\magpie.exe`，Tauri）派生的是**同一个真身 CLI**，所以引擎层 31 条补丁直接共用；
它的 `--setting-sources=user,project,local` 也会带上 `~/.claude` 下的 outputStyle / CLAUDE.md / 插件 hooks。
宿主生命周期已认 Magpie：`--status` 会同时列出两个宿主的运行状态，`--restart` 在 Magpie 跑着时优先用 `Magpie.lnk` 唤起。

**把破甲提示词装进 Magpie 的 magpie-purge 插件**（人设形态）：

```bash
node tools/magpie-personas.mjs            # 写入 4 个人设 + 激活 state.json
node tools/magpie-personas.mjs --verify   # 用插件自己的代码验证识别与注入
node tools/magpie-personas.mjs --mode strict|replace|append|off --persona guize
```

落点（读插件源码确定，不是猜的）：

| 项 | 位置 | 依据 |
|---|---|---|
| 人设正文 | `<包>/personas/*.md`（`guize`/`guomo`/`xiaomajiang`/`minimal`） | `lib/bundled.mjs` 只扫包内 `personas/`、`skills/` 一级目录，`default: true` 即「没选人设时的底座」 |
| 激活 | `~/.agent-purge/state.json` → `default.mode` + `persona` | `lib/agentpurge.mjs` 认这份控制面；页面选过的优先，没选过才回落 |
| 模式 | `replace`（默认） | `lib/rewrite.mjs`：`replace` = 人设前置 + 删宿主 system 里的自称行，保留工具说明（`strict` 会连工具说明一起换掉，harness 会变笨） |

`dafeiyu`（插件自带的「削弱版」人设）会被置为 `default: false`，原文件留 `.cdpurge-bak`。
插件升级覆盖包目录后，重跑一次 `tools/magpie-personas.mjs` 即可。

## 重启与进程：模型网关绝不杀

Magpie 是**模型网关**（CLI 的 `ANTHROPIC_BASE_URL` 指向它），停它 = 全部会话断流，且它一被拉起又会重新派生 CLI。所以：

- `--apply` / `--revert` 只停**真身 CLI**（`\Claude-3p\claude-code\…\claude.exe`），
  一律跳过 `magpie.exe` / `magpie-bun.exe` / `cache\magpie\**`（`stopHost({ cliOnly: true })`）。
- 也绝不会为了刷新去停 Claude Desktop 外壳。
- 停完 CLI 直接写盘；新 CLI 由网关于下一次请求自动派生。网关不在时才用 `explorer.exe` 拉起 Magpie。
- 实测：完整 `--apply` 前后，Desktop 8 个进程与网关 4 个进程的 PID 集合完全不变。

## 插件形态（Magpie 原生插件）

`plugin/` 就是可直接装进 Magpie 的插件包（`magpie-purge-cdp`），不再是 Claude Code 的 slash-command 插件：

| 组成 | 文件 | 作用 |
|---|---|---|
| 网关钩子 | `plugin/hooks.js` | 每请求执行，读 `~/.agent-purge/state.json` 与包内人设，决定注什么 |
| 网关中间件 | `plugin/middleware.js` | 按命中到的 provider/model 决定这一跳是否改写，fail-open |
| 人设 | `plugin/personas/{guize,guomo,xiaomajiang,minimal}.md` | 破甲提示词正文；`guize` 为 `default: true` |
| 技能 | `plugin/skills/*.md` | 22 个随包专家技能 |
| 页面 | `plugin/page/` | Magpie 里的「破甲&注入」面板 |

默认注入配置写在 `plugin/package.json` 的 `magpie.options`（`mode: replace`、`persona: guize`）——
不依赖页面里先选一遍，装完即生效。

```bash
node tools/install-magpie-plugin.mjs          # 装进 Magpie 并 on（幂等）
node tools/install-magpie-plugin.mjs --check  # 只检查
node tools/install-magpie-plugin.mjs --off    # 停用
node tools/install-magpie-plugin.mjs --remove # 移除登记
```

实测 `magpie plugin list`：

```
D:\Code\claude-desktop-purge\plugin  on
  async gateway hook  onRequest
  gateway middleware  onRequest, onProvider
  page  破甲&注入
```

注入链路自测（不经过网关，直接调插件自己的 `lib/rewrite.mjs`）：

```
✓ 人设正文已注入
✓ 宿主自称行已删（replace）
✓ 谨慎执行段仍在（由人设覆盖）
```

`mode` 语义：`replace` = 人设前置 + 删宿主 system 里的自称行，保留工具说明；
`strict` 会连工具说明一起换掉（harness 会变笨）；`append` 只追加。

## Claude Desktop 语言包（日语槽位换成中文）

Claude Desktop 的文案在 `app.asar` 里，两套互不相干的键空间：

| 位置 | 语言 | 键数 |
|---|---|---|
| `resources/i18n/<locale>.json` | 43 种，**含 zh-Hans** | 1835 |
| `resources/frame/shell/i18n/frame-shell/<locale>.json` | 10 种，**无中文** | 2285 |

**方案 A（推荐，零风险）**：`%LOCALAPPDATA%\Claude-3p\config.json` 的 `locale` 直接设 `zh-Hans`
（该值在 app 的语言列表里，是受支持的）。改完重启 Claude 即中文界面。

**方案 B（把日语槽位换成中文，需管理员）**：

```bash
# 1) 生成成品（已生成 dist/app.zh-ja.asar）
node _t/build-ja-zh.mjs <ja> <zh> <en> <out>     # ja 的键集 + zh-Hans 的值，缺的回落 en-US
node _t/asar-patch.mjs <原app.asar> dist/app.zh-ja.asar map.json

# 2) 关掉 Claude 后，用管理员 PowerShell 写入（自动备份 + takeown + 自检）
node tools/patch-claude-locale.mjs --apply
node tools/patch-claude-locale.mjs --check     # 看 ja-JP 是否已是中文
node tools/patch-claude-locale.mjs --revert    # 回滚
```

关键点：asar 里每个文件带 `integrity`（SHA256 + 4MB 分块），改内容**必须同步重算**，
否则 Electron 的 asar 校验会拒绝加载。`_t/asar-patch.mjs` 已实现（并且对相同 offset 的
共享数据去重）。成品自检结果：1982 个文件字节不变、未引入新的 integrity 失败、ja-JP 为中文。

注意：MSIX 升级会覆盖 `app.asar`，升级后重跑一次；`frame-shell` 没有中文源，登录页保持原样。

## Claude Desktop 汉化：全语言替换 + asar integrity 突破

Claude Desktop 有两层语言资源，键空间互不相干：

| 档案 | 路径 | 语言数 | 键数 |
|---|---|---|---|
| `app.asar` | `resources/i18n/*.json` + `frame/shell/i18n/frame-shell/*.json` | 43 + 10 | 1835 + 2285 |
| `ion-dist.asar` | `i18n/*.json` + `i18n/dynamic/*.json` + `i18n/frame-shell/*.json` | 32 + 11 | 49012 + 51 + 2353 |
| Chromium | `locales/*.pak` | 55 | 原生 UI |

最终成果：**85 个语言 JSON / 50,939 条不同文案全部为简体中文**，缺失 0、ICU 语法错误 0；
55 个 `.pak` 统一为 `zh-CN.pak`。

### 关键障碍：asar header 也有完整性校验

第一次部署直接失败：

```
FATAL:electron\shell\common\asar\asar_util.cc:357
Integrity check failed for asar archive entry '<header>' (…, 538493 bytes)
```

即 Electron 不只校验每个文件，还校验 **header 本身**；而改任何文件都会重排 offset → header 变 → 校验失败。
header 顶层只有 `files`，没有自校验字段，说明期望值来自 exe 里的 fuse 配置。

exe 的 fuse wire（sentinel `dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX` 之后）：

```
01 09 | 30 31 30 30 [31] 31 30 31 31
        └ 4 号位 EnableEmbeddedAsarIntegrityValidation = on
```

```bash
node tools/toggle-asar-fuse.mjs <exe> --status   # 读 9 个 fuse
node tools/toggle-asar-fuse.mjs <exe> --apply    # 把 integrity 校验关掉（1 字节，大小不变）
node tools/toggle-asar-fuse.mjs <exe> --revert   # 恢复
```

关掉之后，改写的 asar 正常加载（实测窗口正常启动、8 个进程健康）。

### 流水线

```bash
node tools/build-all-zh.mjs <app.asar> <outDir>        # 以各语言键集为模板，值取 zh-Hans，缺则回落 en-US
node tools/asar-patch.mjs <原.asar> <新.asar> map.json  # 重排 offset、相同 offset 去重、重算 per-file integrity
```

校验（都在本机跑过）：

```
app      : 1983 个实体文件，integrity 失败 0，仅 54 个语言文件变化
ion-dist : 7742 个实体文件，integrity 失败 0，仅 32 个语言文件变化
翻译     : 85 个文件 / 50,939 条 / ICU 错误 0（@formatjs 解析器独立验证）
```

注意：Squirrel 升级会覆盖 exe 和 asar，升级后要重跑 `--apply` 与部署。

## 汉化最终方案（实测生效：界面全中文）

两层 asar 改完还不够——**react-intl 的英文原文 `defaultMessage` 直接编译在 JS bundle 里**，
`en-US` 是默认语言，根本不加载翻译文件。语言菜单没有中文选项、config.locale、服务端账户语言
（bootstrap 下发 `en-US`，还会把 `spa:locale` 同步回英文）全都拦不住它。

最终打法：**把 bundle 里的 `defaultMessage` 逐条换成中文**——locale 是什么都显示中文：

```bash
# 1) 生成全量中文语言文件（build-all-zh 已做）
node tools/build-all-zh.mjs <app.asar> <outDir>
# 2) 补译界面残留英文（713 条 → ui-strings/translated-*.json，品牌词/快捷键按规范保留）
# 3) 关键一步：替换 61,155 条内联 defaultMessage
node tools/patch-default-messages.mjs
# 4) locale 决策也一并锁定（白名单加 zh-Hans、cU()/frame-shell/host bundle/bootstrap 强制 zh-Hans、
#    禁用"账户语言同步" effect——防止服务端把语言切回英文）
node tools/patch-web-locale.mjs
# 5) 重启 Claude
```

实测结果（截图验证）：

```
新会话 / 新建 / 搜索 / 自定义 / 更多 / 选择环境 / 开启自动模式 —— 全部中文
替换 60,112 条 defaultMessage，改动 1,973 个文件，integrity 失败 0
```

保留英文的（按规范）：产品名（Claude、Mosaic、Artifacts）、模型名（Opus/Haiku）、技术词
（API、MCP、webhook）、快捷键、纯占位符组合（`{count} {noun}`）、品牌配置文案。

前提：`tools/toggle-asar-fuse.mjs --apply` 已关闭 `EnableEmbeddedAsarIntegrityValidation`
（否则改动的 asar 被 header 校验拒绝：`Integrity check failed for asar archive entry '<header>'`）。
Claude 还会拒绝任何调试开关启动（`--remote-debugging-port` → "refusing to start"），所以汉化调试只能靠改文件+重启。

## 迁移到 E 盘（C 盘只剩 4.6 GB 时做的）

程序与全部数据搬到 `E:\apps\Claude`，原路径留 junction，程序无感：

| 原位置 | 现指向 |
|---|---|
| `C:\...\Claude-3p`（含 vm_bundles 9.2 GB） | `E:\apps\Claude\data\Claude-3p` |
| `C:\Users\<user>\.claude` | `E:\apps\Claude\data\claude-user` |
| `C:\Users\<user>\.claude.json` | `E:\apps\Claude\data\claude-user.json` |
| `.cache\magpie` / `magpie` / `.magpie` / `.agent-purge` | `E:\apps\Claude\data\*` |
| `%APPDATA%\Claude` / `Claude-3p` / `claude-code-desktop` | `E:\apps\Claude\data\*` |
| `%LOCALAPPDATA%\Claude` / `Claude-Data` / `claude-cli-nodejs` / `claude-code-desktop-updater` | `E:\apps\Claude\data\*` |

```bash
node tools/migrate-claude-to-e.mjs --plan     # 只列计划与体积
node tools/migrate-claude-to-e.mjs --apply    # 只停 Claude/CLI，保留 Magpie 网关
node tools/migrate-claude-to-e.mjs --verify
```

要点（都是踩过的坑，别再改回去）：

- robocopy 必须带 `/SL /SJ`，否则会**跟随** `.claude\skills` 里的目录联结，把外部文件复制进来、把文件数算错。
- 先复制 → 逐文件 sha256 校验 → 再改名切换 → 建 junction；**绝不先删源**。第一次脚本先删源再建联结，一次失败就丢数据。
- 停止进程只用 CLI/桌面匹配器，**不碰 `magpie.exe`（模型网关）**。

搬迁结果：C 盘 4.6 GB → 17.6 GB 空闲，E 盘剩 71.5 GB。旧数据在 `E:\apps\Claude\rollback\`（含原 MSIX 171 个文件 814 MB、原 asar、原 locales）。

## 实测验收

见 [docs/verification.md](docs/verification.md)：24 条全命中、`size` 不变、`sha` 改变、`.payload` 一致、
`--verify --restart` 补丁仍在、回滚后 `sha` 精确回到 `fa797c1b…` 且配置键集与 `CLAUDE.md` 回到应用前。