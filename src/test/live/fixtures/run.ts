// Shared by the fixture runners (`npm run test:live-update-fixtures`, update.ts, and
// `npm run test:live-portal`, ../portal/update.ts): plain Node, no VS Code. What the samples
// refer to (made through the API), making a sample through the API and exporting it,
// sanitising it, and writing the generated modules in src/test/suite/fixtures/fabric/.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { type LiveConfig } from '../config';
import { LiveFabric, type Item } from '../fabricRest';
import { type LiveWorkspaces, PREFIX } from '../safety';
import { GENERATED_HEADER, nextModule, renderIndex, type CapturedFixture } from './module';
import { applyStep, describeRecipe, FIXTURE_NAMES, type LakehouseRef, type Made, type NotebookState, type Recipe, RECIPES, PORTAL_RECIPES, apiTwin, renderNotebook } from './recipes';
import { type IdRole, PLACEHOLDER_IDS, Sanitiser, volatileIds } from './sanitise';

/** src/test/suite/fixtures/fabric, from out/test/live/fixtures. */
export const FIXTURES_DIR = path.resolve(__dirname, '../../../../src/test/suite/fixtures/fabric');
/** Files in FIXTURES_DIR the runners don't generate. */
const HAND_WRITTEN = new Set(['types.ts']);

/** The name a fixture gives the account's display name. */
export const PERSON = 'Test User';

/** What the runner makes for the recipes to refer to, by name (all with the prefix, which sanitising removes). */
export const SHARED = {
  main: `${PREFIX}lh_main`,
  other: `${PREFIX}lh_other`,
  otherWorkspace: `${PREFIX}lh_elsewhere`,
  environment: `${PREFIX}env_main`,
  warehouse: `${PREFIX}wh_main`,
} as const;
export const sampleName = (recipe: Recipe): string => `${PREFIX}FX_${recipe.name}`;
const neutral = (name: string) => name.slice(PREFIX.length);

export async function created(fabric: LiveFabric, workspaceId: string, type: string, name: string, item: Item | undefined): Promise<Item> {
  const found = item?.id ? item : await fabric.item(workspaceId, type, name);
  if (!found) {
    throw new Error(`Fabric didn't return the ${type} "${name}" it created.`);
  }
  return found;
}

/** A notebook's exports: its Git-format file (the member named for its extension) and its `.ipynb`. */
export async function exportNotebook(fabric: LiveFabric, workspaceId: string, id: string): Promise<CapturedFixture['members']> {
  const git = Object.entries(await fabric.notebookDefinition(workspaceId, id)).filter(([p]) => p.startsWith('notebook-content.'));
  if (git.length !== 1) {
    throw new Error(`its Git-format export has ${git.length} notebook-content files: ${git.map(([p]) => p).join(', ')}`);
  }
  const [gitPath, gitText] = git[0];
  const extension = gitPath.slice('notebook-content.'.length) as 'py' | 'sql' | 'scala' | 'r';
  if (!['py', 'sql', 'scala', 'r'].includes(extension)) {
    throw new Error(`its Git-format export is ${gitPath}, a kind the fixtures don't have a member for`);
  }
  const ipynb = (await fabric.notebookDefinition(workspaceId, id, 'ipynb'))['notebook-content.ipynb'];
  if (ipynb === undefined) {
    throw new Error('its .ipynb export has no notebook-content.ipynb');
  }
  return { [extension]: gitText, ipynb };
}

/** A dataflow's exports: its definition parts, without `.platform`. */
export async function exportDataflow(fabric: LiveFabric, workspaceId: string, id: string): Promise<CapturedFixture['members']> {
  const parts = await fabric.dataflowDefinition(workspaceId, id);
  delete parts['.platform'];
  return { parts };
}

/** An environment's exports: its definition parts, without `.platform`. */
export async function exportEnvironment(fabric: LiveFabric, workspaceId: string, id: string): Promise<CapturedFixture['members']> {
  const parts = await fabric.environmentDefinition(workspaceId, id);
  delete parts['.platform'];
  return { parts };
}

