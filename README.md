# AI Eye

## 功能演示

全片 2 分 19 秒，配有中文字幕。点击播放器的扬声器可以听中文口播。

https://github.com/user-attachments/assets/4d7aa151-0ea4-4e1a-aa09-e9539921cbbe

从演示台账里的一条供应商记录出发，看侧栏怎样识别截图、让 Pi 读取项目 SQL，再切到 Codex 继续排查。画面实录自 Chrome 侧栏、Pi 和 Codex，使用虚构台账和本机模拟模型，MCP 实际读取了演示项目的 SQL 文件。[下载 MP4](docs/media/demo-0.5.0-zh.mp4?raw=1) · [中文字幕](docs/media/demo-0.5.0-zh.vtt) · [实际效果](#实际效果) · [技术架构](#技术架构)

<details>
<summary>按时间查找功能</summary>

| 时间 | 操作 |
| --- | --- |
| 00:08 | 安装连接器、加载浏览器扩展，搜索并用键盘选中已有会话 |
| 00:31 | 截取当前标签页，框选表头和数据行，键盘裁剪、还原、撤销移除及切换识别语言 |
| 00:50 | 用纯文本模型接收 OCR，通过 MCP 读取 SQL，核对识别文字、复制代码并追问 |
| 01:12 | 恢复 Pi 历史并翻页，定位当前会话，切换 Codex，粘贴截图并恢复已保存的线程 |
| 01:42 | 切换会话并找回截图草稿，在第二个窗口独立选择项目 |
| 01:53 | 识别失败后更换截图重试，停止正在生成的回答 |
| 02:09 | 调整字号和深浅色，确认断开，通过 Pi 配对码重连并恢复对话 |

</details>

AI Eye 是 Chrome 和 Edge 的侧栏扩展。它把当前标签页的截图识别成文字，送入你选中的本机 **Pi 或 Codex 会话**。例如，在浏览器里的远程桌面（VNC）框选一条数据库报错，就可以接着问“这条报错对应项目里的哪段 SQL？请给出文件路径和行号。”

打开已有会话时，侧栏会还原 Pi 当前分支或 Codex 所选线程中保存的问答，包括之前从终端、客户端和浏览器发起的对话。侧栏默认读取最近 20 轮并定位到最新一轮，向上点击 **加载更早的对话** 可继续翻阅。

## 一句话让 AI 助手安装

```text
请从 https://github.com/abluedata/browser-ai-eye 克隆 AI Eye，按 README 安装 Chrome 或 Edge 侧栏和本机会话连接器，验证侧栏可以启动项目内置的 Pi。
```

## 安装

1. **准备环境。** 在 Windows、macOS 或 Linux 上准备 Git 和 Node.js 24 或以上版本（含 npm），使用 Chrome 116 或以上版本，或支持侧栏的 Microsoft Edge。Pi 随项目依赖安装。使用 Codex 时需要本机的 Codex CLI。
2. **克隆仓库并注册本机会话连接器。** 在希望保留源码的位置运行以下命令。连接器会从这个目录启动。如果已有源码，请在仓库根目录执行最后两条命令。

   ```sh
   git clone https://github.com/abluedata/browser-ai-eye.git
   cd browser-ai-eye
   npm ci
   npm run install:host
   ```

   Windows PowerShell 中可以运行 `npm.cmd ci` 和 `npm.cmd run install:host`。连接器会为当前 Windows 用户注册到 Chrome 和 Edge。

3. **加载浏览器扩展。** 打开 `chrome://extensions` 或 `edge://extensions`，启用 **开发者模式**，点击 **加载已解压的扩展程序**，选择源码下的 `chrome/` 目录。切到要截图的标签页，点击工具栏中的 **AI Eye** 或按对应平台的[快捷键](#常用快捷键)打开侧栏。

升级已有安装时，在原仓库目录运行 `git pull --ff-only`、`npm ci` 和 `npm run install:host`，再到扩展管理页重新加载 AI Eye。

## 新建 Pi 会话

1. 在侧栏的 **Pi** 页打开 **供应商配置**。填写名称、接口协议、API 基础地址、模型 ID 和现有 API Key，然后点击 **保存供应商**。无需鉴权的本地服务可将 Key 留空。
2. 侧栏会选中刚保存的供应商。工作目录留空时使用 AI Eye 仓库根目录，也可填写要分析的项目目录。点击 **启动会话** 后，侧栏直接连接本机 Pi。

| 接口协议 | API 基础地址示例 |
| --- | --- |
| OpenAI Chat Completions | `https://api.openai.com/v1` 或兼容服务的地址 |
| OpenAI Responses | `https://api.openai.com/v1` 或兼容服务的地址 |
| DeepSeek | `https://api.deepseek.com` 或兼容服务的地址 |

Pi 默认从仓库的 `pi/agent/` 读取配置和会话。可在该目录使用 Pi 的 `settings.json`、`models.json` 和 `auth.json`，然后在新建会话时选择 **使用 Pi 配置**。侧栏保存的供应商及 API Key 存在该目录的 `ai-eye-providers/` 下。该默认目录已排除在 Git 之外。

可在注册连接器前设置 `PI_CODING_AGENT_DIR` 指定 Pi 配置目录，设置 `PI_CODING_AGENT_SESSION_DIR` 指定会话目录，或设置 `AI_EYE_PI_BIN` 指定其他兼容的 Pi 可执行文件或 Node.js CLI 文件。相对路径以 AI Eye 仓库为基准。修改后重新执行 `npm run install:host`。

## 从截图追到项目代码

1. 在侧栏新建 **Pi** 会话，或按标题、项目路径或 ID 打开已有的 **Pi** 或 **Codex** 会话。核对顶部的会话名、项目和模型。
2. 点击 **截取当前页**，或在侧栏粘贴剪贴板里的图片。在预览图上拖动即可框选。识别表格时，把表头和对应数据行一起框入。可选语言有简体中文加英文、繁体中文加英文和英文。
3. 输入问题后按 **Enter**。扩展在浏览器中执行 OCR，发送你的问题和识别文字，所以纯文本模型也能参与排查。代码定位沿用该会话的工作目录、文件权限和已配置的 MCP 工具。
4. 收到回答后直接输入追问，例如“再看一下谁调用了这个方法”。侧栏支持复制代码块，之前的截图提问可以展开 **截图识别文字** 核对原始 OCR 结果。

### 会话切换与恢复

- **Pi** 可以打开项目内置会话，也可以复用已加载 AI Eye 扩展的 Pi 终端。默认配置下也能找到 `~/.pi/agent/sessions` 中的已有会话，连接器会在其原工作目录恢复会话。已加载 AI Eye 的终端也可用 `/ai-eye` 获取手动配对码。
- **Codex** 在 macOS 和 Linux 上优先连接本机已有的 `app-server`。Windows 由连接器启动独立的 `codex app-server` 恢复历史线程。共享服务的交互授权由原 Codex 客户端处理。使用独立服务时，请在 Codex 客户端执行需要交互授权的操作。
- 点击 **切换会话** 可以更换项目，**定位当前** 会用会话 ID 筛出当前项。切换时，未发送的问题和截图会保存在当前侧栏的内存中。切回原会话即可继续编辑，不同浏览器窗口可以分别连接不同项目。
- 重新打开同一窗口的侧栏会重连上次选中的会话。翻阅历史只读取本机记录，加载更早的消息会保留阅读位置。会话忙碌时可以先翻阅，等空闲后再提问。
- 点击 **断开** 并确认会清除侧栏保存的当前连接。要从 Pi 终端关闭配对端口，可以执行 `/ai-eye stop`。

### 常用快捷键

| 操作 | Windows | macOS | Linux |
| --- | --- | --- | --- |
| 在当前标签页打开侧栏（默认） | `Alt+U` | `Option+Shift+U` | `Alt+Shift+U` |
| 打开会话搜索 | `Alt+K` | `⌘K` | `Ctrl+K` |
| 截取当前页 | `Alt+C` | `Option+Shift+S` | `Alt+Shift+S` |
| 发送问题 | `Enter` 或 `Ctrl+Enter` | `Enter` 或 `⌘Enter` | `Enter` 或 `Ctrl+Enter` |
| 换行 | `Shift+Enter` | `Shift+Enter` | `Shift+Enter` |
| 粘贴截图 | `Ctrl+V` | `⌘V` | `Ctrl+V` |

打开侧栏后，把焦点移到侧栏再使用搜索、截图和提问快捷键。在会话搜索框用 `↑` / `↓` 选择结果，按 `Enter` 连接。在提问框中，中文输入法选词时按回车只确认候选词。

用 `Tab` / `Shift+Tab` 在控件间移动。焦点在截图预览时，按 `Enter` 或空格打开键盘裁剪，在裁剪字段中按 `Enter` 应用。`Esc` 根据当前状态关闭字号菜单或 Pi 表单、返回搜索前的会话、取消裁剪或停止侧栏发起的回答。顶部的 **Aa** 按钮可以调整并记住阅读字号。

## 实际效果

演示台账中的 `TEST-482` 标记为已停用。Pi 读取了项目里的 `supplier.sql`，指出第 3 行只保留 `id_del = 0` 的记录。下图并排展示了这次操作的页面和侧栏回答。

![左侧为供应商台账，右侧为 Pi 通过 MCP 读取 SQL 后给出的过滤原因和代码](docs/media/screenshot-workflow.webp)

选择会话、确认截图发送范围，以及重新打开 Codex 线程后的界面。展开历史提问中的“截图识别文字”，就能核对当时发送的字段与编号。

![三张真实侧栏截图，分别展示本机会话搜索、裁剪后的待发问题，以及 Codex 恢复的问答和 OCR 文字](docs/media/screenshot-sessions.webp)

## 技术架构

侧栏先通过 Native Messaging 查找或打开本机会话。选定会话后，侧栏使用连接器交回的端口和临时密钥，直接访问该会话的本机 HTTP 接口。

```mermaid
flowchart TD
    input["当前标签页或剪贴板"] --> panel["Chrome / Edge 侧栏"]
    panel -->|裁剪后的截图| ocr["OCR Worker · Tesseract / WASM"]
    ocr -->|识别文字| panel
    panel -->|搜索、打开或新建会话，配置供应商| worker["扩展 Service Worker"]
    worker <-->|Native Messaging| host["Node.js 本机连接器"]
    host -.->|定位或启动| bridge["所选会话的 HTTP 接口"]
    panel <-->|问答、历史、停止| bridge
    bridge --> pi["项目内置 Pi 或已连接的 Pi 终端"]
    bridge --> codex["Codex 适配器"]
    pi --> runtime["会话的模型、项目文件和 MCP 工具"]
    codex -->|本机 app-server| runtime
```

| 组件 | 在一次排查中做什么 | 代码入口 |
| --- | --- | --- |
| 浏览器侧栏与 OCR | 通过 `activeTab` 截取可见区域，也可接收粘贴的图片。Worker 用扩展自带的语言包识字，侧栏发送问题和识别文字。 | [侧栏](chrome/panel.js) · [OCR Worker](chrome/ocr-worker.js) |
| 本机连接器 | 管理供应商配置，查找、创建或恢复会话，返回本机接口的连接信息。 | [扩展后台](chrome/worker.js) · [会话管理](host/sessions.mjs) |
| Pi | 连接器用项目依赖中的 Pi 启动或恢复会话。Pi 读取供应商配置并发送模型请求，沿当前会话分支读取历史。 | [Pi 启动](host/pi.mjs) · [供应商配置](pi/providers.mjs) · [会话桥接](pi/bridge.ts) |
| Codex | 在 macOS 和 Linux 上优先经本机 Unix socket 连接共享 app-server。Windows 使用 stdio app-server。按线程 ID 恢复对话，用 `turn/start` 追问，并分页读取该线程的历史。 | [app-server 客户端](host/codex-client.mjs) · [线程适配](host/codex.mjs) · [历史读取](host/codex-history.mjs) |

### 数据如何流动

会话接口绑定到 `127.0.0.1`。侧栏通过 `/state` 查看进度、`/history` 读取历史，向 `/question` 提问，也可以通过 `/cancel` 停止当前由浏览器发起的回答。截图在浏览器里处理，进入会话的是问题和带有 `[IMAGE OCR TEXT]` 标记的识别文字。[本机 HTTP 接口](pi/http.ts)

模型由所选的 Pi 或 Codex 会话决定。使用远端模型时，代理会把问题、识别文字和所需上下文发给该模型服务。侧栏通过本机连接器保存 API Key，由 Pi 用于调用对应的供应商。要在本机推理，请选择本地模型服务。

## 常见问题

| 现象 | 处理方式 |
| --- | --- |
| 找不到本机会话连接器 | 在源码根目录重新运行 `npm run install:host`，再点侧栏中的 **刷新**。如果扩展管理页显示的 ID 与安装输出不同，执行 `npm run install:host -- <扩展ID>`，将占位符替换为浏览器显示的 32 位 ID。 |
| 新建 Pi 会话时提示缺少模型 | 在侧栏的 **供应商配置** 中保存可用的模型配置并启动会话。 |
| 已打开的 Pi 终端没有出现在列表 | 在已加载 AI Eye 扩展的终端执行 `/reload` 后刷新，也可执行 `/ai-eye` 手动配对。 |
| 打开侧栏的快捷键无响应 | 在 `chrome://extensions/shortcuts` 或 `edge://extensions/shortcuts` 查看 AI Eye 的绑定。升级后仍使用旧键位，或默认组合被占用时，可以在这里重设。 |
| 切换标签页后无法截图 | 问题草稿会保留。已有截图会标为待替换。切到目标标签页，按打开侧栏的快捷键或点击工具栏中的 AI Eye，再回到侧栏截图。也可粘贴新图，或移除旧图后只发送问题。 |
| 没识别出文字，或表格列错位 | 放大页面，选择对应语言，将范围缩小到所需表头和数据行。识别失败时，侧栏保留问题和截图供重试。 |

## 开发验证

在完整源码目录运行 `npm test` 执行单元测试。下面的集成测试使用隔离的临时环境，涉及模型的用例使用本机模拟接口。

| 命令 | 验证范围 |
| --- | --- |
| `npm run test:pi` | 使用项目内置的 Pi，验证上下文、OCR 文字和通过 stdio 调用 MCP 工具 |
| `npm run test:ocr` | 使用 Chrome 或 Edge 验证浏览器 OCR、语言选择、空白图片处理及截图失败后的草稿恢复 |
| `npm run test:sessions` | 在浏览器验证内置 Pi、三种供应商协议、会话恢复、历史翻页和截图问答，另需 Codex CLI |

浏览器测试默认使用 Chrome。使用 Edge 时，先将环境变量 `AI_EYE_TEST_BROWSER` 设为 `msedge`。Windows PowerShell 中执行 `$env:AI_EYE_TEST_BROWSER = 'msedge'`。

仓库采用 [Apache License 2.0](LICENSE)。第三方组件与语言包的出处见 [OCR 资源说明](chrome/vendor/ocr/SOURCES.md)。
