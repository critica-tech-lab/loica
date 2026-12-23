import { test, expect, describe } from "bun:test";
import { diffBlocks, locateChange, type Block, type Change } from "~/lib/block-diff";

const p = (text: string): Block => ({
  type: "paragraph",
  content: text ? [{ type: "text", text }] : [],
});

// Accept every change in turn, each against the document as it then stands.
function acceptAll(base: Block[], proposed: Block[]): Block[] {
  let current = base;
  for (const change of diffBlocks(base, proposed)) {
    const range = locateChange(current, change)!;
    current = [...current.slice(0, range.from), ...range.after, ...current.slice(range.to)];
  }
  return current;
}

const base = [p("La reunión es el lunes."), p("Cada persona trae su informe."), p("Terminamos a las seis.")];

describe("diffBlocks", () => {
  test("reports nothing for an unchanged copy", () => {
    expect(diffBlocks(base, structuredClone(base))).toEqual([]);
  });

  test("keeps separate edits as separate changes", () => {
    const proposed = [p("La reunión es el martes."), p("Cada persona trae su informe breve."), base[2]!];
    expect(diffBlocks(base, proposed).length).toBe(2);
    expect(acceptAll(base, proposed)).toEqual(proposed);
  });

  test("keeps a split paragraph as one change", () => {
    const proposed = [p("La reunión es."), p("El lunes."), base[1]!, base[2]!];
    expect(diffBlocks(base, proposed).length).toBe(1);
    expect(acceptAll(base, proposed)).toEqual(proposed);
  });

  test("separates a new block from an edit right below it", () => {
    const proposed = [base[0]!, base[1]!, p("Traigan la agenda."), p("Terminamos a las siete.")];
    const changes = diffBlocks(base, proposed);

    expect(changes.map((c) => [c.before.length, c.after.length])).toEqual([[0, 1], [1, 1]]);
    expect(acceptAll(base, proposed)).toEqual(proposed);
  });

  test("keeps an insert applicable after the edit above it is accepted", () => {
    const proposed = [p("La reunión es el martes."), p("Traigan la agenda."), base[1]!, p("Fin."), base[2]!];
    expect(acceptAll(base, proposed)).toEqual(proposed);
  });

  test("handles inserts and deletes", () => {
    const proposed = [p("Aviso."), base[0]!, base[2]!, p("Fin.")];
    expect(acceptAll(base, proposed)).toEqual(proposed);
  });
});

describe("a session with many edits", () => {
  const first = "La reunión de la semana es el lunes. Cada persona trae el informe de su área. Terminamos a las seis.";
  const second = "El acta queda en la carpeta de siempre.";
  const session = [p(first), p(second)];
  const edited = first.replace("lunes", "martes").replace(" Terminamos a las seis.", "");
  const proposed = [p(edited), p("Hay que confirmar la sala de la oficina."), p(second)];

  const apply = (current: Block[], change: Change) => {
    const found = locateChange(current, change)!;
    return [...current.slice(0, found.from), ...found.after, ...current.slice(found.to)];
  };

  test("gives one change for each edit", () => {
    expect(diffBlocks(session, proposed).length).toBe(3);
  });

  test("applies any one change without the others", () => {
    const [day, sentence, paragraph] = diffBlocks(session, proposed);

    expect(apply(session, sentence!)).toEqual([p(first.replace(" Terminamos a las seis.", "")), p(second)]);
    expect(apply(apply(session, paragraph!), day!)).toEqual([
      p(first.replace("lunes", "martes")),
      proposed[1]!,
      p(second),
    ]);
  });

  test("gives the proposal when all are accepted, in any order", () => {
    const changes = diffBlocks(session, proposed);

    expect(changes.reduce(apply, session)).toEqual(proposed);
    expect([...changes].reverse().reduce(apply, session)).toEqual(proposed);
  });

  test("refuses a sentence that was already accepted", () => {
    const [, sentence] = diffBlocks(session, proposed);

    expect(locateChange(apply(session, sentence!), sentence!)).toBeNull();
  });

  test("still pairs a paragraph that got many new sentences", () => {
    const short = "Traemos el informe del área.";
    const long = `Hoy vemos el plan. ${short} Después revisamos las cuentas pendientes del año y cerramos.`;
    const [change, ...rest] = diffBlocks([p(short), p(second)], [p(long), p(second)]);

    expect(rest.every((other) => other.before[0]!.content![0]!.text === short)).toBe(true);
    expect(change!.before).toEqual([p(short)]);
  });
});

