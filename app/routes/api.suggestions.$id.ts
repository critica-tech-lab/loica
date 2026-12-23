import type { Route } from "./+types/api.suggestions.$id";
import { z } from "zod";
import { getSessionUser } from "~/lib/auth.server";
import { db } from "~/lib/db.server";
import { getDocument } from "~/lib/document.server";
import { resolveDocAccess } from "~/lib/doc-permission.server";
import { assertDocSize } from "~/lib/doc-limits.server";
import { addSuggestions, listSuggestions, notifyOwner, resolveSuggestion, discussSuggestion } from "~/lib/suggestions.server";
import { getEmailOrigin } from "~/lib/url.server";
import type { Change } from "~/lib/block-diff";

const MAX_COMMENT_CHARS = 2000;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;

const verdict = z.enum(["accepted", "rejected"]);
const block = z.looseObject({ type: z.string() });
const changes = z.array(
  z.object({
    before: z.array(block),
    after: z.array(block),
    previous: block.nullable(),
    next: block.nullable(),
    edited: block.optional(),
    at: z.number().int().nonnegative(),
    edit: z
      .object({
        from: z.number().int().nonnegative(),
        left: z.array(block),
        removed: z.array(block),
        inserted: z.array(block),
        right: z.array(block),
      })
      .optional(),
  }),
);

/** The document and what the signed-in user may do with it, or a 404. */
function authorize(request: Request, docId: string) {
  const user = getSessionUser(request);
  const doc = user ? getDocument(docId) : null;
  const access = user && doc ? resolveDocAccess(db, doc, user) : null;
  if (!user || !doc || !access) {
    throw new Response("Not found", { status: HTTP_NOT_FOUND });
  }

  return { user, doc, access };
}

export function loader({ request, params }: Route.LoaderArgs) {
  const { doc } = authorize(request, params.id);
  return { suggestions: listSuggestions(doc.id) };
}

export async function action({ request, params }: Route.ActionArgs) {
  const { user, doc, access } = authorize(request, params.id);
  if (access.level !== "write") {
    throw new Response("Not found", { status: HTTP_NOT_FOUND });
  }

  const form = await request.formData();
  const intent = form.get("intent");

  if (intent === "resolve") {
    const outcome = verdict.safeParse(form.get("verdict"));
    if (!outcome.success) {
      throw new Response("Invalid verdict", { status: HTTP_BAD_REQUEST });
    }
    resolveSuggestion(doc.id, String(form.get("id")), user.id, outcome.data, getEmailOrigin());
    return { ok: true };
  }

  if (intent === "comment") {
    const body = String(form.get("body")).trim();
    if (!body || body.length > MAX_COMMENT_CHARS) {
      throw new Response("Invalid comment", { status: HTTP_BAD_REQUEST });
    }
    discussSuggestion(doc.id, String(form.get("id")), user.id, body, getEmailOrigin());
    return { ok: true };
  }

  if (intent === "create") {
    const raw = String(form.get("changes"));
    assertDocSize(raw);
    const parsed = changes.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      throw new Response("Invalid suggestions", { status: HTTP_BAD_REQUEST });
    }
    addSuggestions(doc.id, user.id, parsed.data as unknown as Change[]);
    notifyOwner(doc.id, user.id, parsed.data.length, getEmailOrigin());
    return { ok: true };
  }

  throw new Response("Unknown intent", { status: HTTP_BAD_REQUEST });
}
