# 海鸥工坊 → Magpie 全量插件

把 [海鸥工坊（Seagull Workshop）](https://github.com/haiou-666/Haiou-workshop) 的**全部**技能、
共享指令和 REA MCP 接入，装进 [Magpie](https://github.com/rtk-ai/magpie) 的 Library，
让本机所有 agent 共享。

**一个技能都没少，一个字都没删。** 详见 [零删减证明](#零删减证明)。

---

## 一句话安装：只装一个插件

打开 Magpie → **扩展 / 插件** → **发现** → 页面底部的「已有想装的？」输入框，
填下面这行，点 **安装**：

```text
github:somnuszyf-debug/magpie-haiou-plugin
```

装完等十几秒（首次要导入 335 个技能并下载 REA 依赖），Magpie 会自己完成：

1. 把 335 个技能导入 Library，并按 10 个分区归组；
2. 注册 `rea` MCP（REA 6.7.0，207 个工具）；
3. 把两份海鸥指令合成一份共享指令，发给 `claude`、`codex`、`dsh`、`workbuddy`；
4. 执行 `magpie library sync`，把技能和 MCP 写到这些 agent 的配置里。

其他机器同样只需这一行，不用开终端、不用跑脚本。

原理：Magpie 的 Library 插件格式里确实**没有「共享指令」字段**，但 Magpie 的
**provider 插件**会在加载时执行 `package.json` 的 `main`。本插件的
`bootstrap/provider.mjs` 就挂在这个加载钩子上，后台调用 Magpie 官方 CLI
（`library plugin import` / `library instructions set` / `library instructions agents` /
`library sync`）完成剩下的事。全程不改 Magpie 本体。

安装日志（出问题先看它）：

```text
%USERPROFILE%\.config\magpie\plugin-data\magpie-haiou-plugin\install.log
```

重复安装同一个地址就是更新：`state.json` 里的版本或指令哈希变了才会重新导入，
否则日志只写一行 `up to date`。

插件代码本身要更新（不是技能内容）时，用：

```powershell
magpie plugin update
```

它只更新插件包；随后插件加载时的钩子会把新版本重新导入 Library。
如果某台机器上 `plugin update` 没有拉到新提交，`magpie plugin rm <地址>` 再
`magpie plugin add <地址>` 即可强制重取。

单插件安装不需要额外装 Node：自举脚本跑在 Magpie 自带的 Bun 上。
只有 `rea` MCP 本身需要 Node.js 22.19+/24.11+/26+，没有 Node 时其余技能与共享指令照常安装，
REA 会在装好 Node 后随下一次启动可用。

> ⚠️ 不要用 **Library → Claude 插件** 那个导入框。它只导入技能和 MCP，
> 不会加载 provider 钩子，因此不会写共享指令。单插件全装只认 **插件 / 发现** 页。

### 本地/离线备用

不能联网，或者要从本地改过的源码装：

```powershell
git clone https://github.com/somnuszyf-debug/magpie-haiou-plugin
cd magpie-haiou-plugin
.\install.ps1
```

不想开终端：在 GitHub 上 **Code → Download ZIP**，解压后双击 `install.cmd`。
它是 `install.ps1` 的双击入口，装完会停住让你看结果；解压出来的文件夹没有 `.git`，
所以按文件夹安装（能装、能同步，但不记录 git 来源）；用 `git clone` 下来的文件夹
会自动按 git 来源安装，后续能检测到本仓库的新提交。

前置：Windows PowerShell 5.1 或更高、Node.js 22.19+（22.x）、24.11+（24.x）或 26+（REA 6.7.0 的要求）、git。
Magpie CLI 默认从 `D:\devtool\magpie\magpie.com` 找，找不到就加 `-Magpie <路径>`。

---

## 装了什么

| 内容 | 数量 | 落在哪 |
|---|---|---|
| 技能目录 | 335 | `library/skills/<名字>/`，再由 Magpie 分发到各 agent |
| REA MCP | 1 个 `rea`，207 个工具 | `library.json` 里的 MCP 条目，程序由插件内的 `rea/launcher.mjs` 启动 |
| 共享指令 | 1 份 | `library/instructions.md`，由 4 个 agent 共享 |
| 上游溯源 | 335 个 SKILL.md 的哈希与逐文件清单 | `upstream.json` |

335 个技能 = 上游 payload 84 个 + specialist 250 个，加本插件补充的 `reverse-engineer-anything` 1 个，全部在列。

其中 17 个 `seagull-*`、`game-hacking`、`mobile-competitive-game-security`
这些上一版被硬排除的，这次一个不少。

`reverse-engineer-anything`（REA）原本不在上游发布物里——上游 334 个技能目录没有它，
上游 README 提到的 REA 指的是外部工具 `npx -y rea-agents`，不是技能目录。
本插件把它作为 `extras/skills/reverse-engineer-anything` 逐字节附带，作为第 335 个技能安装，
因此它和其余技能同属一个组头、能被一次全选、能分发给任何 agent；
本机原先那条没有 bundle 的同名副本会在安装时进备份并被插件副本替换。

海鸥工坊安装的 **REA MCP 也一并复刻**：插件带 `.mcp.json` 和固定版本的
`rea-agents@6.7.0` 启动器，导入后 Library 里会有一条名为 `rea` 的 MCP 服务器。
本机原来已有海鸥装的 REA 时，`install.ps1` 会先接管它的运行时和
`GHIDRA_INSTALL_DIR` / `JAVA_HOME` / `REA_RIZIN_COMMAND`，再让插件继续使用原名 `rea`，
不会重复下载，也不会变成 `magpie-haiou-plugin-rea`。

干净机器第一次安装或第一次启动 REA 时，会按插件的 `package-lock.json` 执行
`npm ci`，把运行时装到 `%LOCALAPPDATA%\magpie-haiou\rea\6.7.0`（约 114 MB）。

默认分发给 `claude`、`claude-desktop`、`codex`、`dsh`、`workbuddy`；
共享指令给 `claude`、`codex`、`dsh`、`workbuddy`（`claude-desktop` 的指令存在它自己的账号设置里，Magpie 会拒绝）。
开着 Magpie 的 MCP 路由时，这些 agent 通过 `magpie` 路由调用 REA；
Claude Desktop 不支持路由，它的配置里会保留一条直接的 `rea` 条目。

共享指令不是由 Library 插件格式声明，而是由插件的 provider 钩子调用
`magpie library instructions set` 写入；所以**插件页装一次就够了**。
`install.ps1` 现在只是本地/离线备用入口，额外多做一件事：接管本机早先由海鸥工坊装的
REA 运行时（复用 `GHIDRA_INSTALL_DIR` / `JAVA_HOME` / `REA_RIZIN_COMMAND`，不重复下载）。

335 个技能在 Library 页仍是
`competition / ctf / hunt / offensive / recon / reverse / seagull / wordpress / wp / 其他`
这 10 个分区，每个分区自带「全部」和 agent chip，可以只给一个分区。

这里有个 Magpie 的固定行为要说明：**只有 2 个以上来源组时它才画组头**。
本库 335 个技能全部来自同一个来源（本插件仓库），所以页面不再画 `haiou`
那一行组头，而是直接把 10 个分区铺开——之前那个 `haiou` 组头之所以出现，
是因为当时 `reverse-engineer-anything` 留在「本机」组，凑成了 2 个组。

要一次选中整包：点「选择」→ 勾「全部 335 个」→ 点右侧 agent chip，
等于组头 chip 的效果。

实现方式是给这 335 条记录写 `library.json` 的 `from: "somnuszyf-debug/magpie-haiou-plugin"`，不写 `skillGroups`：
Magpie 只会把「按来源」的组拆成上面那些分区，用户自建组会被拍平成一长条，
所以用 `from` 而不是 `skillGroups`。只改数据，不改 Magpie 本体，升级也不丢。

组头文字与组头 GitHub 按钮共用 `from` 这一个字段：写死为 `haiou` 会让按钮跳到
`github.com/haiou`（那不是本插件，装不了）。现在填的是本插件仓库，
组头一旦出现，文字就是仓库名、按钮打开
`https://github.com/somnuszyf-debug/magpie-haiou-plugin`。

想只给部分 agent：

```powershell
.\install.ps1 -Agents codex,claude
.\install.ps1 -SkillsOnly        # 装技能和 REA MCP，不碰共享指令
.\install.ps1 -WhatIf            # 只打印计划，什么都不改
```

不带 `-Agents` 时它给「本机 Library 里现有的所有 agent」，
不会写死 `dsh`、`workbuddy` 这类对方可能没装的 agent（写了不存在的名字 Magpie 会直接报错）。

只重建分组、不重装（例如手工把技能拆出组之后）：

```powershell
node tools\group-skills.mjs --lib "$env:USERPROFILE\.config\magpie\library.json"
node tools\group-skills.mjs --lib "$env:USERPROFILE\.config\magpie\library.json" --remove
```

改完 `library.json` 需要 `magpie library sync`（或重启 Magpie）才会刷新页面。

---

## 怎么感知上游更新

**比的是 exe 里两份负载的 SHA-256，不是 commit，也不是 tag。**

原因：上游经常只改 README、或者重复上传同一个 exe。按 commit 判断会天天报「有新版本」，
按负载哈希判断只在你真的换了技能时才报。

```powershell
.\update.ps1 -CheckOnly
```

| 退出码 | 含义 |
|---|---|
| `0` | 已是最新 |
| `10` | 上游有新负载，该重建了 |
| `1` | 出错 |

三种状态：

```text
current       记录的 commit == 上游 HEAD，秒回，不联网下载
same-payload  commit 变了但负载没变 → 记住这个 commit，下次不再下载
behind        负载真变了 → 退出码 10
```

`same-payload` 的结果记在 `.upstream-seen.json`（只留最近 20 个 commit），
所以上游改 README 不会让你每次都下 20 MB。

真的更新：

```powershell
.\update.ps1              # 检查 → 拉取 → 重建 → 逐字节校验 → 安装
.\update.ps1 -Force       # 负载没变也强制重建
.\update.ps1 -NoInstall   # 只重建和校验，不动库
```

### 仓库侧自动同步

`.github/workflows/sync-upstream.yml` 每天跑一次：
`check-upstream` 退出 10 才 `fetch → build → verify → commit`，否则整条流水线什么都不做。
也可以手动 `workflow_dispatch` 并勾 `force`。

这样别人 `git pull` 就能拿到最新技能，不需要自己在本地跑构建。

---

## 装给别人用：五种路径

先说结论：**Magpie 没有 `plugin update`。** 更新只有一个动作——
用**同一个 git 地址、同一个插件名**再装一次，它会原地替换。

`magpie library skill update <名字>` 对插件里的技能无效，实测输出是
`isn't from GitHub or a git repository; it's kept as it is`；
`library skill auto-update on` 对它们同样无效。这不是配置问题，是插件技能的来源类型决定的。

| 路径 | 前提 | 安装动作 | 装了什么 | 能感知更新 |
|---|---|---|---|
| ⓪ **单插件全装（推荐）** | 对方能上网 | 插件页输入 `github:somnuszyf-debug/magpie-haiou-plugin` | 技能 + REA MCP + 共享指令 + 分发 | 能，重装同一地址即可 |
| ① 只导技能与 MCP | 对方能上网 | `magpie library plugin import https://github.com/somnuszyf-debug/magpie-haiou-plugin agents=claude,codex,dsh,workbuddy` | 技能 + REA MCP（**不含共享指令**） | 能，`check-plugin` 零配置 |
| ② 对方从源码装 | 对方 clone 了这个仓库 | `.\install.ps1` 或 `.\install.ps1 -FromGit` | 同 ⓪，另接管旧 REA | 能，source 记成 git 地址 |
| ③ 对方只有文件夹 | 拷一个目录过去 | `magpie library plugin import <文件夹> agents=…` | 技能 + REA MCP（不含共享指令） | 不能，`check-plugin` 报 `unknown` |
| ④ 官方市场上架 | — | 目前做不到，见下 | — | — |

### 为什么官方市场不收

`magpie-community/plugins` 的 `index.json` 共 120 个包，`kind` 只有
`agent` / `gateway` / `middleware` / `opencode-*-auth` / `page` / `tools`——
**没有 `skills` 这一种**。纯技能包进不了官方市场，所以只能走 ⓪①②③。

如果你的仓库根目录同时有 `.claude-plugin/plugin.json` 和 `.claude-plugin/marketplace.json`，
Magpie 会把仓库当成「只有一个插件的市场」，`import` 依然可用；本仓库两个都放了。

### 插件名必须永久固定

实测：不同插件名 + 相同技能名 → Magpie 给技能加前缀 `<插件名>-<技能名>`，
`$seagull-reverse` 这类引用立刻全断。所以 **`plugin.json` 里的 `name` 一旦发布就不能改**。
本仓库固定为 `magpie-haiou-plugin`。

### 三条命令的含义

```powershell
.\update.ps1 -CheckOnly        # 海鸥上游有没有新技能（比 payload 哈希）
.\update.ps1 -CheckInstalled   # Magpie 里装的那份，比这个仓库旧不旧
.\update.ps1                   # 拉上游 → 重建 → 逐字节校验 → 安装
```

`-CheckInstalled` 的退出码同样是 `0` 当前 / `10` 落后 / `1` 出错。
它靠 Magpie 记录的 `source` 判断去哪比对；用路径装的（路径 ③）会明确告诉你比不了，
而不是假装「已是最新」。

---

## 零删减证明

任何人可以自己验，不信任这个仓库的说法：

```powershell
node tools\verify.mjs                                   # 对 upstream.json 逐文件校验
node tools\verify.mjs --exe <你下载的海鸥工坊.exe>        # 直接从二进制重算再比
node tools\selftest.mjs                                 # 更新检查的三条行为自检
```

当前构建的实测结果：

| 项 | 结果 |
|---|---|
| 技能目录 | 335 |
| 文件总数 | 928 |
| 与二进制逐字节一致 | 919 |
| 仅差 frontmatter `name:` 一行 | 2 |
| REA extras（来自 `rea-agents@6.7.0`） | 7 |

那 2 个不是删改正文，是**目录名和 frontmatter 对不上**——Magpie 用目录名识别技能，
不改就会在列表里显示成别的名字：

| 目录 | frontmatter 原名 | 改成 |
|---|---|---|
| `solve-challenge` | `逆向总控` | `solve-challenge` |
| `reverse-engineering-specialist` | `reverse-engineering` | `reverse-engineering-specialist` |

外加一处**目录改名**（内容不动）：`specialist/reverse-engineering` → `reverse-engineering-specialist`，
因为 payload 里已经有一个 `reverse-engineering`，Magpie 一个名字只能放一个目录。

全部改动都记在 `upstream.json` 的 `renames` / `frontmatterNameFixes` 里。

---

## 关掉 ≠ 删除

在 Magpie 里给某个 agent 关东西，**默认不动库里的文件**：

| 你想做的 | 命令 | 会不会删 |
|---|---|---|
| 某 agent 不要某个技能 | `magpie library skill agents <名字> none` | 不删，只取消勾选 |
| 只在这台机器关掉 | `magpie library skill off-here <名字>` | 不删，且 `sync` 不会把它又打开 |
| 临时撤下 MCP | `magpie library mcp off <名字>` | 不删，设置留着；`mcp on` 原样恢复 |
| 共享指令给谁 | `magpie library instructions agents <a,b…>` | 全库只有一份，只决定谁拿 |
| 撤掉 `haiou` 组头 | `node tools\group-skills.mjs --lib … --remove` | 不删技能，只是回到按来源分组 |
| 真删技能 | `magpie library skill rm <名字>` | 先进 Magpie 备份；`--no-backup` 才真删 |
| 真删 MCP | `magpie library mcp rm <名字>` | 才真删 |

共享指令只有**一份**，没有 per-agent 指令。想给某个 agent 单独的人设，只能在那个 agent 自己的配置里写。

---

## 卸载

```powershell
.\uninstall.ps1                  # 插件 + 技能 + REA MCP 移除，恢复装之前的共享指令
.\uninstall.ps1 -KeepInstructions
.\uninstall.ps1 -WhatIf          # 先演练
```

Magpie 没有 `library plugin rm`，所以卸载是「改 `library.json` + 把目录挪进备份」。
如果改索引失败，脚本会把目录**原样挪回去**——因为「目录没了但索引还在」会让所有 agent 的软链全断。

`reverse-engineer-anything` 已作为本插件的 extras 技能（第 335 个）安装，卸载会一起进备份。
插件注册的 `rea` MCP 条目也会从 `library.json` 和各个 agent 里移除；
已下载的 REA 运行时留在缓存目录，下一次安装可以直接复用。

---

## 目录结构

```text
package.json                 provider 插件入口（main → bootstrap/provider.mjs）
bootstrap/
  provider.mjs               插件加载钩子：拉起下面的自举脚本
  install.mjs                调用 Magpie CLI：import → instructions → sync
.mcp.json                    Magpie 读取的 REA MCP 清单
.claude-plugin/plugin.json   Magpie 认的插件清单
skills/<名字>/SKILL.md       335 个技能（334 个正文逐字节来自上游 + 1 个 extras）
rea/                         REA 6.7.0 锁定清单、启动器、许可证和工具清单
instructions/
  AGENTS.md                  payload\codex\AGENTS.md，原样
  system-prompt.md           payload\codex\system-prompt.md，原样
  combined.md                上面两份按 Magpie 发放顺序拼起来
tools/
  build.mjs                  从 exe 解出技能树
  verify.mjs                 对 upstream.json 或对 exe 校验
  check-upstream.mjs         上游变没变（退出码 10 = 变了）
  check-plugin.mjs           库里装的那份比这个仓库旧不旧（退出码 10 = 旧了）
  fetch-upstream.mjs         把最新 exe 抓到缓存目录
  selftest.mjs               三条行为自检
  library-edit.mjs           只改 library.json 索引，先写 .bak
upstream.json                这份构建的来源和全部哈希
install.ps1 / uninstall.ps1 / update.ps1
```

---

## 给上游维护者

如果海鸥官方愿意直接发一个 Magpie 能认的插件包，这个仓库的 `tools/build.mjs` 可以直接用：
它只做「解包 → 提升嵌套技能 → 对齐 frontmatter 名字 → 写树」，不做任何内容判断。
把 `RENAMES` 和 `alignFrontmatterName` 去掉就是纯逐字节导出。
