import type { Entry } from "./capy.ts"

export type Position = { after?: string; known: string[] }

export type Follow = Position & { until?: string }

export type Synced = Position & { activity: string; model: string | null; title: string; group: string }

export type Segment = { users: Entry[]; follow: Follow }

export function positionOf(entries: Entry[]): Position {
  const anchor = entries.findLastIndex((entry) => entry.source !== "tool")
  return { after: entries[anchor]?.id, known: entries.slice(anchor + 1).map((entry) => entry.id) }
}

export const unseen = (entries: Entry[], position: Position) =>
  entries.filter((entry) => entry.id !== position.after && !position.known.includes(entry.id))

export function segmentsOf(fresh: Entry[], position: Position): Segment[] {
  const segments: Segment[] = [{ users: [], follow: { after: position.after, known: position.known } }]
  let answered = false
  for (const entry of fresh) {
    const current = segments[segments.length - 1]!
    if (entry.source !== "user") {
      answered = true
      continue
    }
    if (answered) {
      current.follow.until = entry.id
      segments.push({ users: [entry], follow: { after: entry.id, known: [] } })
      answered = false
      continue
    }
    current.users.push(entry)
    current.follow = { after: entry.id, known: [] }
  }
  return segments
}
