/**
 * Document persistence logic: loading from DB, saving to DB, versioning.
 */

import * as Y from "yjs";
import Database from "better-sqlite3";
import { nanoid } from "nanoid";
import { prosemirrorToYXmlFragment, yXmlFragmentToProseMirrorRootNode } from "y-prosemirror";
import { sendCommentNotification } from "../app/lib/email.server.ts";
import { schema as pmSchema } from "../app/components/editor/schema.ts";
import { loicaMarkdownSerializer, parseMarkdownWithFootnotes } from "../app/components/editor/pm-markdown.ts";
import { splitFrontmatter } from "../app/lib/markdown.ts";
import { MAX_DOC_BYTES, AUTO_VERSION_INTERVAL, MAX_SPREADSHEET_CELLS, MAX_SPREADSHEET_DIMENSIONS } from "./types.ts";

/**
 * Initialize document persistence statements.
 * These are prepared once and reused.
 */
export function initializePersistenceStatements(db: Database.Database) {
  return {
    loadDoc: db.prepare<{ id: string }, { content: string; yjs_state: Buffer | null; restore_epoch: number }>(
      "SELECT content, yjs_state, restore_epoch FROM documents WHERE id = @id"
    ),
    saveDoc: db.prepare<{ id: string; content: string; state: Buffer; updatedBy: string | null }>(
      "UPDATE documents SET content = @content, yjs_state = @state, updated_at = unixepoch(), updated_by = COALESCE(@updatedBy, updated_by) WHERE id = @id"
    ),
    // Used when `content` hasn't changed (e.g. a comment was added/resolved,
    // which touches the shared Y.Doc and triggers a save but not the
    // markdown projection) — leaves `content` out of the SET list so the
    // documents_au trigger (scoped to `OF title, content`, db.server.ts)
    // doesn't rebuild the FTS index for no reason.
    saveDocStateOnly: db.prepare<{ id: string; state: Buffer; updatedBy: string | null }>(
      "UPDATE documents SET yjs_state = @state, updated_at = unixepoch(), updated_by = COALESCE(@updatedBy, updated_by) WHERE id = @id"
    ),
    getStoredContent: db.prepare<{ id: string }, { content: string }>(
      "SELECT content FROM documents WHERE id = @id"
    ),
    createVersion: db.prepare(
      `INSERT INTO document_versions (id, document_id, title, content, yjs_state, created_by, auto)
       SELECT @vid, @docId, title, @content, @yjsState, @createdBy, 1 FROM documents WHERE id = @docId`
    ),
    lastVersionContent: db.prepare(
      `SELECT content FROM document_versions WHERE document_id = ? ORDER BY created_at DESC LIMIT 1`
    ),
    saveUpdate: db.prepare(
      `INSERT INTO document_updates (id, document_id, user_id, user_name, yjs_update, created_at)
       VALUES (@id, @docId, @userId, @userName, @update, @createdAt)`
    ),
    // A refused save leaves the editor looking healthy while nothing is being
    // written. These two give it somewhere to surface: the admin panel's
    // server error log, and the notifications of the person still typing.
    recordDroppedSave: db.prepare<{ message: string; url: string }>(
      `INSERT INTO server_errors (source, message, url) VALUES ('ws-server', @message, @url)`
    ),
    notifyDroppedSave: db.prepare<{
      id: string;
      userId: string;
      title: string;
      body: string;
      link: string;
    }>(
      `INSERT INTO notifications (id, user_id, type, title, body, link)
       VALUES (@id, @userId, 'save_blocked', @title, @body, @link)`
    ),
    // Comment sync runs on every debounced save flush (every ~2s per active
    // room) — prepare these once instead of re-preparing on each flush.
    upsertComment: db.prepare(
      `INSERT INTO comments (id, document_id, thread_id, user_id, body, anchor_from, anchor_to, anchor_text, resolved, created_at, updated_at)
       VALUES (@id, @docId, @threadId, @userId, @body, @anchorFrom, @anchorTo, @anchorText, @resolved, @createdAt, @updatedAt)
       ON CONFLICT(id) DO UPDATE SET
         body = excluded.body, resolved = excluded.resolved, updated_at = excluded.updated_at`
    ),
    deleteComment: db.prepare(`DELETE FROM comments WHERE id = ?`),
    commentIdsForDoc: db.prepare(`SELECT id FROM comments WHERE document_id = ?`),
    userName: db.prepare<[string], { name: string }>("SELECT name FROM users WHERE id = ?"),
  };
}

