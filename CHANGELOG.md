# Changelog

## [2.0.0](https://github.com/CaptainKAZ/hajimi/compare/v2.2.0...v2.0.0) (2026-12-30)


### ⚠ BREAKING CHANGES

* Browser firmware builds require hajimi-wasm-sdk, JSPI and Workers. Remove MamboCompilerPipeline and precompiled Board SDK objects.

### Features

* **analyzer:** map ELF usage to YAML-defined SoC memory paths ([#77](https://github.com/CaptainKAZ/hajimi/issues/77)) ([4cda1da](https://github.com/CaptainKAZ/hajimi/commit/4cda1da0a26a1c90ce4f59b5172ee8fae0b502c1))
* **debug:** visualize Zephyr memory banks and inspect Cortex-M cache state ([#71](https://github.com/CaptainKAZ/hajimi/issues/71)) ([5c40dac](https://github.com/CaptainKAZ/hajimi/commit/5c40dac9814b3a87f08f40ccce55bb6f47a1d0f1))
* HAJIMI 2.0 全面切换 Python West 浏览器构建，移除旧编译管线 ([#57](https://github.com/CaptainKAZ/hajimi/issues/57)) ([7427b21](https://github.com/CaptainKAZ/hajimi/commit/7427b21b131d9bb954d1a023e3db07e17a12f961))
* **hajimi:** bootstrap standalone HAJIMI Web IDE repo with logo, docs and CI/CD ([040d265](https://github.com/CaptainKAZ/hajimi/commit/040d265e276b3df01a6a3252b7eccb000bc3a153))
* **ide:** static STM32 memory hierarchy, SDK prewarm & overlay speedup, emoji spinner (v2.2.0) ([#72](https://github.com/CaptainKAZ/hajimi/issues/72)) ([12bbc9f](https://github.com/CaptainKAZ/hajimi/commit/12bbc9f4377a94613ef0ae388be992a0ed5cbd13))
* **mambo-core:** add Cortex-M GDB RSP server, gdb.wasm JSPI host, CMSIS-SVD parser, and ST-Link WFI recovery ([9db3928](https://github.com/CaptainKAZ/hajimi/commit/9db3928f5aeb855e6f65da10beb7861132bcc55e))
* **mambo-core:** add Perfetto protobuf encoder, SystemView decoder, SWD profiler, and mambo_trace.h ([fbbefb3](https://github.com/CaptainKAZ/hajimi/commit/fbbefb32d29a4820a53755edc2406915e8968fa1))
* **mambo-ide:** add Live Watch, Hex Memory, Build Analyzer, Pinout/DTS, Menuconfig, Crash Inspector & Console ([6cf67a8](https://github.com/CaptainKAZ/hajimi/commit/6cf67a8eecd25420cf4e22468c461270f8e869b5))
* **mambo-ide:** add offline PWA shell, multi-probe registry, repro bundle & 35-tool MCP wiring ([fa45b9a](https://github.com/CaptainKAZ/hajimi/commit/fa45b9a48b42b52655a320e2337a69b64f801f7a))
* **mambo-ide:** add Perfetto wakeup Flow causality, RTT handshake & _sw_isr_table resolution ([b47f259](https://github.com/CaptainKAZ/hajimi/commit/b47f2596b271533ce663ed8bbb6c9445547cf9f4))
* **mambo-ide:** add persistent asset cache, SWD speed, opt-all & MCP trace tool ([12b7e5c](https://github.com/CaptainKAZ/hajimi/commit/12b7e5c1428fa2a4a4b1483fa9b14b0c9e0288c6))
* **mambo-ide:** add VS Code Web extension, West shell, and CLI MCP bridge ([d6a44e0](https://github.com/CaptainKAZ/hajimi/commit/d6a44e0ba1e5108d1eab9d182343cac133b9e8b3))
* **mambo-ide:** add WASI ARM compiler pipeline and WebUSB/WebHID drivers ([77b0307](https://github.com/CaptainKAZ/hajimi/commit/77b0307ce4715c1600bf64de4ba56390ac04616d))
* **mambo-ide:** add Zephyr lazy tree overlay, C/Zephyr LSP, SDK overrides & clang-format Wasm ([2fdb6ce](https://github.com/CaptainKAZ/hajimi/commit/2fdb6ce2806cbc0f46acb36c5c60c503c3d55b5b))
* **mambo-ide:** add Zephyr RTOS multi-thread view to Web GDB RSP ([a8cc3d2](https://github.com/CaptainKAZ/hajimi/commit/a8cc3d21025b4acec32612aab93b2c899a4d6339))
* **mambo-vscode:** add embedded Perfetto trace viewer, Plotter CSV overlay, west trace, and tracing SDK support ([53a06f9](https://github.com/CaptainKAZ/hajimi/commit/53a06f9060c00ba5bc9a9e2d97e05f39bccd2874))
* **mambo-vscode:** add inline Web GDB DAP, DWT watchpoints, disassembly, CMSIS-SVD view, and USB status bar ([f065456](https://github.com/CaptainKAZ/hajimi/commit/f065456640209ab74df9e3d8c8113e8008bf7a37))
* **mcp:** add Web GDB console, PerfettoSQL query, Live Watch CSV export & AI index discovery ([9483d43](https://github.com/CaptainKAZ/hajimi/commit/9483d43ab4e7c70a7eac6d82f67de742d0362ade))
* prewarm browser West builds, track header edits and tune Ninja jobs ([#62](https://github.com/CaptainKAZ/hajimi/issues/62)) ([6414664](https://github.com/CaptainKAZ/hajimi/commit/64146642bf5bab0019792c031fb8790d4bb8072e))
* **pwa:** fix Plotter query cache miss, add full Zephyr STM32 offline pack & same-origin Pyodide ([#29](https://github.com/CaptainKAZ/hajimi/issues/29)) ([6dbcd48](https://github.com/CaptainKAZ/hajimi/commit/6dbcd48058885ae76c19a30a0057780e1d159109))
* Python West 驱动浏览器 Zephyr 全编、增量编译与多镜像 sysbuild ([#52](https://github.com/CaptainKAZ/hajimi/issues/52)) ([741349e](https://github.com/CaptainKAZ/hajimi/commit/741349e43890639d16808e7e4c71b099245efea0))
* **release:** add release-please semantic versioning, automated versioned release assets & sidebar version badge ([#30](https://github.com/CaptainKAZ/hajimi/issues/30)) ([bb70b34](https://github.com/CaptainKAZ/hajimi/commit/bb70b34de754b1e2bcfb768c37fa9541c08b6a03))
* **release:** publish alpha and beta previews alongside the stable Web IDE ([#52](https://github.com/CaptainKAZ/hajimi/issues/52)) ([17b9c90](https://github.com/CaptainKAZ/hajimi/commit/17b9c90d2b846fff5b228aff5acb874b4f34c7c1))
* **web-ide:** add guided GitHub PAT auth and one-click app/repo creation ([7d5664f](https://github.com/CaptainKAZ/hajimi/commit/7d5664f56aa8390107ba6e94946a0e7ee0fdd296))
* **web-ide:** add source-synced disassembly, bottom panel Hex Memory & RTOS Threads, Registers delta/format view, and pre-trace flash sync prompt ([f5971d7](https://github.com/CaptainKAZ/hajimi/commit/f5971d7be8685e543ba9dc9e4dae0a52943fa023))
* **web-ide:** add Zephyr tree/Tree-sitter LSP, 7 embedded diagnostics views, offline PWA & 35-tool MCP ([c4e25dd](https://github.com/CaptainKAZ/hajimi/commit/c4e25dd57f5e65eca4cee080405881ce7ccbbea6))
* **web-ide:** support high-rate live watch and batched CMSIS-DAP reads ([#51](https://github.com/CaptainKAZ/hajimi/issues/51)) ([78bfb51](https://github.com/CaptainKAZ/hajimi/commit/78bfb51876dea29670504a3524ec82e3dada4931))
* **web-ide:** sync Perfetto UI native dark/light theme with VS Code, enrich Clang/LLD diagnostics, and fix tracing.conf syscall macro clash ([9d418ea](https://github.com/CaptainKAZ/hajimi/commit/9d418ea36189d65e625d48b2d81e5a5b99e91178))
* **web:** 离线加载 Plotter、west 运行指示和 GitHub 登录提醒 ([#67](https://github.com/CaptainKAZ/hajimi/issues/67)) ([f88ae70](https://github.com/CaptainKAZ/hajimi/commit/f88ae706d6e8ee2a769f5944778a4138933b18a1))


### Bug Fixes

* **analyzer:** distinguish CCM and show nearby sections on one bank map ([#76](https://github.com/CaptainKAZ/hajimi/issues/76)) ([d337cc3](https://github.com/CaptainKAZ/hajimi/commit/d337cc350f9cfd0dd44b97a2ea8e0fd95133560b))
* **analyzer:** open memory sections and clear stale chart selections ([#78](https://github.com/CaptainKAZ/hajimi/issues/78)) ([8935229](https://github.com/CaptainKAZ/hajimi/commit/8935229373e74ffdf2bcb1becc420ea8ddd542f8))
* **analyzer:** show allocated content and only evidenced memory connections ([#74](https://github.com/CaptainKAZ/hajimi/issues/74)) ([4dda4dc](https://github.com/CaptainKAZ/hajimi/commit/4dda4dcbb88041b246c145fac6fd11b29e48947d))
* **build:** recover stale board seeds and publish compiler warnings ([#75](https://github.com/CaptainKAZ/hajimi/issues/75)) ([3a2d4b6](https://github.com/CaptainKAZ/hajimi/commit/3a2d4b692487b09958ebd1607d61bb2a66c5bbf3))
* **ci:** implement roll-upstream-deps auto-merge guard & publish hajimi-cli.tgz to GitHub Release ([#26](https://github.com/CaptainKAZ/hajimi/issues/26)) ([1d3f977](https://github.com/CaptainKAZ/hajimi/commit/1d3f977ad4e1e0bfe0020d150c5734a420e342e4))
* **ci:** include hajimi-cli.tgz in web-build transfer bundle & fail on unmatched release files ([#28](https://github.com/CaptainKAZ/hajimi/issues/28)) ([3770833](https://github.com/CaptainKAZ/hajimi/commit/3770833111397363e46fa67791156a6a3f37f35b))
* **core:** read DPIDR before ABORT after SWD line reset ([#53](https://github.com/CaptainKAZ/hajimi/issues/53)) ([4b95eff](https://github.com/CaptainKAZ/hajimi/commit/4b95eff24a4fda3d8ee65cfe607c3eae73601882))
* **core:** 按实际数据长度发送完整的 144 位 SWJ 切换序列 ([#55](https://github.com/CaptainKAZ/hajimi/issues/55)) ([031f999](https://github.com/CaptainKAZ/hajimi/commit/031f999f7c14902470737dc6ee456cc8f0d62729))
* **debug:** build incrementally before launch and skip identical flash images ([#68](https://github.com/CaptainKAZ/hajimi/issues/68)) ([2b9773c](https://github.com/CaptainKAZ/hajimi/commit/2b9773c1a1d2f2cb29a33bf8a81c8faa0006b4a8))
* **ext,cli:** align hajimi config namespace, CLI build/SKILL resource, MCP contracts & Debug panel initial load ([#24](https://github.com/CaptainKAZ/hajimi/issues/24)) ([44ff621](https://github.com/CaptainKAZ/hajimi/commit/44ff621c78c4deb1c0a9b9d461116ffca4f932ec))
* **gdb,lsp:** prevent reset step_over crash and parse extern C headers ([81ef9a9](https://github.com/CaptainKAZ/hajimi/commit/81ef9a9b8512fd4e3cb28a395296a4a3196b63e6))
* **mambo-ide:** fix SystemView swapped stack fields, SVD IRQ+16 vector offset & GDB full thread list ([16b35c3](https://github.com/CaptainKAZ/hajimi/commit/16b35c3523744d7cddee462cb99d205d0d8bb000))
* **mambo-ide:** fix USB/HID probe leaks, move LiveWatch/HexMem to Debug, add real STM32 BGA/LQFP pinout & okay conflict checks ([3050658](https://github.com/CaptainKAZ/hajimi/commit/30506582a2d3fe0c32b65c010fccbd745a2b2528))
* **mambo-ide:** include Zephyr modules in tracing SDK, add flash power-off modal & C hover evaluator ([0c98d70](https://github.com/CaptainKAZ/hajimi/commit/0c98d70de810d86f4d783724536c20e434b690a7))
* **mambo-ide:** strip /workspace/ prefix in Zephyr overlay tree and use 2-char FileDecoration badges ([a0ffc3d](https://github.com/CaptainKAZ/hajimi/commit/a0ffc3db842fb8e0f71ef03eb2574e68b482601c))
* **mambo-ide:** wire real clang-format.wasm & web-tree-sitter and fix Windows CJK monospace font fallback ([8697212](https://github.com/CaptainKAZ/hajimi/commit/8697212139d9d4755e19499b009627b856ce5dd2))
* **mambo-ide:** 全链路探针零泄漏、Debug 工具归位、真 BGA/LQFP 封装与 okay 冲突、真 Wasm 及中文字体修复 ([90e05ae](https://github.com/CaptainKAZ/hajimi/commit/90e05ae554895cd88adfb9f479a14ade5a0b60e6))
* **mcp:** bound plotter status queries and preserve driver flash results ([#58](https://github.com/CaptainKAZ/hajimi/issues/58)) ([db2d1e7](https://github.com/CaptainKAZ/hajimi/commit/db2d1e7e5e737e49b4d8fc527dd05a74725eb16e))
* Pages 只部署正式站，停用 Alpha 和 Beta 发布 ([#59](https://github.com/CaptainKAZ/hajimi/issues/59)) ([b8c169d](https://github.com/CaptainKAZ/hajimi/commit/b8c169ded4f30a81514ff49af0d66aeb96070799))
* **pwa:** coordinate cache maintenance and hardware across windows ([#43](https://github.com/CaptainKAZ/hajimi/issues/43)) ([1f3a608](https://github.com/CaptainKAZ/hajimi/commit/1f3a608c0560a1630ae086793cccafd8f86d0f86))
* **pwa:** deterministic cache versioning, full precache manifest, progress UI, persistence & controlled client upgrades ([#25](https://github.com/CaptainKAZ/hajimi/issues/25)) ([e2316b5](https://github.com/CaptainKAZ/hajimi/commit/e2316b58ada81e87d48ffac955c3c79c5ad11434))
* **pwa:** make offline precache resumable and single-owner ([#41](https://github.com/CaptainKAZ/hajimi/issues/41)) ([f8f3655](https://github.com/CaptainKAZ/hajimi/commit/f8f365578bc16c38cf1dc1fe3ce569f0e70d30fe))
* **pwa:** make update activation explicit and reload once ([#42](https://github.com/CaptainKAZ/hajimi/issues/42)) ([280a2c3](https://github.com/CaptainKAZ/hajimi/commit/280a2c35ffa0dadf94226f1c62c98340beed1ff5))
* **pwa:** report expected-target coverage in cache status ([#44](https://github.com/CaptainKAZ/hajimi/issues/44)) ([c4d62c8](https://github.com/CaptainKAZ/hajimi/commit/c4d62c817395a649c0bd11e3d8c8ed32d90f0683))
* **pwa:** stop SW Cache-First serving stale cache generations, break upgrade deadlock & add immediate button feedback ([#32](https://github.com/CaptainKAZ/hajimi/issues/32)) ([f2b177d](https://github.com/CaptainKAZ/hajimi/commit/f2b177dc035f9de2dff82b83d2fe9849299bf1a5))
* restore CMSIS-DSP and Plotter builds and speed up firmware analysis ([#65](https://github.com/CaptainKAZ/hajimi/issues/65)) ([842c565](https://github.com/CaptainKAZ/hajimi/commit/842c5650382528f7f6a691ae3b2e15ffcb4c2b1f))
* **sdk:** require byte-identical generated headers for prewarmed objects ([#73](https://github.com/CaptainKAZ/hajimi/issues/73)) ([4e798c1](https://github.com/CaptainKAZ/hajimi/commit/4e798c15ddbee3f60f0e8bb3cfb0e7e190913f56))
* **web-ide:** align tracing.conf Kconfig symbols with Zephyr 4.x SystemView ([b6da31e](https://github.com/CaptainKAZ/hajimi/commit/b6da31e73254c80636d3fc21e42075186acf977f))
* **web-ide:** avoid calling Plotter getChannelStats when disconnected so Perfetto never auto-opens 3 Plotter panels ([a97e60a](https://github.com/CaptainKAZ/hajimi/commit/a97e60a3fc8002d1002bdc6b9b869b1bb69a889e))
* **web-ide:** fix BGA ball regex escaping in pinout webview and add canvas drag-to-pan & wheel zoom ([ca8c1ce](https://github.com/CaptainKAZ/hajimi/commit/ca8c1ce0b644f1ed041976c106c98ff4479e4de1))
* **web-ide:** fix webview viewport/treemap distortion, sidebar probe UX, and flashing probe status ([7430e30](https://github.com/CaptainKAZ/hajimi/commit/7430e3017f062b26ea685af7cb5fad54bdac1a1c))
* **web-ide:** place custom debug/toolBar actions after Stop (navigation@100+) so Continue/Pause never shifts ([b87e45a](https://github.com/CaptainKAZ/hajimi/commit/b87e45a92f8555587630247257f3addf67701e26))
* **webview:** repair Control Panel script syntax error, wait startup mounts before FileNotFound, de-hardcode overlay dirs, render English README ([#39](https://github.com/CaptainKAZ/hajimi/issues/39)) ([a29d679](https://github.com/CaptainKAZ/hajimi/commit/a29d67909f1bbae004c773adf31759f05a494a47))
* 互斥执行构建与烧录并实时输出可重定向的 Ninja 日志 ([#60](https://github.com/CaptainKAZ/hajimi/issues/60)) ([8ab380b](https://github.com/CaptainKAZ/hajimi/commit/8ab380b76a5452acda93a3380c14969a4cb617c5))
* 显示 MCP 烧录进度并拒绝重复烧录请求 ([#56](https://github.com/CaptainKAZ/hajimi/issues/56)) ([b642e5c](https://github.com/CaptainKAZ/hajimi/commit/b642e5c6a2e7da67aeb2aa20815ae866af6306b1))


### Performance Improvements

* **ide:** background prewarm SDK/Wasm/GDB, fix post-reset thread selection and clear stale diagnostics ([b34fdcf](https://github.com/CaptainKAZ/hajimi/commit/b34fdcf6054a9d7e65c90b156e16134720bd0d17))
* **ide:** eliminate post-build overlay reindex stall and add ObjectCache L1 cache ([ece06c0](https://github.com/CaptainKAZ/hajimi/commit/ece06c04b0e4fe05813ff335ab83068e3b2d36f1))
* **web:** 提前展示 Zephyr 和 modules 目录，west 行尾显示动画 ([#70](https://github.com/CaptainKAZ/hajimi/issues/70)) ([e3f9c60](https://github.com/CaptainKAZ/hajimi/commit/e3f9c60989b651b5dfc0e3474a5555af655b61e1))
* **web:** 缩短 Control Panel 首开与切回等待，优化工作区加载 ([#54](https://github.com/CaptainKAZ/hajimi/issues/54)) ([0611ce3](https://github.com/CaptainKAZ/hajimi/commit/0611ce3bfdf351c825258c984b113e74f2c671f4))


### Code Refactoring

* **brand:** unify IDE branding, identifiers, and PWA icons to HAJIMI and prune legacy screenshots ([301d200](https://github.com/CaptainKAZ/hajimi/commit/301d2005d171df19f02ae96d7173d2ea2b4a047f))
* **web-ide:** promote create app, GitHub import, local folder and auth controls to top-level sidebar ([6ee5600](https://github.com/CaptainKAZ/hajimi/commit/6ee5600a5bc7bfc84d5a056e785671b5b0771ea5))


### Documentation

* add CONTRIBUTING.md and fix standalone deploy/SDK export flags ([0181466](https://github.com/CaptainKAZ/hajimi/commit/018146617e9328d3d32e52609cc4c31be4064e69))
* **agents:** add repository guide and align PWA documentation ([#45](https://github.com/CaptainKAZ/hajimi/issues/45)) ([102631e](https://github.com/CaptainKAZ/hajimi/commit/102631e8b95af261caf8092ceb8ca7638dd69aa9))
* **assets:** refresh 16:9 live screenshots for HAJIMI Web IDE ([13890c3](https://github.com/CaptainKAZ/hajimi/commit/13890c331dfaea7ae6437a21d4fdb2cf9ab1d161))
* **assets:** wrap social preview copy onto two balanced lines ([cfc5974](https://github.com/CaptainKAZ/hajimi/commit/cfc597434592021ca02ae9e75694a81cceb9351e))
* **hajimi:** fix broken links, UI/workflow/tooling drift & add regression tests ([#27](https://github.com/CaptainKAZ/hajimi/issues/27)) ([0a0b604](https://github.com/CaptainKAZ/hajimi/commit/0a0b6044c552436a5e6746b2055e4d161c242e68))
* link both README roadmaps directly to the tracking issue ([#64](https://github.com/CaptainKAZ/hajimi/issues/64)) ([02cc992](https://github.com/CaptainKAZ/hajimi/commit/02cc9928fd149a306d5ab2cf0de0198e9513f9ce))
* **mambo-ide:** document Perfetto/SystemView, GDB RTOS threads, 28 MCP tools & live screenshots ([4811e3b](https://github.com/CaptainKAZ/hajimi/commit/4811e3bad31f714095fdd9c80e504fea6826b31d))
* **mambo-ide:** document PR [#5](https://github.com/CaptainKAZ/hajimi/issues/5)-[#7](https://github.com/CaptainKAZ/hajimi/issues/7) features, 35 MCP tools, skills/AGENTS & 4 live screenshots ([fe66928](https://github.com/CaptainKAZ/hajimi/commit/fe66928a7ac2df72b343995174ee4301366ac96f))
* **readme:** link CONTRIBUTING.md in Chinese and English READMEs ([2ffebbb](https://github.com/CaptainKAZ/hajimi/commit/2ffebbbe6e879e097bdb227ec785fb4f966ec61e))
* **roadmap:** align board discovery and west compatibility plans with HAJIMI 2.0 ([#48](https://github.com/CaptainKAZ/hajimi/issues/48)) ([7d71c43](https://github.com/CaptainKAZ/hajimi/commit/7d71c437a162e8ba542061c6acf84eb5aeedd116))
* use the lowercase Mambo Web IDE URL ([#47](https://github.com/CaptainKAZ/hajimi/issues/47)) ([1b6f6ee](https://github.com/CaptainKAZ/hajimi/commit/1b6f6ee18c533a0c343dd30c4f8e8b6d6590c5a2))
* **web-gdb:** add Web GDB & CMSIS-SVD documentation, live 16:9 screenshots, and Mambo skill guide ([dbc8dd0](https://github.com/CaptainKAZ/hajimi/commit/dbc8dd0fd5b0a263d335f9280ca03565c83ac16e))
* **web-ide:** add Web IDE documentation, live screenshots, and Mambo skill guide ([dab0bf1](https://github.com/CaptainKAZ/hajimi/commit/dab0bf1ca4a5e06fb4198dfef6034a0a03c8c52f))

## [2.1.0](https://github.com/CaptainKAZ/hajimi/compare/v2.0.0...v2.1.0) (2026-12-28)


### Features

* prewarm browser West builds, track header edits and tune Ninja jobs ([#62](https://github.com/CaptainKAZ/hajimi/issues/62)) ([6414664](https://github.com/CaptainKAZ/hajimi/commit/64146642bf5bab0019792c031fb8790d4bb8072e))


### Bug Fixes

* **mcp:** bound plotter status queries and preserve driver flash results ([#58](https://github.com/CaptainKAZ/hajimi/issues/58)) ([db2d1e7](https://github.com/CaptainKAZ/hajimi/commit/db2d1e7e5e737e49b4d8fc527dd05a74725eb16e))
* 互斥执行构建与烧录并实时输出可重定向的 Ninja 日志 ([#60](https://github.com/CaptainKAZ/hajimi/issues/60)) ([8ab380b](https://github.com/CaptainKAZ/hajimi/commit/8ab380b76a5452acda93a3380c14969a4cb617c5))


### Documentation

* link both README roadmaps directly to the tracking issue ([#64](https://github.com/CaptainKAZ/hajimi/issues/64)) ([02cc992](https://github.com/CaptainKAZ/hajimi/commit/02cc9928fd149a306d5ab2cf0de0198e9513f9ce))
* **roadmap:** align board discovery and west compatibility plans with HAJIMI 2.0 ([#48](https://github.com/CaptainKAZ/hajimi/issues/48)) ([7d71c43](https://github.com/CaptainKAZ/hajimi/commit/7d71c437a162e8ba542061c6acf84eb5aeedd116))

## [2.0.0](https://github.com/CaptainKAZ/hajimi/compare/v1.1.0...v2.0.0) (2026-12-25)


### ⚠ BREAKING CHANGES

* Browser firmware builds require hajimi-wasm-sdk, JSPI and Workers. Remove MamboCompilerPipeline and precompiled Board SDK objects.

### Features

* HAJIMI 2.0 全面切换 Python West 浏览器构建，移除旧编译管线 ([#57](https://github.com/CaptainKAZ/hajimi/issues/57)) ([7427b21](https://github.com/CaptainKAZ/hajimi/commit/7427b21b131d9bb954d1a023e3db07e17a12f961))
* Python West 驱动浏览器 Zephyr 全编、增量编译与多镜像 sysbuild ([#52](https://github.com/CaptainKAZ/hajimi/issues/52)) ([741349e](https://github.com/CaptainKAZ/hajimi/commit/741349e43890639d16808e7e4c71b099245efea0))


### Bug Fixes

* **core:** read DPIDR before ABORT after SWD line reset ([#53](https://github.com/CaptainKAZ/hajimi/issues/53)) ([4b95eff](https://github.com/CaptainKAZ/hajimi/commit/4b95eff24a4fda3d8ee65cfe607c3eae73601882))
* **core:** 按实际数据长度发送完整的 144 位 SWJ 切换序列 ([#55](https://github.com/CaptainKAZ/hajimi/issues/55)) ([031f999](https://github.com/CaptainKAZ/hajimi/commit/031f999f7c14902470737dc6ee456cc8f0d62729))
* Pages 只部署正式站，停用 Alpha 和 Beta 发布 ([#59](https://github.com/CaptainKAZ/hajimi/issues/59)) ([b8c169d](https://github.com/CaptainKAZ/hajimi/commit/b8c169ded4f30a81514ff49af0d66aeb96070799))
* 显示 MCP 烧录进度并拒绝重复烧录请求 ([#56](https://github.com/CaptainKAZ/hajimi/issues/56)) ([b642e5c](https://github.com/CaptainKAZ/hajimi/commit/b642e5c6a2e7da67aeb2aa20815ae866af6306b1))


### Performance Improvements

* **web:** 缩短 Control Panel 首开与切回等待，优化工作区加载 ([#54](https://github.com/CaptainKAZ/hajimi/issues/54)) ([0611ce3](https://github.com/CaptainKAZ/hajimi/commit/0611ce3bfdf351c825258c984b113e74f2c671f4))


### Documentation

* **agents:** add repository guide and align PWA documentation ([#45](https://github.com/CaptainKAZ/hajimi/issues/45)) ([102631e](https://github.com/CaptainKAZ/hajimi/commit/102631e8b95af261caf8092ceb8ca7638dd69aa9))

## [1.1.0](https://github.com/CaptainKAZ/hajimi/compare/v1.0.0...v1.1.0) (2026-12-22)


### Features

* **hajimi:** bootstrap standalone HAJIMI Web IDE repo with logo, docs and CI/CD ([040d265](https://github.com/CaptainKAZ/hajimi/commit/040d265e276b3df01a6a3252b7eccb000bc3a153))
* **mambo-core:** add Cortex-M GDB RSP server, gdb.wasm JSPI host, CMSIS-SVD parser, and ST-Link WFI recovery ([9db3928](https://github.com/CaptainKAZ/hajimi/commit/9db3928f5aeb855e6f65da10beb7861132bcc55e))
* **mambo-core:** add Perfetto protobuf encoder, SystemView decoder, SWD profiler, and mambo_trace.h ([fbbefb3](https://github.com/CaptainKAZ/hajimi/commit/fbbefb32d29a4820a53755edc2406915e8968fa1))
* **mambo-ide:** add Live Watch, Hex Memory, Build Analyzer, Pinout/DTS, Menuconfig, Crash Inspector & Console ([6cf67a8](https://github.com/CaptainKAZ/hajimi/commit/6cf67a8eecd25420cf4e22468c461270f8e869b5))
* **mambo-ide:** add offline PWA shell, multi-probe registry, repro bundle & 35-tool MCP wiring ([fa45b9a](https://github.com/CaptainKAZ/hajimi/commit/fa45b9a48b42b52655a320e2337a69b64f801f7a))
* **mambo-ide:** add Perfetto wakeup Flow causality, RTT handshake & _sw_isr_table resolution ([b47f259](https://github.com/CaptainKAZ/hajimi/commit/b47f2596b271533ce663ed8bbb6c9445547cf9f4))
* **mambo-ide:** add persistent asset cache, SWD speed, opt-all & MCP trace tool ([12b7e5c](https://github.com/CaptainKAZ/hajimi/commit/12b7e5c1428fa2a4a4b1483fa9b14b0c9e0288c6))
* **mambo-ide:** add VS Code Web extension, West shell, and CLI MCP bridge ([d6a44e0](https://github.com/CaptainKAZ/hajimi/commit/d6a44e0ba1e5108d1eab9d182343cac133b9e8b3))
* **mambo-ide:** add WASI ARM compiler pipeline and WebUSB/WebHID drivers ([77b0307](https://github.com/CaptainKAZ/hajimi/commit/77b0307ce4715c1600bf64de4ba56390ac04616d))
* **mambo-ide:** add Zephyr lazy tree overlay, C/Zephyr LSP, SDK overrides & clang-format Wasm ([2fdb6ce](https://github.com/CaptainKAZ/hajimi/commit/2fdb6ce2806cbc0f46acb36c5c60c503c3d55b5b))
* **mambo-ide:** add Zephyr RTOS multi-thread view to Web GDB RSP ([a8cc3d2](https://github.com/CaptainKAZ/hajimi/commit/a8cc3d21025b4acec32612aab93b2c899a4d6339))
* **mambo-vscode:** add embedded Perfetto trace viewer, Plotter CSV overlay, west trace, and tracing SDK support ([53a06f9](https://github.com/CaptainKAZ/hajimi/commit/53a06f9060c00ba5bc9a9e2d97e05f39bccd2874))
* **mambo-vscode:** add inline Web GDB DAP, DWT watchpoints, disassembly, CMSIS-SVD view, and USB status bar ([f065456](https://github.com/CaptainKAZ/hajimi/commit/f065456640209ab74df9e3d8c8113e8008bf7a37))
* **mcp:** add Web GDB console, PerfettoSQL query, Live Watch CSV export & AI index discovery ([9483d43](https://github.com/CaptainKAZ/hajimi/commit/9483d43ab4e7c70a7eac6d82f67de742d0362ade))
* **pwa:** fix Plotter query cache miss, add full Zephyr STM32 offline pack & same-origin Pyodide ([#29](https://github.com/CaptainKAZ/hajimi/issues/29)) ([6dbcd48](https://github.com/CaptainKAZ/hajimi/commit/6dbcd48058885ae76c19a30a0057780e1d159109))
* **release:** add release-please semantic versioning, automated versioned release assets & sidebar version badge ([#30](https://github.com/CaptainKAZ/hajimi/issues/30)) ([bb70b34](https://github.com/CaptainKAZ/hajimi/commit/bb70b34de754b1e2bcfb768c37fa9541c08b6a03))
* **release:** publish alpha and beta previews alongside the stable Web IDE ([#52](https://github.com/CaptainKAZ/hajimi/issues/52)) ([17b9c90](https://github.com/CaptainKAZ/hajimi/commit/17b9c90d2b846fff5b228aff5acb874b4f34c7c1))
* **web-ide:** add guided GitHub PAT auth and one-click app/repo creation ([7d5664f](https://github.com/CaptainKAZ/hajimi/commit/7d5664f56aa8390107ba6e94946a0e7ee0fdd296))
* **web-ide:** add source-synced disassembly, bottom panel Hex Memory & RTOS Threads, Registers delta/format view, and pre-trace flash sync prompt ([f5971d7](https://github.com/CaptainKAZ/hajimi/commit/f5971d7be8685e543ba9dc9e4dae0a52943fa023))
* **web-ide:** add Zephyr tree/Tree-sitter LSP, 7 embedded diagnostics views, offline PWA & 35-tool MCP ([c4e25dd](https://github.com/CaptainKAZ/hajimi/commit/c4e25dd57f5e65eca4cee080405881ce7ccbbea6))
* **web-ide:** support high-rate live watch and batched CMSIS-DAP reads ([#51](https://github.com/CaptainKAZ/hajimi/issues/51)) ([78bfb51](https://github.com/CaptainKAZ/hajimi/commit/78bfb51876dea29670504a3524ec82e3dada4931))
* **web-ide:** sync Perfetto UI native dark/light theme with VS Code, enrich Clang/LLD diagnostics, and fix tracing.conf syscall macro clash ([9d418ea](https://github.com/CaptainKAZ/hajimi/commit/9d418ea36189d65e625d48b2d81e5a5b99e91178))


### Bug Fixes

* **ci:** implement roll-upstream-deps auto-merge guard & publish hajimi-cli.tgz to GitHub Release ([#26](https://github.com/CaptainKAZ/hajimi/issues/26)) ([1d3f977](https://github.com/CaptainKAZ/hajimi/commit/1d3f977ad4e1e0bfe0020d150c5734a420e342e4))
* **ci:** include hajimi-cli.tgz in web-build transfer bundle & fail on unmatched release files ([#28](https://github.com/CaptainKAZ/hajimi/issues/28)) ([3770833](https://github.com/CaptainKAZ/hajimi/commit/3770833111397363e46fa67791156a6a3f37f35b))
* **ext,cli:** align hajimi config namespace, CLI build/SKILL resource, MCP contracts & Debug panel initial load ([#24](https://github.com/CaptainKAZ/hajimi/issues/24)) ([44ff621](https://github.com/CaptainKAZ/hajimi/commit/44ff621c78c4deb1c0a9b9d461116ffca4f932ec))
* **gdb,lsp:** prevent reset step_over crash and parse extern C headers ([81ef9a9](https://github.com/CaptainKAZ/hajimi/commit/81ef9a9b8512fd4e3cb28a395296a4a3196b63e6))
* **mambo-ide:** fix SystemView swapped stack fields, SVD IRQ+16 vector offset & GDB full thread list ([16b35c3](https://github.com/CaptainKAZ/hajimi/commit/16b35c3523744d7cddee462cb99d205d0d8bb000))
* **mambo-ide:** fix USB/HID probe leaks, move LiveWatch/HexMem to Debug, add real STM32 BGA/LQFP pinout & okay conflict checks ([3050658](https://github.com/CaptainKAZ/hajimi/commit/30506582a2d3fe0c32b65c010fccbd745a2b2528))
* **mambo-ide:** include Zephyr modules in tracing SDK, add flash power-off modal & C hover evaluator ([0c98d70](https://github.com/CaptainKAZ/hajimi/commit/0c98d70de810d86f4d783724536c20e434b690a7))
* **mambo-ide:** strip /workspace/ prefix in Zephyr overlay tree and use 2-char FileDecoration badges ([a0ffc3d](https://github.com/CaptainKAZ/hajimi/commit/a0ffc3db842fb8e0f71ef03eb2574e68b482601c))
* **mambo-ide:** wire real clang-format.wasm & web-tree-sitter and fix Windows CJK monospace font fallback ([8697212](https://github.com/CaptainKAZ/hajimi/commit/8697212139d9d4755e19499b009627b856ce5dd2))
* **mambo-ide:** 全链路探针零泄漏、Debug 工具归位、真 BGA/LQFP 封装与 okay 冲突、真 Wasm 及中文字体修复 ([90e05ae](https://github.com/CaptainKAZ/hajimi/commit/90e05ae554895cd88adfb9f479a14ade5a0b60e6))
* **pwa:** coordinate cache maintenance and hardware across windows ([#43](https://github.com/CaptainKAZ/hajimi/issues/43)) ([1f3a608](https://github.com/CaptainKAZ/hajimi/commit/1f3a608c0560a1630ae086793cccafd8f86d0f86))
* **pwa:** deterministic cache versioning, full precache manifest, progress UI, persistence & controlled client upgrades ([#25](https://github.com/CaptainKAZ/hajimi/issues/25)) ([e2316b5](https://github.com/CaptainKAZ/hajimi/commit/e2316b58ada81e87d48ffac955c3c79c5ad11434))
* **pwa:** make offline precache resumable and single-owner ([#41](https://github.com/CaptainKAZ/hajimi/issues/41)) ([f8f3655](https://github.com/CaptainKAZ/hajimi/commit/f8f365578bc16c38cf1dc1fe3ce569f0e70d30fe))
* **pwa:** make update activation explicit and reload once ([#42](https://github.com/CaptainKAZ/hajimi/issues/42)) ([280a2c3](https://github.com/CaptainKAZ/hajimi/commit/280a2c35ffa0dadf94226f1c62c98340beed1ff5))
* **pwa:** report expected-target coverage in cache status ([#44](https://github.com/CaptainKAZ/hajimi/issues/44)) ([c4d62c8](https://github.com/CaptainKAZ/hajimi/commit/c4d62c817395a649c0bd11e3d8c8ed32d90f0683))
* **pwa:** stop SW Cache-First serving stale cache generations, break upgrade deadlock & add immediate button feedback ([#32](https://github.com/CaptainKAZ/hajimi/issues/32)) ([f2b177d](https://github.com/CaptainKAZ/hajimi/commit/f2b177dc035f9de2dff82b83d2fe9849299bf1a5))
* **web-ide:** align tracing.conf Kconfig symbols with Zephyr 4.x SystemView ([b6da31e](https://github.com/CaptainKAZ/hajimi/commit/b6da31e73254c80636d3fc21e42075186acf977f))
* **web-ide:** avoid calling Plotter getChannelStats when disconnected so Perfetto never auto-opens 3 Plotter panels ([a97e60a](https://github.com/CaptainKAZ/hajimi/commit/a97e60a3fc8002d1002bdc6b9b869b1bb69a889e))
* **web-ide:** fix BGA ball regex escaping in pinout webview and add canvas drag-to-pan & wheel zoom ([ca8c1ce](https://github.com/CaptainKAZ/hajimi/commit/ca8c1ce0b644f1ed041976c106c98ff4479e4de1))
* **web-ide:** fix webview viewport/treemap distortion, sidebar probe UX, and flashing probe status ([7430e30](https://github.com/CaptainKAZ/hajimi/commit/7430e3017f062b26ea685af7cb5fad54bdac1a1c))
* **web-ide:** place custom debug/toolBar actions after Stop (navigation@100+) so Continue/Pause never shifts ([b87e45a](https://github.com/CaptainKAZ/hajimi/commit/b87e45a92f8555587630247257f3addf67701e26))
* **webview:** repair Control Panel script syntax error, wait startup mounts before FileNotFound, de-hardcode overlay dirs, render English README ([#39](https://github.com/CaptainKAZ/hajimi/issues/39)) ([a29d679](https://github.com/CaptainKAZ/hajimi/commit/a29d67909f1bbae004c773adf31759f05a494a47))


### Performance Improvements

* **ide:** background prewarm SDK/Wasm/GDB, fix post-reset thread selection and clear stale diagnostics ([b34fdcf](https://github.com/CaptainKAZ/hajimi/commit/b34fdcf6054a9d7e65c90b156e16134720bd0d17))
* **ide:** eliminate post-build overlay reindex stall and add ObjectCache L1 cache ([ece06c0](https://github.com/CaptainKAZ/hajimi/commit/ece06c04b0e4fe05813ff335ab83068e3b2d36f1))


### Code Refactoring

* **brand:** unify IDE branding, identifiers, and PWA icons to HAJIMI and prune legacy screenshots ([301d200](https://github.com/CaptainKAZ/hajimi/commit/301d2005d171df19f02ae96d7173d2ea2b4a047f))
* **web-ide:** promote create app, GitHub import, local folder and auth controls to top-level sidebar ([6ee5600](https://github.com/CaptainKAZ/hajimi/commit/6ee5600a5bc7bfc84d5a056e785671b5b0771ea5))


### Documentation

* add CONTRIBUTING.md and fix standalone deploy/SDK export flags ([0181466](https://github.com/CaptainKAZ/hajimi/commit/018146617e9328d3d32e52609cc4c31be4064e69))
* **assets:** refresh 16:9 live screenshots for HAJIMI Web IDE ([13890c3](https://github.com/CaptainKAZ/hajimi/commit/13890c331dfaea7ae6437a21d4fdb2cf9ab1d161))
* **assets:** wrap social preview copy onto two balanced lines ([cfc5974](https://github.com/CaptainKAZ/hajimi/commit/cfc597434592021ca02ae9e75694a81cceb9351e))
* **hajimi:** fix broken links, UI/workflow/tooling drift & add regression tests ([#27](https://github.com/CaptainKAZ/hajimi/issues/27)) ([0a0b604](https://github.com/CaptainKAZ/hajimi/commit/0a0b6044c552436a5e6746b2055e4d161c242e68))
* **mambo-ide:** document Perfetto/SystemView, GDB RTOS threads, 28 MCP tools & live screenshots ([4811e3b](https://github.com/CaptainKAZ/hajimi/commit/4811e3bad31f714095fdd9c80e504fea6826b31d))
* **mambo-ide:** document PR [#5](https://github.com/CaptainKAZ/hajimi/issues/5)-[#7](https://github.com/CaptainKAZ/hajimi/issues/7) features, 35 MCP tools, skills/AGENTS & 4 live screenshots ([fe66928](https://github.com/CaptainKAZ/hajimi/commit/fe66928a7ac2df72b343995174ee4301366ac96f))
* **readme:** link CONTRIBUTING.md in Chinese and English READMEs ([2ffebbb](https://github.com/CaptainKAZ/hajimi/commit/2ffebbbe6e879e097bdb227ec785fb4f966ec61e))
* use the lowercase Mambo Web IDE URL ([#47](https://github.com/CaptainKAZ/hajimi/issues/47)) ([1b6f6ee](https://github.com/CaptainKAZ/hajimi/commit/1b6f6ee18c533a0c343dd30c4f8e8b6d6590c5a2))
* **web-gdb:** add Web GDB & CMSIS-SVD documentation, live 16:9 screenshots, and Mambo skill guide ([dbc8dd0](https://github.com/CaptainKAZ/hajimi/commit/dbc8dd0fd5b0a263d335f9280ca03565c83ac16e))
* **web-ide:** add Web IDE documentation, live screenshots, and Mambo skill guide ([dab0bf1](https://github.com/CaptainKAZ/hajimi/commit/dab0bf1ca4a5e06fb4198dfef6034a0a03c8c52f))
