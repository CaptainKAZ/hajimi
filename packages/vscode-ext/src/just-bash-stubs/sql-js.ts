// SPDX-License-Identifier: Apache-2.0
/**
 * `sql.js` 轻量占位符，防止打包器引入 external sql-wasm.wasm 或大幅膨胀扩展体积。
 * HAJIMI Web Shell 不依赖 sqlite3 命令。
 */

export default async function initSqlJs(): Promise<never> {
  throw new Error('sqlite3 引擎 (sql.js) 未在精简版 HAJIMI Web Shell 中打包启用。');
}
