<p align="right">
  <a href="README.md">中文</a>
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
  <b>Edit, compile in seconds, flash over USB, step-debug, and trace RTOS timelines — straight in your browser.</b><br/>
  Zero-install, 100% static, AI-native embedded Web IDE for <a href="https://github.com/ttwards/mambo">Mambo</a> &amp; Zephyr RTOS.
</p>

<p align="center">
  <img src="assets/web-ide/workbench-overview.png" width="920" alt="HAJIMI Web IDE Live Workbench">
</p>

---

## Highlights

- **100% Hostless & Offline-Ready**: Self-hosted `vscode-web` + WASI `llvm-arm.wasm` + 3-tier prewarmed Board SDKs (`robomaster_board_c`, `robomaster_board_a`, `dm_mc02`) with PWA offline caching for competition pits.
- **Direct Browser Hardware Access (WebUSB & WebHID)**: Flash and debug over ST-Link (WebUSB) or driver-free CMSIS-DAP (WebHID) with safety power-disconnect gates and multi-probe serial selection.
- **Full Embedded Inspection Suite**:
  - Native **Web GDB 17.2 (Wasm JSPI)** with source-synced disassembly, hardware breakpoints, bitfield-decoded Registers, CMSIS-SVD peripheral tree, non-intrusive `Live Watch`, `Hex Memory`, and `RTOS Threads` peak stack watermarks;
  - Same-origin **Perfetto v60** (SWD / `mambo_trace.h` / SystemView RTT), **ARES Plotter** (waveforms, FFT, 6D pose), **Build Analyzer** Treemap, real physical-package **Pinout & DTS**, visual **Menuconfig**, and **Crash Inspector**.
- **AI-Native & GitHub Collaboration**: One-click app & GitHub repo scaffolding, external repo import, local folder mounting, guided PAT / desktop OAuth login, plus **37 standardized MCP tools** (including Web GDB console, Live Watch CSV export, and PerfettoSQL) for AI agents.

---

## Documentation

- [Beginner Hands-On Tutorial (中文)](docs/web-ide-tutorial.md)
- [Architecture & Full User Guide (中文)](docs/web-ide.md)
- [37 MCP Tools & Terminal Reference (中文)](docs/web-ide-mcp.md)
- [Plain-Text AI Agent Connect Guide](docs/web-ide-ai-connect.txt)
- [Contributing Guide](CONTRIBUTING.md)

---

## Roadmap

The roadmap is tracked with GitHub Issues labeled [`roadmap`](https://github.com/CaptainKAZ/hajimi/issues?q=is%3Aissue+label%3Aroadmap):

- **[In-browser west/Zephyr workflow](https://github.com/CaptainKAZ/hajimi/issues/33)** — upgrade HAJIMI from end-of-pipeline app compilation against pre-exported SDKs toward a faithful in-browser west/Zephyr workflow: run real upstream west/CMake/Ninja/Python/LLVM tools and cover Kconfig/DTS, code-generation scripts, modules, snippets, sysbuild, and first full builds for source-defined boards. Dynamic board support is an outcome, caching only accelerates verified actions, and byte-identical machine code is not required.
- **[ESP32 support](https://github.com/CaptainKAZ/hajimi/issues/34)** — a dedicated architecture track on the shared browser build runtime, covering ESP32-family compilation, flashing, serial output and debugging; architecture scope, phases and acceptance criteria live inside the Roadmap Issue.
- **[Mech Studio](https://github.com/CaptainKAZ/hajimi/issues/36)** — zero-code mechanism tuning mode for mechanical engineers with motor binding, live-compiled real drivers, control cards, taught soft limits and five hardware safety guards.
- **[Blockly motion scripting](https://github.com/CaptainKAZ/hajimi/issues/37)** — block-based motion sequences executed live in the browser or compiled to Mambo C for offline runs.

---

## Local Development

```bash
npm ci
npm run build
node --test packages/vscode-ext/tests/*.test.ts
npm test
npm run test:e2e   # install Playwright Chromium once first
node scripts/verify_clean_provenance.mjs
```

---

## Ecosystem & License

- **Upstream Firmware**: [ttwards/mambo](https://github.com/ttwards/mambo)
- **Companion Plotter**: [CaptainKAZ/web-serial-plotter](https://github.com/CaptainKAZ/web-serial-plotter)
- **Contributing**: Pull requests and issues are welcome — please see [CONTRIBUTING.md](CONTRIBUTING.md).
- **License**: [Apache License 2.0](LICENSE)
