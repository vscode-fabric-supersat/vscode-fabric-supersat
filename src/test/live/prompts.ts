// Answers the extension's prompts (messages, quick picks, input boxes) by rule, and records
// every prompt and notification. This file is inside the extension's folder, so `vscode` here
// is the extension's own API object: replacing its window functions reaches the extension.
//
// Rules belong to one command: `Prompts.during` adds them for the command and removes them
// when it ends, and reports a rule whose prompt never came, so a rule left over can't answer
// a later prompt. A prompt no rule answers is cancelled (Escape) and reported. Rules that
// confirm something destructive match their prompt exactly (its whole text, or a whole line of
// it, such as a quick pick's title), not a part of it. `confirm` (a message) and `confirmPick`
// (a quick pick) also refuse (cancel) unless every item the prompt lists was made for the tests
// (`madeForTests` in safety.ts: the prefix, or a dataflow staging item Fabric made for the tests'
// dataflows), or every item picked has the prefix. `confirmType` (an input box, e.g. typing a
// workspace's name to delete everything in it) has no list to check: it types the value the test gives,
// which is one of the workspaces the safety check passed (safety.ts).
import * as vscode from 'vscode';
import { madeForTests, PREFIX } from './safety';
import { waitFor } from './waitFor';

export type PromptKind = 'message' | 'quickPick' | 'inputBox';

export interface Prompt {
  /** `notify`: a notification with no question (no buttons, or only ones that show more). */
  kind: PromptKind | 'notify';
  level?: 'info' | 'warning' | 'error';
  /** A message's text; a quick pick's or input box's title, then its placeholder or prompt, on separate lines. */
  text: string;
  detail?: string;
  buttons?: string[];
  modal?: boolean;
  /** A quick pick's items, as `label — description`. */
  items?: string[];
  picked?: string[];
  answer?: string;
}

type Item = vscode.QuickPickItem;
/** A quick pick answer: items by label (exact) or RegExp (on `label description`), a function, every item, or the title bar's refresh button. */
export type PickAnswer = string | RegExp | readonly (string | RegExp)[] | 'all' | 'refresh' | ((items: readonly Item[]) => Item | readonly Item[] | undefined);
/** A message's button, or a function of the prompt giving it; `undefined` dismisses. */
type MessageAnswer = string | undefined | ((prompt: Prompt) => string | undefined);

interface Rule {
  kind: PromptKind;
  /** A string matches the whole text, or one of its lines (title, placeholder); a RegExp is tested on the text. */
  match: string | RegExp;
  answer: MessageAnswer | PickAnswer;
  /** How many prompts it answers, and expects. */
  times: number;
  optional: boolean;
  destructive: boolean;
  /** The answer is never shown in the output (a token). */
  secret: boolean;
  used: number;
}

export interface RuleOptions {
  /** Answers this many prompts (default 1), and expects them all. */
  times?: number;
  /** The prompt may not come. */
  optional?: boolean;
  /** Never show the answer in the output: it's a secret, such as a token. */
  secret?: boolean;
}

const rule = (kind: PromptKind, match: string | RegExp, answer: Rule['answer'], options: RuleOptions = {}, destructive = false): Rule => ({
  kind,
  match,
  answer,
  times: options.times ?? 1,
  optional: options.optional ?? false,
  destructive,
  secret: options.secret ?? false,
  used: 0,
});

/** Clicks `button` in a message matching `match`. */
export const press = (match: string | RegExp, button: MessageAnswer, options?: RuleOptions) => rule('message', match, button, options);
/** Closes a message matching `match` without clicking a button. */
export const dismiss = (match: string | RegExp, options?: RuleOptions) => rule('message', match, undefined, options);
/** Picks in a quick pick matching `match`; `undefined` from a function closes it. */
export const pick = (match: string | RegExp, answer: PickAnswer, options?: RuleOptions) => rule('quickPick', match, answer, options);
/** Types `value` in an input box matching `match`. */
export const type = (match: string | RegExp, value: string, options?: RuleOptions) => rule('inputBox', match, value, options);
/** Clicks `button` in the message whose text is exactly `text`, if every item it lists is the tests'. */
export const confirm = (text: string, button: string, options?: RuleOptions) => rule('message', text, button, options, true);
/** Picks in the quick pick titled exactly `title`, if every item picked is the tests'. */
export const confirmPick = (title: string, answer: PickAnswer, options?: RuleOptions) => rule('quickPick', title, answer, options, true);
/** Types `value` in the input box titled exactly `title` (nothing listed to check: see the top of this file). */
export const confirmType = (title: string, value: string, options?: RuleOptions) => rule('inputBox', title, value, options, true);

