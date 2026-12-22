# AGENTS.md — HAJIMI 仓库开发指南

本文件面向在本仓库中工作的编码 Agent。适用范围是整个 `CaptainKAZ/hajimi` 仓库；目前没有更深层的 `AGENTS.md`。若未来出现嵌套文件，以离目标文件最近的规则为准。

本指南以 **v1.1.0 时的 `main`** 为准。规则冲突时的优先级：

1. 用户当前明确提出的要求；
2. 可执行代码、测试和 CI 所体现的真实行为；
3. 本文件；
4. `docs/`、README 中的叙述性说明。

文档必须与实现同步。`docs/web-ide.md`、`docs/web-ide-mcp.md`、`docs/web-ide-tutorial.md` 的 PWA 说明已按当前实现校准（导航 network-first、单 owner 可续跑、目标覆盖率状态）。如果再次发现“代码已修但文档仍是旧行为”，要在同一个变更里修正文档，而不是把漂移留成已知问题。

---

## 1. 项目定位与硬约束

HAJIMI（Hostless AI-native JTAG & Inspection Mambo IDE）是面向 Mambo / Zephyr / STM32 的纯静态、零安装、可在浏览器里编译/烧录/调试的 Web IDE，同时提供通用 VS Code 扩展和本地 MCP 桥。

固定事实：

- 主要用户界面语言是**中文**；技术标识符、命令、路径和协议字段保持英文。
- 当前三块板卡 ID：`robomaster_board_c`（默认）、`robomaster_board_a`、`dm_mc02`。Runner：`stlink`（WebUSB）与 `cmsis-dap`（WebHID）。不要用展示名或别名替代这些稳定 ID。
- 静态站点入口：`https://captainkaz.github.io/hajimi/`。生产页面无后端编译服务，所有编译/调试能力在浏览器 Wasm/Worker 中运行，或在用户本地 VS Code 中运行。
- 当前 37 个 MCP 工具、6 个域，三端共享相同名称、顺序、参数和安全等级。数量与名字是测试断言的一部分，不是描述性数字。
- 禁止把凭据、PAT、本机绝对路径或内网/私有镜像写进任何 tracked 文件。
- 除非用户明确要求，不要合并 PR、改 release tag、改 `main` 历史或修改真实硬件。需要装依赖时优先项目内目录（`node_modules`）或容器，不做系统级、全局安装。

### 1.1 绝对不要做的事

- 不要提交 `.wasm`、`.gz`、`.a`、`.o`、`.elf`、`.bin`、`.FLM`、`.flm`、`.vsix` 或超过 1 MiB 的新文件。逐文件哈希与来源由 `upstream-pins.json` 锁定。
- 不要手改 `node_modules/`、`dist/`、`.pages-dist/`、`.sdk-out/`、`CHANGELOG.md` 或 release-please 维护的版本号。它们是安装/构建/发布机器人的产物。
- 不要绕过 `HardwareArbiter`、CSP、断电确认、GitHub token 校验或供应链门禁来“让测试过”。
- 不要为了让路径断言通过而写死机器路径、工作区绝对路径、单台探针序列号或本地缓存位置。
- 不要用 `git push --force` 覆盖 `main` 或其他人的分支；若必须更新自己的 PR 分支，用 `--force-with-lease` 并先确认远端提交仍是自己的。
- 不要把失败测试改成“只检查字符串存在”；测试要验证实际行为与用户可见结果。
- 不要只凭 README 的叙述推断代码行为；先读实现和测试。

---

## 2. 仓库地图

```text
hajimi/
├── packages/
│   ├── core/                 @hajimi/core：跨平台纯 TypeScript 引擎
│   ├── vscode-ext/           captainkaz.hajimi-vscode：Universal 扩展（Node + Web）
│   └── cli/                  @hajimi/cli：stdio MCP + 回环 WebSocket 桥
├── scripts/
│   ├── build_gh_pages.mjs   静态站点/清单/PWA/桥接脚本总装
│   ├── pwa/                 PWA SW 与更新客户端的独立模板
│   ├── build_zephyr_offline_pack.mjs
│   ├── export_board_sdk.mjs
│   ├── fetch_upstream_toolchains.mjs
│   ├── package_vsix.mjs
│   ├── prepare_web_channel.mjs
│   ├── check_upstream_updates.mjs
│   ├── verify_clean_provenance.mjs
│   └── build_wasm_toolchain.sh / build_gdb_wasm.sh
├── tests/pwa/                真实 Chromium + SW/CacheStorage/IndexedDB E2E
├── docs/                     架构、教程、MCP 契约、AI 接入文本
├── configs/                  tracing / 可选 Zephyr 库的附加配置
├── assets/                   源码控制的品牌、截图；构建产物下载到此处但被忽略
├── .github/workflows/        CI、部署、发布、SDK 导出、上游滚动
├── upstream-pins.json        上游版本与 SHA-256/commit 的唯一锁清单
├── release-please-config.json / .release-please-manifest.json
├── package.json              workspace 根脚本、版本、依赖
├── package-lock.json         npm 锁文件
├── tsconfig.base.json        严格 TS 基准配置
└── README*.md / CONTRIBUTING.md / CHANGELOG.md
```

