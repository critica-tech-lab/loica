/**
 * Suggestions as a comparison of two documents, top-level block by block.
 *
 *   copy made (base) ──► author edits the copy (proposed)
 *                              │ diffBlocks
 *                              ▼
 *                     changes: before -> after
 *                              │ locateChange(live document)
 *                              ▼
 *                     found: accept replaces it   not found: it changed, refuse
 *
 * Blocks are ProseMirror node JSON. Nothing here touches a document.
 */

export interface Block {
  type: string;
  text?: string;
  content?: Block[];
  attrs?: Record<string, unknown>;
  marks?: unknown[];
}

export interface Change {
  before: Block[];
  after: Block[];
  /** The block above the change: where an insert goes, and a tie-breaker. */
  previous: Block | null;
  /** That block once its own suggested edit is accepted. */
  edited?: Block;
  /** Where the change was in the base, to choose among identical matches. */
  at: number;
  /** The block below the change. */
  next: Block | null;
  /** One of several edits inside a block, applied to it like a patch. */
  edit?: Edit;
}

/** Words, spaces, punctuation and inline nodes, with what surrounds them. */
export interface Edit {
  /** Position in the block, to choose among identical matches. */
  from: number;
  left: Block[];
  removed: Block[];
  inserted: Block[];
  right: Block[];
}

export interface BlockRange {
  from: number;
  to: number;
}

export interface Located extends BlockRange {
  /** What the range becomes when the change is accepted. */
  after: Block[];
}

// Share of words two blocks need in common to count as one edited block.
const SIMILAR = 0.4;
// Or nearly all of the shorter one: a paragraph that got many new sentences.
const CONTAINED = 0.7;
const CONTAINED_MIN_WORDS = 4;

const TEXTBLOCKS = new Set(["paragraph", "heading", "code_block"]);
const TOKEN = /\s+|[\p{L}\p{N}]+|[^\s\p{L}\p{N}]+/gu;
const WORD = /[\p{L}\p{N}]+/gu;
// Edits closer than this are one. CONTEXT must fit in the gap ("a b" is 3 tokens),
// so that accepting one edit never touches what locates the next.
const GAP_WORDS = 2;
const CONTEXT = 3;
// Words in a row that, gone from one place and found in another, have moved.
const MOVED_RUN = 4;

const key = (block: Block) => JSON.stringify(block);

export function blockText(block: Block): string {
  if (block.text !== undefined) {
    return block.text;
  }
  const children = block.content ?? [];
  // Text runs join as they are; separate blocks must not merge their words.
  return children.map(blockText).join(children[0]?.type === "text" ? "" : " ");
}

const isBlank = (block: Block) => block.type === "paragraph" && !block.content?.length;

/** Without the blank lines at the end: where an addition at the end goes. */
export function trimmed(blocks: Block[]): Block[] {
  let end = blocks.length;
  while (end > 0 && isBlank(blocks[end - 1]!)) {
    end--;
  }
  return blocks.slice(0, end);
}

/**
 * Without the line the editor adds after a table or list at the end. To compare
 * documents: other blank lines are the author's, and moving past one would draw
 * a deletion in the wrong place.
 */
export function withoutEditorLine(blocks: Block[]): Block[] {
  const last = blocks.at(-1);
  const above = blocks.at(-2);
  return last && above && isBlank(last) && above.type !== "paragraph" ? blocks.slice(0, -1) : blocks;
}

const wordsOf =(block: Block) => blockText(block).split(/\s+/).filter(Boolean);

function similarity(a: Block, b: Block): number {
  const left = wordsOf(a);
  const right = wordsOf(b);
  if (left.length === 0 || right.length === 0) {
    return 0;
  }

  const pool = new Set(right);
  const shared = left.filter((word) => pool.has(word)).length;
  const ratio = shared / Math.max(left.length, right.length);
  const shorter = Math.min(left.length, right.length);
  const contained = shorter >= CONTAINED_MIN_WORDS && shared / shorter >= CONTAINED;

  return ratio >= SIMILAR || contained ? ratio : 0;
}

interface Hunk {
  start: number;
  end: number;
  items: Block[];
}

