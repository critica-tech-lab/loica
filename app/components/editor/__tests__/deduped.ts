import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "../../../..");
const SHARED_PACKAGES = /^(prosemirror-[a-z-]+|yjs|y-prosemirror)$/;

// Bundles `entry` with a single copy of each ProseMirror package, then imports
// it. The track changes library ships older nested copies that the app avoids
// through Vite's `resolve.dedupe`; without this, `instanceof` checks fail.
export async function loadDeduped<T>(entry: string): Promise<T> {
  const result = await Bun.build({
    entrypoints: [entry],
    target: "bun",
    outdir: mkdtempSync(join(tmpdir(), "loica-deduped-")),
    plugins: [
      {
        name: "dedupe",
        setup(build) {
          build.onResolve({ filter: SHARED_PACKAGES }, (args) => ({
            path: Bun.resolveSync(args.path, REPO_ROOT).replace(/\.cjs$/, ".js"),
          }));
        },
      },
    ],
  });
  if (!result.success) {
    throw new Error(result.logs.join("\n"));
  }

  return (await import(result.outputs[0].path)) as T;
}
