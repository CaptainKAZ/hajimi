<p align="right">
  <a href="README.en.md">English</a>
</p>

<p align="center">
  <img src="assets/logo.svg" width="660" alt="HAJIMI — Hostless AI-native JTAG &amp; Inspection Mambo IDE">
</p>

<p align="center">
  <a href="https://captainkaz.github.io/hajimi/"><img src="https://img.shields.io/badge/Launch_HAJIMI-Online_Web_IDE-007ACC?style=for-the-badge&logo=visualstudiocode&logoColor=white" alt="Launch HAJIMI"></a>
  <a href="https://github.com/CaptainKAZ/hajimi/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/CaptainKAZ/hajimi/ci.yml?branch=main&style=for-the-badge&label=CI&logo=githubactions&logoColor=white" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-1B8CFF?style=for-the-badge" alt="Apache-2.0 License"></a>
  <a href="https://github.com/ttwards/mambo"><img src="https://img.shields.io/badge/Mambo_Firmware-Upstream-FF6B3D?style=for-the-badge&logo=github&logoColor=white" alt="Mambo Firmware"></a>
</p>

<p align="center">
  <b>打开浏览器就能写代码、秒级编译、插线烧录、硬件单步调试、看波形与内核火焰图。</b><br/>
  面向 <a href="https://github.com/ttwards/mambo">Mambo</a> 与 Zephyr RTOS 的零安装、纯静态、AI 原生嵌入式 Web IDE。
</p>

<p align="center">
  <img src="assets/web-ide/workbench-overview.png" width="920" alt="HAJIMI Web IDE 实机工作台截图">
</p>
<p align="center"><sub>HAJIMI Web IDE 实机运行截图：左侧 <b>Control Panel</b>（一键新建 App / 导入 GitHub / 本地目录 / 登录 / 构建烧录 / 连接 LLM Agent）、中间格式化后的 Zephyr C 代码编辑器、底部 <b>HAJIMI West</b> 交互终端</sub></p>

---

## 为什么做 HAJIMI？

传统嵌入式入门往往要先折腾半天 WSL、Zephyr SDK、OpenOCD、串口工具、示波器和各种驱动。**HAJIMI 把整套嵌入式研发链路搬进了浏览器，且不依赖任何后端服务器**：

- **零安装，开箱即编**：通过 [Python West、CMake、Ninja 和 Clang/LLD](sdk/wasm/README.md) 构建，需浏览器支持 JSPI 与 Worker，修改 C 文件可增量编译；支持赛场断网 **PWA 离线模式**。
- **插线即烧，浏览器直连探针**：通过 **WebUSB (ST-Link)** 与 **WebHID (CMSIS-DAP 免驱)** 直接擦写校验，内置 24V 动力断电二次确认护栏与多探针序列号切换。
- **桌面级真机调试与诊断**：
  - **Web GDB 17.2 (Wasm JSPI)**：硬件断点、源码同步反汇编、寄存器位域解码、`Hex Memory`、`RTOS Threads` 历史峰值栈水位、CMSIS-SVD 外设树与非停核 `Live Watch`；
  - **深度可视化工具箱**：同源 **Perfetto v60** 实时火焰图与中断唤醒链、**ARES Plotter** 6 窗示波器与 FFT、**Build Analyzer** 内存 Treemap、官方真物理封装 **Pinout & DTS**、可视化 **Menuconfig** 与 **Crash Inspector**。
- **协作与 AI 原生**：支持一键新建标准 App 并自动创建 GitHub 仓库、直挂本地目录、直接导入战队私有仓与一键 `Commit & PR`；内置 **37 个标准化 MCP 工具**（含 Web GDB 控制台命令、Live Watch CSV 导出与 PerfettoSQL 只读查询），本地或浏览器 AI Agent 可直接接管编、烧、调、测全流程。

---

## 实机能力一览

