import { keymap } from "prosemirror-keymap";
import {
  baseKeymap,
  toggleMark,
  setBlockType,
  wrapIn,
  chainCommands,
} from "prosemirror-commands";
import { MAX_INDENT } from "./schema.ts";
import {
  splitListItem,
  liftListItem,
  sinkListItem,
} from "prosemirror-schema-list";
import { dropCursor } from "prosemirror-dropcursor";
import { gapCursor } from "prosemirror-gapcursor";
import { tableEditing, columnResizing, goToNextCell } from "prosemirror-tables";
import { undoCommand, redoCommand } from "./safe-undo.ts";
import {
  inputRules,
  InputRule,
  wrappingInputRule,
  textblockTypeInputRule,
  smartQuotes,
  emDash,
  ellipsis,
} from "prosemirror-inputrules";
import { trailingNode } from "prosemirror-trailing-node";
import type { Schema } from "prosemirror-model";
import type { Plugin, Command, EditorState } from "prosemirror-state";

function inListItem(state: EditorState, schema: Schema): boolean {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type === schema.nodes.list_item) return true;
  }
  return false;
}

// A list item must start with a paragraph, so a heading can't live inside one.
// Lift the item out of every enclosing list (one level per pass), then set the
// heading. All steps go into a single transaction so undo is one step.
// e.g. "1. two" -> list split around a "## two" heading.
function headingOutOfList(schema: Schema, level: number): Command {
  return (state, dispatch) => {
    const tr = state.tr;
    let current = state;
    const append = (cmd: Command): boolean => cmd(current, (t) => {
      t.steps.forEach((step) => tr.step(step));
      current = current.apply(t);
    });

    const lift = liftListItem(schema.nodes.list_item);
    while (inListItem(current, schema)) {
      if (!append(lift)) return false;
    }
    if (!append(setBlockType(schema.nodes.heading, { level }))) return false;

    dispatch?.(tr.scrollIntoView());
    return true;
  };
}

// Toggle a heading level: if the cursor is already in a heading of that level,
// revert to a paragraph; otherwise convert to the heading.
export function toggleHeading(schema: Schema, level: number): Command {
  return (state, dispatch, view) => {
    const parent = state.selection.$from.parent;
    const isSame = parent.type === schema.nodes.heading && parent.attrs.level === level;
    if (isSame) return setBlockType(schema.nodes.paragraph)(state, dispatch, view);
    if (inListItem(state, schema)) return headingOutOfList(schema, level)(state, dispatch, view);
    return setBlockType(schema.nodes.heading, { level })(state, dispatch, view);
  };
}

function markInputRule(regexp: RegExp, markType: any, guardPrecedingChar?: string) {
  return new InputRule(regexp, (state, match, start, end) => {
    if (guardPrecedingChar && start > 0 && state.doc.textBetween(start - 1, start) === guardPrecedingChar) {
      return null;
    }
    const tr = state.tr;
    const textStart = start + match[0].indexOf(match[1]);
    const textEnd = textStart + match[1].length;
    if (textEnd < end) tr.delete(textEnd, end);
    if (textStart > start) tr.delete(start, textStart);
    tr.addMark(start, start + match[1].length, markType.create());
    tr.removeStoredMark(markType);
    return tr;
  });
}

