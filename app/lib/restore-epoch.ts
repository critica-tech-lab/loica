/**
 * A restore replaces a document's Yjs history. Each restore raises the
 * document's epoch, so a client still holding the old history can be told
 * apart and kept from merging it back.
 *
 *   restore ──► epoch 0 -> 1
 *   client with epoch 0 ──► ws server closes it ──► reload with epoch 1
 *
 * Shared by the browser and the ws server, so it imports nothing.
 */

export const EPOCH_PARAM = "epoch";

/** Name of a document's local cache. Epoch 0 keeps the pre-epoch name. */
export function localCacheName(base: string, epoch: string | undefined): string {
  if (!epoch || epoch === "0") {
    return base;
  }
  return `${base}:${epoch}`;
}

/** Does this ws request URL carry history from before the last restore? */
export function isStaleEpoch(requestUrl: string, storedEpoch: number): boolean {
  const { searchParams } = new URL(requestUrl, "http://localhost");
  return Number(searchParams.get(EPOCH_PARAM) ?? 0) !== storedEpoch;
}
