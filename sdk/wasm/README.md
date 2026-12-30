# hajimi-wasm-sdk

HAJIMI 浏览器中的 Python West、CMake、Ninja 和 Clang/LLD 构建环境。SDK 是同仓库独立发布的静态资源包。应用运行时仅需支持 JSPI 的浏览器。请只编译可信源码。

## 构建、验证与安装

Linux x86_64 或 WSL2 需要 Node.js 24、npm、Python 3.10+、venv、curl、tar、gzip、xz 和数 GiB 临时空间。在仓库根目录运行以下命令。每次使用新目录，以免把旧 SDK 的文件带入新包。

```bash
set -e
out=$(mktemp -d)
export WEST_ORACLE="$out/oracle.json"
JOBS=4 bash sdk/wasm/build.sh "$out/assets"
bash sdk/wasm/package.sh "$out/assets" "$out/dist"
bash sdk/wasm/install.sh "$out/dist" "$out/installed"

npm ci
npm run build:core
python3 -m venv "$out/runner"
source "$out/runner/bin/activate"
pip install playwright==1.58.0
python -m playwright install --with-deps chromium
git clone "https://github.com/$(node -p "require('./upstream-pins.json').mambo.repo").git" "$out/mambo"
git -C "$out/mambo" checkout --detach "$(node -p "require('./upstream-pins.json').mambo.commit")"
MAMBO_REPO_ROOT="$out/mambo" bash sdk/wasm/tests/check.sh "$out/installed/west-wasm"
```

将安装目录作为 Pages 组装脚本的 assets 根目录的一部分。发布物为 `hajimi-wasm-sdk.tar.gz` 和 `SHA256SUMS.txt`，解包后保持 `west-wasm/` 资产路径。不要部署测试、补丁或原始工作区。

## 维护边界

- `runtime/` 是浏览器代码。只有这里的 JS 会随 SDK 一起安装。
- `patches/` 适配 CMake 的进程调用和 Ninja 的任务调度。
- `tests/` 用真实适配器和临时内存文件系统验证三板空目录全编、编辑与无修改、Python 覆写、双镜像、重启、错误恢复以及强制重编 BIN 一致性。测试禁止浏览器请求外网。CI 记录耗时，性能对比使用相同硬件和已准备好的 SDK。
- [bench/](bench/README.md) 存放性能记录、原生对照和 Renode 验证工具。
- [独立工作流](../../.github/workflows/hajimi-wasm-sdk.yml) 在相关 PR、main 变更、每周和手动触发时执行。只有 main 推送或在 main 手动运行且回归通过后，独立写权限任务才发布预发布包。PR 只产生 Actions 构件。
- `python3 sdk/wasm/version.py` 从运行时、补丁、打包脚本、Mambo 仓库及提交号和 WASI 宿主源码计算版本。仅更新 Plotter 等 IDE 依赖时，CI 跳过 SDK 打包与浏览器矩阵。版本标识输入，文件摘要校验实际包。所有发布渠道优先安装匹配版本，缺少发布包时从源码构建。已有包校验失败会中止。构建入口共用同一 SDK，编辑器索引可独立部署。

## West 模块与边界

`upstream-pins.json` 固定 Mambo。下载器从 Mambo 的 `west.yml` 取得 Zephyr，再用 West 解析项目导入、名称过滤、分组和 Zephyr 子清单。当前仅接受固定提交的 GitHub 源码归档，支持从 Zephyr 的 west.yml 导入。没有使用主机已安装的 west 工作区配置。浏览器工具链需要从源码编译 libc，因此额外从 Zephyr 清单解析 Picolibc。

`pack-board-c.py` 写出 `module-paths.json`，CMake 直接消费其中的工作区相对路径。源文件按子目录裁剪以控制大小。自动发现模块只保证下载和登记，新增芯片或功能仍需检查源码、依赖、ABI 和固件行为。浏览器里的 West 使用精简工作区，修改上游清单后须重建 SDK。

双镜像示例见 [sysbuild-test.js](tests/sysbuild-test.js)。MCUboot 已纳入模块解析和部分源码打包。尚需板级 Flash 分区、镜像配置、imgtool 及其依赖、签名与产物处理和启动验证。不要把私钥打包进公共 SDK。

## CI 工具缓存

### 示例与板卡全组合

安装上述测试工具并设置 `MAMBO_REPO_ROOT` 后，执行
`bash sdk/wasm/tests/check.sh "$out/installed/west-wasm" matrix`。
扫描 Mambo 的 `samples/**` 中同时有 CMakeLists.txt 和 prj.conf 的应用，
逐一与 `boards/**/board.yml` 对应的板卡配对。每组在独立 Chromium 中
执行 pristine 构建，要求产生非空 BIN。日志和 results.json 保存在命令输出的目录。
默认同时运行一个浏览器，每组 Ninja 使用 4 路，可用 MATRIX_WORKERS 和 MATRIX_JOBS 调节。
缺失板级 overlay 或设备树节点也会记录为失败，最终返回非零状态。
本测试不连接或烧录设备。

### 工具缓存键

SDK 和 Pages 源码构建通过 `HAJIMI_TOOL_CACHE` 复用 CMake、Ninja 的 Wasm 文件、JS 和模块表。缓存键包含平台、工具构建脚本、链接参数和补丁。源码归档仍校验并解压用于许可证收集。命中后校验 SHA-256，缺失或损坏时从源码编译。更改 IDE 调度、板卡或测试不会改变工具缓存键。GitHub Actions 的 PR 缓存有作用域限制，首次构建或缓存被清理后仍需要全编。

浏览器回归按板卡及功能分六组并行。运行 `tests/check.sh <sdk目录>` 保留本地完整串行回归，也可追加单个板名、`advanced`、`sysbuild` 或 `hot`。

## 构建预热

预加载和编译使用相同的 `?sha256=<清单摘要>` 缓存键。离线可复用无参数的预缓存包。摘要不匹配时绕过浏览器和 PWA 缓存重试一次，仍不通过则退回正常构建。

`build.sh` 需要可运行 Chromium 的 Linux 环境。它会安装 Playwright 和 Chromium，以打包后的同一套 Wasm 编译器构建锁定的 Mambo template，生成每板独立的 `seed-<board>.json.gz`。使用 `python3 sdk/wasm/seed.py <west-wasm目录> <mambo/template目录> [板卡...]` 可重建。包中包括构建图、生成文件、对象、依赖和编译命令，请只用公开模板生成。

浏览器对照资源清单校验包的 SHA-256 和 SDK 内容指纹，再比较应用输入。仅已跟踪的应用源码和头文件改动可以使用旧图。跨图只复用 SDK 自带 Picolibc，必须逐项匹配命令、依赖和生成头。修改 SDK 源码、使用 sysbuild、额外配置参数或 pristine 时跳过预热。应用级 `--opt` 修改 app 目标，`--opt-all` 扩大到 Zephyr 的全局编译选项。两者最终以编译命令为准。

## 验收范围

CI 用原生 West/GCC 生成 template 对照，检查选定的配置、生成头、设备树 chosen、CPU/Thumb、链接脚本、ARM ELF、复位向量与关键符号。编译器、地址、时间戳和机器码允许不同。测试覆盖 plotter_demo、SystemView、应用内板卡和模块。烧录和上电行为仍需真机验证。

Worker 仅支持已注册的工具与子进程调用。持久化使用 IndexedDB 事务与 Web Locks。终端管理命令、任意宿主可执行文件、完整 Git 工作区和 MCUboot 签名流程不在本次兼容范围。
