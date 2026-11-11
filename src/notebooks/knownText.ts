/**
 * Tells a file watcher's events for the extension's own writes, and for saves in the editor,
 * apart from changes made outside the extension (a checkout, pull, merge or another tool), by
 * the file's text, not by time: a watcher event can arrive late (a busy file system, the web),
 * and a real change can come straight after a save or a write.
 *
 * Each watcher has its own `KnownText`, holding for each file the text it knows of: the last
 * text the extension wrote (`noteWrite`, given to every `KnownText` at once), the last text saved
 * in the editor, and the text it last handled itself. When an event comes, the watcher reads the
 * file: if it has a known text, the event is the extension's or the editor's (or already handled)
 * and is ignored; otherwise it's a change from outside, handled, and its text becomes known.
 * Each watcher keeping its own record means one watcher handling a change never hides it from
 * another (e.g. a `.py` changed by a checkout is both synced to its `.ipynb` and checked against
 * its `<Name>.yaml`).
 *
 * A text a file goes back to (written by the extension, then changed outside, then changed back)
 * counts as known: the file is then as the extension left it. Texts are kept as hashes, one per
 * file, so memory stays small. No `vscode` dependency.
 */

/** What a file holds: its text, or `undefined` if it doesn't exist (deleted). */
export type FileText = string | undefined;

/** Every `KnownText` in use, so the extension's writes reach them all. */
const trackers = new Set<KnownText>();

/** Notes that the extension wrote `text` to the file `key` (`undefined`: deleted it), for every watcher. */
export function noteWrite(key: string, text: FileText): void {
  for (const tracker of trackers) {
    tracker.note(key, text);
  }
}

/** The texts one watcher knows of, by file (see the top of this file). */
export class KnownText {
  /** Each file's known text, as a hash (`null`: known not to exist). */
  private readonly known = new Map<string, number | null>();

  constructor() {
    trackers.add(this);
  }

  /** Notes `text` as the file's known text: one the watcher should ignore when it next sees it. */
  note(key: string, text: FileText): void {
    this.known.set(key, text === undefined ? null : hash(text));
  }

  /** Whether `text` is the file's known text, so an event that left it so is the extension's or the editor's. */
  isKnown(key: string, text: FileText): boolean {
    const known = this.known.get(key);
    return known !== undefined && known === (text === undefined ? null : hash(text));
  }

  /** Stops receiving the extension's writes. */
  dispose(): void {
    trackers.delete(this);
    this.known.clear();
  }
}

/** A 53-bit hash of `text` (cyrb53): two texts with the same hash are, in practice, the same text. */
export function hash(text: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}
