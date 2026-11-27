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

**0.5.0 新增历史会话还原。** 点击会话即可看到 Pi 当前分支或 Codex 所选线程中保存的问答，包括之前从终端、客户端和浏览器发起的对话。打开时定位到最新一轮，默认读取最近 20 轮，向上点击 **加载更早的对话** 可继续翻阅。

## 一句话让 AI 助手安装

```text
请从 https://github.com/abluedata/browser-ai-eye 克隆 AI Eye，按 README 的安装步骤把插件装到我使用的 Chrome 或 Edge，接入本机 Pi 或 Codex，并验证侧栏能找到我的会话。
```

## 安装

1. **准备环境。** 在 macOS 或 Linux 上准备 Git 和 Node.js 24 或以上版本（含 npm），使用 Chrome 116 或以上版本，或支持侧栏的 Microsoft Edge。本机至少要有一个已经配置好的代理命令 `pi` 或 `codex`。
2. **克隆仓库并注册本机会话连接器。** 在希望保留源码的位置运行以下命令。连接器会从这个目录启动。如果已有源码，请在仓库根目录执行最后两条命令。

   ```sh
   git clone https://github.com/abluedata/browser-ai-eye.git
   cd browser-ai-eye
   npm ci
   npm run install:host
   ```

3. **接入所用的代理。** 使用 Pi 时，在同一目录执行 `pi install "$PWD"`，然后在已打开的 Pi 会话中执行一次 `/reload`。使用 Codex 时，先确认能在目标项目中通过 Codex CLI 开始或恢复会话，连接器会按所选线程 ID 接入。
4. **加载浏览器扩展。** 打开 `chrome://extensions` 或 `edge://extensions`，启用 **开发者模式**，点击 **加载已解压的扩展程序**，选择源码下的 `chrome/` 目录。在要截图的标签页点击工具栏中的 **AI Eye** 打开侧栏。

升级已有安装时，在原仓库目录运行 `git pull --ff-only` 和 `npm ci`，再到扩展管理页重新加载 AI Eye。正在运行的 Pi 终端需要执行一次 `/reload`。

## 从截图追到项目代码

1. 在侧栏选择 **Pi** 或 **Codex**，按会话标题、项目路径或 ID 搜索。选中结果后，核对顶部的会话名、项目和模型。
2. 点击 **截取当前页**，或在侧栏粘贴剪贴板里的图片。在预览图上拖动即可框选。识别表格时，把表头和对应数据行一起框入。可选语言有简体中文加英文、繁体中文加英文和英文。
3. 输入问题后按 **Enter**。扩展在浏览器中执行 OCR，发送你的问题和识别文字，所以纯文本模型也能参与排查。代码定位沿用该会话的工作目录、文件权限和已配置的 MCP 工具。
4. 收到回答后直接输入追问，例如“再看一下谁调用了这个方法”。侧栏支持复制代码块，之前的截图提问可以展开 **截图识别文字** 核对原始 OCR 结果。

### 会话切换与恢复

- **Pi** 优先复用已打开的终端。选择已保存的会话时，连接器会在原项目目录中恢复其会话文件。也可以在目标终端运行 `/ai-eye`，将配对提示粘贴到侧栏底部。
- **Codex** 优先连接本机已有的 `app-server`，也可以由连接器启动本机 `codex app-server` 恢复历史线程。交互授权可回到相应的 Codex 客户端处理。
- 点击 **切换会话** 可以更换项目，**定位当前** 会用会话 ID 筛出当前项。切换时，未发送的问题和截图会保存在当前侧栏的内存中。切回原会话即可继续编辑，不同浏览器窗口可以分别连接不同项目。
- 重新打开同一窗口的侧栏会重连上次选中的会话。翻阅历史只读取本机记录，加载更早的消息会保留阅读位置。会话忙碌时可以先翻阅，等空闲后再提问。
- 点击 **断开** 并确认会清除侧栏保存的当前连接。要从 Pi 终端关闭配对端口，可以执行 `/ai-eye stop`。

### 常用快捷键

| 操作 | 快捷键 |
| --- | --- |
| 在当前标签页打开侧栏 | `Alt+Shift+U`，macOS 使用 `Option+Shift+U` |
| 打开会话搜索 | `Ctrl+K` / `⌘K`，用 `↑` `↓` 选择，`Enter` 连接 |
| 在侧栏内截图 | `Alt+Shift+S`，macOS 使用 `Option+Shift+S` |
| 发送问题 | `Enter`，也支持 `Ctrl+Enter` / `⌘Enter`。中文输入法选词时按回车只确认候选词 |
| 换行 | `Shift+Enter` |
| 粘贴截图 | `Ctrl+V` / `⌘V` |
| 退出当前操作 | `Esc` 返回搜索前的对话、取消裁剪或停止当前由浏览器发起的回答，具体动作取决于焦点和当前状态 |

