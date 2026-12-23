/**
 * What the formatting toolbar does, for any editor view: the live document and
 * the copy being suggested on share it. Browser only, loaded on demand.
 */

import { lift, setBlockType, toggleMark, wrapIn } from "prosemirror-commands";
import { liftListItem, wrapInList } from "prosemirror-schema-list";
import { NodeSelection, type EditorState } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import type { NodeType } from "prosemirror-model";
import { schema } from "./schema.ts";
import { toggleHeading } from "./plugins.ts";
import type { PMActiveState } from "./types.ts";

const TABLE_COLUMNS = 3;
const TABLE_BODY_ROWS = 2;

/** What the toolbar highlights for the current selection. */
export function activeState(s: EditorState): PMActiveState {
  const { from, $from, to, empty } = s.selection;
  function markActive(markType: (typeof schema.marks)[string]): boolean {
    if (empty) return !!markType.isInSet(s.storedMarks || $from.marks());
    return s.doc.rangeHasMark(from, to, markType);
  }
  let heading: 0 | 1 | 2 | 3 | 4 = 0;
  let inBlockquote = false;
  let inBulletList = false;
  let inOrderedList = false;
  let calloutVariant: string | null = null;
  let textAlign: string | null = null;
  for (let d = $from.depth; d > 0; d--) {
    const node = $from.node(d);
    if (node.type === schema.nodes.heading) heading = node.attrs.level;
    if (node.type === schema.nodes.blockquote) inBlockquote = true;
    if (node.type === schema.nodes.bullet_list) inBulletList = true;
    if (node.type === schema.nodes.ordered_list) inOrderedList = true;
    if (node.type === schema.nodes.callout) calloutVariant = node.attrs.variant || "note";
  }
  // textAlign lives on the direct block parent (paragraph or heading)
  const blockNode = $from.node($from.depth);
  if (blockNode?.attrs?.textAlign) textAlign = blockNode.attrs.textAlign;
  return {
    strong: markActive(schema.marks.strong!),
    em: markActive(schema.marks.em!),
    underline: markActive(schema.marks.underline!),
    strikethrough: markActive(schema.marks.strikethrough!),
    code: markActive(schema.marks.code!),
    highlight: markActive(schema.marks.highlight!),
    heading,
    inBlockquote,
    inBulletList,
    inOrderedList,
    calloutVariant,
    textAlign,
  };
}

/** The formatting part of the EditorApi, bound to one view. */
export function formattingApi(view: EditorView) {
  const nodes = schema.nodes as Record<string, NodeType>;

  /** Is the cursor somewhere inside a node of this type? */
  const inside = (type: NodeType) => {
    const { $from } = view.state.selection;
    for (let d = $from.depth; d > 0; d--) {
      if ($from.node(d).type === type) return true;
    }
    return false;
  };

  const toggleList = (list: NodeType) => {
    if (inside(list)) liftListItem(nodes.list_item!)(view.state, view.dispatch);
    else wrapInList(list)(view.state, view.dispatch);
    view.focus();
  };

  /** A new block goes after the top-level block the cursor is in. */
  const insertBlock = (node: ReturnType<NodeType["create"]>) => {
    const insertPos = view.state.selection.$from.after(1);
    view.dispatch(view.state.tr.insert(insertPos, node).scrollIntoView());
    view.focus();
  };

  return {
    // Map the markdown-style format("**","**") calls that the existing
    // SelectionBubble and Toolbar emit to proper ProseMirror mark commands.
    format: (before: string, after: string) => {
      const markMap: Record<string, any> = {
        "**": schema.marks.strong,
        "*": schema.marks.em,
        "_": schema.marks.em,
        "__": schema.marks.underline,
        "~~": schema.marks.strikethrough,
        "`": schema.marks.code,
        "{==": schema.marks.highlight,
      };
      const mark = markMap[before];
      if (mark) {
        toggleMark(mark)(view.state, view.dispatch);
        view.focus();
        return;
      }
      // Fallback: surround selection with literal text
      const { from, to } = view.state.selection;
      const selected = view.state.doc.textBetween(from, to);
      view.dispatch(view.state.tr.insertText(before + selected + after, from, to));
      view.focus();
    },

    // ProseMirror block commands
    setHeading: (level: number) => {
      toggleHeading(schema, level)(view.state, view.dispatch);
      view.focus();
    },
    clearFormatting: () => {
      setBlockType(nodes.paragraph!)(view.state, view.dispatch);
      view.focus();
    },
    toggleBlockquote: () => {
      if (inside(nodes.blockquote!)) lift(view.state, view.dispatch);
      else wrapIn(nodes.blockquote!)(view.state, view.dispatch);
      view.focus();
    },
    // Wrap the selection in a callout, switch the variant of the callout it
    // already sits in, or unwrap it (variant === null, or the same variant
    // picked again).
    setCallout: (variant: string | null) => {
      const calloutType = nodes.callout!;
      const { $from } = view.state.selection;
      let depth = -1;
      for (let d = $from.depth; d > 0; d--) {
        if ($from.node(d).type === calloutType) { depth = d; break; }
      }
      if (depth === -1) {
        if (variant) wrapIn(calloutType, { variant })(view.state, view.dispatch);
      } else {
        const callout = $from.node(depth);
        if (!variant || callout.attrs.variant === variant) {
          lift(view.state, view.dispatch);
        } else {
          view.dispatch(
            view.state.tr.setNodeMarkup($from.before(depth), undefined, { ...callout.attrs, variant })
          );
        }
      }
      view.focus();
    },
    toggleBulletList: () => toggleList(nodes.bullet_list!),
    toggleOrderedList: () => toggleList(nodes.ordered_list!),
    insertTable: () => {
      const row = (cell: NodeType) =>
        nodes.table_row!.create(null, Array.from({ length: TABLE_COLUMNS }, () => cell.createAndFill()!));
      insertBlock(
        nodes.table!.create(null, [
          row(nodes.table_header!),
          ...Array.from({ length: TABLE_BODY_ROWS }, () => row(nodes.table_cell!)),
        ]),
      );
    },
    insertHr: () => insertBlock(nodes.horizontal_rule!.create()),

    insertFootnote: () => {
      const node = nodes.footnote?.createAndFill();
      if (!node) return;
      const { from } = view.state.selection;
      let tr = view.state.tr.replaceSelectionWith(node);
      // Select the freshly-inserted footnote so its editing popup opens.
      // The NodeView's selectNode() opens the popup and focuses its inner
      // editor — do NOT call view.focus() here, or it steals focus back to
      // the outer editor and the cursor leaves the popup.
      tr = tr.setSelection(NodeSelection.create(tr.doc, from)).scrollIntoView();
      view.dispatch(tr);
    },

    setTextAlign: (alignment: string | null) => {
      const { from, to } = view.state.selection;
      const tr = view.state.tr;
      view.state.doc.nodesBetween(from, to, (node, pos) => {
        if (node.isBlock && node.type.spec.attrs?.textAlign !== undefined) {
          tr.setNodeMarkup(pos, undefined, { ...node.attrs, textAlign: alignment });
        }
      });
      view.dispatch(tr);
      view.focus();
    },

    addLink: (url: string) => {
      const { from, to, empty } = view.state.selection;
      const linkMark = schema.marks.link!.create({ href: url, title: null });
      const tr = view.state.tr;
      if (empty) {
        tr.insertText(url, from).addMark(from, from + url.length, linkMark);
      } else {
        tr.addMark(from, to, linkMark);
      }
      view.dispatch(tr);
      view.focus();
    },
  };
}