function buildInputRules(schema: Schema): Plugin {
  const rules = [
    ...smartQuotes,
    ellipsis,
    emDash,
    // Inline marks — double-delimiter rules must come before single
    markInputRule(/\*\*([^*]+)\*\*$/, schema.marks.strong),
    markInputRule(/\*([^*]+)\*$/, schema.marks.em, "*"),
    markInputRule(/__([^_]+)__$/, schema.marks.underline),
    markInputRule(/_([^_]+)_$/, schema.marks.em, "_"),
    markInputRule(/~~([^~]+)~~$/, schema.marks.strikethrough),
    markInputRule(/`([^`]+)`$/, schema.marks.code),
    // ## → heading
    ...[1, 2, 3, 4, 5, 6].map((level) =>
      textblockTypeInputRule(
        new RegExp(`^(#{${level}})\\s$`),
        schema.nodes.heading,
        () => ({ level })
      )
    ),
    // > → blockquote
    wrappingInputRule(/^\s*>\s$/, schema.nodes.blockquote),
    // ::: / :::warning → callout (Docusaurus-style admonition syntax)
    wrappingInputRule(
      /^:::(note|tip|warning|danger)?\s$/,
      schema.nodes.callout,
      (match) => ({ variant: match[1] || "note" })
    ),
    // - / * / + → bullet list
    wrappingInputRule(/^\s*([-+*])\s$/, schema.nodes.bullet_list),
    // 1. → ordered list
    wrappingInputRule(
      /^(\d+)\.\s$/,
      schema.nodes.ordered_list,
      (match) => ({ order: Number(match[1]) }),
      (match, node) =>
        node.childCount + node.attrs.order === Number(match[1])
    ),
    // ``` → code block
    textblockTypeInputRule(/^```$/, schema.nodes.code_block),
    // --- → horizontal rule (slide break). The `emDash` rule above rewrites the
    // first `--` to an em-dash, so by the third hyphen the block reads `—-`;
    // match both that and a literal `---` (e.g. from paste).
    new InputRule(/^(?:---|—-)$/, (state, _match, start) => {
      const $start = state.doc.resolve(start);
      const nodeStart = $start.before();
      const nodeEnd = $start.after();
      const hr = schema.nodes.horizontal_rule.create({ dataTracked: null });
      return state.tr.replaceWith(nodeStart, nodeEnd, hr);
    }),
  ];
  return inputRules({ rules });
}

// Step the indent attr on paragraphs/headings in the selection. Consumes the
// key whenever the selection sits in an indentable block (so Tab never blurs
// the editor), even when already clamped at the bound.
function changeIndent(schema: Schema, delta: number): Command {
  return (state, dispatch) => {
    const { from, to } = state.selection;
    const tr = state.tr;
    let inIndentable = false;
    state.doc.nodesBetween(from, to, (node, pos) => {
      if (node.type === schema.nodes.paragraph || node.type === schema.nodes.heading) {
        inIndentable = true;
        const cur = node.attrs.indent || 0;
        const next = Math.min(MAX_INDENT, Math.max(0, cur + delta));
        if (next !== cur) tr.setNodeMarkup(pos, undefined, { ...node.attrs, indent: next });
        return false;
      }
      return true;
    });
    if (!inIndentable) return false;
    if (dispatch && tr.docChanged) dispatch(tr);
    return true;
  };
}

export function buildPlugins(schema: Schema, readOnly: boolean): Plugin[] {
  if (readOnly) {
    return [gapCursor()];
  }

  return [
    keymap({
      "Mod-z": undoCommand,
      "Mod-y": redoCommand,
      "Mod-Shift-z": redoCommand,
      "Mod-b": toggleMark(schema.marks.strong),
      "Mod-i": toggleMark(schema.marks.em),
      "Mod-u": toggleMark(schema.marks.underline),
      "Mod-`": toggleMark(schema.marks.code),
      "Mod-Shift-x": toggleMark(schema.marks.strikethrough),
      "Tab": chainCommands(goToNextCell(1), sinkListItem(schema.nodes.list_item), changeIndent(schema, 1)),
      "Shift-Tab": chainCommands(goToNextCell(-1), liftListItem(schema.nodes.list_item), changeIndent(schema, -1)),
      "Enter": splitListItem(schema.nodes.list_item),
      "Mod-[": liftListItem(schema.nodes.list_item),
      "Mod-]": sinkListItem(schema.nodes.list_item),
      // Heading shortcuts
      "Mod-Alt-1": toggleHeading(schema, 1),
      "Mod-Alt-2": toggleHeading(schema, 2),
      "Mod-Alt-3": toggleHeading(schema, 3),
      "Mod-Alt-0": setBlockType(schema.nodes.paragraph),
      // Blockquote
      "Mod-Shift->": wrapIn(schema.nodes.blockquote),
    }),
    keymap(baseKeymap),
    dropCursor(),
    gapCursor(),
    columnResizing(),
    tableEditing(),
    buildInputRules(schema),
    trailingNode({ nodeName: "paragraph", ignoredNodes: ["paragraph"] }),
  ];
}
