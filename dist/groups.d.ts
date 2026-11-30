import type { ShardModel } from './shards.js';
/** One group, expanded: what an editor works with, and ONOSENDAI's workshop stored before 0.1.35. */
export interface ShardGroup {
    /** A local handle for the group's life, made when it is read. Never written (§1.19: a group has no identifier). */
    id: string;
    /** What its author calls it, kept as read or typed. `groupName` is how it is shown. */
    name: string;
    /** Vertex indices, strictly ascending. */
    vertices: number[];
    /** Face indices, strictly ascending. */
    faces: number[];
    /** Placement indices (into `parts`), strictly ascending. */
    parts: number[];
    /**
     * The group's elements after the fourth, as they were read (§1.19 **A group
     * can grow**), written back unchanged after the four. Absent when there were
     * none, which is every group this library writes of its own.
     */
    rest?: unknown[];
}
/** The counts entry: the lengths of `vertices`, `faces` and `parts` as written, and the topology check. */
export type GroupStamp = [v: number, f: number, p: number, check: string];
/** A run of indices, first to last, both included. */
export type IndexRun = [first: number, last: number];
/** One group as `fromPayload` keeps it: its three lists as runs, never expanded there. */
export interface ReadGroup {
    id: string;
    /** As read. */
    name: string;
    runs: [vertices: IndexRun[], faces: IndexRun[], parts: IndexRun[]];
    rest?: unknown[];
}
/** The groups of a payload as read: the counts it carried (its stamp) and each group as runs. */
export interface GroupsRead {
    counts: GroupStamp;
    groups: ReadGroup[];
}
/** §1.19: the most characters of a name a reader shows, each Unicode code point one character. */
export declare const MAX_GROUP_NAME = 64;
/** §1.19: a reader stops reading groups once their members pass this many times v + f + p. */
export declare const GROUP_MEMBER_FACTOR = 16;
/** What a writer calls a group whose name is blank, or would be once cleaned (§1.19 **Names**). */
export declare const GROUP_PLACEHOLDER = "Group";
/**
 * The first `n` code points of `s`, walking only as far as it needs to, so a
 * name of any length costs no more than its first `n` characters.
 */
export declare function firstCodePoints(s: string, n: number): string;
/**
 * §1.19: the topology check, from faces as written and each placement's
 * `refs` index. The first 8 lowercase hex digits of SHA-256 over the UTF-8 of
 * the compact JSON `[faces, refs]`, serialised afresh from the values (JSON
 * writes an integer as plain digits, and `-0` as `0`). It reads no position
 * and no colour.
 */
export declare function topologyCheck(faces: ReadonlyArray<readonly number[]>, refs: readonly number[]): string;
/** §1.19: the topology check of a wire payload that validates (faces as written, each placement's first integer). */
export declare function groupCheck(payload: {
    faces: ReadonlyArray<readonly number[]>;
    parts?: ReadonlyArray<readonly number[]>;
}): string;
/**
 * §1.19: the counts a writer writes for `s`, from the lists exactly as
 * `toPayload` writes them: three lengths and the topology check. Computing it
 * hashes the faces, so it is done only by an editor or a writer of groups,
 * never on a draw path.
 */
export declare function groupCounts(s: Pick<ShardModel, 'vertices' | 'faces' | 'refs' | 'parts'>): GroupStamp;
/**
 * §1.19: one index list read as runs, or null when it is malformed: not an
 * array of integers, beginning with a run, not strictly ascending, or naming
 * an index at or past `length`. A run is checked against `length` before
 * anything is expanded, so `[0, -1000000000]` costs nothing. Consecutive
 * entries merge into one run, so the runs come out canonical.
 */
export declare function unpackIndexRuns(entries: unknown, length: number): IndexRun[] | null;
/** How many indices some runs hold, counted without expanding them. */
export declare function runMembers(runs: readonly IndexRun[]): number;
/** Runs expanded to their indices. */
export declare function expandRuns(runs: readonly IndexRun[]): number[];
/**
 * Indices as the wire writes them (§1.19 **Writing the field**): strictly
 * ascending, each run of two or more consecutive indices as its first index
 * and one negative entry. `[5, 6, 7]` is `[5, -2]`. Repeats and order in the
 * input are tidied first.
 */
export declare function packIndexRuns(indices: readonly number[]): number[];
/**
 * Whole numbers in 0..length-1, strictly ascending and without repeats. The
 * same array when it is already so (the common case, after every edit), so
 * stamping an editor's groups costs one pass.
 */