`assets/` 下除 SVG、截图等源码资源外，多数二进制是 CI 下载/导出的临时物，`.gitignore` 忽略它们。`packages/*/dist`、`node_modules`、`media` 也都被忽略。

---

## 3. 工具链、构建与测试

### 3.1 环境

- Node.js 要求：`>=22.6.0`。CI 与完整 JSPI 单测使用 **Node.js 24**；优先与 CI 同版本。
- npm workspaces，使用 `package-lock.json` 与 `npm ci`。不要自行切换 pnpm/yarn 或提交别的锁文件。
- 在 Windows 上若系统 PATH 没有合适 Node，使用已有的项目/运行时，不要写进仓库。WSL、Windows、Linux 的 `node_modules` 原生依赖（如 esbuild）不可混用；遇到平台二进制错误，在目标平台的**项目内**重新安装。
- PWA E2E 需要 Playwright Chromium。CI 用 `npx playwright install --with-deps chromium`；本地可让 Playwright 使用已有 Chrome，无需全局安装。

### 3.2 标准命令

```bash
npm ci
npm run build
node --test packages/vscode-ext/tests/*.test.ts
npm test
npm run test:e2e
node scripts/verify_clean_provenance.mjs --repo .
git diff --check
```

每条命令的边界：

| 命令 | 实际作用 |
| --- | --- |
| `npm run typecheck` | 递归运行三个 workspace 的 `tsc --noEmit` |
| `npm run build` | `typecheck` → esbuild 打 `core/dist/index.js` → 打扩展 Node/Web 两个 bundle → `tsc` 构建 CLI |
| `npm test` | **只运行** `packages/core/tests/*.test.ts`（root script） |
| `node --test packages/vscode-ext/tests/*.test.ts` | 运行扩展/Webview/MCP 集成测试；应在 build 后运行 |
| `npm run test:e2e` | 运行 `tests/pwa/*.e2e.mjs`，真实浏览器 + 真实 Service Worker |
| `npm run verify:provenance` | 执行供应链洁净门禁 |
| `git diff --check` | 行尾空白、冲突标记等基础检查 |

单独跑某条用例可用 `node --test --test-name-pattern="..." <文件>`。不要将 `npm test` 当成“全部测试”——它不含扩展测试和 E2E。

完整回归：

