# Changelog

Earlier versions are described in their pull requests and commit messages.

## 0.1.35

Groups (DECK-0003 §1.19, cyberspace #136): an editor's named sets of an
object's own vertices, faces and placements, now read, checked, carried and
written.

- **Read lazily.** `fromPayload` reads `groups` into `ShardModel.groupsRead`,
  keeping each list as runs. It checks the counts' lengths, each group's shape,
  strictly ascending runs (each against its list's length before anything is
  expanded) and the bound of 16 x (v + f + p) members, counted from the runs.
  It never expands a list and never computes the topology check, so a shard
  read to be drawn pays nothing for its groups beyond parsing. Rule 22: never a
  reason to refuse a payload.
- **Expanded for an editor.** `groupsOf(model)` checks the topology (the first
  8 hex of SHA-256 over the compact JSON of `[faces, each placement's refs
  index]`) and expands the groups, each with a local `id` made when it was
  read. A group's elements after the fourth are kept in `rest` and written back
  unchanged.
- **The stamp.** `withGroups(model, groups)` stores groups expanded and records
  what they were made true for (`groupsAt`, local only). `toPayload` writes
  groups only while that stamp, or the counts a read payload carried, matches
  the lists it writes, check included. A caller that spreads a grouped model
  and changes its faces or its lists can no longer publish stale groups with
  fresh counts.
- **Written canonically.** The counts afresh, exactly four elements (a later
  element is never copied), canonical runs, no empty group, and at most the
  member bound. A name is written as kept unless the writing rule forbids it,
  and then as a reader shows it: 64 code points, controls as spaces, bidi
  overrides and isolates left out, lone surrogates as U+FFFD, `"Group"` for a
  blank one.
- **Stored models.** `normalizeStored` drops malformed groups and out-of-range
  indices and never makes a stamp. `adoptStoredGroups` is the explicit,
  one-time stamp for an editor's own models stored before 0.1.35. An empty
  `groups` list wins over read groups. `groups` an older version carried in
  `extra` are lifted.
- **Names by code points.** `fromPayload` cuts an object's `name` at 64 code
  points rather than 64 UTF-16 units, so an emoji at the 64th character is
  kept whole (§1.1 now defines a character as a code point). So do
  `baseName` and `meshToShard` when they cut an imported name.
- **Exports.** `groupsOf`, `withGroups`, `withoutGroups`, `adoptStoredGroups`, `firstCodePoints`, `readGroups`,
  `writeGroups`, `groupCheck`, `groupCounts`, `groupName`, `packIndexRuns`,
  `unpackIndexRuns` and the types `ShardGroup`, `GroupStamp`, `GroupsRead`.
- **Tests.** Every read case and topology check of `decks/sno-reference.py`
  (cyberspace master f82ef82), plus laziness, round trips, the stamp and
  stored models.