<table>
  <tr>
    <td align="center" width="50%">
      <img src="assets/web-ide/web-gdb-debug-full.png" alt="Web GDB 17.2 真机断点调试、同步反汇编与 RTOS 线程栈水位"/><br/>
      <sub><b>Web GDB 真机调试 &amp; 同步反汇编</b>：硬件断点、寄存器变化高亮、实时监视与下边栏 <code>RTOS Threads</code> 0xAA 栈水位</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/web-ide/web-gdb-hex-svd.png" alt="CMSIS-SVD 外设位域解码与下边栏 Hex Memory 内存检视"/><br/>
      <sub><b>CMSIS-SVD 位域解码 &amp; Hex Memory</b>：外设寄存器逐位解码、下边栏 SRAM 十六进制与小端实时检视</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="assets/web-ide/pinout-bga-dts.png" alt="UFBGA176+25 真物理封装 Pinout 与 DTS 冲突检视"/><br/>
      <sub><b>真物理封装 Pinout &amp; DTS</b>：201 颗 BGA 焊球实渲染、拖拽缩放与引脚/DMA 冲突高亮</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/web-ide/perfetto-mode-a-swd-live.png" alt="Perfetto 实时追踪与火焰图"/><br/>
      <sub><b>Perfetto v60 追踪</b>：SWD / 纳秒埋点 / SystemView 三模采集、栈水位红警与火焰图</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="assets/web-ide/build-analyzer-pinout-dts.png" alt="Build Analyzer Flash/SRAM Treemap"/><br/>
      <sub><b>Build Analyzer 内存剖析</b>：Flash/DTCM/SRAM 分区条、Squarified Treemap 与 Top 符号榜</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/web-ide/zephyr-tree-lsp-override.png" alt="Zephyr 底层只读懒加载树与 LSP 定义跳转"/><br/>
      <sub><b>Zephyr 底层源码树 &amp; C LSP</b>：<code>SD</code>/<code>RO</code> 教学角标、<code>k_uptime_get_32</code> 直跳 <code>kernel.h</code> 与一键 SDK 解锁覆写</sub>
    </td>
  </tr>
</table>

---

## 60 秒快速上手

