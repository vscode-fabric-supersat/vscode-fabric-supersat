// The Fabric portal, driven with Playwright for `npm run test:live-portal` (update.ts). Plain
// Node, no VS Code. The only code that knows the portal's pages: they change without notice,
// so every selector is in SELECTORS, each action is one method, and an action that fails
// saves a screenshot (and says where) before it throws.
//
// What the portal is like (2026-12): the workspace list and its New item panel are in the
// page; a notebook's editor is in an iframe (pbides.powerbi.com) and a new environment's name
// dialog in another (pbienv.powerbi.com); the OneLake catalog pickers (lakehouses, SQL
// analytics endpoints, environments) are back in the page. Cells are edited with the
// editor's command-mode keys (Escape, then A/B to add a cell above/below, M for markdown,
// Enter to edit), and typed with `insertText`, so the editor doesn't close brackets or quotes.
// Changes save themselves (AutoSave); the runner waits for them in Fabric's exports.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { chromium, type BrowserContext, type Frame, type Locator, type Page } from 'playwright';
import { type Cell, type Language } from '../fixtures/recipes';
import { sleep, waitFor } from '../waitFor';

const PORTAL = 'https://app.fabric.microsoft.com';
/**
 * How long a deleted item's name may stay taken: Fabric frees it "in the upcoming minutes"
 * (its API's ItemDisplayNameNotAvailableYet; 21 s to over a minute seen, 2026-12-16).
 */
const NAME_FREE_TIMEOUT_MS = 5 * 60_000;
const NAME_RETRY_MS = 15_000;

/** Every selector, by page. Change these when the portal changes. */
const SELECTORS = {
  signIn: {
    /** Fabric's own page that asks for the email first. */
    fabricEmail: 'Enter email',
    fabricSubmit: 'Submit',
    /** Microsoft's sign-in pages. */
    email: 'input[type=email]',
    password: 'input[type=password]',
    submit: 'input[type=submit]',
    /** "Stay signed in?": Yes. */
    staySignedIn: '#idSIButton9',
    /** The portal's dialog when the saved sign-in no longer does for a request (e.g. creating an item). */
    verifyIdentity: 'You need to verify your identity',
  },
  /**
   * The portal's teaching callouts (e.g. "A fresh start for each browser tab", 2026-12-16): a
   * pop-up over the ribbon, shown on an item's tab when it opens, which takes the clicks meant
   * for the buttons under it. Closed whenever one is shown (`FabricPortal.open`).
   */
  tutorial: '[data-testid=tutorial-popup]',
  tutorialClose: 'Close',
  /** Each open item has a tab in the bar at the top, with a close button. */
  itemTab: 'trident-horizontal-navbar-item',
  itemTabClose: 'Close',
  workspace: {
    newItem: 'New item',
    /** The New item panel's cards are buttons named for the item type. */
    card: (type: string) => type,
    /** The notebook name dialog's text box. */
    notebookName: /Name/,
    create: 'Create',
    /** The frame of the new environment's name dialog. */
    environmentDialogFrame: '/sparkenvironments/create/',
    environmentName: 'Name',
    /**
     * A new item dialog's error when the name's item is still being deleted (then Create is
     * disabled). The environment dialog's says the same when one of that name exists.
     */
    nameBeingDeleted: /is currently being deleted/,
  },
  editor: {
    /** The notebook editor's frame has this button. */
    marker: 'Run all',
    cellEditor: '.monaco-editor',
    /** An empty markdown cell's placeholder: double-clicking it opens its editor. */
    emptyMarkdown: /Empty Markdown cell/,
    /** The cell editor being typed in. */
    focusedCellEditor: '.monaco-editor.focused',
    cellText: '.monaco-editor .view-lines',
    /** The status bar's "Selected Cell 1 of 3 cells". */
    cellCount: /Selected Cell \d+ of (\d+) cells?/,
    language: 'Language',
    /** The language menu's items (the last match: "Python" is also a heading). */
    languageItem: {
      pyspark: 'PySpark (Python)',
      'python3.11': 'Python',
      'python3.12': 'Python',
      sparksql: 'Spark SQL',
      scala: 'Spark (Scala)',
      sparkr: 'SparkR (R)',
      tsql: 'T-SQL',
    } satisfies Record<Language, string>,
    addData: 'Add data items',
    fromCatalog: 'From OneLake catalog',
    environment: 'Set default environment',
    changeEnvironment: 'Change environment',
    runAll: 'Run all',
    /** Dialogs that ask before going on. */
    confirm: ['Stop now', 'Stop and Close', 'Confirm', 'Change', 'OK', 'Continue', 'Yes'],
  },
  catalog: {
    row: '[role=row]',
    /** A row's icon is named for the item's type. */
    icon: (type: string) => `img[aria-label="${type}"]`,
    checkbox: 'label.pbi-checkbox-label',
    add: 'Add',
    confirm: 'Confirm',
  },
} as const;