/** How each kind's recipes are made through the API: its sample's ID and Fabric's exports of it, not yet sanitised. A recipe kind can't be added without one. */
const API_MAKERS: { [K in Recipe['kind']]: (fabric: LiveFabric, recipe: Extract<Recipe, { kind: K }>, made: Made) => Promise<{ id: string; members: CapturedFixture['members'] }> } = {
  dataflow: async (fabric, recipe, made) => {
    const ws = made.workspaceId;
    const name = sampleName(recipe);
    const item = await created(fabric, ws, 'Dataflow', name, await fabric.createDataflow(ws, name, recipe.parts?.(made)));
    if (recipe.update) {
      await fabric.updateDataflow(ws, item.id, recipe.update.parts(made));
    }
    return { id: item.id, members: await exportDataflow(fabric, ws, item.id) };
  },
  environment: async (fabric, recipe, made) => {
    const ws = made.workspaceId;
    const name = sampleName(recipe);
    const item = await created(fabric, ws, 'Environment', name, await fabric.createEnvironment(ws, name, recipe.parts));
    return { id: item.id, members: await exportEnvironment(fabric, ws, item.id) };
  },
  notebook: async (fabric, recipe, made) => {
    const ws = made.workspaceId;
    const name = sampleName(recipe);
    let state: NotebookState = { dependencies: {}, cells: recipe.cells };
    const first = renderNotebook(recipe.language, state);
    const item = await created(fabric, ws, 'Notebook', name, await fabric.createNotebook(ws, name, { [first.path]: first.text }));
    for (const step of recipe.steps) {
      state = applyStep(state, step, made);
      const next = renderNotebook(recipe.language, state);
      await fabric.updateNotebook(ws, item.id, { [next.path]: next.text });
    }
    return { id: item.id, members: await exportNotebook(fabric, ws, item.id) };
  },
};

/** Makes one recipe's sample through the API and returns Fabric's exports of it, not yet sanitised, and its ID. */
export function captureApi(fabric: LiveFabric, recipe: Recipe, made: Made): Promise<{ id: string; members: CapturedFixture['members'] }> {
  return (API_MAKERS[recipe.kind] as (fabric: LiveFabric, recipe: Recipe, made: Made) => Promise<{ id: string; members: CapturedFixture['members'] }>)(fabric, recipe, made);
}

/** Runs `work` on each item, `limit` at a time. */
export async function pool<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        await work(items[next++]);
      }
    }),
  );
}

/** Makes what the recipes refer to: two lakehouses in Dev (one with its SQL analytics endpoint), one in Test, an environment in Dev. */
export async function makeShared(fabric: LiveFabric, devId: string, testId: string): Promise<Made> {
  const lakehouse = async (workspaceId: string, name: string) => created(fabric, workspaceId, 'Lakehouse', name, await fabric.createLakehouse(workspaceId, name));
  const [main, other, elsewhere, environment, warehouse] = await Promise.all([
    lakehouse(devId, SHARED.main),
    lakehouse(devId, SHARED.other),
    lakehouse(testId, SHARED.otherWorkspace),
    fabric.createEnvironment(devId, SHARED.environment).then((item) => created(fabric, devId, 'Environment', SHARED.environment, item)),
    fabric.createWarehouse(devId, SHARED.warehouse).then((item) => created(fabric, devId, 'Warehouse', SHARED.warehouse, item)),
  ]);
  return {
    workspaceId: devId,
    otherWorkspaceId: testId,
    lakehouses: {
      main: { id: main.id, name: main.displayName },
      other: { id: other.id, name: other.displayName },
      otherWorkspace: { id: elsewhere.id, name: elsewhere.displayName },
    },
    endpointId: await fabric.sqlEndpoint(devId, main.id),
    environmentId: environment.id,
    environmentName: environment.displayName,
    warehouse: { id: warehouse.id, name: warehouse.displayName },
  };
}

/** What must not be left in a fixture: the workspaces' names, the account, the tenant ID, the prefix. */
export function forbiddenTexts(config: LiveConfig, workspaces: LiveWorkspaces, account: string, tenant: string): string[] {
  return [config.dev, config.test, config.prod, workspaces.dev.displayName, workspaces.test.displayName, workspaces.prod.displayName, account, tenant, PREFIX];
}

/** Sanitises captured samples: one per run of a runner, with what it made and what must not be left. */
export class FixtureSanitiser {
  private readonly ids: Map<string, IdRole>;
  private readonly names: Map<string, string>;
  private readonly forbidden: string[];

  /** `person`: the account's display name, which a portal run writes in its cell status. */
  constructor(config: LiveConfig, workspaces: LiveWorkspaces, made: Made, account: string, tenant: string, person = '') {
    this.ids = new Map<string, IdRole>([
      [workspaces.dev.id, 'workspace'],
      [workspaces.test.id, 'otherWorkspace'],
      [made.lakehouses.main.id, 'lakehouse'],
      [made.lakehouses.other.id, 'otherLakehouse'],
      [made.lakehouses.otherWorkspace.id, 'otherWorkspaceLakehouse'],
      [made.environmentId, 'environment'],
      [made.endpointId, 'endpoint'],
      [made.warehouse.id, 'warehouse'],
    ]);
    const all = [...RECIPES, ...PORTAL_RECIPES, ...PORTAL_RECIPES.map(apiTwin)];
    this.names = new Map([...Object.values(SHARED), ...all.map(sampleName)].map((n) => [n, neutral(n)]));
    if (person) {
      this.names.set(person, PERSON);
    }
    const forbidden = forbiddenTexts(config, workspaces, account, tenant);
    this.forbidden = person && person !== PERSON ? [...forbidden, person] : forbidden;
  }

