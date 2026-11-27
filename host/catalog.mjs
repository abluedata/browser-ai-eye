import { createReadStream } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

async function entries(dir) {
  try {
    return await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

// Cache metadata by file revision. Keep conversation bodies out of the searchable index.
async function piMetadata(path, cache) {
  const stats = await stat(path)
  const previous = cache.get(path)
  if (previous?.size === stats.size && previous.updated === stats.mtimeMs)
    return previous
  const stream = createReadStream(path, { encoding: 'utf8' })
  const lines = createInterface({ input: stream, crlfDelay: Infinity })
  let header,
    name,
    first = ''
  try {
    for await (const line of lines) {
      if (
        header &&
        !line.includes('"session_info"') &&
        (first || !line.includes('"user"'))
      )
        continue
      let row
      try {
        row = JSON.parse(line)
      } catch {
        continue
      }
      if (!header) {
        if (row.type !== 'session' || typeof row.id !== 'string' || !row.id)
          return
        header = row
      } else if (row.type === 'session_info') {
        name = row.name?.trim()
      } else if (
        !first &&
        row.type === 'message' &&
        row.message?.role === 'user'
      ) {
        const content = row.message.content
        first = (
          typeof content === 'string'
            ? content
            : Array.isArray(content)
              ? content
                  .filter((x) => x.type === 'text')
                  .map((x) => x.text)
                  .join(' ')
              : ''
        )
          .trim()
          .slice(0, 160)
      }
    }
  } finally {
    lines.close()
    stream.destroy()
  }
  if (!header) return
  const info = {
    id: header.id,
    project: typeof header.cwd === 'string' ? header.cwd : '',
    title: name || first,
    file: path,
    updated: stats.mtimeMs,
    size: stats.size
  }
  cache.set(path, info)
  return info
}

export async function listPiFiles(dir, cache = new Map()) {
  const top = await entries(dir)
  const paths = top
    .filter((x) => x.isFile() && x.name.endsWith('.jsonl'))
    .map((x) => join(dir, x.name))
  for (const item of top.filter((x) => x.isDirectory() || x.isSymbolicLink())) {
    const folder = join(dir, item.name)
    const children = await entries(folder).catch((e) => {
      if (e.code === 'ENOTDIR') return []
      throw e
    })
    for (const child of children)
      if (child.isFile() && child.name.endsWith('.jsonl'))
        paths.push(join(folder, child.name))
  }
  const found = []
  const remaining = paths.values()
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (const path of remaining) {
        const row = await piMetadata(path, cache).catch((e) => {
          if (e.code !== 'ENOENT') throw e
        })
        if (row) found.push(row)
      }
    })
  )
  const current = new Set(paths)
  for (const path of cache.keys()) if (!current.has(path)) cache.delete(path)
  return found
}

export function searchSessions(rows, query = '', offset = 0) {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const matches = rows
    .filter((row) => {
      const text = [row.title, row.project, row.id]
        .join('\n')
        .toLocaleLowerCase()
      return terms.every((term) => text.includes(term))
    })
    .sort(
      (a, b) =>
        Number(!!b.live) - Number(!!a.live) ||
        b.updated - a.updated ||
        a.id.localeCompare(b.id)
    )
  const page = matches.slice(offset, offset + 40)
  return {
    rows: page.map((row) => ({
      id: row.id,
      title: (row.title || '').slice(0, 240),
      project: row.project,
      updated: row.updated,
      live: !!row.live,
      availability: row.availability
    })),
    total: matches.length,
    next: offset + page.length < matches.length ? offset + page.length : null
  }
}
