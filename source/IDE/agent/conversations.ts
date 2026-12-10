/**
 * The IDE's own list of conversations: `<userData>/conversations.json` plus one
 * `<userData>/conversations/<id>.jsonl` of emitted events per conversation.
 *
 * The vendor keeps the model's real history (Claude session file, Codex
 * thread). This index only knows which vendor id belongs to which conversation
 * and keeps the events the window needs to redraw a conversation after a
 * restart, so one replay path serves both backends.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { EMPTY_USAGE, type AgentEvent, type ProviderId, type Usage } from './events'

export interface ConversationRecord {
  id: string
  provider: ProviderId
  model: string
  /** The first user message, trimmed. */
  title: string
  createdAt: number
  updatedAt: number
  /** Claude keys its saved sessions by working folder, so resume must use the same one. */
  workspace: string
  /** Claude session id or Codex thread id. Null until the first turn starts. */
  backendSessionId: string | null
  turns: number
  total: Usage
  totalUsd?: number
}

export class ConversationIndex {
  private records: ConversationRecord[] = []
  private readonly file: string
  private readonly dir: string

  constructor(userData: string) {
    this.file = join(userData, 'conversations.json')
    this.dir = join(userData, 'conversations')
    mkdirSync(this.dir, { recursive: true })
    try {
      this.records = JSON.parse(readFileSync(this.file, 'utf8')) as ConversationRecord[]
    } catch {
      this.records = []
    }
  }

  private save() {
    writeFileSync(this.file, JSON.stringify(this.records, null, 2))
  }

  private eventsPath(id: string) {
    return join(this.dir, `${id}.jsonl`)
  }

  /** Newest first. */
  list(): ConversationRecord[] {
    return [...this.records].sort((a, b) => b.updatedAt - a.updatedAt)
  }

  get(id: string): ConversationRecord | null {
    return this.records.find((r) => r.id === id) ?? null
  }

  create(provider: ProviderId, model: string, workspace: string): ConversationRecord {
    const now = Date.now()
    const rec: ConversationRecord = {
      id: randomUUID(),
      provider,
      model,
      title: 'New conversation',
      createdAt: now,
      updatedAt: now,
      workspace,
      backendSessionId: null,
      turns: 0,
      total: { ...EMPTY_USAGE },
    }
    this.records.push(rec)
    this.save()
    return rec
  }

  update(id: string, patch: Partial<ConversationRecord>): ConversationRecord | null {
    const rec = this.get(id)
    if (!rec) return null
    Object.assign(rec, patch, { updatedAt: Date.now() })
    this.save()
    return rec
  }

  remove(id: string) {
    this.records = this.records.filter((r) => r.id !== id)
    this.save()
    rmSync(this.eventsPath(id), { force: true })
  }

  /** Everything except `log` lines, which belong to the Output panel, not the transcript. */
  appendEvent(id: string, ev: AgentEvent) {
    if (ev.type === 'log') return
    appendFileSync(this.eventsPath(id), JSON.stringify(ev) + '\n')
  }

  /** The user's own messages are not events; record them so a replay shows both sides. */
  appendUser(id: string, text: string) {
    appendFileSync(this.eventsPath(id), JSON.stringify({ type: 'user', text }) + '\n')
  }

  readEvents(id: string): ReplayItem[] {
    const p = this.eventsPath(id)
    if (!existsSync(p)) return []
    const out: ReplayItem[] = []
    for (const line of readFileSync(p, 'utf8').split('\n')) {
      if (!line.trim()) continue
      try {
        out.push(JSON.parse(line) as ReplayItem)
      } catch {
        /* a half-written line at the end of a crashed run */
      }
    }
    return out
  }
}

export type ReplayItem = AgentEvent | { type: 'user'; text: string }
