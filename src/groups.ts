/**
 * groups.ts: an editor's named sets of an object's own vertices, faces and
 * placements (DECK-0003 §1.19).
 *
 * A group is the author's handle on a piece of a big object: a kit piece
 * pasted into a level, a wall, a tree. It is held by index into the object's
 * own lists, and it changes nothing that is drawn. On the wire `groups` is one
 * array: first the counts, `[v, f, p, check]`, then one `[name, vertices,
 * faces, parts]` per group, each list run-length encoded (`[40, -11]` is 40
 * to 51).
 *
 * Three forms live in a model, and this module owns all of them:
 *
 * - **Read, lazily** (`groupsRead`). `fromPayload` checks the counts' lengths
 *   and each group's shape, keeps every list as runs, and counts members from
 *   the runs for the 16 × (v + f + p) bound. It expands nothing and never
 *   computes the topology check, so a shard read only to be drawn pays for
 *   its groups with nothing beyond parsing. The counts it read are its stamp.
 * - **Expanded, an editor's** (`groups`, `groupsAt`). `groupsOf` expands the
 *   read groups when an editor asks, after checking the topology; `withGroups`
 *   stores an editor's groups expanded and stamps them with what they were
 *   last made true for.
 * - **Written** (`writeGroups`, through `toPayload`): only when the stamp
 *   still matches the lengths and the topology check of what is written.
 *
 * Why the stamp. Many callers build a new model by spreading an old one and
 * changing `vertices` or `faces` (a weld, a subdivision, a transform, a
 * shard optimizer). Spread, the groups come along; written with fresh counts
 * and a fresh check, they would tell every reader that they still fit. The
 * stamp is what the groups were made true for, and a spread copies it
 * unchanged, so `toPayload` sees that the lists moved on and leaves the groups
 * off. Only code that knowingly remaps groups and calls `withGroups` can
 * publish them. The check reads no position and no colour, so a caller that
 * only moves or paints keeps its groups, as the spec intends.
 *
 * No value import from shards.ts, which imports this module: the few lines
 * both need (a fresh id, the white-space test) are repeated here instead.
 */
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import type { ShardModel } from './shards.js'

/** One group, expanded: what an editor works with, and ONOSENDAI's workshop stored before 0.1.35. */
export interface ShardGroup {
  /** A local handle for the group's life, made when it is read. Never written (§1.19: a group has no identifier). */
  id: string
  /** What its author calls it, kept as read or typed. `groupName` is how it is shown. */
  name: string
  /** Vertex indices, strictly ascending. */
  vertices: number[]
  /** Face indices, strictly ascending. */
  faces: number[]
  /** Placement indices (into `parts`), strictly ascending. */
  parts: number[]
  /**
   * The group's elements after the fourth, as they were read (§1.19 **A group
   * can grow**), written back unchanged after the four. Absent when there were
   * none, which is every group this library writes of its own.
   */
  rest?: unknown[]
}

/** The counts entry: the lengths of `vertices`, `faces` and `parts` as written, and the topology check. */
export type GroupStamp = [v: number, f: number, p: number, check: string]

/** A run of indices, first to last, both included. */
export type IndexRun = [first: number, last: number]

/** One group as `fromPayload` keeps it: its three lists as runs, never expanded there. */
export interface ReadGroup {
  id: string
  /** As read. */
  name: string
  runs: [vertices: IndexRun[], faces: IndexRun[], parts: IndexRun[]]
  rest?: unknown[]
}

/** The groups of a payload as read: the counts it carried (its stamp) and each group as runs. */
export interface GroupsRead {
  counts: GroupStamp
  groups: ReadGroup[]
}

/** §1.19: the most characters of a name a reader shows, each Unicode code point one character. */
export const MAX_GROUP_NAME = 64
/** §1.19: a reader stops reading groups once their members pass this many times v + f + p. */
export const GROUP_MEMBER_FACTOR = 16
/** What a writer calls a group whose name is blank, or would be once cleaned (§1.19 **Names**). */
export const GROUP_PLACEHOLDER = 'Group'

const CHECK = /^[0-9a-f]{8}$/
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g
const BIDI = /[\u202a-\u202e\u2066-\u2069]/g
// With the `u` flag a surrogate class matches only a lone surrogate: a pair is one code point.
const LONE_SURROGATE = /[\ud800-\udfff]/gu
// Unicode's White_Space, as shards.ts blankName spells it.
const BLANK = /^[\u0009-\u000d \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]*$/

