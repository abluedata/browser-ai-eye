import {
  mkdir,
  readFile,
  readdir,
  rename,
  unlink,
  writeFile
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export function liveDirectory() {
  return process.env.AI_EYE_RUNTIME_DIR || join(homedir(), '.ai-eye', 'live')
}

// Only the local host reads this directory. A partial record is never discoverable.
export async function publishPi({ port, token }, sessionId, project) {
  const dir = liveDirectory()
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, process.pid + '-' + port + '.json')
  const tmp = file + '.tmp'
  await writeFile(
    tmp,
    JSON.stringify({ sessionId, project, port, token, pid: process.pid }),
    { mode: 0o600 }
  )
  await rename(tmp, file)
  return () => unlink(file).catch(() => {})
}

export async function livePiSessions() {
  const dir = liveDirectory()
  const files = await readdir(dir).catch((error) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const rows = await Promise.all(
    files
      .filter((name) => /^\d+-\d+\.json$/.test(name))
      .map(async (name) => {
        const path = join(dir, name)
        try {
          const { sessionId, project, pid, port, token } = JSON.parse(
            await readFile(path, 'utf8')
          )
          if (!Number.isInteger(pid) || pid <= 0 || !sessionId || !project)
            return
          try {
            process.kill(pid, 0)
          } catch (error) {
            if (error.code === 'ESRCH') await unlink(path).catch(() => {})
            return
          }
          const holder = { id: sessionId, project, live: true }
          if (port === 0) return { ...holder, availability: 'paused' }
          if (
            !Number.isInteger(port) ||
            port < 1 ||
            port > 65535 ||
            !/^[\w-]{32}$/.test(token)
          )
            return
          const res = await fetch('http://127.0.0.1:' + port + '/session', {
            headers: { Authorization: 'Bearer ' + token },
            redirect: 'error',
            signal: AbortSignal.timeout(1800)
          }).catch(() => null)
          // A live but temporarily unresponsive terminal may still be writing its session.
          if (!res?.ok) return { ...holder, availability: 'unreachable' }
          const info = await res.json()
          if (
            info.sessionId !== sessionId ||
            info.agent !== 'pi' ||
            info.project !== project
          )
            return
          return {
            id: sessionId,
            title: info.title,
            project: info.project,
            live: true,
            connection: { port, token }
          }
        } catch {
          /* Ignore stale and incomplete records. */
        }
      })
  )
  return rows.filter(Boolean)
}
