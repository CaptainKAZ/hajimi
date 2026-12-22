# 贡献指南

感谢你参与 **HAJIMI**（*Hostless AI-native JTAG & Inspection Mambo IDE*）的开发！

## 快速开始

### 1. 环境要求

- **Node.js >= 22.6.0**（CI 与运行全部 Web GDB JSPI 单测使用 **Node.js 24**）
- 如需同时运行依赖上游真实板卡 SVD 与 `mambo_trace.h` 的回归测试，可并行克隆 [ttwards/mambo](https://github.com/ttwards/mambo) 并设置环境变量 `MAMBO_REPO_ROOT`。

### 2. 本地安装、构建与测试

```bash
npm ci
npm run build
node --test packages/vscode-ext/tests/*.test.ts
npm test
npm run test:e2e
node scripts/verify_clean_provenance.mjs
```

`test:e2e` 使用真实 Chromium、Service Worker、Cache Storage 与 IndexedDB；首次运行前在项目内安装浏览器即可（CI 执行 `npx playwright install --with-deps chromium`）。

如需运行带上游真实 SVD / `mambo_trace.h` 的完整回归：

```bash
MAMBO_REPO_ROOT=/path/to/mambo npm test
```

## 提交规范

使用 Conventional Commits 风格：

- `feat`: 新功能
- `fix`: Bug 修复
- `docs`: 文档与教程更新
- `refactor`: 重构
- `test`: 补充或修复测试
- `chore`: 构建、依赖锁定或工作流维护

## 代码与供应链规范

1. **SPDX 许可证头**：所有源码、脚本与工作流文件顶部须包含 `SPDX-License-Identifier: Apache-2.0`。
2. **换行与空白**：统一使用 **LF** 换行，不得包含行尾多余空白，提交前执行 `git diff --check`。
3. **严格供应链红线**（由 `scripts/verify_clean_provenance.mjs` 门禁强制校验）：
   - 禁止向 Git 仓库提交 `.wasm`、`.a`、`.o`、`.elf`、`.bin`、`.flm`、`.gz`、`.vsix` 等二进制构建产物或任何超过 `1024 KB` 的大文件；
   - 禁止硬编码本机路径（如 `/home/...`、`C:\Users\...`）或私有镜像源；
   - 所有上游预编译工具链（LLVM Wasm、GDB Wasm、`vscode-web`、Perfetto UI、Tree-sitter、`clang-format`、`web-serial-plotter`、`ttwards/mambo`）必须通过 `upstream-pins.json` 的 40 位 commit SHA 或 64 位 SHA-256 严格锁定。
4. **Webview 安全与布局规范**：
   - 所有 Webview 面板必须声明严格 CSP 与 `html { width: 100%; height: 100%; margin: 0; padding: 0; }`；
   - 涉及硬件写入（SWD/Flash/Live Watch/Hex Memory）的操作必须走 `HardwareArbiter` 安全门禁。

## CI / CD 流水线说明

- **PR 门禁（`HAJIMI CI`）**：`Build, Typecheck & Unit Tests` 执行供应链洁净度校验 → 三包 `tsc --noEmit` + `esbuild` 构建 → `vscode-ext` 与 `core` 全量单元测试；另一个独立的 `PWA Browser End-to-End Tests` job 用 Playwright Chromium 跑 `tests/pwa/*.e2e.mjs`。两个 job 都要通过。
- **自动部署（`Deploy HAJIMI Web IDE`）**：合入 `main` 后自动组装静态站点发布至 `https://captainkaz.github.io/hajimi/` 并更新 `vscode-ext-latest` VSIX/CLI Release；支持手动 `workflow_dispatch` 发布 `alpha` / `beta` 预览至 `/preview/`。
- **语义化版本发布（`Release Please`）**：基于 Conventional Commits（`feat:` 升次版本、`fix:` 升补丁、`feat!:` 升主版本），合入 `main` 后自动维护 Release PR 与 `CHANGELOG.md` 并同步更新根与三子包 `package.json` 版本号；合并 Release PR 后自动打 `vX.Y.Z` tag、创建正式 GitHub Release 并附带构建上传 `hajimi-vscode-vX.Y.Z.vsix`、`serial-plotter-vscode.vsix`、`hajimi-cli-vX.Y.Z.tgz` 与 `SHA256SUMS.txt`。
- **预编译 Board SDK 分离机制**：
  - `CaptainKAZ/hajimi` 提供可复用工作流 `.github/workflows/export-board-sdk.yml` 并托管 `wasm-toolchain-v1`、`vscode-ext-latest` 与 Pages；
  - `ttwards/mambo` 仅用 15 行工作流在 `west.yml` / `boards/**` / `drivers/**` 变更时调用该可复用工作流，将三板卡 `web-sdk-latest` Release 直接发布在 `ttwards/mambo` 下，由 HAJIMI 消费。

## 关联仓库

- **上游嵌入式固件**：[ttwards/mambo](https://github.com/ttwards/mambo)（驱动、板级定义与 Zephyr 样例请提至该仓库）
- **配套示波器扩展**：[CaptainKAZ/web-serial-plotter](https://github.com/CaptainKAZ/web-serial-plotter)
