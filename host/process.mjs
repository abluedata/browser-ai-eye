import { spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { basename, delimiter, dirname, extname, resolve } from 'node:path'

function findWindowsCommand(command, { cwd = process.cwd(), env = process.env }) {
  const name = basename(command)
  const pathKey = Object.keys(env).find((key) => /^path$/i.test(key))
  const directories =
    name === command
      ? (env[pathKey] || '').split(delimiter).filter(Boolean)
      : [dirname(command)]
  const extensions = extname(name) ? [''] : ['.exe', '.cmd', '.bat']
  for (const directory of directories) {
    const path = resolve(cwd, directory.replace(/^"|"$/g, ''), name)
    for (const extension of extensions) {
      const candidate = path + extension
      if (statSync(candidate, { throwIfNoEntry: false })?.isFile())
        return candidate
    }
  }
}

export function spawnAgent(command, args, options = {}) {
  if (process.platform !== 'win32') return spawn(command, args, options)
  const executable = findWindowsCommand(command, options) || command
  const settings = { ...options, windowsHide: true }
  if (!/\.(cmd|bat)$/i.test(executable))
    return spawn(executable, args, settings)

  // cmd.exe expands each variable once. Keep paths and arguments out of its
  // command text so that percent signs and other shell characters stay literal.
  const env = { ...(options.env || process.env) }
  const references = [executable, ...args].map((value, index) => {
    if (/["\r\n\0]/.test(value)) throw Error('Windows 命令参数包含无效字符')
    if (!value) return '""'
    const name = 'AI_EYE_CMD_ARG_' + index
    // Escape trailing backslashes for the executable that receives the batch arguments.
    env[name] = value.replace(/\\+$/, (slashes) => slashes + slashes)
    return '"%' + name + '%"'
  })
  return spawn(
    process.env.ComSpec || 'cmd.exe',
    ['/d', '/s', '/v:off', '/c', '"' + references.join(' ') + '"'],
    { ...settings, env, windowsVerbatimArguments: true }
  )
}
