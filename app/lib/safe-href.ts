/**
 * Link targets come from shared documents, so anyone who can edit (edit-link
 * guests included) chooses them. A `javascript:` or `data:` href would run in
 * the reader's session on click.
 *
 * Imports nothing: the ws server loads this through the editor schema.
 */

const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"]);

// Only used to resolve relative links, so they read as https.
const RELATIVE_BASE = "https://relative.invalid/";

/** What a blocked link points to instead: the current page. */
export const BLOCKED_HREF = "#";

/**
 * The href itself when harmless, BLOCKED_HREF otherwise. URL parses the way the
 * browser does, so "java\tscript:" does not slip through.
 */
export function safeHref(href: string): string {
  try {
    const { protocol } = new URL(href, RELATIVE_BASE);
    return SAFE_PROTOCOLS.has(protocol) ? href : BLOCKED_HREF;
  } catch {
    return BLOCKED_HREF;
  }
}
