/**
 * cordis loader 的 internal.loadCache 是 Node ESM 的 LoadCache：子类 get/set 按
 * (url, type) 读写，底层值是 `{ [type]: job }`。重载要原样备份、原样恢复整条
 * 记录，所以统一走 Map.prototype；子类 set(url, job) 会把 job 当 type，抛
 * ERR_INVALID_ARG_TYPE，回滚本身就失败。
 */
export function detachCache(loadCache: Map<string, unknown>, urls: readonly string[]): Map<string, unknown> {
  const backup = new Map<string, unknown>()
  for (const u of urls) {
    backup.set(u, Map.prototype.get.call(loadCache, u))
    Map.prototype.delete.call(loadCache, u)
  }
  return backup
}

export function restoreCache(loadCache: Map<string, unknown>, backup: ReadonlyMap<string, unknown>): void {
  for (const [u, entry] of backup) {
    if (entry === undefined) Map.prototype.delete.call(loadCache, u)
    else Map.prototype.set.call(loadCache, u, entry)
  }
}

/** 新代码导出不是插件时在拆掉旧 fiber 之前失败。 */
export function requirePlugin<T>(plugin: T): T {
  const p = plugin as { apply?: unknown } | null | undefined
  if (!p || (typeof p !== 'function' && typeof p.apply !== 'function')) {
    throw new Error('重载预检失败：插件导出缺少 apply')
  }
  return plugin
}