/** Regions where `b` differs from `a`, from their longest common subsequence. */
function hunks(a: Block[], b: Block[]): Hunk[] {
  const left = a.map(key);
  const right = b.map(key);
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));

  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i]![j] = left[i] === right[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }

  const found: Hunk[] = [];
  let open: Hunk | null = null;
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && left[i] === right[j]) {
      if (open) {
        found.push({ ...open, end: i });
        open = null;
      }
      i++;
      j++;
      continue;
    }

    open ??= { start: i, end: i, items: [] };
    if (j >= b.length || (i < a.length && lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) {
      i++;
    } else {
      open.items.push(b[j++]!);
    }
  }
  if (open) {
    found.push({ ...open, end: i });
  }

  return found;
}

type Pair = [old: number, next: number];

/** The in-order pairing of old and new blocks that look like one edited block. */
function pairs(old: Block[], next: Block[]): Pair[] {
  const score = (i: number, j: number) => (old[i]!.type === next[j]!.type ? similarity(old[i]!, next[j]!) : 0);
  const best = Array.from({ length: old.length + 1 }, () => new Array<number>(next.length + 1).fill(0));
  for (let i = old.length - 1; i >= 0; i--) {
    for (let j = next.length - 1; j >= 0; j--) {
      const paired = score(i, j) > 0 ? score(i, j) + best[i + 1]![j + 1]! : 0;
      best[i]![j] = Math.max(paired, best[i + 1]![j]!, best[i]![j + 1]!);
    }
  }

  const found: Pair[] = [];
  let i = 0;
  let j = 0;
  while (i < old.length && j < next.length) {
    if (score(i, j) > 0 && best[i]![j] === score(i, j) + best[i + 1]![j + 1]!) {
      found.push([i++, j++]);
    } else if (best[i]![j] === best[i + 1]![j]!) {
      i++;
    } else {
      j++;
    }
  }

  return found;
}

/** The inline content of a block as separate words, spaces and punctuation. */
function tokens(block: Block): Block[] {
  return (block.content ?? []).flatMap((node) =>
    node.text === undefined ? [node] : node.text.match(TOKEN)!.map((text) => ({ ...node, text })),
  );
}

/** The block with some tokens replaced, its text nodes joined as the editor does. */
function patch(block: Block, at: number, length: number, inserted: Block[]): Block {
  const parts = tokens(block);
  parts.splice(at, length, ...inserted);

  const content: Block[] = [];
  for (const part of parts) {
    const last = content.at(-1);
    if (last?.text !== undefined && part.text !== undefined && key({ ...last, text: "" }) === key({ ...part, text: "" })) {
      content[content.length - 1] = { ...last, text: last.text + part.text };
      continue;
    }
    content.push(part);
  }

  const { content: _, ...rest } = block;
  return content.length > 0 ? { ...block, content } : rest;
}

interface Span {
  start: number;
  end: number;
  from: number;
  to: number;
}

/** Where two token lists differ, joining differences only a word apart. */
function spans(a: Block[], b: Block[]): Span[] {
  const found: Span[] = [];
  let drift = 0;
  for (const { start, end, items } of hunks(a, b)) {
    const from = start + drift;
    const to = from + items.length;
    drift += items.length - (end - start);

    const last = found.at(-1);
    const between = last ? a.slice(last.end, start).filter((t) => t.text === undefined || t.text.match(WORD)) : [];
    if (last && between.length < GAP_WORDS) {
      last.end = end;
      last.to = to;
      continue;
    }
    found.push({ start, end, from, to });
  }
  return found;
}

/** Words in one place, to tell whether they show up in another. */
interface Piece {
  words: string[];
  source: string;
  /** A whole new or removed block, however short. */
  whole: boolean;
}

const piece = (parts: Block[], source: string, whole: boolean): Piece => ({
  // Lowercase: the second half of a split sentence gets a capital.
  words: parts.map((part) => part.text ?? blockText(part)).join(whole ? " " : "").toLowerCase().match(WORD) ?? [],
  source,
  whole,
});

function moved(lost: Piece[], gained: Piece[]): boolean {
  const needed = ({ words, whole }: Piece) => (whole ? Math.min(MOVED_RUN, words.length) : MOVED_RUN);

  return lost.some((a) =>
    gained.some((b) => {
      const size = Math.min(needed(a), needed(b));
      if (a.source === b.source || size === 0 || a.words.length < size) {
        return false;
      }
      const there = ` ${b.words.join(" ")} `;
      return a.words.some(
        (_, i) => i + size <= a.words.length && there.includes(` ${a.words.slice(i, i + size).join(" ")} `),
      );
    }),
  );
}

