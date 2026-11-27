import { createHash } from 'node:crypto'
import { chmod, mkdir, realpath, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const hostName = 'local.ai_eye.sessions'
const quote = (str) => "'" + str.replaceAll("'", "'\\''") + "'"

export async function installHost({
  browserDirs,
  home = homedir(),
  extensionId,
  launchEnv = {}
} = {}) {
  const chromePath = await realpath(join(root, 'chrome'))
  const id =
    extensionId ||
    createHash('sha256')
      .update(chromePath)
      .digest('hex')
      .slice(0, 32)
      .replace(/[0-9a-f]/g, (c) => 'abcdefghijklmnop'[parseInt(c, 16)])
  if (!/^[a-p]{32}$/.test(id))
    throw Error('扩展 ID 必须是浏览器显示的 32 位 ID')
  if (!browserDirs) {
    if (process.platform === 'darwin') {
      const base = join(home, 'Library', 'Application Support')
      browserDirs = [
        join(base, 'Google', 'Chrome'),
        join(base, 'Microsoft Edge')
      ]
    } else if (process.platform === 'linux') {
      const base = process.env.XDG_CONFIG_HOME || join(home, '.config')
      browserDirs = ['google-chrome', 'microsoft-edge', 'chromium'].map(
        (name) => join(base, name)
      )
    } else throw Error('本机会话连接器安装脚本支持 macOS 和 Linux。')
  }
  const runner = join(home, '.ai-eye', 'native', 'start')
  await mkdir(dirname(runner), { recursive: true, mode: 0o700 })
  const env = { PATH: process.env.PATH, ...launchEnv }
  const exports = Object.entries(env).map(([key, value]) => {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(key)) throw Error('无效的环境变量名')
    return 'export ' + key + '=' + quote(value)
  })
  await writeFile(
    runner + '.tmp',
    [
      '#!/bin/sh',
      ...exports,
      'exec ' +
        quote(process.execPath) +
        ' ' +
        quote(join(root, 'host', 'native.mjs')) +
        ' "$@"',
      ''
    ].join('\n'),
    { mode: 0o700 }
  )
  await chmod(runner + '.tmp', 0o700)
  await rename(runner + '.tmp', runner)
  const manifest = {
    name: hostName,
    description: 'AI Eye local session connector',
    path: runner,
    type: 'stdio',
    allowed_origins: ['chrome-extension://' + id + '/']
  }
  for (const browser of browserDirs) {
    const dir = join(browser, 'NativeMessagingHosts')
    await mkdir(dir, { recursive: true })
    const path = join(dir, hostName + '.json')
    await writeFile(path + '.tmp', JSON.stringify(manifest, null, 2) + '\n', {
      mode: 0o600
    })
    await rename(path + '.tmp', path)
  }
  return { id, runner }
}
if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  if (Number(process.versions.node.split('.')[0]) < 24)
    throw Error('请使用 Node.js 24 或以上版本安装连接器。')
  const result = await installHost({ extensionId: process.argv[2] })
  console.log('已为当前用户注册 AI Eye 会话连接器。扩展 ID ' + result.id)
}
