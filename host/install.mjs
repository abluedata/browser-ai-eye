import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, mkdir, realpath, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const root = fileURLToPath(new URL('..', import.meta.url))
const hostName = 'local.ai_eye.sessions'
const quote = (str) => "'" + str.replaceAll("'", "'\\''") + "'"
const exec = promisify(execFile)
const windows = process.platform === 'win32'

export function unpackedExtensionId(path) {
  // Chromium hashes the native path bytes and uppercases Windows drive letters.
  const normalized = windows
    ? path.replace(/^[a-z]:/, (drive) => drive.toUpperCase())
    : path
  return createHash('sha256')
    .update(normalized, windows ? 'utf16le' : 'utf8')
    .digest('hex')
    .slice(0, 32)
    .replace(/[0-9a-f]/g, (c) => 'abcdefghijklmnop'[parseInt(c, 16)])
}

export function windowsHostKeys(name) {
  return ['Google\\Chrome', 'Microsoft\\Edge'].map(
    (browser) => 'HKCU\\Software\\' + browser + '\\NativeMessagingHosts\\' + name
  )
}

export async function registerWindowsHost(name, manifestPath) {
  for (const key of windowsHostKeys(name)) {
    await exec(
      'reg.exe',
      ['add', key, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f'],
      { windowsHide: true }
    )
  }
}

async function writeAtomic(path, contents, mode) {
  const tmp = path + '.tmp'
  await writeFile(tmp, contents, { mode })
  if (!windows) await chmod(tmp, mode)
  await rename(tmp, path)
}

export async function installHost({
  browserDirs,
  home = homedir(),
  extensionId,
  launchEnv = {}
} = {}) {
  const chromePath = await realpath(join(root, 'chrome'))
  const id = extensionId || unpackedExtensionId(chromePath)
  if (!/^[a-p]{32}$/.test(id))
    throw Error('扩展 ID 必须是浏览器显示的 32 位 ID')
  if (!windows && !browserDirs) {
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
    } else throw Error('本机会话连接器安装脚本支持 Windows、macOS 和 Linux。')
  }
  const nativeDir = join(home, '.ai-eye', 'native')
  const runner = join(nativeDir, windows ? 'start.cmd' : 'start')
  await mkdir(nativeDir, { recursive: true, mode: 0o700 })
  const env = {}
  for (const key of [
    'PATH',
    'AI_EYE_PI_BIN',
    'PI_CODING_AGENT_DIR',
    'PI_CODING_AGENT_SESSION_DIR'
  ]) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  Object.assign(env, launchEnv)
  for (const key of Object.keys(env)) {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(key)) throw Error('无效的环境变量名')
  }
  const entry = join(root, 'host', 'native.mjs')
  if (windows) {
    // Keep environment values and the source path out of the batch file.
    await writeAtomic(
      join(nativeDir, 'start.mjs'),
      'Object.assign(process.env, ' + JSON.stringify(env) + ')\n' +
        'await import(' + JSON.stringify(pathToFileURL(entry).href) + ')\n',
      0o600
    )
    await writeAtomic(
      runner,
      [
        '@echo off',
        'setlocal DisableDelayedExpansion',
        'chcp 65001 >nul 2>nul',
        '"' + process.execPath.replaceAll('%', '%%') + '" "%~dp0start.mjs" %*',
        ''
      ].join('\r\n'),
      0o700
    )
  } else {
    await writeAtomic(
      runner,
      [
        '#!/bin/sh',
        ...Object.entries(env).map(([key, value]) => 'export ' + key + '=' + quote(value)),
        'exec ' + quote(process.execPath) + ' ' + quote(entry) + ' "$@"',
        ''
      ].join('\n'),
      0o700
    )
  }
  const manifest = {
    name: hostName,
    description: 'AI Eye local session connector',
    path: runner,
    type: 'stdio',
    allowed_origins: ['chrome-extension://' + id + '/']
  }
  const contents = JSON.stringify(manifest, null, 2) + '\n'
  if (windows && !browserDirs) {
    const manifestPath = join(nativeDir, hostName + '.json')
    await writeAtomic(manifestPath, contents, 0o600)
    await registerWindowsHost(hostName, manifestPath)
  } else {
    for (const browser of browserDirs) {
      const dir = join(browser, 'NativeMessagingHosts')
      await mkdir(dir, { recursive: true })
      await writeAtomic(join(dir, hostName + '.json'), contents, 0o600)
    }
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