/** The icon names of catalog rows, by what a recipe attaches. */
export const CATALOG_TYPES = { lakehouse: 'Lakehouse', endpoint: 'SQL analytics endpoint' } as const;

export interface PortalOptions {
  /** Where the signed-in browser state is kept (outside the repo). */
  stateFile: string;
  /** Where screenshots of failed actions go. */
  screenshotDir: string;
  /** Show the browser (to sign in by hand, e.g. with MFA). */
  headed: boolean;
  /** For signing in without a person: an account without MFA. */
  user?: string;
  password?: string;
  log?: (line: string) => void;
}

export class PortalError extends Error {}
/** The portal needs a sign-in step the run can't do: every recipe would fail the same way, so the run stops. */
export class PortalSignInError extends PortalError {}

export class FabricPortal {
  private constructor(
    private readonly context: BrowserContext,
    private readonly page: Page,
    private readonly options: PortalOptions,
  ) {}

  /** Opens the portal signed in: with the saved state, else the given account, else by hand when headed. */
  static async open(options: PortalOptions): Promise<FabricPortal> {
    const browser = await chromium.launch({ headless: !options.headed });
    const context = await browser.newContext({
      viewport: { width: 1600, height: 1000 },
      ...(fs.existsSync(options.stateFile) ? { storageState: options.stateFile } : {}),
    });
    const page = await context.newPage();
    // Before every action (in the page or a frame) Playwright closes a callout shown over it,
    // one at a time (it runs again while one is still shown).
    await page.addLocatorHandler(page.locator(SELECTORS.tutorial), async (popup) => {
      await popup.getByRole('button', { name: SELECTORS.tutorialClose, exact: true }).first().click();
    });
    const portal = new FabricPortal(context, page, options);
    try {
      await portal.signIn();
    } catch (err) {
      await portal.close();
      throw err;
    }
    return portal;
  }

  async close(): Promise<void> {
    await this.context.browser()?.close();
  }

  private log(line: string): void {
    (this.options.log ?? console.log)(line);
  }

