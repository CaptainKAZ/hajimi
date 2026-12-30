# 存储架构适配

在厂商子目录添加以 Zephyr `CONFIG_SOC` 小写值命名的 YAML，例如 [stm32h723xx.yaml](st/stm32h723xx.yaml)。文件名在所有厂商中必须唯一。无需修改 Mambo、板卡映射或前端代码。

- `references` 是资料列表。每项填写显示标题 `title` 和厂商文档的完整 HTTPS 地址 `url`，可用 `#page=20` 定位框图。升级文档版本时请核对页码和 CPU 访问路径。
- `cpu` 是显示名。`routes` 中每个节点通过 `parent` 指向上级或根节点 `cpu`。填写 `label`、`connection`（TCM、D-Bus、AXI、AHB、Flash）和可选的 `domain`。这是 CPU 访问路径的简图，不覆盖全部总线主设备。
- `memory` 记录物理名称、字节基址 `base`、容量上限 `sizeKiB`、路径 `via`。默认 RAM，Flash 使用 `kind: flash`。可重新分配的共享池单独写到 `shared`，此时 `sizeKiB` 仅含固定部分。不要把别名或共享容量重复算进两个块。
- 只有本次 DTS / Kconfig 声明的地址范围参与统计。一个链接区完全由多个连续物理块覆盖时按地址拆分，ELF 段、MAP 贡献和符号按重叠字节分摊，初始化副本按 LMA 保留在 Flash。跨块符号在各块中分别列出片段。
- 缺少精确匹配时仍显示 DTS 分区，提示需要适配。未描述的外部内存只显示为普通分区。共享池超额时整张拓扑停用。

在仓库根目录执行 `npm run generate:soc` 和 `npm test`，仅提交 YAML，自动生成的 TypeScript 目录索引由 Git 忽略。`npm run build` 会自动生成并检查目录。Web 和桌面使用同一份内嵌数据，离线分析不请求网络。
