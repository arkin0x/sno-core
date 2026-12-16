/**
 * scene.ts - an object and everything it places, as one list a renderer draws
 * (DECK-0003 §1.10).
 *
 * resolveParts (parts.ts) answers what each placement is: an object, or a
 * placeholder and why. This turns that tree into the scene a renderer walks:
 * one node per drawn thing, root first, each knowing the node that places it
 * and where it stands there. A renderer that animates nests each node under
 * its parent's motion (a parent's motion carries its parts, §1.14); one that
 * does not takes `matrix`, the node's place in the root's frame.
 *
 * Every number here is in the frame renderers draw in (shards.ts toRender) and
 * in the root's model units, the frame `flatten` gives a model's vertices in.
 * Pure and synchronous: the fetching is resolveParts', and that is the
 * client's.
 */

import { placedBounds, placementMatrix, resolveParts, type Bounds, type FetchRef, type Locked, type Missing, type Placed, type ResolveOptions } from './parts.js'
import type { Part, Ref, ShardModel } from './shards.js'

/**
 * One thing a scene draws: an object, or a placeholder where one would stand.
 * A placeholder is a cube one of its parent's units on a side, centred on the
 * node's origin (§1.10's reference look). Only the root is posed, stood on the
 * Earth or turned by `spin`; a placed object loses `up`, `spin` and `origin`
 * (§1.10), and `local` already says everything about where it stands.
 */
export interface SceneNode {
  /** The object drawn here, or null for a placeholder. */
  model: ShardModel | null
  /** The node that places this one, by index; -1 for the root. Always less than this node's own index. */
  parent: number
  /** How many placements down from the root: 0 for the root, 1 for what it places. */
  depth: number
  /**
   * Which placement this is at each level from the root, as positions in the
   * lists resolveParts gives: [] for the root, [2] for the root's third, [2, 0]
   * for the first of that one's. Stable while the build is the same, so a
   * renderer can key a node by it (`path.join('.')`), and a client can name a
   * part by it (the one to unlock, say) when the list around it changes.
   */
  path: number[]
  /** The placement that stands it here, or null for the root. */
  part: Part | null
  /** The reference it was placed by, or null for the root. */
  ref: Ref | null
  /**
   * Where it stands in its parent's frame, a column-major 4x4 (partMatrix):
   * apply it inside the parent's own motion. The identity for the root.
   */
  local: number[]
  /** Where it stands in the root's frame, at rest: the product of every `local` above it and its own. */
  matrix: number[]
  /** For a placeholder: why (resolveParts). */
  missing?: Missing
  /** For a placeholder that is missing 'locked': what the fetch said about the object it could not open. */
  locked?: Locked
  /** True when a table answered for it (§1.10). */
  carried?: true
}

/** What an assembled object holds, counted once per placement, as it is drawn. */
export interface SceneCounts {
  /** Vertices drawn: the root's and every placed object's, once for each placement of it. */
  vertices: number
  /** Faces drawn, counted the same way. */
  faces: number
  /** Every placement at every depth, drawn or a placeholder. */
  placements: number
  /** Placements whose object is drawn. */
  drawn: number
  /** Placements drawn as placeholders, locked ones included. */
  placeholders: number
  /** Placeholders for objects found but not opened (missing 'locked'). */
  locked: number
  /**
   * Placeholders that stand for placements cut by a budget (missing 'budget'
   * or 'objects'). A 'budget' placeholder stands for every placement of its
   * object that was not drawn, so `placements` counts what was drawn and
   * marked, not every placement written.
   */
  cut: number
}

/** An object with its parts placed: what a renderer draws, how much of it there is, and the box it fills. */
export interface AssembledScene {
  /** Root first, then each placement depth first, in placement order: a parent always before its children. */
  nodes: SceneNode[]
  counts: SceneCounts
  /** What the whole build occupies at rest (placedBounds), or null for nothing at all. */
  bounds: Bounds | null
}

/** The column-major 4x4 identity. */
const IDENTITY: readonly number[] = Object.freeze([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])

/** a x b, both column-major 4x4. */
function mul4(a: readonly number[], b: readonly number[]): number[] {
  const o = new Array<number>(16)
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3]
    }
  }
  return o
}

/**
 * `root` and what resolveParts placed for it, as one flat scene: nodes root
 * first and parents before children, each with its place in its parent's frame
 * and in the root's, the counts a viewer shows, and the bounds a camera
 * frames. Without parts, one node, the root, and the counts of its own
 * geometry, so an object that places nothing is drawn exactly as before.
 */
export function assembleScene(root: ShardModel, placed: readonly Placed[]): AssembledScene {
  const nodes: SceneNode[] = [{ model: root, parent: -1, depth: 0, path: [], part: null, ref: null, local: [...IDENTITY], matrix: [...IDENTITY] }]
  const counts: SceneCounts = { vertices: root.vertices.length, faces: root.faces.length, placements: 0, drawn: 0, placeholders: 0, locked: 0, cut: 0 }
  const visit = (list: readonly Placed[], parent: number, parentModel: ShardModel, depth: number): void => {
    for (const [i, p] of list.entries()) {
      const local = placementMatrix(p, parentModel.unit)
      const node: SceneNode = {
        model: p.model,
        parent,
        depth,
        path: [...nodes[parent].path, i],
        part: p.part,
        ref: p.ref ?? null,
        local,
        matrix: mul4(nodes[parent].matrix, local),
        ...(p.missing ? { missing: p.missing } : {}),
        ...(p.locked ? { locked: p.locked } : {}),
        ...(p.carried ? { carried: true as const } : {}),
      }
      const index = nodes.push(node) - 1
      counts.placements++
      if (p.model) {
        counts.drawn++
        counts.vertices += p.model.vertices.length
        counts.faces += p.model.faces.length
        visit(p.children, index, p.model, depth + 1)
      } else {
        counts.placeholders++
        if (p.missing === 'locked') counts.locked++
        if (p.missing === 'budget' || p.missing === 'objects') counts.cut++
      }
    }
  }
  visit(placed, 0, root, 1)
  return { nodes, counts, bounds: placedBounds(root, placed) }
}

/**
 * resolveParts, then assembleScene: `model` with everything it places, through
 * the client's `fetch`, as one scene. An object that places nothing asks
 * `fetch` nothing and is its own scene.
 */
export async function resolveScene(model: ShardModel, fetch: FetchRef, options?: Ref | ResolveOptions): Promise<AssembledScene> {
  const placed = model.parts?.length ? await resolveParts(model, fetch, options) : []
  return assembleScene(model, placed)
}
