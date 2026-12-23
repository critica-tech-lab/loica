/**
 * Pending suggestions on a document. A resolved one is deleted: accepting it is
 * an ordinary edit, so the document history already records it.
 */

import { nanoid } from "nanoid";
import { db, prep } from "./db.server";
import { getDocument } from "./document.server";
import { resolveDocAccess } from "./doc-permission.server";
import { createNotification } from "./notification.server";
import { sendSuggestionNotification } from "./email.server";
import type { Change } from "./block-diff";

export interface SuggestionComment {
  id: string;
  authorName: string;
  createdAt: number;
  body: string;
}

export interface Suggestion {
  id: string;
  authorId: string;
  authorName: string;
  createdAt: number;
  change: Change;
  comments: SuggestionComment[];
}

interface CommentRow {
  id: string;
  suggestion_id: string;
  author_name: string;
  created_at: number;
  body: string;
}

interface SuggestionRow {
  id: string;
  author_id: string;
  author_name: string;
  created_at: number;
  change: string;
}

export function addSuggestions(docId: string, authorId: string, changes: Change[]): void {
  const insert = db.prepare(
    "INSERT INTO suggestions (id, document_id, author_id, change) VALUES (?, ?, ?, ?)",
  );
  db.transaction(() => {
    for (const change of changes) {
      insert.run(nanoid(16), docId, authorId, JSON.stringify(change));
    }
  })();
}

// One email per person and document in this window; the bell gets every notice.
const EMAIL_COOLDOWN_MS = 5 * 60 * 1000;
const PREVIEW_CHARS = 100;
const lastEmail = new Map<string, number>();

interface Notice {
  type: "suggestion_added" | "suggestion_resolved" | "suggestion_comment";
  title: string;
  /** What happened, given who did it and the document's title. */
  summary: (actor: string, docTitle: string) => string;
  email: "always" | "throttled";
}

/**
 * Tell people, in the bell and by email, what someone else did. Skips the one
 * who did it and anyone who can no longer open the document.
 */
function notify(docId: string, actorId: string, to: string[], notice: Notice, origin: string | null): void {
  const doc = getDocument(docId);
  const user = prep<{ id: string; name: string; email: string; is_admin: number }, [string]>(
    "SELECT id, name, email, is_admin FROM users WHERE id = ?",
  );
  const actor = user.get(actorId);
  if (!doc || !actor) {
    return;
  }

  const link = `/w/doc/${docId}`;
  const summary = notice.summary(actor.name, doc.title);
  for (const id of new Set(to)) {
    const recipient = id === actorId ? null : user.get(id);
    if (!recipient || !resolveDocAccess(db, doc, recipient)) {
      continue;
    }
    createNotification(id, notice.type, notice.title, summary, link);

    const key = `${id}:${docId}`;
    if (notice.email === "throttled" && Date.now() - (lastEmail.get(key) ?? 0) < EMAIL_COOLDOWN_MS) {
      continue;
    }
    lastEmail.set(key, Date.now());
    sendSuggestionNotification(recipient.email, recipient.name, notice.title, summary, origin && `${origin}${link}`);
  }
}

/** New suggestions, to the document's author. Once per send, not per change. */
export function notifyOwner(docId: string, authorId: string, count: number, origin: string | null): void {
  const owner = getDocument(docId)?.created_by;
  if (!owner || count === 0) {
    return;
  }

  const what = count === 1 ? "a suggestion" : `${count} suggestions`;
  notify(docId, authorId, [owner], {
    type: "suggestion_added",
    title: "New suggestions on your document",
    summary: (actor, title) => `${actor} made ${what} on "${title}"`,
    email: "always",
  }, origin);
}

/** Who sent a suggestion of this document, if it is still pending. */
function suggester(docId: string, id: string): string | undefined {
  return prep<{ author_id: string }, [string, string]>(
    "SELECT author_id FROM suggestions WHERE id = ? AND document_id = ?",
  ).get(id, docId)?.author_id;
}

/** Remove an accepted or rejected suggestion and tell whoever sent it. */
export function resolveSuggestion(
  docId: string,
  id: string,
  userId: string,
  verdict: "accepted" | "rejected",
  origin: string | null,
): void {
  const author = suggester(docId, id);
  if (!author) {
    return;
  }

  deleteSuggestion(docId, id);
  notify(docId, userId, [author], {
    type: "suggestion_resolved",
    title: `Your suggestion was ${verdict}`,
    summary: (actor, title) => `${actor} ${verdict} your suggestion on "${title}"`,
    email: "throttled",
  }, origin);
}

/** Comment on a suggestion and tell the others taking part in it. */
export function discussSuggestion(
  docId: string,
  suggestionId: string,
  userId: string,
  body: string,
  origin: string | null,
): void {
  const author = suggester(docId, suggestionId);
  if (!author) {
    return;
  }

  addComment(docId, suggestionId, userId, body);
  const commenters = prep<{ author_id: string }, [string]>(
    "SELECT author_id FROM suggestion_comments WHERE suggestion_id = ?",
  ).all(suggestionId);
  const owner = getDocument(docId)?.created_by;
  const taking = [author, ...commenters.map((c) => c.author_id), ...(owner ? [owner] : [])];
  const preview = body.length > PREVIEW_CHARS ? `${body.slice(0, PREVIEW_CHARS)}…` : body;

  notify(docId, userId, taking, {
    type: "suggestion_comment",
    title: "New comment on a suggestion",
    summary: (actor, title) => `${actor} commented on a suggestion in "${title}": ${preview}`,
    email: "throttled",
  }, origin);
}

/** Oldest first, and in the order they were sent. */
export function listSuggestions(docId: string): Suggestion[] {
  const rows = prep<SuggestionRow, [string]>(
    `SELECT s.id, s.author_id, u.name AS author_name, s.created_at, s.change
     FROM suggestions s JOIN users u ON u.id = s.author_id
     WHERE s.document_id = ? ORDER BY s.created_at, s.rowid`,
  ).all(docId);
  const comments = prep<CommentRow, [string]>(
    `SELECT c.id, c.suggestion_id, u.name AS author_name, c.created_at, c.body
     FROM suggestion_comments c
     JOIN suggestions s ON s.id = c.suggestion_id
     JOIN users u ON u.id = c.author_id
     WHERE s.document_id = ? ORDER BY c.created_at, c.rowid`,
  ).all(docId);

  return rows.map((row) => ({
    id: row.id,
    authorId: row.author_id,
    authorName: row.author_name,
    createdAt: row.created_at,
    change: JSON.parse(row.change) as Change,
    comments: comments
      .filter((comment) => comment.suggestion_id === row.id)
      .map((comment) => ({
        id: comment.id,
        authorName: comment.author_name,
        createdAt: comment.created_at,
        body: comment.body,
      })),
  }));
}

/** Does nothing if the suggestion is not one of this document's. */
export function addComment(docId: string, suggestionId: string, authorId: string, body: string): void {
  db.prepare(
    `INSERT INTO suggestion_comments (id, suggestion_id, author_id, body)
     SELECT ?, id, ?, ? FROM suggestions WHERE id = ? AND document_id = ?`,
  ).run(nanoid(16), authorId, body, suggestionId, docId);
}

export function deleteSuggestion(docId: string, id: string): void {
  db.prepare("DELETE FROM suggestions WHERE id = ? AND document_id = ?").run(id, docId);
}