/** A label without its `$(icon)`s. */
export const strip = (label: string | undefined): string => String(label ?? '').replace(/\$\([^)]*\)\s*/g, '').trim();
const pickable = (items: readonly Item[]) => items.filter((i) => i.kind !== vscode.QuickPickItemKind.Separator);
const describe = (items: readonly Item[]) => pickable(items).map((i) => `${strip(i.label)}${i.description ? ` — ${i.description}` : ''}`);
/** Buttons on a notification that only show more: it isn't a question. */
const INFORMATIONAL = /^(Show Log|Open Report|Open Notebook|Show in Explorer)$/;

/**
 * Names a prompt lists for a destructive action: quoted in its text, and in its detail's lists
 * (a paragraph that starts with one, or its part after `: "`, as `nameList` writes them). A
 * folder a name is listed with (`"X" in "Folder"`, `"X" to "/"`) isn't a name.
 */
export function listedNames(prompt: Prompt): string[] {
  const names = (s: string) => [...s.matchAll(/"([^"]+)"(?: (?:to|in) "[^"]*")?/g)].map((m) => m[1]);
  const lists = (prompt.detail ?? '')
    .split('\n\n')
    .map((p) => (p.startsWith('"') ? p : p.includes(': "') ? p.slice(p.indexOf(': "') + 2) : ''))
    .filter(Boolean);
  if (lists.some((p) => / and \d+ more\b/.test(p))) {
    throw new Error('it lists more items than it shows');
  }
  return [...names(prompt.text), ...lists.flatMap(names)];
}

function matches(m: string | RegExp, text: string): boolean {
  return m instanceof RegExp ? m.test(text) : text === m || text.split('\n').includes(m);
}

function pickItems(items: readonly Item[], answer: PickAnswer, many: boolean): Item[] | undefined {
  const list = pickable(items);
  if (answer === 'all') {
    return [...list];
  }
  if (typeof answer === 'function') {
    const picked = answer(list);
    return picked === undefined ? undefined : ([] as Item[]).concat(picked);
  }
  const wanted = ([] as (string | RegExp)[]).concat(answer as string | RegExp | (string | RegExp)[]);
  const found = wanted.map((a) => list.find((i) => (a instanceof RegExp ? a.test(`${strip(i.label)} ${i.description ?? ''}`) : strip(i.label) === a)));
  if (found.some((f) => !f)) {
    throw new Error(`no item matching ${wanted.join(', ')} in: ${describe(list).join(' | ')}`);
  }
  return many ? (found as Item[]) : (found as Item[]).slice(0, 1);
}

/** Formats a prompt for the test output. */
export function format(p: Prompt): string {
  return (
    `[${p.kind}${p.level ? ' ' + p.level : ''}] ${p.text.replace(/\n/g, ' / ')}` +
    (p.buttons?.length ? ` {${p.buttons.join(', ')}}` : '') +
    (p.answer !== undefined ? ` → ${p.answer}` : '') +
    (p.items ? `\n      items: ${p.items.join(' | ')}` : '') +
    (p.picked ? `\n      picked: ${p.picked.join(' | ')}` : '')
  );
}

export interface Answered<T> {
  result: T;
  /** Every prompt and notification shown while it ran. */
  prompts: Prompt[];
  /** Prompts no rule answered, rules whose prompt never came, and answers refused. */
  problems: string[];
}

type Window = Record<string, unknown>;

export class Prompts {
  readonly transcript: Prompt[] = [];
  private rules: Rule[] = [];
  private problems: string[] = [];
  private originals?: Window;
  /** Quick picks made with `createQuickPick`, shown and not yet answered: a command may end before they are. */
  readonly open = new Set<object>();

  /** Replaces the window functions the extension prompts with. */
  install(): void {
    const w = vscode.window as unknown as Window;
    const names = ['showInformationMessage', 'showWarningMessage', 'showErrorMessage', 'showQuickPick', 'showInputBox', 'createQuickPick'];
    this.originals = Object.fromEntries(names.map((n) => [n, w[n]]));
    w.showInformationMessage = this.message('info');
    w.showWarningMessage = this.message('warning');
    w.showErrorMessage = this.message('error');
    w.showQuickPick = (items: Item[] | Thenable<Item[]>, options?: vscode.QuickPickOptions) => this.showQuickPick(items, options);
    w.showInputBox = (options?: vscode.InputBoxOptions) => this.showInputBox(options);
    w.createQuickPick = () => new FakeQuickPick(this);
  }