/** A fresh local id, as shards.ts uuid makes one. */
function freshId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('')
}

/**
 * The first `n` code points of `s`, walking only as far as it needs to, so a
 * name of any length costs no more than its first `n` characters.
 */
export function firstCodePoints(s: string, n: number): string {
  let i = 0
  for (let k = 0; k < n && i < s.length; k++) {
    const c = s.charCodeAt(i)
    const d = i + 1 < s.length ? s.charCodeAt(i + 1) : 0
    i += c >= 0xd800 && c <= 0xdbff && d >= 0xdc00 && d <= 0xdfff ? 2 : 1
  }
  return i >= s.length ? s : s.slice(0, i)
}

/** A JSON integer, as every integer in the format is read (`-0` is the index 0, never a run). */
const isInt = (x: unknown): x is number => Number.isInteger(x)

/** A group's trailing elements, deep-copied, or undefined when there are none or they are not data. */
function copyRest(rest: unknown): unknown[] | undefined {
  if (!Array.isArray(rest) || rest.length === 0) return undefined
  try { return structuredClone(rest) } catch { return undefined }
}

// ---------------------------------------------------------------------------
// The topology check
// ---------------------------------------------------------------------------

/**
 * §1.19: the topology check, from faces as written and each placement's
 * `refs` index. The first 8 lowercase hex digits of SHA-256 over the UTF-8 of
 * the compact JSON `[faces, refs]`, serialised afresh from the values (JSON
 * writes an integer as plain digits, and `-0` as `0`). It reads no position
 * and no colour.
 */
export function topologyCheck(faces: ReadonlyArray<readonly number[]>, refs: readonly number[]): string {
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify([faces, refs])))).slice(0, 8)
}

/** §1.19: the topology check of a wire payload that validates (faces as written, each placement's first integer). */
export function groupCheck(payload: { faces: ReadonlyArray<readonly number[]>; parts?: ReadonlyArray<readonly number[]> }): string {
  return topologyCheck(payload.faces, (payload.parts ?? []).map((q) => q[0]))
}

/** The placements `toPayload` writes: none unless the model has both `refs` and `parts` (shards.ts toPayload). */
function writtenParts(s: Pick<ShardModel, 'refs' | 'parts'>): NonNullable<ShardModel['parts']> {
  return s.refs && s.refs.length && s.parts && s.parts.length ? s.parts : []
}

/**
 * §1.19: the counts a writer writes for `s`, from the lists exactly as
 * `toPayload` writes them: three lengths and the topology check. Computing it
 * hashes the faces, so it is done only by an editor or a writer of groups,
 * never on a draw path.
 */
export function groupCounts(s: Pick<ShardModel, 'vertices' | 'faces' | 'refs' | 'parts'>): GroupStamp {
  const parts = writtenParts(s)
  return [s.vertices.length, s.faces.length, parts.length, topologyCheck(s.faces, parts.map((q) => q.ref))]
}

/** The three written lengths, without the check: what `fromPayload` compares eagerly. */
function writtenLengths(s: Pick<ShardModel, 'vertices' | 'faces' | 'refs' | 'parts'>): [number, number, number] {
  return [s.vertices.length, s.faces.length, writtenParts(s).length]
}

const sameStamp = (a: unknown, b: GroupStamp): boolean =>
  Array.isArray(a) && a.length === 4 && a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3]

// ---------------------------------------------------------------------------
// Index lists
// ---------------------------------------------------------------------------

/**
 * §1.19: one index list read as runs, or null when it is malformed: not an
 * array of integers, beginning with a run, not strictly ascending, or naming
 * an index at or past `length`. A run is checked against `length` before
 * anything is expanded, so `[0, -1000000000]` costs nothing. Consecutive
 * entries merge into one run, so the runs come out canonical.
 */
export function unpackIndexRuns(entries: unknown, length: number): IndexRun[] | null {
  if (!Array.isArray(entries)) return null
  const runs: IndexRun[] = []
  for (const e of entries) {
    if (!isInt(e)) return null
    const last = runs.length ? runs[runs.length - 1] : null
    if (e < 0) {
      // A run counts on from the last index expanded so far.
      if (!last || last[1] - e >= length) return null
      last[1] -= e
    } else {
      if ((last && e <= last[1]) || e >= length) return null
      if (last && e === last[1] + 1) last[1] = e
      else runs.push([e + 0, e + 0])
    }
  }
  return runs
}

