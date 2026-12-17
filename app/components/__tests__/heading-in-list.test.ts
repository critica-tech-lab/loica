import { test, expect, describe } from "bun:test";
import { EditorState, TextSelection } from "prosemirror-state";
import { schema } from "~/components/editor/schema";
import { toggleHeading } from "~/components/editor/plugins";

// A list item must start with a paragraph, so setBlockType(heading) fails
// silently inside one. The command lifts the item out of its list first.

const { paragraph, ordered_list, bullet_list, list_item, heading, doc } = schema.nodes;

const item = (text: string, ...nested: any[]) =>
  list_item.create(null, [paragraph.create(null, schema.text(text)), ...nested]);

function stateAt(listDoc: any, needle: string): EditorState {
  const state = EditorState.create({ doc: listDoc, schema });
  let pos = -1;
  state.doc.descendants((node, p) => {
    if (pos < 0 && node.isText && node.text === needle) pos = p + 1;
  });
  return state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos)));
}

function run(state: EditorState, level: number): EditorState {
  let next = state;
  toggleHeading(schema, level)(state, (tr) => { next = state.apply(tr); });
  return next;
}

const blockTypes = (s: EditorState) => s.doc.children.map((n) => n.type.name);

describe("toggleHeading inside a list", () => {
  test("turns the middle item of an ordered list into a heading", () => {
    const list = ordered_list.create(null, [item("one"), item("two"), item("three")]);
    const next = run(stateAt(doc.create(null, [list]), "two"), 2);

    expect(blockTypes(next)).toEqual(["ordered_list", "heading", "ordered_list"]);
    expect(next.doc.child(1).attrs.level).toBe(2);
    expect(next.doc.child(1).textContent).toBe("two");
    expect(next.doc.textContent).toBe("onetwothree");
  });

  test("works on a bullet list item", () => {
    const list = bullet_list.create(null, [item("one")]);
    const next = run(stateAt(doc.create(null, [list]), "one"), 1);

    expect(blockTypes(next)).toEqual(["heading"]);
  });

  test("lifts a nested item all the way out", () => {
    const inner = ordered_list.create(null, [item("inner")]);
    const outer = ordered_list.create(null, [item("outer", inner)]);
    const next = run(stateAt(doc.create(null, [outer]), "inner"), 3);

    expect(next.doc.children.some((n) => n.type === heading && n.textContent === "inner")).toBe(true);
    expect(next.doc.textContent).toBe("outerinner");
  });

  test("still toggles a plain paragraph and reverts a same-level heading", () => {
    const plain = doc.create(null, [paragraph.create(null, schema.text("hi"))]);
    const asHeading = run(stateAt(plain, "hi"), 2);
    expect(blockTypes(asHeading)).toEqual(["heading"]);

    const back = run(asHeading, 2);
    expect(blockTypes(back)).toEqual(["paragraph"]);
  });
});