  restore(): void {
    Object.assign(vscode.window as unknown as Window, this.originals);
  }

  /**
   * Runs `task` (a command, or something that makes the extension prompt, such as a change on
   * disk) with `rules`, waits for the prompts they expect and the quick picks it showed (some
   * come after a command has returned), then removes them; reports what didn't go by the rules.
   */
  async during<T>(rules: readonly Rule[], task: () => Thenable<T>): Promise<Answered<T>> {
    const mark = this.transcript.length;
    // Prompts shown between commands (none should be) are this command's problem.
    const problems = this.problems.splice(0).map((p) => `before this command: ${p}`);
    this.rules = rules.map((r) => ({ ...r, used: 0 }));
    let result: T;
    try {
      result = await task();
      const expected = () => this.rules.every((r) => r.optional || r.used >= r.times);
      // Reported below if they don't come.
      await waitFor(() => this.open.size === 0 && expected(), { what: 'the prompts expected', timeoutMs: 15_000 }).catch(() => undefined);
    } finally {
      for (const r of this.rules) {
        if (!r.optional && r.used < r.times) {
          problems.push(`expected ${r.times - r.used} more ${r.kind} prompt(s) matching ${String(r.match)}`);
        }
      }
      this.rules = [];
      problems.push(...this.problems.splice(0));
    }
    return { result, prompts: this.transcript.slice(mark), problems };
  }

  /** The rule answering `prompt`, used up by one; records the prompt. */
  respond(prompt: Prompt): Rule | undefined {
    this.transcript.push(prompt);
    if (prompt.kind === 'notify') {
      return undefined;
    }
    const found = this.rules.find((r) => r.used < r.times && r.kind === prompt.kind && matches(r.match, prompt.text));
    if (!found) {
      this.problems.push(`no rule answered: ${format(prompt)}${prompt.detail ? `\n      detail: ${prompt.detail}` : ''}`);
      return undefined;
    }
    found.used++;
    if (found.destructive && prompt.kind === 'message') {
      const listed = listedNames(prompt);
      // Every destructive prompt names what it changes; one naming nothing (its wording changed)
      // can't be checked, so it isn't confirmed.
      if (!listed.length) {
        throw new Error(`refused to confirm "${prompt.text}": it lists no names to check`);
      }
      const foreign = listed.filter((n) => !madeForTests(n));
      if (foreign.length) {
        throw new Error(`refused to confirm "${prompt.text}": it lists ${foreign.map((n) => `"${n}"`).join(', ')}, not made by the tests`);
      }
    }
    return found;
  }

  /** Answers a quick pick: the items picked, or `undefined` to close it. */
  answerPick(prompt: Prompt, items: readonly Item[], many: boolean, canRefresh: boolean): Item[] | 'refresh' | undefined {
    try {
      const r = this.respond(prompt);
      if (!r) {
        return undefined;
      }
      if (r.answer === 'refresh' && canRefresh) {
        prompt.answer = 'refresh';
        return 'refresh';
      }
      const picked = pickItems(items, r.answer as PickAnswer, many);
      if (r.destructive && picked?.some((i) => !strip(i.label).startsWith(PREFIX))) {
        throw new Error(`refused to pick ${describe(picked).join(', ')} in "${prompt.text}": not all made by the tests`);
      }
      prompt.picked = picked && describe(picked);
      return picked;
    } catch (err) {
      this.problems.push(`${(err as Error).message}\n      in: ${format(prompt)}`);
      return undefined;
    }
  }

  private message(level: 'info' | 'warning' | 'error') {
    return (text: string, ...rest: unknown[]): Thenable<unknown> => {
      let options: vscode.MessageOptions = {};
      if (rest.length && typeof rest[0] === 'object' && rest[0] !== null && !('title' in rest[0])) {
        options = rest.shift() as vscode.MessageOptions;
      }
      const buttons = rest.map((b) => (typeof b === 'string' ? b : (b as vscode.MessageItem).title));
      const question = options.modal || buttons.some((b) => !INFORMATIONAL.test(b));
      const prompt: Prompt = { kind: question ? 'message' : 'notify', level, text, detail: options.detail, buttons, modal: !!options.modal };
      let answer: string | undefined;
      try {
        const r = this.respond(prompt);
        answer = typeof r?.answer === 'function' ? (r.answer as (p: Prompt) => string | undefined)(prompt) : (r?.answer as string | undefined);
      } catch (err) {
        this.problems.push((err as Error).message);
        answer = undefined;
      }
      if (answer !== undefined && !buttons.includes(answer)) {
        this.problems.push(`answered "${answer}", not one of {${buttons.join(', ')}}: ${text}`);
        answer = undefined;
      }
      prompt.answer = answer;
      const index = answer === undefined ? -1 : buttons.indexOf(answer);
      return Promise.resolve(index < 0 ? undefined : rest[index]);
    };
  }

