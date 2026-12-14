import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 包的宿主入口文件：约定的 lib/index.js；没有时接受 package.json main 指向的
 * 根目录 .mjs（不经构建、直接以单文件 ESM 发布的插件）。都不满足时仍返回
 * lib/index.js，由调用方按“入口不存在”处理。
 */
export function pluginEntryFile(dir: string): string {
  const legacy = join(dir, 'lib', 'index.js')
  if (existsSync(legacy)) return legacy
  try {
    const main: unknown = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).main
    if (typeof main === 'string' && /^(?:\.\/)?[^/\\]+\.mjs$/.test(main)) return join(dir, main)
  } catch { /* 无 package.json 或解析失败：按约定入口处理 */ }
  return legacy
}
