/**
 * The hover over a lakehouse, environment or workspace ID in a notebook's header, in its
 * `.py` or `.ipynb` opened as text (in the notebook editor the header isn't shown): the item's
 * name, type and workspace, or the workspace's name, from the items cache as it is. A hover
 * never sends requests to Fabric: an ID the cache doesn't have says so, with a link to
 * "Refresh Items Cache". What's shown is worked out in `notebooks/headerHover.ts`.
 */
import * as vscode from 'vscode';
import { Commands } from '../constants';
import type { CachedWorkspace } from '../items/cache';
import { notebookFilesFor } from '../notebooks/files';
import { describeHeaderId, headerDependencies, headerReferences, ID_PATTERN } from '../notebooks/headerHover';
import { projectRoot } from '../util/localState';
import type { Feature } from './feature';

/** The items cache as the hover reads it: as it is, never refreshed (`ItemsCache.cached`). */
export interface CachedItems {
  cached(): Promise<CachedWorkspace[]>;
}

export interface HeaderHoverOptions {
  /** The project folder; defaults to `projectRoot`. */
  root?: () => vscode.Uri | undefined;
  /** How to show when a workspace was listed; defaults to the local date and time. */
  formatTime?: (iso: string) => string;
}

/** Registers the hover for notebook files in the project folder. */
export function registerHeaderHover(items: CachedItems, options: HeaderHoverOptions = {}): vscode.Disposable {
  const root = options.root ?? projectRoot;
  const formatTime = options.formatTime ?? ((iso: string) => new Date(iso).toLocaleString());
  return vscode.languages.registerHoverProvider(
    { pattern: '**/*.{py,ipynb}' },
    {
      async provideHover(document, position) {
        const folder = root();
        const notebook = folder && notebookFilesFor(folder, document.uri);
        const range = notebook && document.getWordRangeAtPosition(position, ID_PATTERN);
        if (!notebook || !range) {
          return undefined;
        }
        const references = headerReferences(headerDependencies(document.getText(), notebook.kind));
        if (!references.length) {
          return undefined;
        }
        const info = describeHeaderId(document.getText(range), references, await items.cached());
        if (!info) {
          return undefined;
        }
        const lines = [`**${escapeMarkdown(info.title)}**${info.kind ? ` · ${escapeMarkdown(info.kind)}` : ''}`, ...info.lines.map(escapeMarkdown)];
        const listed = info.listedAt ? `${escapeMarkdown(`From the items cache, as listed ${formatTime(info.listedAt)}.`)} ` : '';
        lines.push(`${listed}[$(refresh) Refresh Items Cache](command:${Commands.refreshItemsCache})`);
        const markdown = new vscode.MarkdownString(lines.join('\n\n'), true);
        markdown.isTrusted = { enabledCommands: [Commands.refreshItemsCache] };
        return new vscode.Hover(markdown, range);
      },
    },
  );
}

/**
 * `text` as Markdown that shows it as it is (names may have any character). Unlike
 * `MarkdownString.appendText`, spaces stay spaces, so long lines still wrap.
 */
export function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+\-.!|<>~$&]/g, '\\$&');
}

export const headerHover: Feature = {
  name: 'headerHover',
  activate(context, { items }) {
    context.subscriptions.push(registerHeaderHover(items));
  },
};
