import { test, expect, describe } from "bun:test";
import type { Node as PMNode } from "prosemirror-model";
import { schema } from "~/components/editor/schema";
import { markSuggestions, markDraft } from "~/components/editor/suggestion-marks";
import { diffBlocks, type Block } from "~/lib/block-diff";

const { nodes: n } = schema;
const p = (text: string) => n.paragraph.create(null, text ? schema.text(text) : null);
const doc = (...blocks: PMNode[]) => n.doc.create(null, blocks);
const list = (...items: string[]) =>
  n.bullet_list.create(null, items.map((text) => n.list_item.create(null, p(text))));

const blocks = (node: PMNode) => node.toJSON().content as Block[];

function mark(base: PMNode, proposed: PMNode, live = base) {
  const suggestions = diffBlocks(blocks(base), blocks(proposed)).map((change, i) => ({ id: String(i), change }));
  return markSuggestions(live, suggestions);
}

const struck = (live: PMNode, marks: ReturnType<typeof mark>) =>
  marks.removed.map(({ from, to }) => live.textBetween(from, to, "|"));

const added = (marks: ReturnType<typeof mark>) =>
  marks.added.map(({ nodes, text }) => text ?? nodes!.map((node) => node.textContent).join("|"));

describe("markDraft", () => {
  test("shows what was typed, with what it replaced just before it", () => {
    const draft = doc(p("el martes"), p("nuevo párrafo"));
    const { typed, erased } = markDraft(draft, blocks(doc(p("el lunes"))));

    expect(typed.map(({ from, to }) => draft.textBetween(from, to, "|"))).toEqual(["martes", "nuevo párrafo"]);
    expect(erased.map((e) => e.text)).toEqual(["lunes"]);
    expect(erased[0]!.pos).toBe(typed[0]!.from);
  });

  test("ignores the empty line the editor keeps at the end", () => {
    const { typed, erased } = markDraft(doc(list("uno"), p("")), blocks(doc(list("uno"))));

    expect(typed).toEqual([]);
    expect(erased).toEqual([]);
  });

  test("keeps a deleted table where it was, below the blank line", () => {
    const table = n.table.create(null, n.table_row.create(null, n.table_cell.create(null, p(""))));
    const base = blocks(doc(p(""), table, p("")));

    for (const copy of [doc(p("")), doc(p(""), p(""))]) {
      const { erased } = markDraft(copy, base);

      expect(erased.map((e) => e.nodes!.map((node) => node.type.name))).toEqual([["table"]]);
      expect(erased[0]!.pos).toBe(copy.child(0).nodeSize);
    }
  });

  test("shows a deleted paragraph", () => {
    const { typed, erased } = markDraft(doc(p("uno")), blocks(doc(p("uno"), p("dos"))));

    expect(typed).toEqual([]);
    expect(erased[0]!.nodes![0]!.textContent).toBe("dos");
  });
});

describe("markSuggestions", () => {
  test("strikes the replaced word and adds the new one in its place", () => {
    const base = doc(p("La reunión es el lunes en la oficina."));
    const marks = mark(base, doc(p("La reunión es el martes en la oficina.")));

    expect(struck(base, marks)).toEqual(["lunes"]);
    expect(added(marks)).toEqual(["martes"]);
    expect(marks.added[0]!.pos).toBe(marks.removed[0]!.to);
  });

  test("marks only the edited item of a list", () => {
    const base = doc(list("primer punto", "segundo punto"));
    const marks = mark(base, doc(list("primer punto", "segundo tema")));

    expect(struck(base, marks)).toEqual(["punto"]);
    expect(added(marks)).toEqual(["tema"]);
  });

  test("shows a new paragraph between the existing ones", () => {
    const base = doc(p("uno"), p("tres"));
    const marks = mark(base, doc(p("uno"), p("dos"), p("tres")));

    expect(marks.removed).toEqual([]);
    expect(added(marks)).toEqual(["dos"]);
    expect(marks.added[0]!.pos).toBe(base.child(0).nodeSize);
  });

  test("strikes a whole deleted paragraph", () => {
    const base = doc(p("uno"), p("dos"));
    const marks = mark(base, doc(p("uno")));

    expect(struck(base, marks)).toEqual(["dos"]);
  });

  test("reports a suggestion whose text is gone", () => {
    const base = doc(p("el lunes"));
    const marks = mark(base, doc(p("el martes")), doc(p("otra cosa")));

    expect(marks.orphaned).toEqual(["0"]);
    expect(marks.added).toEqual([]);
  });
});
