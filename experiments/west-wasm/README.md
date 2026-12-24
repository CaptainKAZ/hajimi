# 浏览器 west / CMake 构建实验（#33）

本目录包含 Chromium 回归实验及可选的 IDE 编译 Worker。默认构建不携带实验资产。仅在可信的源码、工具和本地测试环境运行。实验目录和服务包含源码，不要将其作为公开静态站点部署。

## Linux x86-64 / WSL2 复现

在仓库根目录运行 `bash experiments/west-wasm/build-process.sh`。用以下环境变量指向现有工具，路径使用绝对路径。

- `ZEPHYR_BASE` 指向 Zephyr 源码根目录，开发时验证的版本为 4.4.99。需要 scripts/west-commands.yml 和 Nucleo F401RE 板卡定义。
- `WASI_SDK_PATH` 指向 WASI SDK 29.0。它负责把 Ninja 编为 Wasm。
- `PATH` 中提供 Node.js 24、npm、Python 3.13（带 pip）、CMake 3.31、Ninja、curl、tar、xz、GNU coreutils。测试里的原生 CMake 会调用 /usr/bin/python3。
- `BROWSER_PYTHON` 指向装有 Playwright 和 Chromium 的 Python，默认 python3。验证版本为 Chromium 147。浏览器需要 JSPI。
- `JOBS` 控制原生工具编译并发，默认 12。需要可联网下载工具和依赖，临时空间建议预留数 GiB。

脚本在 mktemp 创建的新目录构建，依次运行原生 CMake 探针和两组 Chromium Worker 用例。普通页面和开启 COOP/COEP 的页面均会实测 crossOriginIsolated。用例使用回环静态服务，浏览器阶段没有原生编译 RPC。日志和生成物留在脚本打印的目录，便于排查。

| 用例 | 验收条件 |
| --- | --- |
| process-test | CMake 启动自身和 Python，分离 stdout / stderr、退出码 7、无法启动、工作目录、环境、含空格参数、文件写回、超时恢复及 fatal 错误 |
| project | Pyodide 执行 west build --cmake-only，真实 project(C) 识别 Clang、检测 ABI、执行正反 try_compile。Ninja 编译含空格头文件路径的工程，打包静态库，链接 ARM ELF，执行 POST_BUILD 导出 BIN。检查归档、ELF 头、Thumb 入口和 BIN，再验证未定义符号导致链接失败 |
| boards | 用上游 find_package(Zephyr REQUIRED COMPONENTS zephyr_default:boards) 加载板卡发现模块，检查源码给出的 nucleo_f401re/stm32f401xe |

## Board C 配置和全编实验

在上述脚本产出的实验目录里运行。需要同一工作区的 Zephyr、Mambo 和七个模块，设置 SRC 为本目录的绝对路径。仅对可信本地源码运行。

```bash
# CLANG_RESOURCE_DIR 指向匹配 LLVM 21 的资源目录，需要包含 include/stddef.h。
test -f "$CLANG_RESOURCE_DIR/include/stddef.h"
export CLANG_RESOURCE_DIR
# 使用 arm-zephyr-eabi GCC 12.2.0 的 Cortex-M4 硬浮点运行库。
# 打包器核对 SHA-256。仅打包运行库，浏览器运行时不调用此编译器。
ARM_LIBGCC=$(arm-zephyr-eabi-gcc -mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard -print-libgcc-file-name)
export ARM_LIBGCC
cp "$SRC"/*.js www/
python3 "$SRC/pack-board-c.py"
# 选择 board-c 仅检查图和两个对象，或 board-full 完整执行默认目标。
"$BROWSER_PYTHON" -u "$SRC/browser.py" worker board-full plain
# 用 4 路 Ninja 调度完整构建。切换版本后需重新构建 ninja.wasm。
"$BROWSER_PYTHON" -u "$SRC/browser.py" worker board-full-4 plain
# 8 路和 16 路版本需要更多可用内存。
"$BROWSER_PYTHON" -u "$SRC/browser.py" worker board-full-8 plain
"$BROWSER_PYTHON" -u "$SRC/browser.py" worker board-full-16 plain
# 八路连续三轮，每次启动新的 Chromium 并比较日志和 BIN 摘要。
"$BROWSER_PYTHON" -u "$SRC/bench-browser.py"
```