用 `Tab` / `Shift+Tab` 可在控件间移动。焦点移到截图预览后按 `Enter` 可打开键盘裁剪。顶部的 **Aa** 按钮可以调整并记住阅读字号。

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
    panel -->|搜索、打开会话| worker["扩展 Service Worker"]
    worker <-->|Native Messaging| host["Node.js 本机连接器"]
    host -.->|定位或启动| bridge["所选会话的 HTTP 接口"]
    panel <-->|问答、历史、停止| bridge
    bridge --> pi["Pi 扩展"]
    bridge --> codex["Codex 适配器"]
    pi --> runtime["会话的模型、项目文件和 MCP 工具"]
    codex -->|本机 app-server| runtime
```

| 组件 | 在一次排查中做什么 | 代码入口 |
| --- | --- | --- |
| 浏览器侧栏与 OCR | 通过 `activeTab` 截取可见区域，也可接收粘贴的图片。Worker 用扩展自带的语言包识字，侧栏发送问题和识别文字。 | [侧栏](chrome/panel.js) · [OCR Worker](chrome/ocr-worker.js) |
| 本机连接器 | 接收扩展的 `list`、`open` 请求，查找 Pi 进程、会话文件和 Codex 线程，返回所选会话的连接信息。 | [扩展后台](chrome/worker.js) · [会话管理](host/sessions.mjs) |
| Pi | 在线会话复用原进程，存档会话从原项目目录以 RPC 模式恢复。Pi 扩展接收提问，历史读取沿当前会话分支进行。 | [Pi 会话恢复](host/pi.mjs) · [会话桥接](pi/bridge.ts) |
| Codex | 优先经本机 Unix socket 连接共享 app-server，也可启动 stdio app-server。按线程 ID 恢复对话，用 `turn/start` 追问，并分页读取该线程的历史。 | [app-server 客户端](host/codex-client.mjs) · [线程适配](host/codex.mjs) · [历史读取](host/codex-history.mjs) |

### 数据如何流动

会话接口绑定到 `127.0.0.1`。侧栏通过 `/state` 查看进度、`/history` 读取历史，向 `/question` 提问，也可以通过 `/cancel` 停止当前由浏览器发起的回答。截图在浏览器里处理，进入会话的是问题和带有 `[IMAGE OCR TEXT]` 标记的识别文字。[本机 HTTP 接口](pi/http.ts)

模型由所选的 Pi 或 Codex 会话决定。如果会话使用远端模型，代理会按照原有配置把问题、识别文字和所需上下文发给模型服务。要让推理也在本机进行，请在代理会话中选择本地模型。

## 常见问题

| 现象 | 处理方式 |
| --- | --- |
| 找不到本机会话连接器 | 在源码根目录重新运行 `npm run install:host`，再点侧栏中的 **刷新**。如果扩展管理页显示的 ID 与安装输出不同，执行 `npm run install:host -- <扩展ID>`，将占位符替换为浏览器显示的 32 位 ID。 |
| Pi 会话没有出现在列表 | 在目标 Pi 终端执行 `/reload` 后刷新。也可执行 `/ai-eye` 手动配对。 |
| 切换标签页后无法截图 | 在目标标签页点击一次工具栏中的 AI Eye，再截取当前页。 |
| 没识别出文字，或表格列错位 | 放大页面，选择对应语言，将范围缩小到所需表头和数据行。识别失败时，侧栏保留问题和截图供重试。 |

## 开发验证

在完整源码目录运行 `npm test` 执行单元测试。下面的集成测试使用隔离的临时环境，涉及模型的用例使用本机模拟接口。

| 命令 | 验证范围 |
| --- | --- |
| `npm run test:pi` | 使用已安装的 Pi，验证已有上下文、纯文本模型、OCR 文字和通过 stdio 调用 MCP 工具 |
| `npm run test:ocr` | 使用 Chrome 验证浏览器 OCR、语言选择和空白图片处理 |
| `npm run test:sessions` | 使用 Chrome、Pi 和 Codex 验证会话选择、历史翻页、截图问答和重新连接 |
| `AI_EYE_TEST_BROWSER=msedge npm run test:sessions` | 使用已安装的 Edge 执行同一套会话测试 |

仓库采用 [Apache License 2.0](LICENSE)。第三方组件与语言包的出处见 [OCR 资源说明](chrome/vendor/ocr/SOURCES.md)。
