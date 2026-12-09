/**
 * 轻译 — 单元/集成测试总入口
 *
 * 依次运行 tests/ 下所有独立测试脚本（跳过 e2e 与预览脚本），输出汇总。
 * 用法：node tests/run-all.mjs [过滤关键字]
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const skip = new Set(['run-all.mjs', 'e2e.mjs', '_browser.mjs', 'style-themes.mjs']);
const filter = process.argv[2] || '';

const files = fs
  .readdirSync(path.join(root, 'tests'))
  .filter((name) => name.endsWith('.mjs') && !skip.has(name))
  .filter((name) => !filter || name.includes(filter))
  .sort();

if (!files.length) {
  console.error(filter ? `没有匹配「${filter}」的测试` : '没有找到测试文件');
  process.exit(1);
}

const failed = [];
const started = Date.now();
for (const name of files) {
  process.stdout.write(`\n▶ ${name}\n`);
  const result = spawnSync(process.execPath, [path.join(root, 'tests', name)], {
    cwd: root,
    stdio: 'inherit',
  });
  if (result.status !== 0) failed.push(name);
}

const seconds = ((Date.now() - started) / 1000).toFixed(1);
console.log(`\n${'-'.repeat(48)}`);
console.log(`测试脚本：${files.length} 个，失败 ${failed.length} 个，用时 ${seconds}s`);
if (failed.length) {
  console.log(`失败：${failed.join(', ')}`);
  process.exit(1);
}
console.log('全部通过');