export type PersistenceStatements = ReturnType<typeof initializePersistenceStatements>;

/**
 * Resolve a user's display name. Callers cache the result per connection
 * (see ws-server.ts's handleConnection) instead of calling this on every
 * Yjs update — a connection's name never changes mid-session.
 */
export function lookupUserName(stmts: PersistenceStatements, userId: string): string | null {
  try {
    return stmts.userName.get(userId)?.name ?? null;
  } catch {
    return null;
  }
}

/**
 * Save a Yjs update to the document_updates table.
 */
export function saveDocumentUpdate(
  db: Database.Database,
  docId: string,
  userId: string | null,
  userName: string | null,
  update: Uint8Array,
  createdAt: number,
): void {
  db.prepare(
    `INSERT INTO document_updates (id, document_id, user_id, user_name, yjs_update, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(nanoid(16), docId, userId, userName, Buffer.from(update), createdAt);
}

/**
 * Load a document from the database and apply its persisted Yjs state.
 * Also migrates CriticMarkup comments and seeds the comments map.
 */
export function loadDocumentState(
  db: Database.Database,
  stmts: PersistenceStatements,
  doc: Y.Doc,
  docId: string
): void {
  const row = stmts.loadDoc.get({ id: docId }) as
    | { content: string; yjs_state: Buffer | null }
    | undefined;

  if (row) {
    if (row.yjs_state && row.yjs_state.byteLength > 0) {
      Y.applyUpdate(doc, row.yjs_state);
      // Re-seed Y.Text only for non-PM docs: PM docs use Y.XmlFragment("prosemirror")
      // and Y.Text("content") is always empty for them — inserting row.content there
      // would cause getDocContent() to return the (possibly HTML-contaminated) DB text
      // instead of the clean extraction from the XML fragment.
      const isPmDoc = doc.getXmlFragment("prosemirror").length > 0;
      if (!isPmDoc && doc.getText("content").toString().length === 0 && row.content) {
        doc.getText("content").insert(0, row.content);
      }
    } else if (row.content) {
      // First-time collab: seed from plain-text content.
      doc.getText("content").insert(0, row.content);
      // Also seed the ProseMirror fragment from the markdown so the PM editor
      // (the default) renders immediately instead of a blank doc. Spreadsheets
      // have no PM representation — they're seeded via ss-* maps below.
      if (!isSpreadsheetContent(row.content)) {
        seedPmFragmentFromMarkdown(doc, row.content);
      }
    } else {
      // Blank document. ProseMirror always shows one empty paragraph; without
      // it in Yjs too, the first typing creates it as an undoable edit and
      // undoing that edit breaks redo (see the loadDocumentState tests).
      doc.getXmlFragment("prosemirror").insert(0, [new Y.XmlElement("paragraph")]);
    }
  }

  // If this is a spreadsheet doc and Y.Maps aren't seeded yet, seed them
  const textContent = doc.getText("content").toString();
  const rawContent = textContent || row?.content || "";
  if (isSpreadsheetContent(rawContent)) {
    const meta = doc.getMap("ss-meta");
    if (!meta.has("cols")) {
      seedSpreadsheetMaps(doc, rawContent);
    }
  }

  // Seed comments from DB into Yjs map
  seedCommentsMap(db, doc, docId);
}

/**
 * Seed Y.XmlFragment("prosemirror") from a markdown string so a freshly
 * created (or pre-PM) doc renders in the ProseMirror editor instead of blank.
 * Mirrors the editor's markdown-paste path, parsing into the app schema so
 * footnote refs (`[^N]` + `[^N]: …`) are reconstructed as footnote nodes rather
 * than dropped to literal text. No-op if the fragment already has content.
 * Failures are logged and swallowed (the Y.Text seed still applies).
 */
function seedPmFragmentFromMarkdown(doc: Y.Doc, markdown: string): void {
  const frag = doc.getXmlFragment("prosemirror");
  if (frag.length > 0) return;
  // Keep YAML frontmatter out of the PM tree — it has no schema node and would
  // be mangled into an hr + heading, destroying `type:` detection. Stash it in
  // the synced `meta` map; getDocContent() reattaches it on serialize.
  const { frontmatter, body } = splitFrontmatter(markdown);
  if (frontmatter) doc.getMap("meta").set("frontmatter", frontmatter);
  try {
    const parsed = parseMarkdownWithFootnotes(body, pmSchema);
    if (!parsed) return;
    prosemirrorToYXmlFragment(parsed, frag);
  } catch (err) {
    console.error("[ws-server] Failed to seed PM fragment from markdown:", err);
  }
}

/**
 * Load comments from DB and populate the Yjs comments map.
 */
function seedCommentsMap(db: Database.Database, doc: Y.Doc, docId: string): void {
  const stmtLoadComments = db.prepare(
    `SELECT c.id, c.thread_id, c.user_id, c.body, c.anchor_from, c.anchor_to,
            c.anchor_text, c.resolved, c.created_at, c.updated_at, u.name as user_name
     FROM comments c JOIN users u ON u.id = c.user_id
     WHERE c.document_id = ? ORDER BY c.created_at ASC`
  );

  const commentsMap = doc.getMap("comments");
  if (commentsMap.size > 0) return; // already seeded

  const rows = stmtLoadComments.all(docId) as Array<{
    id: string;
    thread_id: string | null;
    user_id: string;
    user_name: string;
    body: string;
    anchor_from: string | null;
    anchor_to: string | null;
    anchor_text: string | null;
    resolved: number;
    created_at: number;
    updated_at: number;
  }>;

  if (rows.length === 0) return;

  doc.transact(() => {
    for (const row of rows) {
      try {
        commentsMap.set(row.id, {
          threadId: row.thread_id,
          userId: row.user_id,
          userName: row.user_name,
          body: row.body,
          anchorFrom: row.anchor_from ? JSON.parse(row.anchor_from) : null,
          anchorTo: row.anchor_to ? JSON.parse(row.anchor_to) : null,
          anchorText: row.anchor_text,
          resolved: row.resolved,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        });
      } catch {
        console.error(`[ws-server] Skipping corrupted comment ${row.id} for doc`);
      }
    }
  });
}

/**
 * Documents already reported as oversized. A room retries its debounced save
 * every few seconds, so without this the error log fills with one row per
 * attempt. Scoped to the process: a restart reports each affected document
 * once more, which is the right amount of noise for a condition that does not
 * fix itself.
 */
const reportedOversized = new Set<string>();

/**
 * A save was refused. Tell both audiences once — the admin, who can raise the
 * limit or split the document, and the person writing, who otherwise has no
 * way to know their work stopped being persisted.
 */
function reportOversized(
  stmts: PersistenceStatements,
  docId: string,
  bytes: number,
  updatedBy: string | null
): void {
  const mb = (bytes / 1024 / 1024).toFixed(1);
  const limitMb = (MAX_DOC_BYTES / 1024 / 1024).toFixed(0);
  console.warn(
    `[ws-server] Skipping save for doc ${docId}: content is ${mb} MB, over the ${limitMb} MB limit`
  );

  if (reportedOversized.has(docId)) return;
  reportedOversized.add(docId);

  const link = `/w/doc/${docId}`;
  try {
    stmts.recordDroppedSave.run({
      message: `Document ${docId} is ${mb} MB, over the ${limitMb} MB limit — edits are no longer being saved.`,
      url: link,
    });
    if (updatedBy) {
      stmts.notifyDroppedSave.run({
        id: nanoid(16),
        userId: updatedBy,
        title: "A document stopped saving",
        body: `This document has grown past the ${limitMb} MB limit, so recent changes are not being stored. Split it into smaller documents to keep editing.`,
        link,
      });
    }
  } catch (e) {
    // Reporting must never take the save path down with it.
    console.error(`[ws-server] Failed to report oversized doc ${docId}:`, e);
  }
}

/**
 * Save document content and Yjs state to DB if within size limit.
 * Returns true if save succeeded, false if oversized.
 */
export function saveIfSafe(
  stmts: PersistenceStatements,
  docId: string,
  content: string,
  state: Buffer,
  updatedBy: string | null = null
): boolean {
  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes > MAX_DOC_BYTES) {
    reportOversized(stmts, docId, bytes, updatedBy);
    return false;
  }
  // Skip rewriting `content` when unchanged so the FTS trigger has nothing to reindex.
  const stored = stmts.getStoredContent.get({ id: docId }) as { content: string } | undefined;
  const unchanged = !!stored && stored.content === content;
  const result = unchanged
    ? stmts.saveDocStateOnly.run({ id: docId, state, updatedBy })
    : stmts.saveDoc.run({ id: docId, content, state, updatedBy });
  // A 0-row UPDATE means the document row is gone (permanently deleted
  // while this room was still live — see permanentlyDeleteDocument) or
  // never existed. The room keeps accepting edits either way; this at
  // least leaves a trace of what happened to them instead of a silent
  // no-op on every flush.
  if (result.changes === 0) {
    console.warn(`[ws-server] saveDoc UPDATE matched 0 rows for doc ${docId} — document may have been deleted while its room was open.`);
  }
  // Back under the limit — a later breach is news again.
  reportedOversized.delete(docId);
  return true;
}

/**
 * Attempt to create an auto-version if enough time has passed
 * and the content has changed since the last version.
 * Pass `force: true` to bypass the time interval check (e.g. on room teardown).
 */
export function maybeAutoVersion(
  stmts: PersistenceStatements,
  docId: string,
  doc: Y.Doc,
  content: string,
  lastVersionAt: number,
  createdBy: string | null = null,
  force = false
): number {
  if (!force && Date.now() - lastVersionAt < AUTO_VERSION_INTERVAL) return lastVersionAt;

  const lastRow = stmts.lastVersionContent.get(docId) as { content: string } | undefined;
  if (lastRow && lastRow.content === content) return lastVersionAt;

  const yjsState = Buffer.from(Y.encodeStateAsUpdate(doc));
  stmts.createVersion.run({ vid: nanoid(16), docId, content, yjsState, createdBy });
  return Date.now();
}

/**
 * Persist comments from Yjs map to database.
 */
export function saveCommentsFromYjs(
  db: Database.Database,
  stmts: PersistenceStatements,
  docId: string,
  commentsMap: Y.Map<unknown>
): void {
  const stmtUpsertComment = stmts.upsertComment;
  const stmtDeleteComment = stmts.deleteComment;
  const stmtCommentIds = stmts.commentIdsForDoc;

  // Collect existing IDs before upsert so we can detect truly new comments
  const existingIds = new Set(
    (stmtCommentIds.all(docId) as { id: string }[]).map((r) => r.id)
  );

  const yjsIds = new Set<string>();
  const newComments: Array<{ userId: string; body: string; threadId: string | null }> = [];

  commentsMap.forEach((_value, key) => {
    yjsIds.add(key);
    const entry = commentsMap.get(key) as Record<string, unknown> | undefined;
    if (!entry || typeof entry !== "object") return;

    if (typeof entry.userId !== "string" && entry.userId != null) return;
    if (typeof entry.body !== "string" && entry.body != null) return;

    const userId = (entry.userId as string) ?? "";
    const body = (entry.body as string) ?? "";
    const threadId = typeof entry.threadId === "string" ? entry.threadId : null;

    stmtUpsertComment.run({
      id: key,
      docId,
      threadId,
      userId,
      body,
      anchorFrom: entry.anchorFrom != null ? JSON.stringify(entry.anchorFrom) : null,
      anchorTo: entry.anchorTo != null ? JSON.stringify(entry.anchorTo) : null,
      anchorText: typeof entry.anchorText === "string" ? entry.anchorText : null,
      resolved: typeof entry.resolved === "number" ? entry.resolved : 0,
      createdAt: typeof entry.createdAt === "number" ? entry.createdAt : Math.floor(Date.now() / 1000),
      updatedAt: typeof entry.updatedAt === "number" ? entry.updatedAt : Math.floor(Date.now() / 1000),
    });

    if (!existingIds.has(key)) {
      newComments.push({ userId, body, threadId });
    }
  });

  // Delete DB rows not in Yjs map
  for (const row of stmtCommentIds.all(docId) as { id: string }[]) {
    if (!yjsIds.has(row.id)) {
      stmtDeleteComment.run(row.id);
    }
  }

  // Email the document owner about new comments
  if (newComments.length > 0) {
    notifyOwnerOfNewComments(db, docId, newComments);
  }
}

const lastEmailTime = new Map<string, number>();
const EMAIL_COOLDOWN_MS = 5 * 60 * 1000;
const PREVIEW_MAX_CHARS = 140;

/** Render `@[Name](user:id)` mention markers as plain `@Name`. */
function stripMentionMarkers(body: string): string {
  return body.replace(/@\[(.+?)\]\(user:.+?\)/g, "@$1");
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function notifyOwnerOfNewComments(
  db: Database.Database,
  docId: string,
  newComments: Array<{ userId: string; body: string; threadId: string | null }>
): void {
  try {
    const doc = db.prepare<[string], { created_by: string; title: string }>(
      "SELECT created_by, title FROM documents WHERE id = ?"
    ).get(docId);
    if (!doc) return;

    const owner = db.prepare<[string], { email: string; name: string }>(
      "SELECT email, name FROM users WHERE id = ?"
    ).get(doc.created_by);
    if (!owner) return;

    // Only notify about comments from other users
    const othersComments = newComments.filter((c) => c.userId !== doc.created_by);
    if (othersComments.length === 0) return;

    // Deduplicate commenter names
    const commenterIds = [...new Set(othersComments.map((c) => c.userId))];
    const commenterNames: string[] = [];
    for (const uid of commenterIds) {
      const u = db.prepare<[string], { name: string }>(
        "SELECT name FROM users WHERE id = ?"
      ).get(uid);
      if (u) commenterNames.push(u.name);
    }
    if (commenterNames.length === 0) return;

    const siteUrl = process.env.SITE_URL ?? "";
    const docUrl = siteUrl ? `${siteUrl}/w/doc/${docId}` : `/w/doc/${docId}`;
    const commenterLabel = commenterNames.join(", ");

    // Use the first new comment's body as preview
    const previewBody = othersComments[0].body;

    // In-app notification for the bell. Not rate-limited: each batch of new
    // comments is only ever reported once, and the bell is the only place the
    // owner can catch up on what it missed.
    db.prepare(
      "INSERT INTO notifications (id, user_id, type, title, body, link) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(
      nanoid(16),
      doc.created_by,
      "comment_added",
      "New comment on your document",
      `${commenterLabel} commented on "${doc.title}": ${truncate(stripMentionMarkers(previewBody), PREVIEW_MAX_CHARS)}`,
      `/w/doc/${docId}`
    );

    // Email is throttled per document so a burst of comments can't fan out
    // into a mail each.
    const now = Date.now();
    const lastSent = lastEmailTime.get(docId) ?? 0;
    if (now - lastSent < EMAIL_COOLDOWN_MS) return;
    lastEmailTime.set(docId, now);

    sendCommentNotification(
      owner.email,
      owner.name,
      commenterLabel,
      doc.title,
      previewBody,
      docUrl
    );
  } catch (err) {
    console.error(`[ws-server] Failed to notify owner of comments for doc ${docId}:`, err);
  }
}

// ── Spreadsheet Y.Map helpers ─────────────────────────────────────────────────

function isSpreadsheetContent(content: string): boolean {
  return /^---\s*\n[\s\S]*?type:\s*spreadsheet[\s\S]*?\n---/.test(content);
}

function seedSpreadsheetMaps(doc: Y.Doc, content: string): void {
  const body = content.replace(/^---[\s\S]*?---\s*/, "").trim();
  if (!body) return;
  try {
    const data = JSON.parse(body);
    const meta = doc.getMap("ss-meta");
    const cells = doc.getMap("ss-cells");
    const colWidths = doc.getMap("ss-colWidths");
    const rowHeights = doc.getMap("ss-rowHeights");
    const styles = doc.getMap("ss-styles");

    doc.transact(() => {
      meta.set("cols", data.cols ?? 6);
      meta.set("rows", data.rows ?? 20);
      if (data.cells) {
        let count = 0;
        for (const [k, v] of Object.entries(data.cells)) {
          if (++count > MAX_SPREADSHEET_CELLS) break;
          if (v) cells.set(k, v as string);
        }
      }
      if (data.colWidths) {
        let count = 0;
        for (const [k, v] of Object.entries(data.colWidths)) {
          if (++count > MAX_SPREADSHEET_DIMENSIONS) break;
          if (v) colWidths.set(k, v as number);
        }
      }
      if (data.rowHeights) {
        let count = 0;
        for (const [k, v] of Object.entries(data.rowHeights)) {
          if (++count > MAX_SPREADSHEET_DIMENSIONS) break;
          if (v) rowHeights.set(String(k), v as number);
        }
      }
      if (data.styles) {
        let count = 0;
        for (const [k, v] of Object.entries(data.styles)) {
          if (++count > MAX_SPREADSHEET_CELLS) break;
          if (v && typeof v === "object") styles.set(k, JSON.stringify(v));
        }
      }
    });
  } catch (e) {
    console.error("[ws-server] Failed to seed spreadsheet maps:", e);
  }
}

/**
 * Extract content string from a Y.Doc.
 * For spreadsheet docs (with ss-meta Y.Map), serializes from Y.Maps.
 * For regular docs, reads from Y.Text("content").
 */
export function getDocContent(doc: Y.Doc): string {
  const meta = doc.getMap("ss-meta");
  if (meta.has("cols")) {
    const cells = doc.getMap("ss-cells");
    const colWidths = doc.getMap("ss-colWidths");
    const rowHeights = doc.getMap("ss-rowHeights");
    const styles = doc.getMap("ss-styles");

    const cellsObj: Record<string, string> = {};
    cells.forEach((v, k) => { if (v) cellsObj[k] = v as string; });

    const colWidthsObj: Record<string, number> = {};
    colWidths.forEach((v, k) => { if (v) colWidthsObj[k] = v as number; });

    const rowHeightsObj: Record<string, number> = {};
    rowHeights.forEach((v, k) => { if (v) rowHeightsObj[String(k)] = v as number; });

    const stylesObj: Record<string, unknown> = {};
    styles.forEach((v, k) => {
      try { stylesObj[k] = JSON.parse(v as string); } catch {}
    });

    const json = JSON.stringify({
      cols: meta.get("cols") ?? 6,
      rows: meta.get("rows") ?? 20,
      cells: cellsObj,
      colWidths: colWidthsObj,
      rowHeights: rowHeightsObj,
      styles: stylesObj,
    });
    return `---\ntype: spreadsheet\n---\n${json}`;
  }

  // PM docs: Y.XmlFragment("prosemirror") takes priority — some legacy docs
  // have stale Y.Text("content") in their yjs_state from before the PM migration,
  // causing getDocContent to return HTML-contaminated text if Y.Text is checked first.
  const pmFrag = doc.getXmlFragment("prosemirror");
  if (pmFrag.length > 0) {
    // Project the PM tree to real markdown so the stored `content` column (and
    // every server-side export that reads it: .md download, workspace/user zip,
    // docx, pdf) preserves formatting. Falls back to plaintext extraction if
    // serialization ever throws, so a save is never lost.
    try {
      const pmDoc = yXmlFragmentToProseMirrorRootNode(pmFrag, pmSchema);
      const body = loicaMarkdownSerializer.serialize(pmDoc);
      // Reattach frontmatter stashed by seedPmFragmentFromMarkdown so the stored
      // content column (and every export that reads it) keeps its `type:` etc.
      const fm = doc.getMap("meta").get("frontmatter");
      return typeof fm === "string" && fm.length > 0 ? `${fm}\n\n${body}` : body;
    } catch (err) {
      console.error("[ws-server] PM→markdown serialize failed, using plaintext:", err);
      return extractTextFromXmlFragment(pmFrag);
    }
  }

  // Legacy markdown docs use Y.Text("content")
  const markdownText = doc.getText("content").toString();
  if (markdownText.length > 0) return markdownText;

  return "";
}

function extractTextFromXmlFragment(frag: Y.XmlFragment): string {
  const parts: string[] = [];
  frag.forEach((child) => parts.push(extractTextFromYNode(child)));
  return parts.filter(Boolean).join("\n");
}

function extractTextFromYNode(node: Y.XmlElement | Y.XmlText): string {
  if (node instanceof Y.XmlText) {
    // toString() includes XML mark tags — use delta to get plain text only
    return (node.toDelta() as Array<{ insert?: string }>)
      .map(d => (typeof d.insert === "string" ? d.insert : ""))
      .join("");
  }
  const parts: string[] = [];
  node.forEach((child) => parts.push(extractTextFromYNode(child)));
  return parts.join("");
}