  /**
   * The sample's members sanitised, its own item being `id`. Throws, saying what, if anything
   * identifying is left.
   */
  sanitise(id: string, members: CapturedFixture['members']): CapturedFixture['members'] {
    const sanitiser = new Sanitiser({
      ids: new Map([...this.ids, [id, 'item']]),
      numbered: volatileIds(members.ipynb ?? ''),
      names: this.names,
      forbidden: this.forbidden,
    });
    const clean = (text: string) => sanitiser.sanitise(text);
    const sanitised: CapturedFixture['members'] = Object.fromEntries(
      Object.entries(members).map(([key, value]) => [
        key,
        typeof value === 'string' ? clean(value) : Object.fromEntries(Object.entries(value).map(([p, t]) => [p, clean(t)])),
      ]),
    );
    const texts = Object.values(sanitised).flatMap((v) => (typeof v === 'string' ? [v] : [...Object.keys(v), ...Object.values(v)]));
    const problems = [...new Set(texts.flatMap((t) => sanitiser.problems(t)))];
    if (problems.length) {
      throw new Error(`after sanitising it still has ${problems.join(', ')}`);
    }
    return sanitised;
  }
}

/** The names fixtures use for what the runner made, for `describeRecipe`. */
export const DESCRIBED_NAMES = {
  main: neutral(SHARED.main),
  other: neutral(SHARED.other),
  otherWorkspace: neutral(SHARED.otherWorkspace),
  environment: neutral(SHARED.environment),
  warehouse: neutral(SHARED.warehouse),
} satisfies Record<LakehouseRef | 'environment' | 'warehouse', string>;

/** A captured fixture, ready to write; `runner`: when written by the portal runner. */
export const fixture = (recipe: Recipe, members: CapturedFixture['members'], runner?: 'portal'): CapturedFixture => ({
  name: recipe.name,
  kind: recipe.kind,
  madeBy: recipe.portal ? 'portal' : 'api',
  ...(runner ? { runner } : {}),
  recipe: describeRecipe(recipe, DESCRIBED_NAMES),
  members,
});

export type WriteStatus = Record<'new' | 'changed' | 'unchanged' | 'removed', string[]>;

/**
 * Writes the captured fixtures (a module only if its content changed), removes the generated
 * modules named in `drop` and those no recipe names, and rewrites the index if it changed.
 */
export function writeFixtures(captured: readonly CapturedFixture[], drop: readonly string[] = []): WriteStatus {
  fs.mkdirSync(FIXTURES_DIR, { recursive: true });
  const today = new Date().toISOString().slice(0, 10);
  const status: WriteStatus = { new: [], changed: [], unchanged: [], removed: [] };
  for (const fixture of [...captured].sort((a, b) => a.name.localeCompare(b.name))) {
    const file = path.join(FIXTURES_DIR, `${fixture.name}.ts`);
    const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
    const next = nextModule(fixture, existing, today);
    if (next !== existing) {
      fs.writeFileSync(file, next);
    }
    status[existing === undefined ? 'new' : next === existing ? 'unchanged' : 'changed'].push(fixture.name);
  }
  const dropped = new Set(drop);
  for (const file of fs.readdirSync(FIXTURES_DIR).filter((f) => f.endsWith('.ts') && !HAND_WRITTEN.has(f) && f !== 'index.ts')) {
    const name = file.slice(0, -'.ts'.length);
    if ((dropped.has(name) || !FIXTURE_NAMES.has(name)) && fs.readFileSync(path.join(FIXTURES_DIR, file), 'utf8').startsWith(GENERATED_HEADER)) {
      fs.rmSync(path.join(FIXTURES_DIR, file));
      status.removed.push(name);
    }
  }
  const present = [...FIXTURE_NAMES].filter((name) => fs.existsSync(path.join(FIXTURES_DIR, `${name}.ts`)));
  const index = renderIndex(present, PLACEHOLDER_IDS);
  const indexFile = path.join(FIXTURES_DIR, 'index.ts');
  if (!fs.existsSync(indexFile) || fs.readFileSync(indexFile, 'utf8') !== index) {
    fs.writeFileSync(indexFile, index);
  }
  return status;
}

/** Prints what `writeFixtures` did. */
export function printStatus(status: WriteStatus): void {
  for (const [what, list] of Object.entries(status)) {
    console.log(`${what[0].toUpperCase()}${what.slice(1)}: ${list.length ? list.join(', ') : 'none'}.`);
  }
  if (status.new.length || status.changed.length) {
    console.log('Review the fixtures with "git diff src/test/suite/fixtures/fabric", then run the unit tests.');
  }
}

/** Runs a runner's `main`, exiting with its code; an error ends it with its message. */
export function runMain(main: () => Promise<number>): void {
  main().then(
    (code) => process.exit(code),
    (err: Error) => {
      console.error(`\n${err.message}\n`);
      process.exit(1);
    },
  );
}