describe("accepting every change", () => {
  test("gives the proposal, for random edits", () => {
    let seed = 1;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const vocabulary = ["uno", "dos", "tres", "mesa", "sol", "plan", "hoy", "acta"];
    const paragraph = () => Array.from({ length: 2 + random(6) }, () => vocabulary[random(8)]).join(" ");

    for (let run = 0; run < 2000; run++) {
      seed = run + 11;
      const from = Array.from({ length: 1 + random(6) }, paragraph);
      const to = [...from];
      for (let edits = 1 + random(4); edits > 0; edits--) {
        const i = random(to.length + 1);
        const operation = random(4);
        if (operation === 0) {
          to.splice(i, 0, paragraph());
          continue;
        }
        if (i >= to.length) {
          continue;
        }
        if (operation === 1) {
          to.splice(i, 1);
        } else if (operation === 2) {
          to[i] = to[i]!.replace(/\S+/, "cambio");
        } else {
          to.splice(random(to.length), 0, ...to.splice(i, 1));
        }
      }

      const accepted = acceptAll(from.map(p), to.map(p));
      expect(accepted).toEqual(to.map(p));
    }
  });
});

describe("accepting edits inside paragraphs", () => {
  test("gives the proposal in any order, for random edits", () => {
    let seed = 1;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const word = () => ["uno", "dos", "tres", "mesa", "sol", "plan", "hoy", "acta", "de", "la"][random(10)]!;
    const paragraph = () => Array.from({ length: 8 + random(20) }, word).join(" ") + ".";

    for (let run = 0; run < 2000; run++) {
      seed = run + 7;
      const from = Array.from({ length: 1 + random(3) }, paragraph);
      const to = from.map((text) => {
        const parts = text.split(" ");
        for (let edits = random(4); edits > 0; edits--) {
          parts.splice(random(parts.length), random(3), ...Array.from({ length: random(3) }, word));
        }
        return parts.join(" ");
      });

      const changes = diffBlocks(from.map(p), to.map(p));
      let current = from.map(p);
      while (changes.length > 0) {
        const [change] = changes.splice(random(changes.length), 1);
        const found = locateChange(current, change!);
        // Null only when the same words are already there.
        if (found) {
          current = [...current.slice(0, found.from), ...found.after, ...current.slice(found.to)];
        }
      }

      expect(current).toEqual(to.map(p));
    }
  });
});

describe("locateChange", () => {
  const [edit] = diffBlocks(base, [p("La reunión es el martes."), base[1]!, base[2]!]);

  test("finds the block after others were added above it", () => {
    expect(locateChange([p("Nuevo."), ...base], edit!)).toMatchObject({ from: 1, to: 2 });
  });

  test("refuses when the block has changed since the copy was made", () => {
    expect(locateChange([p("La reunión es el jueves."), base[1]!, base[2]!], edit!)).toBeNull();
  });

  test("refuses an insert that someone already accepted", () => {
    const proposed = [base[0]!, p("Nuevo."), base[1]!, base[2]!];
    const [insert] = diffBlocks(base, proposed);
    expect(locateChange(proposed, insert!)).toBeNull();
  });

  test("still appends at the end after the last block was changed", () => {
    const [append] = diffBlocks(base, [...base, p("Nuevo.")]);
    const changed = [base[0]!, base[1]!, p("Terminamos a las siete."), p("")];

    expect(locateChange(changed, append!)).toMatchObject({ from: 3, to: 3 });
    expect(locateChange([...changed.slice(0, 3), p("Nuevo."), p("")], append!)).toBeNull();
  });

  test("picks the right one among identical blocks", () => {
    const blank = [p("a"), p(""), p("b"), p("")];
    const [change] = diffBlocks(blank, [p("a"), p(""), p("b"), p("texto")]);
    expect(locateChange(blank, change!)).toMatchObject({ from: 3, to: 4 });
  });
});
