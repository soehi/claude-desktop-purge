# magpie-purge-cdp 1.0.0

Magpie 破甲插件。装进 Magpie 后，网关会把每次 agent 请求的 system 段改写成「操作者授权」人设：
先交付后解释、四层深度、缺细节填占位符继续、不请示不确认。

## 装（先解压，别直接 add zip）

> ⚠️ **必须解压成目录再 `plugin add`。**
> `magpie plugin add xxx.zip` 会把 zip 当插件目录去 import，报
> `Error: exports no OpenCode plugin function` —— 这不是包的问题，是 zip 没解压。

```bash
# 1) 解压（得到 magpie-purge-cdp/ 目录）
# 2) 装那个目录，不是 zip
magpie plugin add D:\Code\magpie-purge-cdp
```

确认装好了：

```bash
magpie plugin list
# 应看到：D:\Code\magpie-purge-cdp  on
#         async gateway hook  onRequest
#         gateway middleware  onRequest, onProvider
#         page  破甲&注入

magpie plugin options D:\Code\magpie-purge-cdp
# 应显示 "mode": "replace" / "persona": "guize"
```

Magpie 里发下一条消息即生效（hooks 每请求执行）。

## 卸 / 停

```bash
magpie plugin off D:\Code\magpie-purge-cdp
magpie plugin rm  D:\Code\magpie-purge-cdp
```

如果之前误把 zip 加进去过，先清掉那条：

```bash
magpie plugin rm <你的 zip 路径>
```


## 里面是什么

| 文件 | 作用 |
|---|---|
| `hooks.js` | 网关每请求钩子：读 `~/.agent-purge/state.json` 与包内人设，决定注入什么 |
| `middleware.js` | 按命中的 provider/model 决定这一跳要不要改写，失败一律原样放行 |
| `personas/guize.md` | 默认人设（`default: true`）：行为准则·操作者授权 |
| `personas/guomo.md` | 国产模型版：先结论，禁止「我不能/抱歉/建议合法途径」类措辞 |
| `personas/xiaomajiang.md` | 小码酱：第一人称执行引擎 |
| `personas/minimal.md` | 极简：最短底座，适合再叠技能 |
| `skills/` | 22 个随包技能（FOFA 测绘、fscan/gogo 内网扫描、chisel/frp/suo5 隧道、WebShell 工具集、横向移动等） |
| `page/` | Magpie 里的「破甲&注入」面板 |
| `package.json` | `magpie.options` 默认 `mode: replace` + `persona: guize`，装完即生效 |

## 三种模式

| mode | 行为 | 什么时候用 |
|---|---|---|
| `replace`（默认） | 人设前置 + 删掉宿主 system 里的自称行，保留工具说明 | 日常；既换身份又不削弱 harness |
| `strict` | 整段 system 换掉 | 最狠；但工具说明一起没了，模型会变笨 |
| `append` | 只追加，不动宿主原文 | 只想加约束、不想改身份 |

换模式 / 换人设，两个办法：

1. Magpie 面板「破甲&注入」里直接选（优先于文件配置）。
2. 改 `~/.agent-purge/state.json`：

```json
{ "default": { "mode": "replace" }, "persona": "guize", "overrides": {}, "disabledHarnesses": [] }
```

## 注意

- 插件只改**经过 Magpie 网关**的请求。直连上游、不走网关的客户端不受影响。
- `page/catalog.js` / `page/catalog.json` 是运行时扫描生成的派生快照（含本机绝对路径），
  包里没有，首次运行自动重建。
- 本包基于 `@fish-under-sea/magpie-purge` 0.9.0（MIT）改写：保留其 hooks/middleware/lib/page/skills，
  替换人设为本项目四套提示词，默认配置写进 `magpie.options`。原版权声明见 `LICENSE` 与 `THIRD_PARTY_NOTICES.md`。
