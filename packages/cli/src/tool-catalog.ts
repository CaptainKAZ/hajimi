// SPDX-License-Identifier: Apache-2.0

export interface CliMcpToolDefinition {
  name: string;
  description: string;
  safetyLevel: 0 | 1 | 2;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

/**
 * 与 hajimi-vscode MamboMcpRouter 严格一致的 6 大域 37 个 MCP 工具清单
 */
export const MAMBO_CLI_TOOLS: readonly CliMcpToolDefinition[] = [
  // 域 1: 文件系统 (8)
  {
    name: 'hajimi_fs_tree',
    description: '列出 hajimi-fs 工作区目录树结构。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' }, maxDepth: { type: 'number' } },
    },
  },
  {
    name: 'hajimi_fs_read_file',
    description: '读取工作区指定文本文件内容。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        startLine: { type: 'number' },
        endLine: { type: 'number' },
      },
      required: ['path'],
    },
  },
  {
    name: 'hajimi_fs_write_file',
    description: '创建或覆盖工作区指定文件内容。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' }, content: { type: 'string' } },
      required: ['path', 'content'],
    },
  },
  {
    name: 'hajimi_fs_edit_file',
    description: '对工作区文件执行精确文本替换编辑。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        oldText: { type: 'string' },
        newText: { type: 'string' },
        replaceAll: { type: 'boolean' },
      },
      required: ['path', 'oldText', 'newText'],
    },
  },
  {
    name: 'hajimi_fs_move_or_delete',
    description: '重命名/移动或删除工作区中的文件或目录。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['move', 'delete'] },
        path: { type: 'string' },
        targetPath: { type: 'string' },
        recursive: { type: 'boolean' },
      },
      required: ['action', 'path'],
    },
  },
  {
    name: 'hajimi_fs_search',
    description: '在工作区执行内存级文本或正则 grep 搜索。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: {
        pattern: { type: 'string' },
        isRegex: { type: 'boolean' },
        caseSensitive: { type: 'boolean' },
        pathPrefix: { type: 'string' },
        maxResults: { type: 'number' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'hajimi_fs_export_patch',
    description: '导出工作区相对基线的 unified diff 补丁。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: { paths: { type: 'array', items: { type: 'string' } } },
    },
  },
  {
    name: 'hajimi_fs_apply_patch',
    description: '应用标准 unified diff 补丁到工作区。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: { patch: { type: 'string' } },
      required: ['patch'],
    },
  },

  // 域 2: 编辑器与诊断 (3)
  {
    name: 'hajimi_editor_get_context',
    description: '获取当前活动编辑器文件、光标位置、选区与已打开文档列表。',
    safetyLevel: 0,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'hajimi_editor_open_location',
    description: '在编辑器中打开指定文件并跳转到指定行列。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' }, line: { type: 'number' }, column: { type: 'number' } },
      required: ['path'],
    },
  },
  {
    name: 'hajimi_editor_get_diagnostics',
    description: '获取当前 VS Code 诊断集合（含 Wasm -fsyntax-only C 诊断）。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' } },
    },
  },

  // 域 3: 构建与终端 (3)
  {
    name: 'hajimi_list_targets',
    description: '列出支持的开发板、烧录器与可用 Mambo 应用目录。',
    safetyLevel: 0,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'hajimi_west_build',
    description: '在 HAJIMI West 终端回显并执行真实 west build 构建（支持 --debug、--opt/--opt-all 与 --tracing）。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: {
        app: { type: 'string' },
        board: { type: 'string', enum: ['robomaster_board_c', 'dm_mc02', 'robomaster_board_a'] },
        pristine: { type: 'boolean' },
        debug: { type: 'boolean' },
        optLevel: { type: 'string', enum: ['default', 'Og', 'O0', 'O2', 'Os'] },
        optAll: { type: 'boolean' },
        tracing: { type: 'boolean' },
        verbose: { type: 'boolean' },
        extraOverlay: { type: 'string' },
        extraConf: { type: 'string' },
      },
    },
  },
  {
    name: 'hajimi_terminal_run',
    description: '在 HAJIMI West 交互终端执行命令并返回输出。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: { command: { type: 'string' } },
      required: ['command'],
    },
  },

  // 域 4: 硬件与符号 (6)
  {
    name: 'hajimi_hw_status',
    description: '查询硬件探针锁状态、授权模式、示波器连接与最近烧录结果（Level 0 只读）。',
    safetyLevel: 0,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'hajimi_west_flash',
    description: '原子化执行 west flash（suspend -> 擦写校验复位 -> loadElf -> resume，支持 SWD 频率、回读校验与复位开关，Level 1）。',
    safetyLevel: 1,
    inputSchema: {
      type: 'object',
      properties: {
        board: { type: 'string', enum: ['robomaster_board_c', 'dm_mc02', 'robomaster_board_a'] },
        runner: { type: 'string', enum: ['stlink', 'cmsis-dap'] },
        swdSpeedKhz: { type: 'number' },
        verify: { type: 'boolean' },
        reset: { type: 'boolean' },
      },
    },
  },
  {
    name: 'hajimi_hw_control',
    description: '执行硬件控制指令（reset / halt / resume），受 Level 2 物理安全门禁保护。',
    safetyLevel: 2,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['reset', 'halt', 'resume', 'custom'] },
        powerDisconnectedConfirmed: { type: 'boolean' },
        params: { type: 'object' },
      },
      required: ['action'],
    },
  },
  {
    name: 'hajimi_elf_query_symbols',
    description: '查询最近构建生成的 zephyr.elf 符号表（Level 0 只读）。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: { filter: { type: 'string' }, limit: { type: 'number' } },
    },
  },
  {
    name: 'hajimi_swd_access_symbol',
    description: '通过 SWD 读取（Level 0）或写入（Level 2 强门禁）目标 SRAM 符号值。',
    safetyLevel: 2,
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['read', 'write'] },
        address: { type: 'number' },
        size: { type: 'number' },
        type: { type: 'string' },
        value: {},
        powerDisconnectedConfirmed: { type: 'boolean' },
      },
      required: ['mode', 'address', 'size'],
    },
  },
  {
    name: 'hajimi_target_io',
    description: '读取（Level 0）或写入（Level 2）目标板 UART/RTT 控制台 IO。',
    safetyLevel: 2,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['read', 'write'] },
        payload: { type: 'string' },
        powerDisconnectedConfirmed: { type: 'boolean' },
      },
      required: ['action'],
    },
  },

  // 域 5: 示波器跨插件代理 (4)
  {
    name: 'hajimi_plotter_session',
    description: '跨插件代理给 serial-plotter-vscode：打开或查询 RTT/Serial 示波器会话。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['open', 'status', 'suspend', 'resume'] },
        mode: { type: 'string', enum: ['rtt', 'serial', 'swd'] },
        board: { type: 'string' },
        baudRate: { type: 'number' },
      },
      required: ['action'],
    },
  },
  {
    name: 'hajimi_plotter_configure_math_views',
    description: '跨插件代理给 serial-plotter-vscode：配置示波器数学运算/波形视图。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: { config: { type: 'object' } },
      required: ['config'],
    },
  },
  {
    name: 'hajimi_plotter_get_channel_stats',
    description: '跨插件代理给 serial-plotter-vscode：读取通道统计指标。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: { channels: { type: 'array', items: { type: 'string' } } },
    },
  },
  {
    name: 'hajimi_plotter_get_fft_report',
    description: '跨插件代理给 serial-plotter-vscode：读取指定通道 FFT 频谱报告。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: { channel: { type: 'string' }, options: { type: 'object' } },
      required: ['channel'],
    },
  },

  // 域 6: 诊断与协作 (4)
  {
    name: 'hajimi_diagnose_fault',
    description: '读取并解码 Cortex-M Fault 寄存器 (CFSR/HFSR/MMFAR/BFAR) 输出排障建议。',
    safetyLevel: 0,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'hajimi_trace_capture',
    description:
      '非停核采集 Cortex-M 实时追踪（Mode A 零改动 SWD、Mode B mambo_trace.h 纳秒埋点、Mode C SystemView RTT），自动注入 Perfetto UI 并返回结构化诊断摘要（Level 0 只读）。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: {
        app: { type: 'string' },
        mode: { type: 'string', enum: ['swd-kernel', 'mambo-ring', 'sysview-rtt'] },
        durationMs: { type: 'number' },
        watchSymbols: { type: 'array', items: { type: 'string' } },
      },
      required: ['app'],
    },
  },
  {
    name: 'hajimi_run_precommit',
    description: '运行内置 pre-commit 静态规范检查。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: { allFiles: { type: 'boolean' } },
    },
  },
  {
    name: 'hajimi_git_create_pr',
    description:
      '基于 SecretStorage PAT（跨仓 Fork 推荐 Classic PAT，本人仓库可用 Fine-grained PAT）或桌面端 GitHub OAuth 直调 GitHub API Fork -> Tree -> PR。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        base: { type: 'string' },
        branch: { type: 'string' },
        title: { type: 'string' },
        body: { type: 'string' },
      },
      required: ['title'],
    },
  },

  // 扩展能力: LSP / 构建与引脚分析 / Kconfig / Live Watch / 探针与复现包 (7)
  {
    name: 'hajimi_lsp_query',
    description:
      '基于内置 web-tree-sitter + tree-sitter-c C/Zephyr AST LSP 与符号引擎（离线不可用时降级为确定性词法/语法引擎，感知 compile_commands.json 的 -I/-isystem/-D）查询定义、声明、实现、悬停文档、补全、签名提示、文档/工作区符号与引用（Level 0 只读）。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'definition',
            'declaration',
            'implementation',
            'hover',
            'completion',
            'signatureHelp',
            'documentSymbols',
            'workspaceSymbols',
            'references',
          ],
        },
        path: { type: 'string' },
        line: { type: 'number', description: '0-based line index' },
        column: { type: 'number', description: '0-based column index' },
        query: { type: 'string' },
        limit: { type: 'number' },
      },
      required: ['action'],
    },
  },
  {
    name: 'hajimi_build_analyze',
    description: '分析最近构建的 zephyr.elf 内存占用（Flash/RAM 分区、段分布与 Top-N 体积符号排行，Level 0 只读）。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: {
        board: { type: 'string', enum: ['robomaster_board_c', 'dm_mc02', 'robomaster_board_a'] },
        topN: { type: 'number' },
      },
    },
  },
  {
    name: 'hajimi_dts_pinout',
    description: '查询目标开发板 DeviceTree 引脚复用映射、外设分类与引脚冲突检测结果（Level 0 只读）。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: {
        board: { type: 'string' },
        category: { type: 'string' },
        conflictsOnly: { type: 'boolean' },
      },
    },
  },
  {
    name: 'hajimi_kconfig_edit',
    description: '浏览、搜索或修改应用 Kconfig (prj.conf) 配置项，并支持按需重新生成构建配置（Level 0）。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'search', 'apply'] },
        app: { type: 'string' },
        query: { type: 'string' },
        edits: { type: 'object' },
        regenerate: { type: 'boolean' },
      },
      required: ['action'],
    },
  },
  {
    name: 'hajimi_live_watch',
    description:
      '管理非停核 SWD Live Watch 实时监视变量：列表/增删/采样/导出 CSV 历史波形（Level 0 只读）或在线改写目标变量值（Level 2 物理安全强门禁）。',
    safetyLevel: 2,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'remove', 'sample', 'export_csv', 'write'] },
        expression: { type: 'string' },
        type: {
          type: 'string',
          enum: ['u8', 'i8', 'u16', 'i16', 'u32', 'i32', 'f32', 'f64', 'bool', 'hex32'],
        },
        value: { type: ['string', 'number', 'boolean'] },
        sampleCount: { type: 'number', description: 'export_csv 可选：先连续采样 N 次（1..100）再导出 CSV' },
        maxRows: { type: 'number', description: 'export_csv 可选：最大返回数据行数（默认 2000）' },
        runner: { type: 'string', enum: ['stlink', 'cmsis-dap'] },
        board: { type: 'string' },
        powerDisconnectedConfirmed: { type: 'boolean' },
      },
      required: ['action'],
    },
  },
  {
    name: 'hajimi_probe_manage',
    description: '枚举、切换或别名标记已授权的 ST-Link / CMSIS-DAP 调试探针（Level 0）。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'select', 'alias'] },
        kind: { type: 'string', enum: ['stlink', 'cmsis-dap'] },
        probeId: { type: 'string' },
        alias: { type: 'string' },
      },
      required: ['action'],
    },
  },
  {
    name: 'hajimi_repro_bundle',
    description: '导出或解析一键可复现现场分享包（含补丁、构建与诊断摘要及可选追踪数据，Level 0）。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['export', 'inspect'] },
        title: { type: 'string' },
        notes: { type: 'string' },
        includeTrace: { type: 'boolean' },
        bundleJson: { type: 'string' },
      },
      required: ['action'],
    },
  },
  {
    name: 'hajimi_debug_session',
    description:
      '控制内置 arm-none-eabi-gdb Wasm 调试会话并直接执行 GDB 控制台/MI 命令（status 与 bt/info/disassemble/x/p 等只读检视走 Level 0；start/stop 及断点/单步/续行/改寄存器写内存走 Level 2 物理安全门禁）。',
    safetyLevel: 2,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'start', 'stop', 'exec'] },
        command: { type: 'string', description: 'exec 单条 GDB 控制台命令或 MI 命令（如 disassemble /m main, x/16i $pc, bt full, info locals）' },
        commands: {
          type: 'array',
          items: { type: 'string' },
          description: 'exec 批量按序执行的 GDB 命令列表',
        },
        app: { type: 'string', description: 'start 可选：目标 App 目录' },
        board: { type: 'string', enum: ['robomaster_board_c', 'dm_mc02', 'robomaster_board_a'] },
        runner: { type: 'string', enum: ['stlink', 'cmsis-dap'] },
        request: { type: 'string', enum: ['launch', 'attach'], description: 'start 模式：launch（默认）或 attach（无复位附着）' },
        buildBeforeDebug: { type: 'boolean' },
        flashBeforeDebug: { type: 'boolean' },
        runToEntryPoint: { type: 'string', description: 'launch 入口断点函数名，默认 main' },
        timeoutMs: { type: 'number', description: '单条 GDB 命令超时时间（毫秒，默认 15000）' },
        continueOnError: { type: 'boolean' },
        powerDisconnectedConfirmed: { type: 'boolean' },
      },
      required: ['action'],
    },
  },
  {
    name: 'hajimi_trace_query',
    description:
      '对当前会话最新 Perfetto `.pftrace`（含 Mode A/B/C 录制、导入的 .pftrace/.SVDat 及叠加的 Plotter CSV 波形）执行只读 PerfettoSQL 查询（支持 SHOW TABLES / DESCRIBE / SELECT JOIN GROUP BY ORDER BY，覆盖 slice/sched_slice/counter/thread/track/flow/irq/hotspot 8 张表，Level 0 只读）。',
    safetyLevel: 0,
    inputSchema: {
      type: 'object',
      properties: {
        sql: {
          type: 'string',
          description: '只读 SQL 语句（例如 SHOW TABLES 或 SELECT name, COUNT(*), MAX(dur) FROM slice GROUP BY name ORDER BY 3 DESC LIMIT 20）',
        },
        maxRows: { type: 'number', description: '最大返回行数（默认 200，上限 1000）' },
      },
      required: ['sql'],
    },
  },
];

export const MAMBO_SKILL_RESOURCE_URI = 'mambo://skills/mambo';

export const MAMBO_SKILL_FALLBACK_TEXT = [
  '# Mambo Agentic Embedded Skill Contract',
  '',
  '- Establish facts first: workspace root, target board, application, runner, and physical wiring.',
  '- Never flash, reset through a probe, write target SRAM, or enable motor power without explicit user confirmation.',
  '- Build before diagnosing runtime behavior; distinguish build success from flashed state and observed hardware behavior.',
  '- Use atomic flash sequence: suspendHardwareProbe -> flash/verify/reset -> loadElf -> resumeHardwareProbe.',
  '- Prefer minimal, testable changes with Apache-2.0 SPDX headers and LF line endings.',
].join('\n');