此探针直接进入 CMake，使用固定的 Pyodide 解释器属性和定制的 Clang 工具链。它会加载 hello_world 的 CMakeLists，检查 DTS、Kconfig 产物和 Ninja 图。试编译中 Ninja 通过 Clang 的 `-###` 获取单个链接命令，再将展开后的参数传给 ld.lld。此项需要额外源码和头文件，不包含在默认回归中。

普通页面 Chromium 147、JSPI、无跨源隔离，从空目录单路构建 Board C 的 hello_world。一次实测从 Worker 收到任务到返回结果用时 558.901 秒，包含回环服务读取源码包、配置、预演及执行 Ninja 默认目标。CMake 报告配置 383.2 秒、生成 2.6 秒。Ninja 实际执行 1,129 步，生成 ELF（1,010,732 字节）、BIN（51,332 字节）、HEX 和 readelf 报告。检查 ARM 对象类型、ELF 头、入口与复位向量的 Thumb 位。产物仅在内存中验证，未上板。当前 Clang 对部分编译动作报告未使用的运行库选择参数，LLD 对符号表等节报告放置警告。

只使用工具链中的 ARM GCC 运行库。Picolibc、内核和应用都从源码编译。没有加载预制 Board SDK、构建目录或本机编译服务。本节计时针对 Board C。尚未验证完整 west build 入口或与原生固件行为等价。

## 导出与启动验证