/** How many indices some runs hold, counted without expanding them. */
export function runMembers(runs: readonly IndexRun[]): number {
  let n = 0
  for (const [first, last] of runs) n += last - first + 1
  return n
}

/** Runs expanded to their indices. */
export function expandRuns(runs: readonly IndexRun[]): number[] {
  const out: number[] = []
  for (const [first, last] of runs) for (let i = first; i <= last; i++) out.push(i)
  return out
}

/** Runs as the wire writes them: each run of two or more as its first index and one negative entry. */
function runsToWire(runs: readonly IndexRun[]): number[] {
  const out: number[] = []
  for (const [first, last] of runs) {
    out.push(first)
    if (last > first) out.push(first - last)
  }
  return out
}

/**
 * Indices as the wire writes them (§1.19 **Writing the field**): strictly
 * ascending, each run of two or more consecutive indices as its first index
 * and one negative entry. `[5, 6, 7]` is `[5, -2]`. Repeats and order in the
 * input are tidied first.
 */
export function packIndexRuns(indices: readonly number[]): number[] {
  const sorted = ascending(indices)
  const runs: IndexRun[] = []
  for (const i of sorted) {
    const last = runs[runs.length - 1]
    if (last && i === last[1] + 1) last[1] = i
    else runs.push([i, i])
  }
  return runsToWire(runs)
}

/** The same list when it is already strictly ascending, else a sorted copy without repeats. */
function ascending(list: readonly number[]): number[] {
  for (let k = 1; k < list.length; k++) if (!(list[k] > list[k - 1])) return [...new Set(list)].sort((a, b) => a - b)
  return list as number[]
}

/**
 * Whole numbers in 0..length-1, strictly ascending and without repeats. The
 * same array when it is already so (the common case, after every edit), so
 * stamping an editor's groups costs one pass.
 */
