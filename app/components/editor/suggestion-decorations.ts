/**
 * Draws suggestion marks in an editor. Decorations only: the document is never
 * touched. Browser only, loaded on demand.
 */

import { DOMSerializer, type Node as PMNode } from "prosemirror-model";
import { Decoration, DecorationSet } from "prosemirror-view";
import type { Block } from "../../lib/block-diff.ts";
import { markDraft, markSuggestions, type Added, type Marked, type Removed } from "./suggestion-marks.ts";

export { markSuggestions };

// Old text struck in red, new text in green.
const OLD = "sg-del";
const NEW = "sg-add";

/** Color a range of the document. */
function range(doc: PMNode, { id, from, to, block }: Removed, className: string): Decoration {
  const attrs = { class: className, "data-suggestion": id };
  if (!block) {
    return Decoration.inline(from, to, attrs);
  }
  // A whole paragraph: color its words, not the width of the page.
  if (doc.nodeAt(from)?.isTextblock) {
    return Decoration.inline(from + 1, to - 1, attrs);
  }
  return Decoration.node(from, to, { ...attrs, class: `${className} sg-block` });
}

/** Show text or blocks that are not in the document. */
function ghost(doc: PMNode, { id, pos, text, nodes }: Added, className: string, side: number): Decoration {
  const draw = () => {
    const element = window.document.createElement(nodes ? "div" : "span");
    element.className = nodes ? `${className} sg-block` : className;
    element.dataset.suggestion = id;
    if (!nodes) {
      element.textContent = text!;
      return element;
    }
    const serializer = DOMSerializer.fromSchema(doc.type.schema);
    nodes.forEach((node) => element.appendChild(serializer.serializeNode(node)));
    return element;
  };
  // The key redraws the widget when its content changes.
  return Decoration.widget(pos, draw, { side, key: `${id}:${pos}:${className}:${text ?? JSON.stringify(nodes)}` });
}

/** Pending suggestions, in the live document. */
export function reviewDecorations(doc: PMNode, suggestions: Marked[]): DecorationSet {
  const { removed, added } = markSuggestions(doc, suggestions);
  return DecorationSet.create(doc, [
    ...removed.map((mark) => range(doc, mark, OLD)),
    ...added.map((mark) => ghost(doc, mark, NEW, 1)),
  ]);
}

/** The author's own changes, in the copy they are editing. */
export function draftDecorations(copy: PMNode, base: Block[]): DecorationSet {
  const { typed, erased } = markDraft(copy, base);
  return DecorationSet.create(copy, [
    ...typed.map((mark) => range(copy, mark, NEW)),
    // Before the cursor, so typing goes after the struck text.
    ...erased.map((mark) => ghost(copy, mark, OLD, -1)),
  ]);
}