在上述实验目录运行，使用最新的 JS 和工具包。导出用例在当前目录创建 `firmware`，已有同名目录时拒绝覆盖。请先保存之前的输出。需要支持 Uint8Array.toBase64 的 Chromium。仿真脚本另需 GNU readelf 和 [Renode](https://renode.readthedocs.io/en/latest/basic/running.html)，可通过 RENODE 指定可执行文件路径。

```bash
"$BROWSER_PYTHON" -u "$SRC/browser.py" worker board-full-8-export plain
python3 "$SRC/boot-elf.py"
```

浏览器直接导出 `zephyr.elf`、`zephyr.bin`、`zephyr.hex` 和 `zephyr.stat`。只有仿真步骤使用 Renode。实测 Renode 1.16.0 的 STM32F4 模型从 ELF 初始化向量表，PC 为 `0x080013ed`，SP 为 `0x20002ca8`。测试通过 ELF 符号定位 main、z_arm_fault 和 z_fatal_error，运行 6 秒模拟时间，覆盖板级初始化休眠。要求命中 main、没有命中这两个异常入口，并且 USART1 同时输出 Zephyr 启动横幅与 `Hello World! robomaster_board_c/stm32f407xx`。日志保存在 `firmware/renode.log` 和 `firmware/usart1.log`。

Renode 首次加载平台时可能下载 SVD。通用模型的 SysTick 频率与板卡配置有差异，部分 GPIO 寄存器未实现。此项只验证固件启动与示例输出，未验证实板时序、外设或电气行为。

## 实现与限制

- CMake 3.31.12 用 Emscripten 5.0.7 编译，启用 JSPI 和 Wasm 异常。对 cmExecuteProcessCommand 与 cmSystemTools::RunSingleCommand 增加浏览器分派。平台适配参考 [GameGuild 的 CMake 构建脚本](https://github.com/gameguild-gg/gameguild/blob/b160dcd771ae5103ac6d4898d69f93f750870834/tools/emception/scripts/build-cmake.ts)。未强制设置编译器可用或跳过 ABI 探测。
- 移植 Ninja 1.12.1 的进程入口，保留原生图解析与依赖调度。通过 JSPI 等待已提交任务中最先完成的一项。`board-full-4`、`board-full-8` 和 `board-full-16` 分别使用 `-j4`、`-j8` 和 `-j16`，最多启动对应数量的独立 Clang Worker 编译 C 文件。每个 Worker 首次接收源码快照，后续接收新增或修改的文件。并行会增加内存占用。默认用例保留单路执行。
- 并行用例都针对固定的 hello_world 工程缩小了 CMake 试编译的输入范围。Ninja 的 cmTC 目标可见临时目录、Clang 资源目录、GCC 运行库和 Picolibc 的 cmake 目录。若工具链或探针需要其他头文件，缺失输入会影响检测结果。修改工程时应先用单路完整挂载验证。
- 仅支持用例内的命令、受限工作目录切换、命令串联和 readelf 文本重定向。编译用仓库 WASI 宿主及锁定的 microbit-clang-wasm。project 用例使用裸机入口 main，board-full 用例编译 Zephyr 启动代码。
- 并行用例从任务开始时启动一个 Pyodide 0.26.4 Worker，加载与其锁文件匹配的 PyYAML 6.0.1 和 LibYAML 扩展。每次脚本运行前恢复环境变量、搜索路径和构建目录，源码按只读处理。解释器会保留导入模块的状态，仅适用于本组脚本。构建结束即终止该 Worker。其余用例保留独立 Python 子进程。
- CMake 及依赖以 `-O2` 构建。并行用例在同一次配置内复用打包的 Clang 版本查询结果。Clang Worker 共享已编译的 WebAssembly.Module，各自实例化执行命令。WASI 宿主可按需加载基础目录，并按显式输出路径取回文件。使用新版本前请重新运行 build-process.sh，更新工具、JS 和 Python 依赖。
- west 1.5.0 使用实验 manifest。命令、输入及构建目录由用例控制。没有通用 shell、管道、二进制流、完整的进程树取消和多窗口恢复。合并输出按 stdout 再 stderr 拼接，Ninja 诊断缓冲限 4095 字节。
- CMake 试编译中无显式超时的 Ninja 探针在当前 Worker 实例化独立的 Wasm 模块。读取 MEMFS 时直接遍历目录节点，依赖当前 Emscripten 和 Pyodide 的内部表示。子进程仅回传改变的文件及目录信息，未实现删除、权限与时间戳同步。仅验证全新工作目录，不能用作增量缓存。CMake 模块按文本子集打包。尚未验证任意源码树、sysbuild、硬件及离线 PWA。
- 上游归档和 ARM Wasm 校验 SHA-256。npm 和 pip 的传递依赖尚未纳入发布锁，Zephyr 使用调用者的本地源码。发布前须纳入统一来源锁、许可证审计和清洁环境重建。

## 八核原生基准

在已配置 west 的 Linux 工作区运行 `bash experiments/west-wasm/bench-native.sh`。设置绝对路径 ZEPHYR_BASE 和 CROSS_COMPILE，后者为包含末尾连字符的 ARM GCC 前缀。zephyr、mambo 和 modules 需为同级目录。脚本用 taskset 每个物理核选一个线程，限制 Ninja 为 8 路，禁用 ccache。每次使用新构建目录，不清系统文件缓存，计时从 west build 到命令退出，随后验证 ARM ELF 和非空 BIN。

WSL2，Ryzen 7 9800X3D，Zephyr 4.4.99，GCC 12.2.0，Board C。以下单位均为秒。

| 工程 | 第一次 | 第二次 | 第三次 | 中位数 | 浏览器 3 倍上限 |
| --- | ---: | ---: | ---: | ---: | ---: |
| hello_world | 23.136 | 20.500 | 18.634 | 20.500 | 61.500 |
| Mambo template | 20.562 | 18.253 | 20.048 | 20.048 | 60.144 |

## 早期优化实验

下表记录同一 hello_world 普通页面从空构建目录开始的单次观测，单位为秒。部分运行与其他实验重叠，不能据此直接计算并行效率。初版数据来自提交 `f94e8c8`。四路完整挂载是开发中的中间版本。

| 版本 | CMake 配置 | 端到端 |
| --- | ---: | ---: |
| 初版单路 | 383.2 | 558.901 |
| 四路完整挂载 | 144.2 | 230.731 |
| 四路精简试编译挂载 | 92.2 | 179.952 |
| 八路精简试编译挂载 | 95.8 | 163.389 |
| 十六路精简试编译挂载 | 79.0 | 150.851 |

八路和十六路的总耗时分别减去 CMake 报告的配置时间后，余下约 67.6 秒和 71.9 秒，包含启动、生成、编译和链接等。并行参数只在执行 Ninja 默认目标时生效，不能将配置时间差归因于并行度。

每两秒采样一次 Chromium 渲染进程，八路从配置后段开始，十六路从启动开始。观测到的最高 RSS 分别为 5,334 和 7,315 MiB，仅统计单个进程。

对照初版日志，移除随机临时目录和目标名后，配置阶段的编译、链接命令与失败诊断一致。构建阶段按命令及其出现次数比较，1,129 步一致。产物检查覆盖上文列出的格式与大小，未比较二进制逐字节一致性。

## 性能验收

Ryzen 7 9800X3D，WSL2，Chromium 147，普通页面，无跨源隔离，`board-full-8`。在同一台机器上依次运行三次，没有并行启动其他构建。使用本地打包的 Zephyr 4.4.99 和已下载的工具链。

| 冷构建 | CMake 报告的配置时间（秒） | 端到端（秒） |
| --- | ---: | ---: |
| 第一次 | 12.2 | 37.880 |
| 第二次 | 12.0 | 35.375 |
| 第三次 | 11.2 | 34.131 |

中位数 **35.375 秒**，约为原生八核中位数的 **1.73 倍**。三轮均执行 1,129 步。三轮的产物检查结果一致，51,332 字节 BIN 的 SHA-256 均为 `fd5ea9720a4628493c998679ea8681a4edf4fd3a091b741d7552df6b137baf19`。摘要只用于比较这三轮，未与原生固件做等价性验证。`bench-browser.py` 比较三轮的命令日志、检查结果和 BIN 摘要，输出日志目录。浏览器测试器对每条控制台消息最多保留 1,100 个字符。

同一工程以浏览器全编中位数除以本机八核全编中位数，要求不超过 3。原生用 GCC，浏览器用 Clang，结果衡量两套构建流程的端到端差异。

Board C 的 hello_world 目标为浏览器 **冷构建中位数低于 40 秒**。每轮启动新 Chromium，从空构建目录开始。计时从入口 Worker 收到请求开始，到验证 ELF、BIN、HEX 和 stat 并计算 BIN 摘要结束。包含从回环服务加载源码和工具、启动子 Worker、配置、生成、预演、编译、链接和后处理。浏览器启动、入口 Worker 创建及首次准备工具包另计。没有使用预生成配置或编译对象。Mambo template 尚未在浏览器上验证。

## 可选的 IDE 集成和增量回归

完成上面的 Board C 打包后，保持同一工作目录和环境变量。需要 PyYAML。打包器按 board.yml 收集 ST 的单 SoC F4 候选和 Mambo 的单 SoC F4/H7 候选。候选列表不能保证每种外设、DTS、HAL 和 ABI 都有完整依赖。导出用例需要空的 firmware 输出目录。

```bash
python3 "$SRC/pack-family.py"
"$BROWSER_PYTHON" -u "$SRC/browser.py" worker board/dm_mc02 plain
"$BROWSER_PYTHON" -u "$SRC/browser.py" hot-test plain
# ASSETS 是传给 build_gh_pages.mjs 的资产根目录。west-wasm 子目录应不存在。
python3 "$SRC/stage-sdk.py" "$ASSETS"
```

stage-sdk.py 只复制列出的运行时和仓库脚本。源码按基础包和 SoC 扩展包压缩。Pages 将 west-wasm 计入完整 SDK，生成文件摘要。Alpha 渠道在临时目录中按锁定的上游提交准备 SDK。仅使用可信工程和工具。无需 COI，需要支持 JSPI 的浏览器。未打包、调试、跟踪、预演、自定义优化和外部仓库仍使用原路径。进入新路径后的编译错误直接返回。

默认适配器把应用文件、额外配置、overlay 和 SDK 修改发送到独立 Worker。首次全编在浏览器里从源码编译 Picolibc，Board C 的 1,090 个对象中有 955 个来自 Picolibc。预热来自同一构建图的上次成功结果，避免按源码路径混用旧 SDK 预制对象。持久化位置为当前站点 IndexedDB 的 hajimi-ninja，按板卡和应用保存最近一次成功的应用源文件、覆盖内容、构建目录、依赖路径和产物。清除资产缓存时一并删除。浏览器禁用存储或配额不足时仍能在当前 Worker 内复用。

- 资产清单摘要、板卡、应用、参数、SDK 覆盖、文件清单、头文件、配置、DTS 或 CMake 变化以及 pristine 都会重新配置。仅已有的 .c 或 .S 文件内容变化时才复用 Ninja 图。
- 恢复 .ninja_log 和 .ninja_deps，按 Clang 的依赖文件移除受影响的对象。缺少可解析依赖的对象也会移除。WASI 时间戳不足以标记修改，强制更新链接脚本和依赖预链接 ELF 的中断表。每次成功后才更新快照。
- hot-test 覆盖无改动、重启 Worker、错误恢复、强制全编的 BIN 逐字节对照、配置修改与 .config 校验。仅覆盖标准 Zephyr 应用，尚未支持任意读取源码内容的 CMake 配置逻辑或自定义生成器。

### 适配器回归

使用真实适配器和内存文件写回，替代 VS Code UI。将上面的 ASSETS 设为当前实验目录下的 www/assets，先完成 stage-sdk.py。在已安装工作区依赖的环境中执行以下命令。每轮启动一个新的浏览器，依次测全编、改 main.c 和原样再编，检查 BIN 标记、链接映射和编译数据库。

```bash
repo=$(cd "$SRC/../.." && pwd)
echo 'module.exports = {}' > stub.cjs
"$repo/node_modules/.bin/esbuild" "$repo/packages/vscode-ext/src/default-core-adapter.ts" \
  --bundle --platform=browser --format=esm --alias:vscode="$PWD/stub.cjs" \
  --alias:node:zlib="$repo/packages/vscode-ext/src/just-bash-stubs/node-zlib.ts" --outfile=www/adapter.js
python3 - <<'PY'
import hashlib, json
from pathlib import Path
root = Path("www/assets")
hashes = {str(p.relative_to(root)): {"sha256": hashlib.sha256(p.read_bytes()).hexdigest()}
          for p in (root / "west-wasm").rglob("*") if p.is_file()}
(root / "assets-manifest.json").write_text(json.dumps({"fileHashes": hashes}))
PY
for board in robomaster_board_c robomaster_board_a dm_mc02; do
  "$BROWSER_PYTHON" -u "$SRC/browser.py" adapter-test "$board"
done
"$BROWSER_PYTHON" -u "$SRC/browser.py" python-overlay-test
"$BROWSER_PYTHON" -u "$SRC/browser.py" sysbuild-test
```

### Python West 与 sysbuild

在已装载实验 SDK 的 IDE 里执行 `west build -b robomaster_board_c demo`。带上 `--sysbuild` 会让上游 Python 命令选择 Zephyr 的 share/sysbuild 顶层项目。入口在 west-entry.js，Pyodide 运行 west.app.main，受限的 Popen 适配器处理版本查询、CMake 配置和 cmake --build。配置完成后让 West 读取 CMakeCache.txt 与 domains.yaml，构建阶段执行实际 Ninja 图。自定义 shell 命令和任意进程不在支持范围内。旧的独立小工程配置探针继续使用 west.js。

sysbuild-test.js 演示用 sysbuild.cmake 声明第二个 Zephyr 应用。顶层 Ninja 串行派发各镜像的嵌套构建，每个镜像内部并行。写回 build/domains.yaml 与 build/<镜像名>/ 下的编译数据库和固件。默认镜像也写回 build/zephyr/，供现有 IDE 使用。测试同时检查主、从镜像标记，修改从镜像后再次检查。验证范围是两个标准 Zephyr ARM 应用，未覆盖 MCUboot 签名、合并烧录、异构工具链或任意外部项目。

配置时子工程需显式传入 Zephyr_DIR、Ninja 和 gen_kobject_list.py。复用 Python 时，每次 Kconfig 调用都重新加载绑定当前 EDT 的 kconfigfunctions。各镜像保留独立 Ninja 日志。编译池用 Blob 保存只读目录快照，按需读取，随后产生的文件单独同步。CMake Wasm 模块在 Worker 内复用，每次启动使用独立实例。依赖文件转换、版本头与复制命令只挂载所需文件，仍然执行中断表和初始化优先级检查。

通过 getSdkOverridesMap() 修改 zephyr/scripts/west_commands/build.py 会改变配置参数。python-overlay-test.js 先修改真实命令脚本，让测试工程收到额外的 CMake 参数，再用独立的 DTS 生成器异常验证重新配置。两次均要求构建失败且不写固件。west 核心包来自 west.zip，更新包本身需要重新打包。

### Alpha 发布

使用现有 Deploy HAJIMI Web IDE 工作流，从 main 调度，channel 选 alpha，source_ref 选待验证的 PR 提交。该渠道与 beta 共用 /preview/。只有 alpha 在缺少 west-wasm 目录时自动执行 alpha.sh，从 upstream-pins.json 中的 Mambo 提交读取 Zephyr 版本，再按 Zephyr 清单下载七个模块，校验工具归档并构建浏览器 SDK。可在干净 Linux 环境先手动运行 `bash experiments/west-wasm/alpha.sh "$ASSETS"`，需要空的目标子目录和数 GiB 临时空间。首次准备工具和下载资产耗时单列。对比编译时间时请使用相同工作区、相同小工程、空构建目录与相同版本的工具链。
