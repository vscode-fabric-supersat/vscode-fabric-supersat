import * as vscode from 'vscode';

/**
 * Minimal in-memory file system for tests that read and write files. Works in both the
 * desktop and web test hosts, which have no writable folder open. Register it under a
 * unique scheme with `vscode.workspace.registerFileSystemProvider`. Like a disk, it reports
 * changes (`onDidChangeFile`), so file system watchers on it see writes and deletes.
 */
export class MemFs implements vscode.FileSystemProvider {
  private readonly files = new Map<string, Uint8Array>();
  private readonly mtimes = new Map<string, number>();
  /** Modified times increase with every write, so tests can rely on their order. */
  private clock = 0;
  private readonly dirs = new Set<string>(['/']);
  /** Paths reported as symbolic links (see `markSymlink`). */
  private readonly links = new Set<string>();
  private readonly emitter = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.emitter.event;
  /** While set (see `holdWrites`), writes wait for it. */
  private writesHeld: Promise<void> | undefined;
  /** While set (see `holdAfterWrites`), writes end only once it resolves. */
  private writesHeldAfter: Promise<void> | undefined;

  /**
   * Makes writes wait until the returned function is called, as a disk's writes wait for I/O.
   * Writes here otherwise finish at once (since VS Code 1.149, without other work running in
   * between), so a test of what happens while a write is under way needs this to be reliable.
   */
  holdWrites(): () => void {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    this.writesHeld = held;
    return () => {
      if (this.writesHeld === held) {
        this.writesHeld = undefined;
      }
      release();
    };
  }

  /**
   * Makes writes, once their content is stored (and the change reported), wait until the
   * returned function is called before they end: as a save whose file is on disk before VS Code
   * says it's saved.
   */
  holdAfterWrites(): () => void {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    this.writesHeldAfter = held;
    return () => {
      if (this.writesHeldAfter === held) {
        this.writesHeldAfter = undefined;
      }
      release();
    };
  }

  watch(): vscode.Disposable {
    return new vscode.Disposable(() => undefined);
  }

  stat(uri: vscode.Uri): vscode.FileStat {
    const link = this.links.has(uri.path) ? vscode.FileType.SymbolicLink : 0;
    const file = this.files.get(uri.path);
    if (file) {
      return { type: vscode.FileType.File | link, ctime: 0, mtime: this.mtimes.get(uri.path) ?? 0, size: file.byteLength };
    }
    if (this.dirs.has(uri.path)) {
      return { type: vscode.FileType.Directory | link, ctime: 0, mtime: 0, size: 0 };
    }
    throw vscode.FileSystemError.FileNotFound(uri);
  }

  readDirectory(uri: vscode.Uri): [string, vscode.FileType][] {
    // As real file systems do, a folder that doesn't exist is an error, not an empty list.
    if (!this.dirs.has(uri.path) && uri.path !== '/') {
      throw vscode.FileSystemError.FileNotFound(uri);
    }
    const prefix = uri.path.endsWith('/') ? uri.path : `${uri.path}/`;
    const children = (paths: Iterable<string>, type: vscode.FileType) =>
      [...paths]
        .filter((p) => p.startsWith(prefix) && p !== prefix && !p.slice(prefix.length).includes('/'))
        .map((p): [string, vscode.FileType] => [p.slice(prefix.length), type]);
    return [...children(this.dirs, vscode.FileType.Directory), ...children(this.files.keys(), vscode.FileType.File)];
  }

  createDirectory(uri: vscode.Uri): void {
    const parts = uri.path.split('/').filter(Boolean);
    for (let i = 1; i <= parts.length; i++) {
      this.dirs.add(`/${parts.slice(0, i).join('/')}`);
    }
  }

  readFile(uri: vscode.Uri): Uint8Array {
    const file = this.files.get(uri.path);
    if (!file) {
      throw vscode.FileSystemError.FileNotFound(uri);
    }
    return file;
  }

  writeFile(uri: vscode.Uri, content: Uint8Array): void | Thenable<void> {
    const after = this.writesHeldAfter;
    if (this.writesHeld) {
      return this.writesHeld.then(() => this.write(uri, content)).then(() => after);
    }
    this.write(uri, content);
    return after;
  }

  private write(uri: vscode.Uri, content: Uint8Array): void {
    const parent = uri.path.slice(0, uri.path.lastIndexOf('/')) || '/';
    if (!this.dirs.has(parent)) {
      throw vscode.FileSystemError.FileNotFound(uri);
    }
    const type = this.files.has(uri.path) ? vscode.FileChangeType.Changed : vscode.FileChangeType.Created;
    this.files.set(uri.path, content);
    this.mtimes.set(uri.path, ++this.clock);
    this.emitter.fire([{ type, uri }]);
  }

  delete(uri: vscode.Uri, options: { readonly recursive: boolean } = { recursive: false }): void {
    // A folder's contents go with it, as on a real file system (VS Code asks for a recursive delete).
    const prefix = `${uri.path}/`;
    const contents = [...this.files.keys(), ...this.dirs].filter((p) => p.startsWith(prefix));
    if (contents.length && !options.recursive) {
      throw vscode.FileSystemError.NoPermissions(`${uri.path} isn't empty`);
    }
    if (!this.files.delete(uri.path) && !this.dirs.delete(uri.path)) {
      throw vscode.FileSystemError.FileNotFound(uri);
    }
    contents.forEach((p) => this.files.delete(p) || this.dirs.delete(p));
    this.emitter.fire([{ type: vscode.FileChangeType.Deleted, uri }]);
  }

  rename(oldUri: vscode.Uri, newUri: vscode.Uri): void {
    this.write(newUri, this.readFile(oldUri));
    this.files.delete(oldUri.path);
    this.emitter.fire([{ type: vscode.FileChangeType.Deleted, uri: oldUri }]);
  }

  /** Test helper: reports an existing file or folder as a symbolic link, as a disk would. */
  markSymlink(path: string): void {
    this.links.add(path);
  }

  /** Test helper: the file's text, or `undefined` if it doesn't exist. */
  text(path: string): string | undefined {
    const file = this.files.get(path);
    return file && new TextDecoder().decode(file);
  }
}
