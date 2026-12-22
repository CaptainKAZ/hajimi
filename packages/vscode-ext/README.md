# HAJIMI Web IDE Extension

Universal VS Code extension (`captainkaz.hajimi-vscode`) for HAJIMI / Mambo Zephyr robotics development, supporting both Desktop VS Code and VS Code for the Web (`vscode.dev` / GitHub Pages).

## Features

- `hajimi-fs` virtual workspace with IndexedDB persistence, open multi-repo mounting (`west import` / `west update`), one-click app & GitHub repo scaffolding, and local directory mount support.
- `Control Panel` quick-action sidebar echoing transparent `west` commands into the `HAJIMI West` terminal (full arrow-key history recall, inline cursor editing, and one-click `连接 LLM Agent` prompt copy).
- Browser WASI LLVM (`clang` / `ld.lld` / `llvm-objcopy` / `llvm-size` / ARM binutils) build pipeline with 3-tier transparent Board SDKs.
- Pure TypeScript WebUSB ST-Link and WebHID CMSIS-DAP flashing with static Cortex-M vector validation, 100% read-back verification, and `HardwareArbiter` coordination with `captainkaz.serial-plotter-vscode`.
- Native Web GDB 17.2 (Wasm JSPI) debugging with source-synced disassembly, CMSIS-SVD peripheral tree, Registers, Live Watch (with CSV export), bottom-panel Hex Memory & RTOS Threads, and same-origin Perfetto UI v60 with PerfettoSQL.
- Unified 37-tool MCP / WebMCP / `vscode.lm` bridge for AI-assisted embedded workflows.

## Documentation

- [Architecture & Full User Guide](../../docs/web-ide.md)
- [37 MCP Tools & Terminal Reference](../../docs/web-ide-mcp.md)
- [Beginner Hands-On Tutorial](../../docs/web-ide-tutorial.md)
- [Plain-Text AI Agent Connect Guide](../../docs/web-ide-ai-connect.txt)
- Online Web IDE: [https://captainkaz.github.io/hajimi/](https://captainkaz.github.io/hajimi/)
