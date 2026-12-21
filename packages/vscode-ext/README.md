# HAJIMI Web IDE Extension

Universal VS Code extension (`captainkaz.hajimi-vscode`) for Mambo Zephyr robotics development, supporting both Desktop VS Code and VS Code for the Web (`vscode.dev` / GitHub Pages).

## Features

- `hajimi-fs` virtual workspace with IndexedDB persistence, open multi-repo mounting (`west import` / `west update`), and local directory mount support.
- `Control Panel` quick-action sidebar echoing transparent `west` commands into the `HAJIMI West` terminal (full arrow-key history recall, inline cursor editing, and one-click `连接 LLM Agent` prompt copy).
- Browser WASI LLVM (`clang` / `ld.lld` / `llvm-objcopy` / `llvm-size` / ARM binutils) build pipeline with 3-tier transparent Board SDKs.
- Pure TypeScript WebUSB ST-Link and WebHID CMSIS-DAP flashing with static Cortex-M vector validation, 100% read-back verification, and `HardwareArbiter` coordination with `captainkaz.serial-plotter-vscode`.
- Unified 27-tool MCP / WebMCP / `vscode.lm` bridge for AI-assisted embedded workflows.

## Documentation

See [Documents/platform/web-ide.md](https://github.com/ttwards/mambo/blob/master/Documents/platform/web-ide.md) and the online Web IDE at [https://ttwards.github.io/mambo/](https://ttwards.github.io/mambo/).
