import { test, expect, describe } from "bun:test";
import { nanoid } from "nanoid";
import { db } from "~/lib/db.server";
import { createTeamspace } from "~/lib/teamspace.server";
import { createDocument } from "~/lib/document.server";
import { addSuggestions, listSuggestions, deleteSuggestion, addComment, notifyOwner, resolveSuggestion, discussSuggestion } from "~/lib/suggestions.server";

const change = { before: [{ type: "paragraph" }], after: [], previous: null, next: null, at: 0 };

function setup() {
  const userId = nanoid(16);
  db.prepare("INSERT INTO users (id, email, name, password_hash) VALUES (?, ?, 'Ana', 'x')")
    .run(userId, `${userId}@test.local`);
  const teamspace = createTeamspace(`Suggest ${nanoid(6)}`, userId);
  return { userId, doc: createDocument(teamspace.id, userId, "Doc") };
}

describe("suggestions", () => {
  test("are listed with their author and removed once resolved", () => {
    const { userId, doc } = setup();
    addSuggestions(doc.id, userId, [change, change]);

    const [first] = listSuggestions(doc.id);
    expect(listSuggestions(doc.id).length).toBe(2);
    expect(first!.authorName).toBe("Ana");
    expect(JSON.stringify(first!.change)).toBe(JSON.stringify(change));

    deleteSuggestion(doc.id, first!.id);
    expect(listSuggestions(doc.id).length).toBe(1);
  });

  test("carry comments that go away with them", () => {
    const { userId, doc } = setup();
    addSuggestions(doc.id, userId, [change]);
    const { id } = listSuggestions(doc.id)[0]!;

    addComment(doc.id, id, userId, "¿Seguro?");
    addComment(setup().doc.id, id, userId, "from another document");
    const [comment, ...others] = listSuggestions(doc.id)[0]!.comments;
    expect(comment!.body).toBe("¿Seguro?");
    expect(others.length).toBe(0);

    deleteSuggestion(doc.id, id);
    const left = db.prepare("SELECT COUNT(*) AS n FROM suggestion_comments WHERE suggestion_id = ?").get(id) as { n: number };
    expect(left.n).toBe(0);
  });

  test("notify the author of the document once per send, unless it is their own", () => {
    const { userId: owner, doc } = setup();
    const other = setup().userId;
    const notices = () =>
      db.prepare("SELECT title, body, link FROM notifications WHERE user_id = ? AND type = 'suggestion_added'").all(owner);

    notifyOwner(doc.id, owner, 2, null);
    expect(notices().length).toBe(0);

    notifyOwner(doc.id, other, 2, null);
    expect(JSON.stringify(notices())).toBe(
      JSON.stringify([{ title: "New suggestions on your document", body: 'Ana made 2 suggestions on "Doc"', link: `/w/doc/${doc.id}` }]),
    );
  });

  // A document with someone else who can edit it.
  function shared() {
    const { userId: owner, doc } = setup();
    const member = setup().userId;
    db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, 'editor')")
      .run(doc.workspace_id, member);
    return { owner, member, doc };
  }

  const inbox = (userId: string, type: string) =>
    db.prepare("SELECT body FROM notifications WHERE user_id = ? AND type = ?").all(userId, type) as { body: string }[];

  test("tell their author the verdict, unless they gave it", () => {
    const { owner, member, doc } = shared();
    addSuggestions(doc.id, member, [change, change]);
    const [first, second] = listSuggestions(doc.id);

    resolveSuggestion(doc.id, first!.id, owner, "accepted", null);
    resolveSuggestion(doc.id, first!.id, owner, "accepted", null);
    expect(inbox(member, "suggestion_resolved").map((n) => n.body).join()).toBe('Ana accepted your suggestion on "Doc"');

    resolveSuggestion(doc.id, second!.id, member, "rejected", null);
    expect(inbox(member, "suggestion_resolved").length).toBe(1);
    expect(listSuggestions(doc.id).length).toBe(0);
  });

  test("tell the others taking part about a comment", () => {
    const { owner, member, doc } = shared();
    addSuggestions(doc.id, member, [change]);
    const { id } = listSuggestions(doc.id)[0]!;

    discussSuggestion(doc.id, id, owner, "¿Seguro?", null);
    expect(inbox(member, "suggestion_comment").map((n) => n.body).join()).toBe('Ana commented on a suggestion in "Doc": ¿Seguro?');
    expect(inbox(owner, "suggestion_comment").length).toBe(0);

    discussSuggestion(doc.id, id, member, "Sí", null);
    expect(inbox(owner, "suggestion_comment").length).toBe(1);
  });

  test("do not reach someone who lost access", () => {
    const { owner, member, doc } = shared();
    addSuggestions(doc.id, member, [change]);
    const { id } = listSuggestions(doc.id)[0]!;
    db.prepare("DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?").run(doc.workspace_id, member);

    discussSuggestion(doc.id, id, owner, "secreto", null);
    resolveSuggestion(doc.id, id, owner, "rejected", null);
    expect(inbox(member, "suggestion_comment").length).toBe(0);
    expect(inbox(member, "suggestion_resolved").length).toBe(0);
  });

  test("cannot be removed through another document", () => {
    const { userId, doc } = setup();
    const other = setup().doc;
    addSuggestions(doc.id, userId, [change]);

    deleteSuggestion(other.id, listSuggestions(doc.id)[0]!.id);
    expect(listSuggestions(doc.id).length).toBe(1);
  });
});