/** Did words leave an edited block for a new one? Then it is a split or a join. */
function movesText(old: Block[], next: Block[], matched: Pair[]): boolean {
  const alone = (blocks: Block[], side: 0 | 1) =>
    blocks.flatMap((block, i) =>
      matched.some((pair) => pair[side] === i) ? [] : [piece([block], `block ${side} ${i}`, true)],
    );
  const lost = alone(old, 0);
  const gained = alone(next, 1);

  matched.forEach(([i, j], n) => {
    const a = tokens(old[i]!);
    const b = tokens(next[j]!);
    for (const { start, end, from, to } of spans(a, b)) {
      lost.push(piece(a.slice(start, end), `pair ${n}`, false));
      gained.push(piece(b.slice(from, to), `pair ${n}`, false));
    }
  });

  return moved(lost, gained);
}

/**
 * The separate edits inside one paragraph. None when there is only one, or when
 * text moved within it: then the paragraph changes as a whole.
 */
function editsIn(old: Block, next: Block): Edit[] {
  const sameMarkup = old.type === next.type && JSON.stringify(old.attrs) === JSON.stringify(next.attrs);
  if (!sameMarkup || !TEXTBLOCKS.has(old.type)) {
    return [];
  }

  const a = tokens(old);
  const b = tokens(next);
  const found = spans(a, b);
  const lost = found.map(({ start, end }, n) => piece(a.slice(start, end), `${n}`, false));
  const gained = found.map(({ from, to }, n) => piece(b.slice(from, to), `${n}`, false));
  if (found.length < 2 || moved(lost, gained)) {
    return [];
  }

  return found.map(({ start, end, from, to }) => ({
    from: start,
    left: a.slice(Math.max(0, start - CONTEXT), start),
    removed: a.slice(start, end),
    inserted: b.slice(from, to),
    right: a.slice(end, end + CONTEXT),
  }));
}

/**
 * A block removed in one place and added in another has moved. Everything from
 * one place to the other becomes a single region: accepting only the removal
 * would lose the block, and accepting one by one could misplace it.
 */
function joinMoves(base: Block[], proposed: Block[], found: Hunk[]): Hunk[] {
  // Where each hunk's new blocks sit in the proposal.
  let drift = 0;
  const spans = found.map((hunk) => {
    const from = hunk.start + drift;
    drift += hunk.items.length - (hunk.end - hunk.start);
    return { ...hunk, from, to: from + hunk.items.length };
  });

  const moved = (a: (typeof spans)[number], b: (typeof spans)[number]) => {
    const added = new Set(b.items.filter((item) => blockText(item)).map(key));
    return base.slice(a.start, a.end).some((block) => added.has(key(block)));
  };

  for (let i = 0; i < spans.length; i++) {
    for (let j = spans.length - 1; j > i; j--) {
      if (!moved(spans[i]!, spans[j]!) && !moved(spans[j]!, spans[i]!)) {
        continue;
      }
      const { start, from } = spans[i]!;
      const { end, to } = spans[j]!;
      spans.splice(i, j - i + 1, { start, end, from, to, items: proposed.slice(from, to) });
      break;
    }
  }

  return spans;
}

/** What the copy changes. Independent edits, inserts and deletes are separate. */
export function diffBlocks(base: Block[], proposed: Block[]): Change[] {
  return joinMoves(base, proposed, hunks(base, proposed)).flatMap(({ start, end, items }) => {
    const old = base.slice(start, end);
    const matched = pairs(old, items);
    const above = (index: number) => base[start + index - 1] ?? null;

    const kept = new Set(items.map(key));
    const reordered = old.some((block) => blockText(block) && kept.has(key(block)));

    // Splits, joins and moves stay whole: accepting half of one would lose text.
    if (matched.length === 0 || reordered || movesText(old, items, matched)) {
      return [{ before: old, after: items, previous: above(0), at: start, next: base[end] ?? null }];
    }

    const changes: Change[] = [];
    let i = 0;
    let j = 0;
    let edited: Block | undefined;
    for (const [oldAt, nextAt] of [...matched, [old.length, items.length] as Pair]) {
      if (oldAt > i || nextAt > j) {
        const next = base[start + oldAt] ?? null;
        changes.push({ before: old.slice(i, oldAt), after: items.slice(j, nextAt), previous: above(i), edited, at: start + i, next });
      }
      if (oldAt < old.length) {
        const next = base[start + oldAt + 1] ?? null;
        const block = old[oldAt]!;
        const whole = { before: [block], after: [items[nextAt]!], previous: above(oldAt), at: start + oldAt, next };
        const edits = editsIn(block, items[nextAt]!);
        changes.push(
          ...(edits.length === 0
            ? [whole]
            : edits.map((edit) => ({ ...whole, after: [patch(block, edit.from, edit.removed.length, edit.inserted)], edit }))),
        );
      }
      edited = items[nextAt];
      i = oldAt + 1;
      j = nextAt + 1;
    }

    return changes;
  });
}

