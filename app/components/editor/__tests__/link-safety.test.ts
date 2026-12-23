import { test, expect, describe } from "bun:test";
import { schema } from "~/components/editor/schema";

const BLOCKED = "#";

// The href ProseMirror puts in the DOM for a link mark.
function renderedHref(href: string): string {
  const mark = schema.marks.link.create({ href });
  const spec = schema.marks.link.spec.toDOM!(mark, true) as [string, { href: string }, number];
  return spec[1].href;
}

// A link's href is shared CRDT data: any editor, including an edit-link guest,
// can set it, and a reader's click follows it.
describe("link mark rendering", () => {
  test("neutralizes script-capable schemes", () => {
    const hostile = [
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "  javascript:alert(1)",
      "java\tscript:alert(1)",
      "\u0001javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
    ];

    for (const href of hostile) {
      expect(renderedHref(href)).toBe(BLOCKED);
    }
  });

  test("keeps web, mail, phone and relative links", () => {
    const safe = [
      "https://example.com/a?b=c",
      "http://example.com",
      "mailto:a@example.com",
      "tel:+56912345678",
      "/w/doc/abc",
      "#section",
      "notes.md",
      "example.com",
    ];

    for (const href of safe) {
      expect(renderedHref(href)).toBe(href);
    }
  });
});
