# 浏览器 west / CMake 构建实验（#33）

本目录是独立的 Chromium 回归实验。没有接入 HAJIMI 的生产编译路径。仅在可信的源码、工具和本地测试环境运行。实验目录和服务包含源码，不要将其作为公开静态站点部署。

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

## Board C 配置探针（开发中）

在上述脚本产出的实验目录里运行。需要同一工作区的 Zephyr、Mambo 和七个模块，设置 SRC 为本目录的绝对路径。仅对可信本地源码运行。

```bash
# CLANG_RESOURCE_DIR 指向匹配 LLVM 21 的资源目录，需要包含 include/stddef.h。
test -f "$CLANG_RESOURCE_DIR/include/stddef.h"
export CLANG_RESOURCE_DIR
cp "$SRC"/*.js www/
python3 "$SRC/pack-board-c.py"
"$BROWSER_PYTHON" -u "$SRC/browser.py" worker board-c plain
```

此探针直接进入 CMake，使用固定的 Pyodide 解释器属性和定制的 Clang 工具链。它会加载 hello_world 的 CMakeLists，检查 DTS、Kconfig 产物和 Ninja 图。试编译中 Ninja 通过 Clang 的 `-###` 获取单个链接命令，再将展开后的参数传给 ld.lld。此项需要额外源码和头文件，不包含在默认回归中。

普通页面 Chromium 147 的一次实测中，CMake 配置耗时 373.8 秒，生成耗时 2.5 秒。build.ninja 为 3,209,846 字节，DTS、EDT、.config、设备树头文件与 autoconf.h 均非空。Ninja 预演列出 1,129 步，最后一步链接 zephyr.elf。另在浏览器生成的同一份图上实编 Picolibc 的 setjmp.S 和 aeabi_memset.c，检查了 ARM 可重定位对象。尚未全量执行默认目标、验证与原生等价或导出 Board C 固件。此结果不计入全编基准。

## 实现与限制

- CMake 3.31.12 用 Emscripten 5.0.7 编译，启用 JSPI 和 Wasm 异常。对 cmExecuteProcessCommand 与 cmSystemTools::RunSingleCommand 增加浏览器分派。平台适配参考 [GameGuild 的 CMake 构建脚本](https://github.com/gameguild-gg/gameguild/blob/b160dcd771ae5103ac6d4898d69f93f750870834/tools/emception/scripts/build-cmake.ts)。未强制设置编译器可用或跳过 ABI 探测。
- 移植 Ninja 1.12.1 的进程入口，保留原生图解析。仅支持本组用例的串行、简单命令。编译用仓库 WASI 宿主及锁定的 microbit-clang-wasm，工具链显式调用 ld.lld，避免 WASI Clang 驱动尝试启动外部进程。裸机入口 main，不含板级启动代码或可烧录的 Zephyr 系统。
- Python 子进程使用独立 Pyodide 0.26.4，west 1.5.0 使用实验 manifest。命令、输入及构建目录由用例控制。没有通用 shell、管道、二进制流、完整的进程树取消和多窗口恢复。合并输出按 stdout 再 stderr 拼接，Ninja 诊断缓冲限 4095 字节。
- 文件系统按调用复制，未实现删除、权限与时间戳同步。仅验证全新工作目录，不能用作增量缓存。CMake 模块按文本子集打包。尚未验证任意源码树、完整 Zephyr 构建、sysbuild、硬件及离线 PWA。
- 上游归档和 ARM Wasm 校验 SHA-256。npm 和 pip 的传递依赖尚未纳入发布锁，Zephyr 使用调用者的本地源码。发布前须纳入统一来源锁、许可证审计和清洁环境重建。

## 八核原生基准

在已配置 west 的 Linux 工作区运行 `bash experiments/west-wasm/bench-native.sh`。设置绝对路径 ZEPHYR_BASE 和 CROSS_COMPILE，后者为包含末尾连字符的 ARM GCC 前缀。zephyr、mambo 和 modules 需为同级目录。脚本用 taskset 每个物理核选一个线程，限制 Ninja 为 8 路，禁用 ccache。每次使用新构建目录，不清系统文件缓存，计时从 west build 到命令退出，随后验证 ARM ELF 和非空 BIN。

WSL2，Ryzen 7 9800X3D，Zephyr 4.4.99，GCC 12.2.0，Board C。以下单位均为秒。

| 工程 | 第一次 | 第二次 | 第三次 | 中位数 | 浏览器 3 倍上限 |
| --- | ---: | ---: | ---: | ---: | ---: |
| hello_world | 23.136 | 20.500 | 18.634 | 20.500 | 61.500 |
| Mambo template | 20.562 | 18.253 | 20.048 | 20.048 | 60.144 |

## 性能验收

同一工程以浏览器全编中位数除以本机八核全编中位数，要求不超过 3。原生用 GCC，浏览器用 Clang，结果衡量两套构建流程的端到端差异。

目标为浏览器 **60 秒内完成全编**。工具及源码已下载，使用空构建目录，清除对象缓存和预生成配置。从发起构建到 ELF 和 BIN 都完成计时，包含 Worker 启动、配置、生成、编译、链接及后处理。首次下载另计，记录机器、浏览器、并发、峰值内存、至少三次独立运行的每次耗时。先在 Board C 的 hello_world 和 Mambo template 验证，分别报告。当前没有完整固件全编成绩，不能使用小图时间外推。