/** Find the words around an edit and replace what is between them. */
function locateEdit(current: Block[], change: Change, edit: Edit): Located | null {
  const wanted = [...edit.left, ...edit.removed, ...edit.right].map(key);
  // Less context than usual means the edit was at the start or end of the block.
  const atStart = edit.left.length < CONTEXT;
  const atEnd = edit.right.length < CONTEXT;

  const found = current.flatMap((block, index) => {
    if (block.type !== change.before[0]!.type) {
      return [];
    }
    const parts = tokens(block).map(key);
    const starts = [...Array(Math.max(0, parts.length - wanted.length + 1)).keys()].filter(
      (p) =>
        (!atStart || p === 0) &&
        (!atEnd || p + wanted.length === parts.length) &&
        wanted.every((part, k) => parts[p + k] === part),
    );
    return starts.map((p) => ({ index, at: p + edit.left.length }));
  });

  const [best] = found.sort(
    (a, b) =>
      Math.abs(a.index - change.at) - Math.abs(b.index - change.at) ||
      Math.abs(a.at - edit.from) - Math.abs(b.at - edit.from),
  );
  if (!best) {
    return null;
  }

  const after = [patch(current[best.index]!, best.at, edit.removed.length, edit.inserted)];
  return { from: best.index, to: best.index + 1, after };
}

/** Where a change applies in the document as it is now, or null if it no longer does. */
export function locateChange(current: Block[], change: Change): Located | null {
  if (change.edit) {
    return locateEdit(current, change, change.edit);
  }
  const blocks = current.map(key);
  const above = change.previous ? key(change.previous) : null;

  const positions = [...blocks.keys(), blocks.length];
  // Among identical matches, the one closest to where it was.
  const closest = (found: number[]) =>
    found.sort((a, b) => Math.abs(a - change.at) - Math.abs(b - change.at))[0];
  const follows = (block: string | null) => positions.filter((i) => (blocks[i - 1] ?? null) === block);

  if (change.before.length === 0) {
    let found = above === null ? [0] : follows(above);
    if (found.length === 0 && change.edited) {
      found = follows(key(change.edited));
    }
    // The block above has only some of its edits accepted: go by the one below.
    if (found.length === 0 && change.next !== null) {
      const below = key(change.next);
      found = positions.filter((i) => blocks[i] === below);
    }
    // Nothing was below: it was an addition at the end, and still is.
    if (found.length === 0 && change.next === null) {
      const end = trimmed(current).length;
      const added = change.after.map(key);
      const there = added.every((block, k) => blocks[end - added.length + k] === block);
      found = [there ? end - added.length : end];
    }
    const at = closest(found);
    if (at === undefined) {
      return null;
    }
    // Already there: someone else accepted it. A copy of the block that was
    // below the insert cannot be told apart, so it is allowed.
    const added = change.after.map(key);
    const present = added.every((block, k) => blocks[at + k] === block);
    const repeatsNext = change.next !== null && added[0] === key(change.next);
    return present && !repeatsNext ? null : { from: at, to: at, after: change.after };
  }

  const wanted = change.before.map(key);
  const starts = positions.filter((i) => wanted.every((block, k) => blocks[i + k] === block));
  const anchored = starts.filter((i) => (blocks[i - 1] ?? null) === above);
  const from = closest(anchored.length > 0 ? anchored : starts);

  return from === undefined ? null : { from, to: from + wanted.length, after: change.after };
}