1. **打开工作台**：使用桌面版 Chrome / Edge 访问 **[https://captainkaz.github.io/hajimi/](https://captainkaz.github.io/hajimi/)**。
2. **创建或导入项目**：在左侧面板顶部直接点击 **`新建 App`**（可选自动在 GitHub 建独立仓库）、**`导入 GitHub`**（支持 `?repo=owner/repo` 深链直开）或 **`本地目录`** 直挂电脑硬盘代码。
3. **构建、烧录与调试**：选定 `App` 与目标板卡（`robomaster_board_c` / `robomaster_board_a` / `dm_mc02`），点击 **`Build & Flash`** 一键编译烧录，按 **`F5`** 进入 Web GDB 真机调试，完成后点击 **`Commit & PR`** 提交代码。

> **探针驱动说明**：Windows 使用 ST-Link 需用 Zadig 将调试接口绑定为 WinUSB，CMSIS-DAP (WebHID) 免驱；macOS 免驱；Linux 按需配置 `udev` 规则。

---

## 文档与指南

| 文档 | 面向读者 | 内容概览 |
| :--- | :--- | :--- |
| **[新手零基础实战教程](docs/web-ide-tutorial.md)** | 新同学 / 战队成员 | 从打开网址、建 App / 建仓、编译烧录、调参排障到提交 PR 的全流程图文教程 |
| **[完整架构与使用手册](docs/web-ide.md)** | 进阶开发者 / 维护者 | Wasm 工具链、Ninja 增量编译、Web Shell、GDB/Perfetto 与离线 PWA 详解 |
| **[MCP 工具与终端参考](docs/web-ide-mcp.md)** | AI / 自动化玩家 | 37 个 MCP 工具协议、安全门禁分级与 `HAJIMI West` / ARM `binutils` 命令大全 |
| **[AI Agent 直连纯文本手册](docs/web-ide-ai-connect.txt)** | Claude / Cursor / Codex | 可直接投喂给 AI Agent 的无格式接入与排障速查表 |
| **[贡献指南](CONTRIBUTING.md)** | 贡献者 / 社区开发者 | 开发环境搭建、分支与提交规范、测试验证与供应链红线 |

---

## Roadmap

路线图统一通过 GitHub Issues 管理（带 [`roadmap`](https://github.com/CaptainKAZ/hajimi/issues?q=is%3Aissue+label%3Aroadmap) 标签），欢迎在对应 Issue 下讨论或认领：

| 方向 | 说明 |
| :--- | :--- |
| **[浏览器内 west/Zephyr 完整工作流](https://github.com/CaptainKAZ/hajimi/issues/33)** | 把 HAJIMI 从“预导出 SDK 的末端 app 编译”升级为浏览器内尽量完整的 west/Zephyr 工作流：运行真实 west/CMake/Ninja/Python/LLVM 等上游工具，覆盖 Kconfig/DTS、生成脚本、module、snippet、sysbuild 和源码驱动的新板上首次全编。动态板卡是其中一个结果；缓存只做加速，不要求机器码字节一致 |
| **[ESP32 支持](https://github.com/CaptainKAZ/hajimi/issues/34)** | 独立架构主题：基于统一的浏览器构建运行时支持 ESP32 系列的编译、烧录、串口与调试能力；架构路线、分阶段范围和验收标准统一在该 Roadmap Issue 内维护 |
| **[Mech Studio](https://github.com/CaptainKAZ/hajimi/issues/36)** | 面向机械同学的零代码调车模式：选型 / 手转绑定电机、现场秒编真实驱动、可视化操控卡片、示教软限位与五重安全护栏，并可导出 `.overlay` 给电控 |
| **[Blockly 动作编排](https://github.com/CaptainKAZ/hajimi/issues/37)** | 积木式机构动作时序：浏览器实时执行，或一键生成 Mambo C 代码秒编脱机运行 |

明确不做：内嵌 90 MB `clangd.wasm`、云端编译后端与账号体系、浏览器内重型 Git GUI、绕过硬件安全护栏的电机使能。

---

## 仓库结构与本地开发

```text
hajimi/
├── packages/
│   ├── core/          # @hajimi/core：Wasm 编译引擎、Cortex-M RSP、SVD/ELF/Perfetto/Pinout 内核
│   ├── vscode-ext/    # captainkaz.hajimi-vscode：通用 VS Code 扩展（Web + Desktop VSIX）
│   └── cli/           # @hajimi/cli：本地 MCP stdio 桥接器
├── scripts/           # Pages 组装、Board SDK 导出、工具链校验、VSIX 打包与供应链审计
├── configs/           # Tracing / SystemView 构建配置
├── assets/            # HAJIMI 品牌 Logo、社交封面、PWA 图标与实机截图
├── docs/              # 人类教程、架构文档与 MCP 规范
└── upstream-pins.json # 严格锁定 LLVM/GDB Wasm、vscode-web、Perfetto、Plotter 与 ttwards/mambo
```

本地构建与测试（需 Node.js >= 22.6.0，CI 与全量 JSPI 单测使用 Node.js 24）：

```bash
npm ci
npm run build
node --test packages/vscode-ext/tests/*.test.ts
npm test
npm run test:e2e   # 首次需在项目内安装 Playwright Chromium
node scripts/verify_clean_provenance.mjs
```

---

## 相关生态与许可证

- **上游固件框架**：[ttwards/mambo](https://github.com/ttwards/mambo)（Modular Actuator Manager and Bus Orchestrator）
- **配套示波器扩展**：[CaptainKAZ/web-serial-plotter](https://github.com/CaptainKAZ/web-serial-plotter)（ARES Plotter）
- **参与贡献**：欢迎提交 Issue 与 Pull Request，提交前请阅读 [贡献指南 (CONTRIBUTING.md)](CONTRIBUTING.md)。
- **开源协议**：本项目采用 [Apache License 2.0](LICENSE) 开源。
