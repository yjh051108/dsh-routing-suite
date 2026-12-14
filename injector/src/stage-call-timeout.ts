/**
 * dev_stage_call 的兜底等待时限。configured 为 0（默认）时不设兜底，保持原行为；
 * 调用参数带 timeoutMs 时至少给它再留 2 分钟收尾。
 */
export function stageCallBackstopMs(configured: number, args: unknown): number {
  if (!(configured > 0)) return 0
  const inner = Number((args as { timeoutMs?: unknown } | null | undefined)?.timeoutMs)
  return Math.max(Number.isFinite(inner) && inner > 0 ? inner + 120_000 : 0, configured)
}

/** 超过 ms 仍未返回就放弃等待（工具本身无法被取消，只是不再挂住调用方）。 */
export async function raceBackstop<T>(run: Promise<T>, ms: number, onTimeout: () => Error): Promise<T> {
  if (ms <= 0) return run
  run.catch(() => {}) // 超时后迟到的拒绝不再成为未处理拒绝
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([run, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(onTimeout()), ms) })])
  } finally {
    clearTimeout(timer)
  }
}