- 可选将 [ttwards/mambo](https://github.com/ttwards/mambo) 按 `upstream-pins.json` 检出，并设 `MAMBO_REPO_ROOT`，让真实 SVD / `mambo_trace.h` 回归执行；没有该变量时对应断言可能 skip。
- CI 的 `HAJIMI CI` 有两个 job：`Build, Typecheck & Unit Tests` 和 `PWA Browser End-to-End Tests`。只等第一个绿就宣布完成是不够的。

### 3.3 构建输出与源码边界

- `packages/core/src/index.ts` 是 core 公共出口；新增跨包公共 API 要从这里导出。
- `packages/vscode-ext/src/extension.ts` 是扩展 composition root；构建产物在 `dist/node/extension.js` 与 `dist/web/extension.js`。
- Web 扩展使用 esbuild alias 把 `sql.js`、`node:zlib` 指到 `just-bash-stubs`；不要删除这些别名或让 Node-only 模块泄漏进 browser bundle。
- CLI 由 TypeScript 编译到 `packages/cli/dist`，入口 bin 是 `hajimi-cli`。
- 根 `npm run build` 用 esbuild 产出 core 的运行时 bundle；不要直接修改 `dist` 来修源码 bug。
- 构建可能修改被忽略的 dist 文件，这是正常的；`git status` 只应出现你打算提交的源码/文档/测试变更。

---

## 4. 架构总览

### 4.1 一次浏览器请求的完整链路

```text
GitHub Pages / 本地静态预览
  index.html
    ├─ vscode-web standalone Workbench (/out, /extensions, /perfetto)
    ├─ hajimi-hw-bridge.js       顶层 Window 桥
    ├─ webmcp-host-shim.js       navigator.modelContext
    ├─ sw-offline.js             PWA 离线 SW
    └─ assets-manifest.json      部署清单/哈希/预缓存目标

Web Extension Host（Browser Worker）
  extension.ts
    ├─ MamboSidebarViewProvider / 各诊断 Webview
    ├─ MamboSidebarViewProvider → MamboWestTerminal → DefaultMamboCoreAdapter → @hajimi/core
    ├─ MamboGdbDebugAdapter / Perfetto / registers 等
    ├─ MamboMcpRouter（WebMCP BroadcastChannel、vscode.lm、本地 CLI WS）
    ├─ HardwareArbiter（硬件互斥 + Level 0/1/2 门禁）
    └─ hajimi-fs（IndexedDB / 本地目录 / 内存）
```

Browser Worker 没有顶层 `navigator.usb.requestDevice` 用户手势能力，也无法直接读取地址栏。需要这些能力的操作必须走顶层桥：

- `hajimi-hw-bridge.js`：顶层 Window，`BroadcastChannel('hajimi-hw-bridge')`，负责 WebUSB/WebHID 授权与 HID 报文转发、多探针枚举、目录选择、URL/深链、PWA 状态/预缓存/清理/更新。
- `webmcp-host-shim.js`：顶层 Window，`BroadcastChannel('hajimi-mcp')`，将 `navigator.modelContext.listTools()/callTool()` 或本地工具注册桥接到扩展的 `MamboMcpRouter`。
- CLI 另起回环 WebSocket（默认 `ws://127.0.0.1:17890`）连接浏览器页面，并对外提供 stdio MCP。

### 4.2 `@hajimi/core`：纯 TS、可跨浏览器 Worker/Web/Node

Core 不依赖 VS Code UI，测试可在 Node 下直接跑。主要模块分组：

- 编译：`wasi-llvm-app.ts`（WASI Preview 1 内存运行时）、`compiler-pipeline.ts`（增量/全量/optLevel/tracing 构建）、`cmake-parser.ts`、`object-cache.ts`、`gzip-loader.ts`。
- Board SDK：`manifest.json` + Tier-1 `isa-runtime.bin.gz` + Tier-2 `sdk-sources.json.gz` + Tier-3 `prewarmed-objs.bin.gz`。标准与 `-tracing` 变体分库存放；tracing 数据库为 `hajimi-ide-object-cache-tracing`。`zephyr-tree-overlay.ts` 负责只读上游树、本地覆写 `OVR` 和离线分片。
- 配置/生成：`pyodide-kconfig-dts.ts`、`kconfig-dts-browser.ts` 优先 Pyodide `kconfiglib`，确定性合并是离线兜底。
- C/LSP/格式化：`c-ast-lsp.ts`（web-tree-sitter 编译数据库驱动）、`clang-format-wasm.ts`。
- 调试/分析：`cortex-m-rsp.ts`、`gdb-wasm-host.ts`、`svd-parser.ts`、`build-analyzer.ts`、`dts-pinout-analyzer.ts`、`crash-inspector.ts`、`hex-memory.ts`、`live-watch.ts`、`target-console.ts`。
- 追踪：`perfetto-encoder.ts`、`perfetto-sql.ts`、`sysview-decoder.ts`、`swd-profiler.ts`。
- 探针/复现：`webusb-stlink.ts`、`webhid-cmsis-dap.ts`、`probe-registry.ts`、`repro-bundle.ts`。
- 常用类型与板卡常量：`types.ts`。

约束：

- Core 新功能优先写成接受显式依赖/适配器（`fetchImpl`、USB/HID interface、clock 等）的纯函数或类，便于 Node 单测与多端复用。
- `plotter_demo` 等应用会触发动态 Kconfig 与 Zephyr 子系统 fallback；不要假设“默认 template 能编”就覆盖所有 App。
- 构建失败要保留真实编译器/链接器诊断；不要把失败的 exit code 包装成成功，也不要在 UI 中吞掉诊断。
- 对象缓存键包含源内容/选项/board/variant；改动键语义需同时验证增量命中与隔离，不要无故清空用户已有缓存。

### 4.3 `vscode-ext`：扩展主进程/Worker 与 Webview

- `extension.ts`：注册全部命令、视图、状态和 `runAction`；新增命令/动作要同时改 `package.json` contributes 与测试。
- `types.ts`：`SidebarBuildState`、硬件授权模式、协议消息等共享类型；Webview 的 progress 字段也在这里。
- `default-core-adapter.ts`：把 core 编译/探针/调试能力接到扩展和 `HardwareArbiter`，含 Web Worker 桥 RPC。
- `hardware-arbiter.ts`：所有烧录、写寄存器、Live Watch 写、Hex 写、GDB 控制等必须走安全门禁。
  - Level 0：只读/工作区操作。
  - Level 1：烧录/复位类；要求 24V 动力断开或架空确认；Agent `prompt` 默认每次确认，`session_trust` 仅会话内信任 Level 1。
  - Level 2：任意强写/停核/控制；无论是否 session trust 都强制物理安全确认。
  - 烧录统一经 `flashAtomic`：先暂停 Plotter 探针，再烧录并恢复，`finally` 必须释放。
- `west-terminal.ts`：`HAJIMI West`、just-bash、Wasm ARM binutils、扩展 `west` 子命令。不要在这里加入 Node-only API 破坏浏览器。
- `hajimi-fs-provider.ts`：`hajimi-fs` 虚拟文件系统、workspace seed、IndexedDB/本地目录/内存模式、SDK 覆写与树。
- `repo-workspace-manager.ts`、`github-auth.ts`：新建 App/仓库/GitHub 授权。Token 不能落普通文件或日志；桌面与 Web 的存储策略不同。
- `agent-bridge.ts`：MCP 工具定义、分域路由、Level 门禁和格式化返回；`packages/cli/src/tool-catalog.ts` 是外部 CLI 的镜像，`packages/vscode-ext/package.json#contributes.languageModelTools` 是 VS Code LM 声明。
- `*-view.ts` / `sidebar-view.ts`：Webview HTML/CSP/消息。`perfetto-view.ts` 也代理串口示波器跨插件 API。
- `gdb-debug-adapter.ts`、`gdb-mi-parser.ts`、`c-symbol-indexer.ts`：DAP/MI 解析与索引。

Webview 规范：

- 每个 HTML 面板必须有严格 CSP；样式/脚本遵循现有 nonce 或 hash 方式。不要为了新按钮移除 CSP。
- 根样式保持 `html, body { width:100%; height:100%; margin:0; padding:0; }` 等现有布局约束。
- 内联脚本在 TypeScript 模板字符串里生成时，正则反斜杠、反引号、`${...}` 都容易转义错误。修改后必须跑 webview 运行与点击测试。
- 不把未转义的用户/文件文本拼进 `innerHTML`；优先 `textContent`/现有 `escapeHtml`。
- 所有操作按钮应产生真实 `vscode.postMessage`；测试会点击每个按钮。

### 4.4 `@hajimi/cli`

- `mcp-server.ts`：stdio JSON-RPC MCP server + 回环 WS bridge；默认 host `127.0.0.1`、port `17890`。Origin 白名单只允许 GitHub Pages 与 localhost/127.0.0.1，多 Tab 按 session 路由；修改协议/白名单须加安全测试。
- `tool-catalog.ts`：与扩展 `MAMBO_MCP_TOOLS` 精确镜像。
- `skills/mambo/SKILL.md` 与引用文档是发布包内容，不能留空/占位；改路径或工具名要同步。
- CLI 的 stdio 消息可用 Content-Length LSP framing 或 NDJSON；日志只能写 stderr，stdout 保留协议消息。

### 4.5 浏览器端持久化与身份

当前使用的存储名（不是可随意改的 cosmetic string）：

- `hajimi-ide-offline-<commit12>-<manifestHash12>`：SW 离线缓存代。
- `hajimi-assets-v1` / IndexedDB `hajimi-assets-cache-v1`：gzip 资源与持久化资产缓存。
- `hajimi-ide-object-cache` / `hajimi-ide-object-cache-tracing`：编译 `.o` 缓存。
- `hajimi-zephyr-tree-v1`：只读上游树缓存。
- `hajimi-fs-v4`：工作区文件（versioned schema，不要无声改 schema）。
- `hajimi-pwa-cache-jobs`：PWA 预缓存任务诊断记录。
- 通道/锁：`hajimi-hw-bridge`、`hajimi-mcp` 及由通道名派生的 `:hardware-owner` 等。

`scripts/prepare_web_channel.mjs` 会把部分 `hajimi-` 名字改成 `hajimi-preview-`，让 `/preview/` alpha/beta 与生产隔离。新增会被预览页面访问的 DB/通道/缓存名时必须评估并更新这个脚本及 `packages/core/tests/web-channel.test.ts`；不要只靠改注释。

---

## 5. PWA / Service Worker 子系统（高风险区）

相关文件：

- `scripts/pwa/sw-offline.template.js`：真实 SW 源码，非转义模板字符串；由 `renderOfflineServiceWorkerJs` 替换 `__HAJIMI_BUILD_VERSION__`、`__HAJIMI_CORE_SHELL_URLS__`、`__HAJIMI_PRECACHE_CONFIG__`。
- `scripts/pwa/update-client.template.js`：嵌入页面的 SW 注册/更新状态机。
- `scripts/build_gh_pages.mjs`：`HAJIMI_HW_BRIDGE_JS`、`WEBMCP_HOST_SHIM_JS` 仍在该文件的大模板字符串中；另负责 manifest、缓存代、资源元数据。
- `tests/pwa/pwa-fixture-server.mjs`：最小真实 HTTP 服务；直接使用生产生成函数来生成页面与 SW。
- `tests/pwa/pwa-offline.e2e.mjs`、`pwa-update.e2e.mjs`、`pwa-multiwindow.e2e.mjs`：真实浏览器测试。
- `packages/vscode-ext/src/extension.ts` / `sidebar-view.ts` / `types.ts`：宿主桥 RPC、任务 UI。

### 5.1 预缓存数据流

1. 用户点击侧边栏预缓存 → 扩展 `triggerPwaPrecache()` 在 `hajimi-hw-bridge` 发 `host.pwaPrecache`。
2. 顶层桥申请 `storage.persist()`，取得 active SW，向它发 `hajimi.pwa.precacheAll`；进度通过 `host.pwaPrecacheProgress` 回到扩展，最终 `host.pwaPrecacheResult`。
3. 每次构建在 `writeAssetsManifest()` 生成**显式** `precacheTargets`；同时写 `precacheShellFiles`、`precacheFileMeta`（每个 shell 文件 size/sha256）、`fileHashes`（`.gz`、GDB JS、SVD 等）、`fullSdkAssetFiles`。完整清单写 `assets-manifest.json` 和 `assets/assets-manifest.json` 两份。
4. `pwaBuildVersion = <seed commit 前12位>-<assetsManifest 文本 sha256 前12位>`，`CACHE_NAME = hajimi-ide-offline-<pwaBuildVersion>`。改清单字段或换 commit 会产生新缓存代，这是预期行为。
5. SW 清单里的 `pwaCacheName` 必须等于自己的 `CACHE_NAME`，否则返回 `CACHE_GENERATION_MISMATCH`，不允许拿新清单写旧桶。

### 5.2 预缓存任务不变量

- **单 owner**：同一时刻 `activePrecacheJobs` 中每个 `CACHE_NAME` 只能有一个任务。重复/多窗口请求是 attach 到同一 job 并订阅进度，不是另起下载。订阅键必须同时包含 Client 与 `requestId`，否则第二个调用方会抢走第一个的事件。
- **可续跑**：Cache Storage 中已存在且通过 metadata（size/sha256，若提供）校验的目标直接复用；只有缺失/损坏/失败项重试。成功项在页面刷新/重试后仍在。不要恢复 `force=true` 全量重下作为普通重试；UI 文案是“继续补齐”。
- **逐文件鲁棒性**：worker pool（默认并发 4），每个 URL 最多 3 次、每次 timeout 180s、指数退避加抖动；一个挂起请求不能阻塞整个 pool。不要把整批 `Promise.all` 配一个无分项 timeout 的做法改回来。
- **失败可诊断**：结果包含 `failedItems`（URL/reason/status/attempts）；`hajimi-pwa-cache-jobs` 的 IndexedDB 记录维护 `running/partial/complete/failed` 与 counts。不要再次静默吞掉单个失败。
- **URL 级而非字节级**：当前只保证已完成 URL 持久化；没有 Range 分片续传，不要声称实现了字节级断点续传。
- **不要提前删旧代**：成功预缓存只写当前代；不要因为新代 complete 就删除旧代，其他窗口还可能需要旧 chunk。SW 激活最多保留一代过渡缓存；只有显式维护清理才可激进删所有 `hajimi-ide-offline-*`。
- **清理互斥**：`host.pwaClearCache` 经 Web Lock 选唯一 owner；等待者观察结果而非重复回复。SW 内用 `maintenanceInProgress` 阻止和预缓存交叉；任务进行中清理返回 `PRECACHE_BUSY`，清理中预缓存返回 `CACHE_MAINTENANCE_BUSY`。不要绕过这两个检查直接删桶。

### 5.3 状态必须按“目标集合覆盖率”

运行时把资源懒写入同一个 `hajimi-ide-offline-*` 桶是正常的（例如 Workbench 终端打开时的 xterm / xterm addons、带查询串的 extension-host iframe）。它们**不是**预缓存失败、Zephyr 上游文件或额外目标。

- `collectPwaStatus()` 只数**当前缓存代**中 `precacheTargets` 的命中数：`cachedEntries = 命中预期目标数`、`expectedEntries = 目标列表长度`、`extraCachedEntries = 桶中预期外条目数`、`missingEntries/missingEntriesCount` 为缺失目标。
- `offlineReady` 必须满足：有 active controller、目标数 > 0、**每个预期目标都在缓存中**。绝不能用 `bucket 总条目 >= 声明数`；实测曾出现运行多出 6 个 xterm/iframe 条目可掩盖缺失目标。
- `precacheTargets` 由构建器统一生成并排序，包含 canonical fallback（如 `assets/toolchain/gdb-manifest.json`）；`precacheTargetCount` 必须等于其长度。SW 优先直接消费这个列表，旧 manifest 无列表时才走 derived fallback。不要又在两个地方各自推导目标后漂移。
- `fullSdkAssetFiles` 默认包含 Pyodide 与 `zephyr-offline/*`；基础/完整目标数必须与过滤后列表一致。
- 当前完整线上目标约 1700+ 个，总内容约 380+ MiB（随版本变化）。测试、文档不要写死旧数字；需要统计时读实际 manifest。

### 5.4 更新生命周期

- 首次安装（`!self.registration.active`）SW 可自动激活；**升级**必须保持 waiting，直到页面显式发 `hajimi.pwa.skipWaiting`。
- 新版页面发送时带 `protocolVersion: 2`。页面状态机：`ready → applying → reloading`，等待 `controllerchange` 后才 `reload()` 恰好一次；超时/失败恢复“重试更新”。不要恢复“只发消息并永久禁用按钮”的旧逻辑。
- 其它已打开窗口只显示“新版本已接管/刷新到新版”，不强行 reload；只有发起更新且已切换的页面自己刷新。
- 旧页面兼容：旧客户端发来的 `skipWaiting` 没有 `protocolVersion`，SW 激活后调用该 `WindowClient.navigate(source.url)` 一次，避免旧页面卡死。移除这个兼容前必须确认旧客户端已经完全淘汰并有迁移测试。
- 导航请求是 network-first（短超时后回缓存）以保证更新后加载新 HTML；manifest/非导航 shell 仍可 SWR；/out /assets 等 Cache-First 严格先当前代再旧代离线兜底。改缓存策略必须重新评估 first-load/offline/upgraded 三种情况。
- SW 不带 COOP/COEP 响应头；不要重新引入 Cross-Origin-Isolation/SharedArrayBuffer 依赖。

### 5.5 多窗口

- HAJIMI **允许**多个同源窗口，不提供应用级全局单例；不要用“只允许一个 Tab”替代正确协调。
- 每个顶层 Window 都有自己的桥、Pending 表、授权会话状态。`BroadcastChannel` 是广播；消息 `id` 是请求关联号，不是窗口目标。不要假设只收到自己窗口的响应。
- Web Locks 只在同一浏览器同一源同一存储分区内有效；不同 Profile/隐身/不同浏览器不共享锁。文档和 UI 不得宣称机器级绝对互斥。
- 跨窗口 WebHID/CMSIS-DAP 的桥接打开经 `hardware-owner` 租约；另一个窗口得到 `HARDWARE_BUSY`。同一窗口多探针按引用计数共享租约；`hid.close`/`hw.releaseAll`/页面卸载必须释放。这个锁覆盖顶层桥接 HID；桌面扩展或不走桥的直接 WebUSB 句柄不在同一保证内。
- 缓存清理、更新、预缓存均为多窗口并发敏感路径；修改后必须跑 `pwa-multiwindow.e2e.mjs` 和 `pwa-offline.e2e.mjs`。

### 5.6 修改 PWA 时的强制回归

```bash
npm run test:e2e
node --test packages/core/tests/pwa-and-pins.test.ts
```

- 新增/改名 SW、桥、清单字段：同步 fixture `makeManifest()` 与测试；fixture 直接调用生产 render 函数，不要复制一份 SW 代码。
- 新增 `precacheTargets` 生成来源：确保它与 SW 实际集合一致；更新计数断言。
- 改动 `HAJIMI_HW_BRIDGE_JS` 时注意它是**外层模板字符串**：正则需要双反斜杠（单写 `\/` 会生成坏正则），不要未转义使用反引号或 `${}`。优先把大的新逻辑放进 `scripts/pwa/*.template.js`。
- E2E fixture 只验证生成逻辑的小型站点；不能替代部署后全量清单/真实工作台 smoke（必要时用隔离 profile 对生产线上实际下载全部目标、断网重载，再测 `hajimi_west_build` 等）。不要把这类临时验证脚本/大缓存提交进仓库。

---

## 6. 上游、构建产物与供应链

`upstream-pins.json` 是唯一的工具链/上游引用锁文件，摘要或 40 位 commit 不得放宽。当前锁的对象包括：ARM LLVM/Clang Wasm、GDB Wasm、vscode-web standalone、Perfetto UI、web-tree-sitter、tree-sitter-c、clang-format Wasm、web-serial-plotter、STM32 open pin data、Pyodide，以及 `mambo` ref。版本/摘要变动通过专门 workflow 或显式更新锁文件完成，不要从 `latest` URL 动态拉取后提交。

主要脚本职责：

- `fetch_upstream_toolchains.mjs`：按 pins 拉取并验证预编译工具链/静态 UI；可带 release cache/smoke test。产物进入被忽略的 `assets/toolchain`, `assets/perfetto`, `assets/pyodide` 等。
- `export_board_sdk.mjs`：从 west workspace/真实构建导出三层 SDK，支持 `--tracing`、`--opt-all` 等；产物是压缩二进制，不提交。
- `build_zephyr_offline_pack.mjs`：把固定 Zephyr commit 的 STM32/ARM 源码打包为 `zephyr-offline/index.json` + `part-*.json.gz`，供运行时回退拉取离线文件。
- `build_gh_pages.mjs`：复制/校验所有资产、生成 manifest/种子/图标/SW/PWA HTML、CSP 补丁、压缩 SVD、最终静态站点。改目录/文件名时必须同时查它和 workflow。
- `package_vsix.mjs`：打包版本化/滚动 VSIX；不要把 `.vsix` 提交。
- `prepare_web_channel.mjs`：预览通道重命名并生成 `channel.json`；确保同一站点只能来自一个 commit。
- `check_upstream_updates.mjs`：检查上游更新；第三方 Wasm/外部数据源变更需人工复核，不自动合并。

供应链门禁 `verify_clean_provenance.mjs` 会扫描 tracked + untracked（排除 ignored 目录）：单文件 >1024 KiB、禁用二进制扩展、本机路径/私有镜像模式、pins schema、workflow 关键 token。不要添加 allowlist 绕过；超大文档/图片需拆分或压缩为源码型资产。

---

## 7. 常见改动 Recipes

### 7.1 改 Core 行为

1. 优先改 `packages/core/src/*` 的纯逻辑并加/更新 `packages/core/tests`。
2. 如果公共 API/类型变化，检查 `core/src/index.ts`、扩展 `default-core-adapter.ts`、CLI 消费点和 Web/Node bundle。
3. `npm run typecheck && npm run build`；跑对应 core 测试与 `npm test`。涉及 Webview/扩展时再跑扩展测试与 E2E。

### 7.2 新增或修改 MCP 工具

同时更新并保持名称/顺序/安全等级一致：

- `packages/vscode-ext/src/agent-bridge.ts`（`MAMBO_MCP_TOOLS` 与 handler、Level 门禁）
- `packages/cli/src/tool-catalog.ts`（`MAMBO_CLI_TOOLS`）
- `packages/vscode-ext/package.json#contributes.languageModelTools`
- `docs/web-ide-mcp.md`、`docs/web-ide-ai-connect.txt`、必要时的 README/教程/MCP skill
- 更新 `packages/vscode-ext/tests/mcp-and-wiring.test.ts` 中工具数量/对齐与 Level 门禁测试

当前测试硬断言 37 个；修改后不要留下旧数字、旧工具名或未接线命令。新写操作必须走 `HardwareArbiter`，不可只靠 UI 禁用。

### 7.3 新增扩展命令或侧边栏动作

- `packages/vscode-ext/package.json` `activationEvents`/`contributes.commands`
- `extension.ts` 注册表与 `runAction` switch
- `sidebar-view.ts` 按钮 `data-action` 与 `SIDEBAR_ACTIONS`
- Webview 内联脚本的可解析/点击测试和命令注册测试

### 7.4 改文档/用户可见数字

- 当前文档约束由 `mcp-and-wiring.test.ts` #9 等强制：相对链接必须存在，MCP 工具数必须一致，侧边栏折叠区名、新 App 六件套、Node engines、版本号必须一致。
- 改行为时**同一变更内**同步 README / docs / 内联帮助，尤其 `docs/web-ide.md`、`docs/web-ide-mcp.md`、`docs/web-ide-ai-connect.txt`。不得把旧描述当成“后续文档工作”留债；能为关键行为写防漂移断言就一起写。
- `README.md` 是中文主文档，`README.en.md` 是英文镜像；用户可见命令/链接两边都要看。

### 7.5 版本与发布

- 先发 Conventional Commit（scope 可选）：`fix:`, `feat:`, `docs:`, `refactor:`, `test:`, `chore:`。PR squash 后的标题也应是 Conventional Commit。
- 合并到 `main` 后 Release Please 自动维护 Release PR 与 `CHANGELOG.md`，同步根/三子包版本及 lockfile，然后由维护者合并 Release PR 创建 `vX.Y.Z` Release/tag 与版本化资产。当前正式基线是 `v1.1.0`。
- `feat:` 升 minor，`fix:` 升 patch，`feat!:`/`BREAKING CHANGE` 升 major。修复型 PR 不要伪装成 feat；发布编号由机器人算，不要手改。
- Release PR 可能顺手重排 `packages/vscode-ext/package.json` 的 JSON 格式（release-please JSON updater 行为）；只检查语义 diff，不要为此回滚机器人的格式化。
- 不要为了“发出去”而擅自合并 PR 或推 tag；用户明确要求时才做合并/部署。合并后若任务要求上线，等 `Deploy HAJIMI Web IDE` 成功并核对 Pages 上的 commit/manifest/SW 特征，而不是只看 merge 成功。

---

## 8. 安全与质量清单

提交前逐项检查：

- [ ] `git diff --check` 无行尾空白/冲突；保留文件 LF。
- [ ] 改源码/脚本/工作流时文件头有 `SPDX-License-Identifier: Apache-2.0`（Markdown 文档不需要）。
- [ ] `npm run typecheck`、`npm run build` 通过。
- [ ] 受影响测试与完整门禁：core + extension + 相关 PWA E2E + provenance。
- [ ] 没提交生成物、二进制、缓存、日志、临时 smoke 脚本或本机路径。
- [ ] 没放宽 CSP、Origin 白名单、HardwareArbiter 门禁、SHA-256 校验或 provenance allowlist。
- [ ] 改用户可见行为时更新对应文档/测试；PR 描述写清“测试了什么”和“没测什么”。
- [ ] 若改了 PWA：确认没有重新引入 raw-count 就绪判断、forced full retry、无条件升级 skipWaiting、跨窗口双下载或自动删旧代。

## 9. 已知边界（不要误写成已有能力）

- 预缓存是 URL 文件级续传；没有字节 Range 续传。
- PWA 本身不保证机器级单实例；锁/租约只在同源存储分区内。WebHID 桥接租约不等于所有原生/桌面探针路径的全局锁。
- 实机烧录、调试、示波器 RTT 需要真实 USB/HID 探针和目标板；没有硬件的 CI 不能宣称验证了实机行为。
- E2E 使用生成代码的小型 fixture，不等于完整 GitHub Pages 打包自动已通过；高风险发布后仍需做真实全量 smoke。
- 多板卡动态注册、ESP32 等仍由 GitHub Issues roadmap 跟踪，不要假设已实现；当前三块 STM32 板是固定一等公民。
- 发现文档与新实现矛盾时先报告用户，并在同一变更中同步修正文档与防漂移测试，不要只写“以代码为准”。