export declare function cleanIndices(list: unknown, length: number): number[];
/**
 * §1.19: a group's name as a reader shows it. Its first 64 characters, each
 * Unicode code point one character (so an emoji is never cut in half), then
 * each control character (U+0000 to U+001F, U+007F, U+0080 to U+009F) as a
 * space, each bidirectional override and isolate left out, and each lone
 * surrogate as U+FFFD. A blank result is the reader's own to name
 * (`GROUP_PLACEHOLDER`). Only for showing: the model keeps the name as read.
 */
export declare function groupName(name: string): string;
/** Whether a writer may write `name` as it is (§1.19): 1 to 64 code points, not blank, no control, override, isolate or lone surrogate. */
export declare function writableGroupName(name: string): boolean;
/** The name a writer writes: as kept when the rule allows it, else as a reader shows it, else the placeholder. */
export declare function writtenGroupName(name: unknown): string;
/**
 * §1.19 rules 1 to 7, lazily: the groups of a payload as runs, or undefined
 * for none. `lengths` are the payload's `vertices`, `faces` and `parts`
 * lengths (0 for no `parts`). The counts' lengths and the check's spelling
 * are compared here; the check's value is not, because computing it hashes
 * the faces, and `groupsOf` and `writeGroups` compare it before anything is
 * used. Each malformed group is ignored whole, and reading stops at the group
 * whose members, counted from the runs, pass 16 × (v + f + p). Never throws.
 */
export declare function readGroupRuns(raw: unknown, lengths: readonly [number, number, number]): GroupsRead | undefined;
/**
 * §1.19, whole: the groups a reader reads from a payload that validates, each
 * expanded, with its name as read (`groupName` shows it). None when the counts
 * or the check do not match the payload. Never throws. An editor reading
 * through `fromPayload` gets the same groups from `groupsOf`.
 */
export declare function readGroups(payload: {
    groups?: unknown;
    vertices: unknown[];
    faces: ReadonlyArray<readonly number[]>;
    parts?: ReadonlyArray<readonly number[]>;
}): ShardGroup[];
/**
 * The groups of `s`, expanded, oldest first, for an editor: an empty list
 * when it has none, or when the lists have changed since its groups were
 * made true (the stamp, or the counts a payload carried, no longer match).
 * Computes the topology check, so call it when an editor opens an object,
 * never on a draw path.
 */
export declare function groupsOf(s: ShardModel | null | undefined): ShardGroup[];
/** `s` without any groups: no `groups`, `groupsAt` or `groupsRead`. The same model when it has none. */
export declare function withoutGroups<T extends ShardModel>(s: T): T;
/**
 * `s` with these groups, made true for its lists now: each list cleaned to
 * strictly ascending indices in range, empty groups dropped, and the stamp
 * set (`groupsAt`), so `toPayload` writes them until the lists change. The
 * groups' fields are removed when none are left, so an object without groups
 * is stored as it always was. Call it after every edit that remaps groups.
 */
export declare function withGroups<T extends ShardModel>(s: T, groups: readonly ShardGroup[]): T;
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
export declare function saneStoredGroups<T extends ShardModel>(s: T): T;
/**
 * For an editor loading its own models stored before 0.1.35, which kept
 * expanded groups true through every edit but had no stamp: those groups,
 * made sane and stamped as true for the lists now. Call it once, on models
 * that editor itself stored, never on a model from anywhere else; a model
 * that already has a stamp keeps it, stale or not. Everything else gets its
 * stamp only from `withGroups`.
 */
export declare function adoptStoredGroups<T extends ShardModel>(s: T): T;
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
export declare function writeGroups(s: ShardModel): unknown[] | undefined;
/**
 * LIFTS.groups (shards.ts): a model an older version (0.1.17 to 0.1.34)
 * stored with the wire's `groups` in `extra`, read as `fromPayload` reads it,
 * against the stored model's lists. A model that already has groups keeps
 * its own.
 */
export declare function liftGroups<T extends ShardModel>(s: T, value: unknown): T;
/** For fromPayload: the lazy read of a payload's `groups`, against its own list lengths. */
export declare function readPayloadGroups(p: {
    groups?: unknown;
    vertices: unknown[];
    faces: unknown[];
    parts?: unknown[];
}): GroupsRead | undefined;
//# sourceMappingURL=groups.d.ts.map