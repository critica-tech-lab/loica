import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { loadDeduped } from "./deduped";

type Harness = typeof import("./review-harness");

let harness: Harness;
const hadWindow = "window" in globalThis;

beforeAll(async () => {
  // The track changes library reads `window.event`.
  if (!hadWindow) {
    (globalThis as any).window = {};
  }
  harness = await loadDeduped<Harness>(join(import.meta.dir, "review-harness.ts"));
});

afterAll(() => {
  if (!hadWindow) {
    delete (globalThis as any).window;
  }
});

// "uno dos tres", with "dos" (positions 5..8) replaced by "DOS".
function replaced() {
  const view = harness.suggestingView("uno dos tres");
  view.dispatch(view.state.tr.insertText("DOS", 5, 8));
  return view;
}

test("accepting every change keeps only the new text", () => {
  const view = replaced();
  harness.reviewChanges(view, harness.pendingIds(view), harness.ReviewDecision.Accept);
  expect(view.state.doc.textContent).toBe("uno DOS tres");
});

test("rejecting every change restores the original", () => {
  const view = replaced();
  harness.reviewChanges(view, harness.pendingIds(view), harness.ReviewDecision.Reject);
  expect(view.state.doc.textContent).toBe("uno dos tres");
});

test("accepting a removal removes the text", () => {
  const view = replaced();
  harness.reviewChanges(view, harness.pendingIds(view, "delete"), harness.ReviewDecision.Accept);
  expect(view.state.doc.textContent).toBe("uno DOS tres");
});

test("rejecting a removal keeps the text", () => {
  const view = replaced();
  harness.reviewChanges(view, harness.pendingIds(view, "delete"), harness.ReviewDecision.Reject);
  expect(view.state.doc.textContent).toContain("dos");
  expect(harness.pendingIds(view, "delete")).toHaveLength(0);
});