  /** Saves a screenshot of the page as it is now; returns its file. */
  async screenshot(name: string): Promise<string> {
    fs.mkdirSync(this.options.screenshotDir, { recursive: true });
    const file = path.join(this.options.screenshotDir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${name.replace(/\W+/g, '-')}.png`);
    await this.page.screenshot({ path: file }).catch(() => undefined);
    return file;
  }

  /** Runs one action; if it fails, saves a screenshot and says where. */
  private async action<T>(name: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (err) {
      if (err instanceof PortalError) {
        throw err;
      }
      const file = await this.screenshot(name);
      throw new PortalError(`In the portal, ${name} failed (screenshot: ${file}): ${(err as Error).message.split('\n')[0]}`);
    }
  }

  private signedIn(): boolean {
    const url = new URL(this.page.url());
    return url.origin === PORTAL && !url.pathname.startsWith('/singleSignOn') && !url.pathname.startsWith('/signin');
  }

  private async signIn(): Promise<void> {
    await this.action('sign in', async () => {
      const { signIn: s } = SELECTORS;
      await this.page.goto(`${PORTAL}/home`, { waitUntil: 'domcontentloaded' });
      await this.page.waitForLoadState('networkidle').catch(() => undefined);
      if (this.signedIn()) {
        return;
      }
      if (!this.options.user || !this.options.password) {
        if (!this.options.headed) {
          throw new PortalError('not signed in, and no account to sign in with: see docs/development/tests.md, "Live Tests"');
        }
        this.log('Sign in to the Fabric portal in the browser window (waiting up to 5 minutes).');
      } else {
        const fabricEmail = this.page.getByPlaceholder(s.fabricEmail);
        await waitFor(async () => this.page.url().includes('login.microsoftonline.com') || (await fabricEmail.isVisible()), { what: 'the sign-in page', timeoutMs: 60_000 });
        if (await fabricEmail.isVisible()) {
          await fabricEmail.fill(this.options.user);
          await this.page.getByRole('button', { name: s.fabricSubmit }).click();
        }
        await this.page.waitForURL(/login\.microsoftonline\.com/, { timeout: 60_000 });
        // With a login hint, Microsoft's page may skip straight to the password.
        const password = this.page.locator(s.password);
        await waitFor(async () => (await password.isVisible()) || (await this.page.locator(s.email).isVisible()), { what: 'the email or password box', timeoutMs: 60_000 });
        if (await this.page.locator(s.email).isVisible()) {
          await this.page.locator(s.email).fill(this.options.user);
          await this.page.locator(s.submit).click();
        }
        await password.waitFor({ timeout: 60_000 });
        await password.fill(this.options.password);
        await this.page.locator(s.submit).click();
        const stay = this.page.locator(s.staySignedIn);
        await waitFor(async () => this.signedIn() || (await stay.isVisible()), { what: 'the portal after signing in (an account with MFA needs FABRIC_LIVE_PORTAL_HEADED=1)', timeoutMs: 60_000 });
        if (await stay.isVisible()) {
          await stay.click();
        }
      }
      await waitFor(() => this.signedIn(), { what: 'the portal after signing in', timeoutMs: this.options.headed ? 5 * 60_000 : 60_000, intervalMs: 1000 });
      fs.mkdirSync(path.dirname(this.options.stateFile), { recursive: true });
      await this.context.storageState({ path: this.options.stateFile });
      fs.chmodSync(this.options.stateFile, 0o600);
    });
  }

  /** The workspace's item list, with nothing open over it. */
  private async openWorkspace(workspaceId: string): Promise<void> {
    await this.page.goto(`${PORTAL}/groups/${workspaceId}/list?experience=fabric-developer`, { waitUntil: 'domcontentloaded' });
    await this.page.getByRole('button', { name: SELECTORS.workspace.newItem }).waitFor({ timeout: 60_000 });
    await this.verifyIfAsked();
  }

  /**
   * The portal may ask to verify the user's identity over the workspace page (seen 2026-12-08:
   * its Continue signs in to Azure Resource Manager in a pop-up, which asks for MFA, e.g. an
   * Authenticator approval; Cancel brings the question back). Headless, nothing can answer it,
   * so the run stops (`PortalSignInError`); headed, the user answers it in the window. Once
   * answered, the saved state gets past it.
   */
  private async verifyIfAsked(): Promise<void> {
    const verify = this.page.getByText(SELECTORS.signIn.verifyIdentity);
    if (!(await verify.waitFor({ timeout: 5000 }).then(() => true, () => false))) {
      return;
    }
    if (!this.options.headed) {
      throw new PortalSignInError(
        'the portal asks to verify your identity again (an MFA sign-in, for Azure Resource Manager), which a headless run can\'t answer. ' +
          'Run it with FABRIC_LIVE_PORTAL_HEADED=1 and answer it in the window, or use an account the tenant doesn\'t ask that of.',
      );
    }
    this.log('The portal asks to verify your identity: answer it in the browser window (waiting up to 5 minutes).');
    await waitFor(async () => !(await verify.isVisible().catch(() => false)), { what: 'the identity check to be answered', timeoutMs: 5 * 60_000, intervalMs: 1000 });
  }

  /** Clicks a New item panel card. */
  private async newItem(workspaceId: string, type: string): Promise<void> {
    await this.openWorkspace(workspaceId);
    await this.page.getByRole('button', { name: SELECTORS.workspace.newItem }).click();
    const card = this.page.getByRole('button', { name: SELECTORS.workspace.card(type), exact: true }).filter({ visible: true }).first();
    await card.waitFor({ timeout: 30_000 });
    await card.click();
  }

  /** The open notebook editor's frame. */
  private async editor(): Promise<Frame> {
    return waitFor(
      async () => {
        // The open item's frame: an item left open in another tab keeps its frame, hidden.
        for (const frame of this.page.frames()) {
          const shown = await frame
            .frameElement()
            .then((element) => element.isVisible())
            .catch(() => false);
          if (shown && (await frame.getByRole('button', { name: SELECTORS.editor.marker }).count().catch(() => 0))) {
            return frame;
          }
        }
        return undefined;
      },
      { what: 'the notebook editor', timeoutMs: 90_000, intervalMs: 1000 },
    );
  }

  /**
   * Clicks whichever of the confirmation buttons a dialog shows, if one does within a moment:
   * in `frame`, or in any frame of the page (a notebook's "Stop and Close" is in its editor's).
   */
  private async confirmIfAsked(frame?: Frame | Page): Promise<void> {
    const frames = frame ? [frame] : this.page.frames();
    const buttons = frames.flatMap((f) => SELECTORS.editor.confirm.map((name) => f.getByRole('button', { name, exact: true })));
    const shown = await waitFor(
      async () => {
        for (const b of buttons) {
          if (await b.isVisible().catch(() => false)) {
            return b;
          }
        }
        return undefined;
      },
      { what: 'a confirmation', timeoutMs: 3000, intervalMs: 300 },
    ).catch(() => undefined);
    await shown?.click();
  }

  /**
   * Opens a new item's name dialog (`open`), types `name` and clicks Create; returns the new
   * item's ID, from the page's address (`created`). A name whose item was just deleted (a
   * recipe made again) stays taken for a while: the dialog then says it is being deleted and
   * disables Create for good (retyping the name doesn't help, seen 2026-12-16), so the dialog
   * is opened again every 15 s until Fabric has freed the name, for up to 5 minutes.
   */
  private async createNamed(name: string, created: RegExp, open: () => Promise<{ dialog: Frame | Page; nameBox: Locator }>): Promise<string> {
    const deadline = Date.now() + NAME_FREE_TIMEOUT_MS;
    for (;;) {
      const { dialog, nameBox } = await open();
      await nameBox.fill(name);
      await waitFor(async () => (await nameBox.inputValue()) === name, { what: `the name "${name}" in the dialog`, timeoutMs: 10_000 });
      // The notebook dialog checks the name as it's typed, the environment one on Create.
      const create = dialog.getByRole('button', { name: SELECTORS.workspace.create, exact: true });
      const taken = dialog.getByText(SELECTORS.workspace.nameBeingDeleted);
      const isTaken = () => taken.isVisible().catch(() => false);
      let id = await waitFor(async () => ((await isTaken()) ? 'taken' : (await create.isEnabled().catch(() => false)) && 'ready'), { what: 'the Create button', timeoutMs: 30_000, intervalMs: 500 });
      if (id === 'ready') {
        await create.click();
        id = await waitFor(async () => created.exec(this.page.url())?.[1] ?? ((await isTaken()) && 'taken'), { what: 'the new item', timeoutMs: 90_000, intervalMs: 500 });
      }
      if (id !== 'taken') {
        return id;
      }
      if (Date.now() >= deadline) {
        throw new Error(`the name "${name}" was still taken after ${NAME_FREE_TIMEOUT_MS / 60_000} minutes: by an item being deleted, or one that exists`);
      }
      this.log(`  The name "${name}" is still taken (by an item being deleted): trying again in ${NAME_RETRY_MS / 1000} s.`);
      await sleep(NAME_RETRY_MS);
    }
  }

  /**
   * Creates a notebook (PySpark) in the portal's New item panel, and leaves it open in the
   * editor, with Fabric's first cell. Returns its ID.
   */
  async createNotebook(workspaceId: string, name: string): Promise<string> {
    return this.action(`create notebook ${name}`, async () => {
      const id = await this.createNamed(name, /\/synapsenotebooks\/([0-9a-f-]{36})/, async () => {
        await this.newItem(workspaceId, 'Notebook');
        // The dialog fills in a default name once it has loaded: wait for it, so it doesn't replace ours.
        const nameBox = this.page.getByRole('textbox', { name: SELECTORS.workspace.notebookName });
        await waitFor(async () => (await nameBox.inputValue()) !== '', { what: 'the notebook name dialog', timeoutMs: 60_000, intervalMs: 500 });
        return { dialog: this.page, nameBox };
      });
      const editor = await this.editor();
      await editor.locator(SELECTORS.editor.cellText).first().waitFor({ timeout: 60_000 });
      return id;
    });
  }

  /**
   * Switches the open notebook to `language`. Cells added straight after can still get the old
   * language group, so the runner waits for Fabric to have saved the switch, then `reopen`s it.
   */
  async setLanguage(language: Language): Promise<void> {
    await this.action(`switch the notebook to ${language}`, async () => {
      const editor = await this.editor();
      await editor.getByRole('button', { name: SELECTORS.editor.language }).click();
      await editor.getByText(SELECTORS.editor.languageItem[language], { exact: true }).last().click();
      await this.confirmIfAsked(editor);
      await editor.getByRole('button', { name: SELECTORS.editor.language }).filter({ hasText: SELECTORS.editor.languageItem[language] }).waitFor({ timeout: 60_000 });
    });
  }

  /** Opens the open notebook again, as reloading the page does. */
  async reopen(): Promise<void> {
    await this.action('open the notebook again', async () => {
      await this.page.reload({ waitUntil: 'domcontentloaded' });
      await (await this.editor()).locator(SELECTORS.editor.cellText).first().waitFor({ timeout: 60_000 });
    });
  }

  /** How many cells the open notebook has, from the editor's status bar. */
  private async cellCount(editor: Frame): Promise<number> {
    const text = await editor.getByText(SELECTORS.editor.cellCount).first().textContent({ timeout: 30_000 });
    return Number(SELECTORS.editor.cellCount.exec(text ?? '')?.[1] ?? NaN);
  }

  /**
   * Adds a cell above (`a`) or below (`b`) the selected one, in command mode, and checks it
   * was added: a key pressed before the editor is ready is lost, so it's pressed again, after
   * selecting `reselect` (the cell to add next to) again. A key that went into a cell whose
   * editor still had the keyboard (`# Title` became `# Titleb`) is taken out of it first.
   */
  private async insertCell(editor: Frame, key: 'a' | 'b', reselect: () => Promise<void>): Promise<void> {
    const before = await this.cellCount(editor);
    const focused = editor.locator(SELECTORS.editor.focusedCellEditor);
    for (let attempt = 0; ; attempt++) {
      await this.page.keyboard.press(key);
      const added = await waitFor(async () => (await this.cellCount(editor)) > before, { what: 'the new cell', timeoutMs: 3000, intervalMs: 300 }).catch(() => false);
      if (added) {
        return;
      }
      if ((await focused.count()) > 0) {
        await this.page.keyboard.press('Backspace');
        await this.leaveEditMode(editor);
      }
      if (attempt >= 4) {
        throw new Error(`pressing "${key}" added no cell`);
      }
      await reselect();
    }
  }

  /** Types a cell into the selected new cell (command mode): markdown first converted. */
  private async typeCell(editor: Frame, cell: Cell): Promise<void> {
    const keyboard = this.page.keyboard;
    const focused = editor.locator(SELECTORS.editor.focusedCellEditor);
    if (cell.markdown) {
      await keyboard.press('m');
    }
    // Enter opens the cell's editor; pressed again if it was too early.
    for (let attempt = 0; ; attempt++) {
      await keyboard.press('Enter');
      if (await waitFor(async () => (await focused.count()) > 0, { what: "the cell's editor", timeoutMs: 3000, intervalMs: 200 }).catch(() => false)) {
        break;
      }
      if (attempt >= 4) {
        throw new Error("Enter didn't open the new cell's editor");
      }
      // A markdown cell just converted can lose the keyboard: open it as a person would.
      const empty = editor.getByText(SELECTORS.editor.emptyMarkdown).last();
      if (cell.markdown && (await empty.isVisible().catch(() => false))) {
        await empty.dblclick();
        if (await waitFor(async () => (await focused.count()) > 0, { what: "the cell's editor", timeoutMs: 3000, intervalMs: 200 }).catch(() => false)) {
          break;
        }
      }
    }
    // What the editor shows must be the cell's text: a second Enter may have gone into it.
    const lines = editor.locator(`${SELECTORS.editor.focusedCellEditor} .view-lines`);
    const shown = async () => ((await lines.textContent().catch(() => '')) ?? '').replace(/\u00a0/g, ' ');
    for (let attempt = 0; ; attempt++) {
      await keyboard.press('Control+A');
      await keyboard.press('Delete');
      if (cell.source) {
        await keyboard.insertText(cell.source);
      }
      // Lines are shown without their newlines, so the line count is checked too (a stray empty line).
      const right = async () => (await shown()) === cell.source.replace(/\n/g, '') && (await lines.locator('.view-line').count()) === cell.source.split('\n').length;
      if (await waitFor(right, { what: 'the text', timeoutMs: 3000, intervalMs: 200 }).catch(() => false)) {
        break;
      }
      if (attempt >= 2) {
        throw new Error(`a new cell shows ${JSON.stringify(await shown())}, not the text typed`);
      }
    }
    await this.leaveEditMode(editor);
  }

  /**
   * Presses Escape until no cell's editor has the keyboard (command mode), so the next key is a
   * command (A, B, M, D) and isn't typed into the cell.
   */
  private async leaveEditMode(editor: Frame): Promise<void> {
    const focused = editor.locator(SELECTORS.editor.focusedCellEditor);
    for (let attempt = 0; ; attempt++) {
      await this.page.keyboard.press('Escape');
      if (await waitFor(async () => (await focused.count()) === 0, { what: 'command mode', timeoutMs: 2000, intervalMs: 200 }).catch(() => false)) {
        return;
      }
      if (attempt >= 4) {
        throw new Error("Escape didn't leave the cell's editor");
      }
    }
  }

  /** Selects one of the open notebook's code cells (by its editor), in command mode. */
  private async selectCodeCell(editor: Frame, which: 'first' | 'last'): Promise<void> {
    const cells = editor.locator(SELECTORS.editor.cellText);
    await (which === 'first' ? cells.first() : cells.last()).click();
    await this.leaveEditMode(editor);
  }

  /**
   * Makes the new notebook's cells `cells`. Each is added as a new cell next to Fabric's first
   * cell (typing into a new cell is what works reliably; converting Fabric's cell to markdown
   * loses the keyboard): those before a `WELCOME` above it, those after below it. With no
   * `WELCOME`, every cell goes above it and Fabric's cell is then deleted.
   */
  async setCells(cells: readonly Cell[]): Promise<void> {
    await this.action('add cells', async () => {
      const editor = await this.editor();
      const welcome = cells.findIndex((c) => c.welcome);
      const above = welcome < 0 ? cells : cells.slice(0, welcome);
      const below = welcome < 0 ? [] : cells.slice(welcome + 1);
      // Above Fabric's cell: the first added above it, each next one below the one before.
      for (const [i, cell] of above.entries()) {
        if (i === 0) {
          await this.selectCodeCell(editor, 'first');
          await this.insertCell(editor, 'a', () => this.selectCodeCell(editor, 'first'));
        } else {
          await this.insertCell(editor, 'b', () => this.page.keyboard.press('Escape'));
        }
        await this.typeCell(editor, cell);
      }
      // Fabric's cell is now the last cell.
      if (welcome < 0) {
        await this.deleteLastCell(editor);
      } else if (below.length) {
        await this.selectCodeCell(editor, 'last');
        for (const cell of below) {
          await this.insertCell(editor, 'b', () => this.selectCodeCell(editor, 'last'));
          await this.typeCell(editor, cell);
        }
      }
    });
  }

  /** Deletes the open notebook's last cell (a code cell), with the command-mode keys D, D, and checks it went. */
  private async deleteLastCell(editor: Frame): Promise<void> {
    const before = await this.cellCount(editor);
    for (let attempt = 0; ; attempt++) {
      await this.selectCodeCell(editor, 'last');
      await this.page.keyboard.press('d');
      await this.page.keyboard.press('d');
      if (await waitFor(async () => (await this.cellCount(editor)) < before, { what: 'the deleted cell', timeoutMs: 3000, intervalMs: 300 }).catch(() => false)) {
        return;
      }
      if (attempt >= 4) {
        throw new Error("pressing D, D didn't delete Fabric's first cell");
      }
    }
  }

  /** Adds cells after the open notebook's last code cell. */
  async addCells(cells: readonly Cell[]): Promise<void> {
    await this.action('add cells', async () => {
      const editor = await this.editor();
      await this.selectCodeCell(editor, 'last');
      for (const cell of cells) {
        await this.insertCell(editor, 'b', () => this.selectCodeCell(editor, 'last'));
        await this.typeCell(editor, cell);
      }
    });
  }

  /** The catalog's row for an item: its name, type (icon) and workspace. */
  private catalogRow(name: string, type: string, workspaceName: string): Locator {
    const { catalog } = SELECTORS;
    return this.page
      .locator(catalog.row, { hasText: name })
      .filter({ hasText: workspaceName })
      .filter({ has: this.page.locator(catalog.icon(type)) });
  }

  /**
   * Adds a lakehouse or SQL analytics endpoint in the open notebook's Data items, from the
   * OneLake catalog. The first lakehouse added is the default lakehouse.
   */
  async addDataItem(name: string, type: (typeof CATALOG_TYPES)[keyof typeof CATALOG_TYPES], workspaceName: string): Promise<void> {
    await this.action(`add ${type} ${name}`, async () => {
      const editor = await this.editor();
      await editor.getByRole('button', { name: SELECTORS.editor.addData }).first().click();
      const fromCatalog = editor.getByRole('menuitem', { name: SELECTORS.editor.fromCatalog });
      // Some notebooks (T-SQL) open the catalog at once.
      if (await fromCatalog.isVisible({ timeout: 3000 }).catch(() => false)) {
        await fromCatalog.click();
      }
      const row = this.catalogRow(name, type, workspaceName);
      await row.waitFor({ timeout: 60_000 });
      await row.locator(SELECTORS.catalog.checkbox).click();
      await this.page.getByRole('button', { name: SELECTORS.catalog.add, exact: true }).click();
      await this.confirmIfAsked(editor);
      await editor.getByText(name).first().waitFor({ timeout: 60_000 });
    });
  }

  /** Sets the open notebook's environment, from the environment picker. */
  async setEnvironment(name: string, workspaceName: string): Promise<void> {
    await this.action(`set environment ${name}`, async () => {
      const editor = await this.editor();
      await editor.getByRole('button', { name: SELECTORS.editor.environment }).click();
      await editor.getByText(SELECTORS.editor.changeEnvironment, { exact: true }).click();
      const row = this.page.locator(SELECTORS.catalog.row, { hasText: name }).filter({ hasText: workspaceName });
      await row.waitFor({ timeout: 60_000 });
      await row.click();
      await this.page.getByRole('button', { name: SELECTORS.catalog.confirm, exact: true }).click();
      await this.confirmIfAsked(editor);
      await editor.getByRole('button', { name: SELECTORS.editor.environment }).filter({ hasText: name }).waitFor({ timeout: 60_000 });
    });
  }

  /** Starts Run all in the open notebook. The runner waits for the outputs in Fabric's export. */
  async runAll(): Promise<void> {
    await this.action('run all', async () => {
      const editor = await this.editor();
      await editor.getByRole('button', { name: SELECTORS.editor.runAll }).first().click();
    });
  }

  /** Creates an environment in the portal's New item panel. Returns its ID. */
  async createEnvironment(workspaceId: string, name: string): Promise<string> {
    return this.action(`create environment ${name}`, () =>
      this.createNamed(name, /\/sparkenvironments\/([0-9a-f-]{36})/, async () => {
        await this.newItem(workspaceId, 'Environment');
        const dialog = await waitFor(() => this.page.frames().find((f) => f.url().includes(SELECTORS.workspace.environmentDialogFrame)), {
          what: 'the new environment dialog',
          timeoutMs: 60_000,
          intervalMs: 500,
        });
        return { dialog, nameBox: dialog.getByLabel(SELECTORS.workspace.environmentName) };
      }),
    );
  }

  /** Closes every open item's tab (ending a notebook's session), and opens the workspace list. */
  async leave(workspaceId: string): Promise<void> {
    await this.action('leave the item', async () => {
      const close = this.page.locator(SELECTORS.itemTab).getByRole('button', { name: SELECTORS.itemTabClose, exact: true });
      for (let i = 0; i < 20 && (await close.count()) > 0; i++) {
        const before = await close.count();
        await close.first().click();
        await this.confirmIfAsked();
        // Closed only once the tab is gone (closing a running notebook stops its session first).
        await waitFor(async () => (await close.count()) < before, { what: 'the item tab to close', timeoutMs: 60_000, intervalMs: 500 });
      }
      await this.openWorkspace(workspaceId);
    }).catch(() => undefined);
  }
}
