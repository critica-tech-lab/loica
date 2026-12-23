/**
 * Where pending suggestions show up in the live document. Positions only: the
 * editor draws them as decorations, so nothing is written until one is accepted.
 *
 *   "es el [lunes](martes) en la oficina"
 *           removed  added at the end of the removed range
 *
 * An edit inside a paragraph is shown word by word, also inside lists and
 * tables. Anything else strikes the old blocks and shows the new ones after.
 */

import { diffWordsWithSpace } from "diff";
import type { Node as PMNode } from "prosemirror-model";
import { diffBlocks, locateChange, withoutEditorLine, type Block, type Change } from "../../lib/block-diff.ts";

export interface Marked {
  id: string;
  change: Change;
}

export interface Removed {
  id: string;
  from: number;
  to: number;
  /** A whole block, not a run of text inside one. */
  block: boolean;
}

export interface Added {
  id: string;
  pos: number;
  text?: string;
  nodes?: PMNode[];
}

export interface SuggestionMarks {
  removed: Removed[];
  added: Added[];
  /** Suggestions whose text is no longer in the document. */
  orphaned: string[];
}

// Stands for an image or footnote, which takes one position like a character.
const LEAF = "￼";

const textOf = (node: PMNode) => node.textBetween(0, node.content.size, "", LEAF);

/** Mark one block turned into another, descending while their shapes match. */
function markEdit(marks: SuggestionMarks, id: string, old: PMNode, next: PMNode, pos: number): void {
  const sameShape = old.sameMarkup(next) && old.childCount === next.childCount;

  if (old.isTextblock && old.sameMarkup(next)) {
    const before = textOf(old);
    const after = textOf(next);
    // Same words with other formatting: show both versions of the block.
    if (before !== after && !after.includes(LEAF)) {
      let at = pos + 1;
      for (const part of diffWordsWithSpace(before, after)) {
        if (part.added) {
          marks.added.push({ id, pos: at, text: part.value });
          continue;
        }
        if (part.removed) {
          marks.removed.push({ id, from: at, to: at + part.value.length, block: false });
        }
        at += part.value.length;
      }
      return;
    }
  }

  if (!old.isTextblock && !old.isLeaf && sameShape) {
    let at = pos + 1;
    old.forEach((child, _offset, i) => {
      const other = next.child(i);
      if (!child.eq(other)) {
        markEdit(marks, id, child, other, at);
      }
      at += child.nodeSize;
    });
    return;
  }

  marks.removed.push({ id, from: pos, to: pos + old.nodeSize, block: true });
  marks.added.push({ id, pos: pos + old.nodeSize, nodes: [next] });
}

export interface DraftMarks {
  /** Text and blocks the author added to the copy. */
  typed: Removed[];
  /** What they took out, shown where it was. */
  erased: Added[];
}

/**
 * How the copy differs from the document it was made from. Seen backwards, what
 * a suggestion would "remove" from the copy is what was typed into it.
 */
export function markDraft(copy: PMNode, base: Block[]): DraftMarks {
  const current = (copy.toJSON().content ?? []) as Block[];
  const changes = diffBlocks(withoutEditorLine(current), withoutEditorLine(base));
  const { removed, added } = markSuggestions(copy, changes.map((change, i) => ({ id: String(i), change })));

  // Old text reads before its replacement, so move it in front.
  const erased = added.map((old) => {
    const replacement = removed.find((r) => r.id === old.id && r.to === old.pos);
    return replacement ? { ...old, pos: replacement.from } : old;
  });

  return { typed: removed, erased };
}

export function markSuggestions(doc: PMNode, suggestions: Marked[]): SuggestionMarks {
  const marks: SuggestionMarks = { removed: [], added: [], orphaned: [] };
  const blocks = (doc.toJSON().content ?? []) as Block[];
  const starts: number[] = [];
  doc.forEach((_node, offset) => starts.push(offset));

  for (const { id, change } of suggestions) {
    const range = locateChange(blocks, change);
    if (!range) {
      marks.orphaned.push(id);
      continue;
    }

    const pos = starts[range.from] ?? doc.content.size;
    const nodes = range.after.map((block) => doc.type.schema.nodeFromJSON(block));
    if (range.to - range.from === 1 && nodes.length === 1) {
      markEdit(marks, id, doc.child(range.from), nodes[0]!, pos);
      continue;
    }

    let end = pos;
    for (let i = range.from; i < range.to; i++) {
      const size = doc.child(i).nodeSize;
      marks.removed.push({ id, from: end, to: end + size, block: true });
      end += size;
    }
    if (nodes.length > 0) {
      marks.added.push({ id, pos: end, nodes });
    }
  }

  return marks;
}