  private async showQuickPick(items: Item[] | Thenable<Item[]>, options: vscode.QuickPickOptions = {}): Promise<Item | Item[] | undefined> {
    const list = await items;
    const prompt: Prompt = { kind: 'quickPick', text: `${options.title ?? ''}\n${options.placeHolder ?? ''}`, items: describe(list) };
    const picked = this.answerPick(prompt, list, !!options.canPickMany, false);
    if (!Array.isArray(picked)) {
      return undefined;
    }
    return options.canPickMany ? picked : picked[0];
  }

  private async showInputBox(options: vscode.InputBoxOptions = {}): Promise<string | undefined> {
    const prompt: Prompt = { kind: 'inputBox', text: `${options.title ?? ''}\n${options.prompt ?? ''}` };
    let answer: string | undefined;
    let secret = false;
    try {
      const r = this.respond(prompt);
      answer = r?.answer as string | undefined;
      secret = !!r?.secret;
    } catch (err) {
      this.problems.push((err as Error).message);
    }
    const shown = secret ? '(hidden)' : answer;
    if (answer !== undefined && options.validateInput) {
      const error = await options.validateInput(answer);
      // A warning (e.g. a name Python can't import) doesn't stop the input; an error does.
      if (error && (typeof error === 'string' || error.severity === vscode.InputBoxValidationSeverity.Error)) {
        this.problems.push(`"${shown}" is invalid (${typeof error === 'string' ? error : error.message}): ${format(prompt)}`);
        return undefined;
      }
    }
    prompt.answer = shown;
    return answer;
  }
}

/** A quick pick made with `createQuickPick`, answered once it's shown and not busy. */
class FakeQuickPick {
  private readonly emitters = new Map<string, vscode.EventEmitter<unknown>>();
  items: Item[] = [];
  selectedItems: Item[] = [];
  activeItems: Item[] = [];
  buttons: vscode.QuickInputButton[] = [];
  value = '';
  title: string | undefined = '';
  placeholder: string | undefined = '';
  busy = false;
  enabled = true;
  canSelectMany = false;
  private shown = false;
  private hidden = false;

  constructor(private readonly prompts: Prompts) {
    for (const e of ['Accept', 'Hide', 'ChangeValue', 'TriggerButton', 'TriggerItemButton', 'ChangeSelection', 'ChangeActive']) {
      const emitter = new vscode.EventEmitter<unknown>();
      this.emitters.set(e, emitter);
      (this as unknown as Record<string, unknown>)[`onDid${e}`] = emitter.event;
    }
  }

  private fire(event: string, value?: unknown): void {
    this.emitters.get(event)!.fire(value);
  }

  show(): void {
    if (!this.shown) {
      this.shown = true;
      this.prompts.open.add(this);
      setTimeout(() => this.answer(), 50);
    }
  }

  private answer(): void {
    if (this.hidden) {
      return;
    }
    if (this.busy) {
      setTimeout(() => this.answer(), 50);
      return;
    }
    const prompt: Prompt = { kind: 'quickPick', text: `${this.title ?? ''}\n${this.placeholder ?? ''}`, items: describe(this.items) };
    const picked = this.prompts.answerPick(prompt, this.items, this.canSelectMany, this.buttons.length > 0);
    if (picked === 'refresh') {
      // Answered again (by the next rule) once the refresh has ended.
      this.fire('TriggerButton', this.buttons[0]);
      setTimeout(() => this.answer(), 50);
      return;
    }
    if (!picked) {
      this.hide();
      return;
    }
    this.selectedItems = picked;
    this.activeItems = picked;
    this.prompts.open.delete(this);
    this.fire('Accept');
  }

  hide(): void {
    if (!this.hidden) {
      this.hidden = true;
      this.prompts.open.delete(this);
      this.fire('Hide');
    }
  }

  dispose(): void {
    this.hide();
  }
}