export function cleanIndices(list: unknown, length: number): number[] {
  if (!Array.isArray(list)) return []
  let clean = true
  for (let k = 0; k < list.length; k++) {
    const i = list[k]
    if (!isInt(i) || i < 0 || i >= length || (k > 0 && !(i > list[k - 1]))) { clean = false; break }
  }
  if (clean) return list as number[]
  const out = new Set<number>()
  for (const i of list) if (isInt(i) && i >= 0 && i < length) out.add(i + 0)
  return [...out].sort((a, b) => a - b)
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

/**
 * §1.19: a group's name as a reader shows it. Its first 64 characters, each
 * Unicode code point one character (so an emoji is never cut in half), then
 * each control character (U+0000 to U+001F, U+007F, U+0080 to U+009F) as a
 * space, each bidirectional override and isolate left out, and each lone
 * surrogate as U+FFFD. A blank result is the reader's own to name
 * (`GROUP_PLACEHOLDER`). Only for showing: the model keeps the name as read.
 */
export function groupName(name: string): string {
  return firstCodePoints(name, MAX_GROUP_NAME).replace(CONTROL, ' ').replace(BIDI, '').replace(LONE_SURROGATE, '\ufffd')
}

/** Whether a writer may write `name` as it is (§1.19): 1 to 64 code points, not blank, no control, override, isolate or lone surrogate. */
export function writableGroupName(name: string): boolean {
  if (BLANK.test(name) || firstCodePoints(name, MAX_GROUP_NAME + 1) !== firstCodePoints(name, MAX_GROUP_NAME)) return false
  return !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(name) && !/[\ud800-\udfff]/u.test(name)
}

/** The name a writer writes: as kept when the rule allows it, else as a reader shows it, else the placeholder. */
export function writtenGroupName(name: unknown): string {
  if (typeof name !== 'string') return GROUP_PLACEHOLDER
  if (writableGroupName(name)) return name
  const shown = groupName(name)
  return BLANK.test(shown) ? GROUP_PLACEHOLDER : shown
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/**
 * §1.19 rules 1 to 7, lazily: the groups of a payload as runs, or undefined
 * for none. `lengths` are the payload's `vertices`, `faces` and `parts`
 * lengths (0 for no `parts`). The counts' lengths and the check's spelling
 * are compared here; the check's value is not, because computing it hashes
 * the faces, and `groupsOf` and `writeGroups` compare it before anything is
 * used. Each malformed group is ignored whole, and reading stops at the group
 * whose members, counted from the runs, pass 16 × (v + f + p). Never throws.
 */
export function readGroupRuns(raw: unknown, lengths: readonly [number, number, number]): GroupsRead | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const c = raw[0]
  // Elements of the counts after the fourth are a later revision's, and ignored.
  if (!Array.isArray(c) || c.length < 4 || !isInt(c[0]) || !isInt(c[1]) || !isInt(c[2])) return undefined
  if (c[0] !== lengths[0] || c[1] !== lengths[1] || c[2] !== lengths[2]) return undefined
  if (typeof c[3] !== 'string' || !CHECK.test(c[3])) return undefined
  const cap = GROUP_MEMBER_FACTOR * (lengths[0] + lengths[1] + lengths[2])
  let total = 0
  const groups: ReadGroup[] = []
  for (let k = 1; k < raw.length; k++) {
    const g = raw[k]
    if (!Array.isArray(g) || g.length < 4 || typeof g[0] !== 'string') continue
    const v = unpackIndexRuns(g[1], lengths[0])
    const f = unpackIndexRuns(g[2], lengths[1])
    const p = unpackIndexRuns(g[3], lengths[2])
    if (!v || !f || !p || (v.length === 0 && f.length === 0 && p.length === 0)) continue
    // Counted from the runs, before anything is expanded.
    total += runMembers(v) + runMembers(f) + runMembers(p)
    if (total > cap) break
    const rest = copyRest(g.slice(4))
    groups.push({ id: freshId(), name: g[0], runs: [v, f, p], ...(rest ? { rest } : {}) })
  }
  return { counts: [lengths[0], lengths[1], lengths[2], c[3]], groups }
}

/** Read groups expanded, ids and trailing elements kept. */
function expandRead(read: GroupsRead): ShardGroup[] {
  return read.groups.map((g) => ({
    id: g.id,
    name: g.name,
    vertices: expandRuns(g.runs[0]),
    faces: expandRuns(g.runs[1]),
    parts: expandRuns(g.runs[2]),
    ...(g.rest ? { rest: g.rest } : {}),
  }))
}

/**
 * §1.19, whole: the groups a reader reads from a payload that validates, each
 * expanded, with its name as read (`groupName` shows it). None when the counts
 * or the check do not match the payload. Never throws. An editor reading
 * through `fromPayload` gets the same groups from `groupsOf`.
 */
export function readGroups(payload: { groups?: unknown; vertices: unknown[]; faces: ReadonlyArray<readonly number[]>; parts?: ReadonlyArray<readonly number[]> }): ShardGroup[] {
  const read = readGroupRuns(payload.groups, [payload.vertices.length, payload.faces.length, payload.parts?.length ?? 0])
  if (!read || read.counts[3] !== groupCheck(payload)) return []
  return expandRead(read)
}

// ---------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------

const NONE: ShardGroup[] = []

/** Whether every index of `g` is a whole number below its list's written length (`counts`). */
function inRange(g: ShardGroup, counts: GroupStamp): boolean {
  const ok = (list: unknown, length: number): boolean => Array.isArray(list) && list.every((i) => isInt(i) && i >= 0 && i < length)
  return ok(g.vertices, counts[0]) && ok(g.faces, counts[1]) && ok(g.parts, counts[2])
}

/** The groups of `s` that are wholly in range: the same array when all are. A group with an index past its list is dropped whole, never trimmed. */
function wholeGroups(groups: ShardGroup[], counts: GroupStamp): ShardGroup[] {
  return groups.every((g) => inRange(g, counts)) ? groups : groups.filter((g) => inRange(g, counts))
}

/**
 * The groups of `s`, expanded, oldest first, for an editor: an empty list
 * when it has none, or when the lists have changed since its groups were
 * made true (the stamp, or the counts a payload carried, no longer match).
 * Computes the topology check, so call it when an editor opens an object,
 * never on a draw path.
 */
export function groupsOf(s: ShardModel | null | undefined): ShardGroup[] {
  if (!s) return NONE
  // An expanded list, even an empty one, is the editor's word and wins over
  // what was read: an author who deleted every group gets none back.
  if (s.groups !== undefined) {
    if (!Array.isArray(s.groups) || !s.groups.length) return NONE
    const counts = groupCounts(s)
    return sameStamp(s.groupsAt, counts) ? wholeGroups(s.groups, counts) : NONE
  }
  if (s.groupsRead && s.groupsRead.groups.length) return sameStamp(s.groupsRead.counts, groupCounts(s)) ? expandRead(s.groupsRead) : NONE
  return NONE
}

/** One group made sane against `s`'s lists, or null when nothing is left of it. */
function saneGroup(g: unknown, s: ShardModel, id: string): ShardGroup | null {
  if (!g || typeof g !== 'object') return null
  const raw = g as Partial<ShardGroup>
  const group: ShardGroup = {
    id,
    name: typeof raw.name === 'string' ? raw.name : GROUP_PLACEHOLDER,
    vertices: cleanIndices(raw.vertices, s.vertices.length),
    faces: cleanIndices(raw.faces, s.faces.length),
    parts: cleanIndices(raw.parts, writtenParts(s).length),
  }
  if (!group.vertices.length && !group.faces.length && !group.parts.length) return null
  const rest = copyRest(raw.rest)
  return rest ? { ...group, rest } : group
}

/** Each group sane against `s`, ids made unique (a missing or repeated one is made fresh), empty ones dropped. */
function saneList(list: readonly unknown[], s: ShardModel): ShardGroup[] {
  const seen = new Set<string>()
  const out: ShardGroup[] = []
  for (const g of list) {
    const had = g && typeof g === 'object' ? (g as { id?: unknown }).id : undefined
    const id = typeof had === 'string' && had && !seen.has(had) ? had : freshId()
    const group = saneGroup(g, s, id)
    if (!group) continue
    seen.add(id)
    out.push(group)
  }
  return out
}

/** `s` without any groups: no `groups`, `groupsAt` or `groupsRead`. The same model when it has none. */
export function withoutGroups<T extends ShardModel>(s: T): T {
  if (s.groups === undefined && s.groupsAt === undefined && s.groupsRead === undefined) return s
  const { groups: _g, groupsAt: _a, groupsRead: _r, ...bare } = s
  return bare as T
}

/**
 * `s` with these groups, made true for its lists now: each list cleaned to
 * strictly ascending indices in range, empty groups dropped, and the stamp
 * set (`groupsAt`), so `toPayload` writes them until the lists change. The
 * groups' fields are removed when none are left, so an object without groups
 * is stored as it always was. Call it after every edit that remaps groups.
 */
export function withGroups<T extends ShardModel>(s: T, groups: readonly ShardGroup[]): T {
  const bare = withoutGroups(s)
  const list = saneList(groups, s)
  return list.length ? { ...bare, groups: list, groupsAt: groupCounts(s) } : bare
}

/**
 * A stored model's groups made sane (normalizeStored), as ONOSENDAI's
 * `saneGroups` did for its own: malformed groups and out-of-range indices
 * dropped, then groups left empty. The stamp is never made or refreshed
 * here: groups without one stay unwritten until an editor that knows them
 * true says so (`withGroups`, or `adoptStoredGroups` once for its own models
 * stored before 0.1.35). An expanded list, even an empty one, wins over
 * `groupsRead`, which is dropped beside it, and dropped too when it is not
 * well formed.
 */
export function saneStoredGroups<T extends ShardModel>(s: T): T {
  let out = s
  if (out.groupsRead !== undefined && (out.groups !== undefined || !wellFormedRead(out.groupsRead))) {
    const { groupsRead: _r, ...bare } = out
    out = bare as T
  }
  if (out.groups === undefined) return out
  const list = Array.isArray(out.groups) ? saneList(out.groups, out) : []
  if (!list.length) {
    const { groups: _g, groupsAt: _a, ...bare } = out
    return bare as T
  }
  return { ...out, groups: list }
}

/**
 * For an editor loading its own models stored before 0.1.35, which kept
 * expanded groups true through every edit but had no stamp: those groups,
 * made sane and stamped as true for the lists now. Call it once, on models
 * that editor itself stored, never on a model from anywhere else; a model
 * that already has a stamp keeps it, stale or not. Everything else gets its
 * stamp only from `withGroups`.
 */
export function adoptStoredGroups<T extends ShardModel>(s: T): T {
  const sane = saneStoredGroups(s)
  if (sane.groups === undefined || sane.groupsAt !== undefined) return sane
  return { ...sane, groupsAt: groupCounts(sane) }
}

/** Whether a stored `groupsRead` has the shape `readGroupRuns` makes. */
function wellFormedRead(r: unknown): r is GroupsRead {
  if (!r || typeof r !== 'object') return false
  const { counts, groups } = r as Partial<GroupsRead>
  if (!Array.isArray(counts) || counts.length !== 4 || !counts.slice(0, 3).every((n) => isInt(n) && n >= 0) || typeof counts[3] !== 'string') return false
  if (!Array.isArray(groups)) return false
  return groups.every((g) => g && typeof g === 'object' && typeof g.id === 'string' && typeof g.name === 'string' && Array.isArray(g.runs) && g.runs.length === 3
    && g.runs.some((runs) => Array.isArray(runs) && runs.length > 0)
    && g.runs.every((runs, k) => Array.isArray(runs) && runs.every((run, j) => Array.isArray(run) && run.length === 2 && isInt(run[0]) && isInt(run[1])
      && run[0] >= 0 && run[0] <= run[1] && run[1] < (counts[k] as number) && (j === 0 || run[0] > runs[j - 1][1] + 1))))
}

/**
 * The `groups` field `toPayload` writes for `s`, or undefined for none.
 *
 * Written only when the groups are still true for the lists being written:
 * the stamp `withGroups` set, or the counts a read payload carried, equals
 * the counts of what is written now, check included. Then the counts afresh,
 * exactly four elements (never a later element copied), and each group with
 * its lists in canonical runs, its name as kept unless the writing rule needs
 * it cleaned, and its trailing elements as read. A group with nothing left in
 * range of the written lists is not written, and writing stops at the group
 * whose members would pass 16 × (v + f + p), which a reader would ignore.
 */
export function writeGroups(s: ShardModel): unknown[] | undefined {
  // An expanded list, even an empty one, wins over what was read (groupsOf).
  const expanded = s.groups !== undefined
  if (expanded ? !Array.isArray(s.groups) || !s.groups.length : !(s.groupsRead && s.groupsRead.groups.length)) return undefined
  const counts = groupCounts(s)
  const out: unknown[] = []
  const cap = GROUP_MEMBER_FACTOR * (counts[0] + counts[1] + counts[2])
  let total = 0
  if (expanded) {
    if (!sameStamp(s.groupsAt, counts)) return undefined
    for (const g of wholeGroups(s.groups as ShardGroup[], counts)) {
      // In range (wholeGroups); only order and repeats are tidied here.
      const lists = [cleanIndices(g.vertices, counts[0]), cleanIndices(g.faces, counts[1]), cleanIndices(g.parts, counts[2])]
      const n = lists[0].length + lists[1].length + lists[2].length
      if (!n) continue
      if ((total += n) > cap) break
      out.push([writtenGroupName(g.name), ...lists.map(packIndexRuns), ...(copyRest(g.rest) ?? [])])
    }
  } else {
    const read = s.groupsRead as GroupsRead
    if (!sameStamp(read.counts, counts)) return undefined
    for (const g of read.groups) {
      const n = runMembers(g.runs[0]) + runMembers(g.runs[1]) + runMembers(g.runs[2])
      if (!n) continue
      if ((total += n) > cap) break
      out.push([writtenGroupName(g.name), ...g.runs.map(runsToWire), ...(copyRest(g.rest) ?? [])])
    }
  }
  return out.length ? [counts, ...out] : undefined
}

/**
 * LIFTS.groups (shards.ts): a model an older version (0.1.17 to 0.1.34)
 * stored with the wire's `groups` in `extra`, read as `fromPayload` reads it,
 * against the stored model's lists. A model that already has groups keeps
 * its own.
 */
export function liftGroups<T extends ShardModel>(s: T, value: unknown): T {
  if (s.groups !== undefined || s.groupsRead !== undefined) return s
  const read = readGroupRuns(value, writtenLengths(s))
  return read && read.groups.length ? { ...s, groupsRead: read } : s
}

/** For fromPayload: the lazy read of a payload's `groups`, against its own list lengths. */
export function readPayloadGroups(p: { groups?: unknown; vertices: unknown[]; faces: unknown[]; parts?: unknown[] }): GroupsRead | undefined {
  const read = readGroupRuns(p.groups, [p.vertices.length, p.faces.length, Array.isArray(p.parts) ? p.parts.length : 0])
  return read && read.groups.length ? read : undefined
}
