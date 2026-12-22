import { test, expect, describe, beforeAll, afterAll } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import WebSocket from "ws";
import { nanoid } from "nanoid";
import { db } from "~/lib/db.server";
import { createTeamspace } from "~/lib/teamspace.server";
import { createDocument } from "~/lib/document.server";
import { restoreVersion, snapshotDocument, VersionKind } from "~/lib/version-restore.server";

const FRAGMENT = "prosemirror";
const STARTUP_TIMEOUT_MS = 20_000;
const SYNC_WINDOW_MS = 1_500;

let server: ChildProcess;
let port: number;

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address() as { port: number };
      probe.close(() => resolve(address.port));
    });
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function paragraphs(doc: Y.Doc): string {
  return doc.getXmlFragment(FRAGMENT).toString();
}

function addParagraph(doc: Y.Doc, text: string) {
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment(FRAGMENT).push([paragraph]);
}

beforeAll(async () => {
  port = await freePort();
  const adminPort = await freePort();

  // DATA_DIR is the throwaway directory test-db.mjs already set.
  server = spawn("node", ["ws-server.ts"], {
    env: { ...process.env, WS_PORT: String(port), WS_ADMIN_PORT: String(adminPort) },
    stdio: ["ignore", "pipe", "inherit"],
  });

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("ws server did not start")), STARTUP_TIMEOUT_MS);
    server.stdout!.on("data", (chunk: Buffer) => {
      if (!chunk.toString().includes("listening")) return;
      clearTimeout(timer);
      resolve();
    });
  });
});

afterAll(() => {
  server.kill("SIGKILL");
});

describe("restoring a version", () => {
  // A browser that was closed or offline during the restore still holds the
  // replaced history (IndexedDB). Merging it back would undo the restore.
  test("is not undone by a client that still holds the replaced state", async () => {
    const userId = nanoid(16);
    db.prepare("INSERT INTO users (id, email, name, password_hash) VALUES (?, ?, 'U', 'x')")
      .run(userId, `${userId}@test.local`);
    const teamspace = createTeamspace(`Restore ${nanoid(6)}`, userId);
    const doc = createDocument(teamspace.id, userId, "Restore");
    const token = nanoid(32);
    db.prepare("UPDATE documents SET edit_token = ? WHERE id = ?").run(token, doc.id);

    // The version to go back to, then an edit made after it.
    const client = new Y.Doc();
    addParagraph(client, "kept");
    const store = db.prepare("UPDATE documents SET yjs_state = ? WHERE id = ?");
    store.run(Buffer.from(Y.encodeStateAsUpdate(client)), doc.id);
    const versionId = snapshotDocument(db, doc.id, userId, VersionKind.Manual);
    addParagraph(client, "unwanted");
    store.run(Buffer.from(Y.encodeStateAsUpdate(client)), doc.id);

    const noRoom = { flush: async () => {}, reset: async () => {} };
    await restoreVersion(db, noRoom, doc.id, versionId, userId);

    // The stale client comes back, as the editor would before learning of the restore.
    const provider = new WebsocketProvider(`ws://127.0.0.1:${port}`, doc.id, client, {
      params: { token },
      WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
      disableBc: true,
    });
    await sleep(SYNC_WINDOW_MS);
    provider.destroy();

    // A fresh client must see the restored document.
    const fresh = new Y.Doc();
    const epoch = storedEpoch(doc.id);
    const observer = new WebsocketProvider(`ws://127.0.0.1:${port}`, doc.id, fresh, {
      params: { token, epoch },
      WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
      disableBc: true,
    });
    await sleep(SYNC_WINDOW_MS);
    observer.destroy();

    const seen = paragraphs(fresh);
    // Awareness keeps a timer per doc; destroy them so node can exit.
    client.destroy();
    fresh.destroy();

    expect(seen).toBe("<paragraph>kept</paragraph>");
  });
});

// What the loader hands the editor. "0" for a document never restored.
function storedEpoch(docId: string): string {
  const row = db.prepare("SELECT * FROM documents WHERE id = ?").get(docId) as {
    restore_epoch?: number;
  };
  return String(row.restore_epoch ?? 0);
}
