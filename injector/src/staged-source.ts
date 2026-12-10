/** A lint for trusted staged code, not a JavaScript sandbox. */
export function validateStagedSource(source: string): string | null {
  // shortcut: text-based check can match comments and cannot resolve aliases; use an AST if staged-code syntax expands.
  if (!/\b(?:spawnSync|execSync|execFileSync)\b|\bAtomics\s*(?:\.\s*wait\b|\[\s*['"]wait['"]\s*\])/.test(source)) return null
  return 'ERROR: staged tools run on the host thread. Use asynchronous child_process.spawn/execFile; synchronous child processes and Atomics.wait block the host and its gateways.'
}
