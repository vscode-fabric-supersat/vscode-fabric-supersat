// `npm run test:live-portal`: makes each portal recipe's sample in the live Dev workspace by
// driving the Fabric portal (portal.ts), exports it through the API, sanitises it and rewrites
// its generated fixture module in src/test/suite/fixtures/fabric/, as
// `npm run test:live-update-fixtures` (../fixtures/update.ts) does for API-made samples. A
// plain Node script (no VS Code), with the live tests' variables and safety check, and the
// portal's own (docs/development/tests.md, "Live Tests").
//
// Each portal recipe is also made through the API as its twin (`apiTwin`), and the run reports
// how the two exports differ (.vscode-test/live-portal/report.md). A twin is kept as a fixture
// of its own when its Git-format file (or an environment part) differs from the portal's: its
// `.ipynb` always does (the API's is lean), which the report shows.
//
// The portal saves changes by itself, so the runner waits for each sample in Fabric's exports:
// until its `.ipynb` has the recipe's cells, attachments and (after a run) every code cell's
// output (each run finished), then until two exports in a row are the same. A cell whose text is wrong in two
// exports in a row (a key typed into the wrong cell) fails at once, rather than after the
// wait. A recipe that fails in the portal is made again, once, from the start.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { azureCliSignIn } from '../azureCli';
import { readLiveConfig, readPortalConfig } from '../config';
import { LiveFabric } from '../fabricRest';
import { type CapturedFixture } from '../fixtures/module';
import { apiTwin, type Cell, type Language, LANGUAGES, type Made, type NotebookRecipe, PORTAL_RECIPES, type Recipe, RECIPES } from '../fixtures/recipes';
import { captureApi, exportEnvironment, exportNotebook, fixture, FixtureSanitiser, makeShared, printStatus, runMain, sampleName, writeFixtures } from '../fixtures/run';
import { checkWorkspaces, deleteLeftovers, deleteMade, type LiveWorkspaces } from '../safety';
import { sleep, waitFor } from '../waitFor';
import { compareExports, keepTwin, reportSection } from './compare';
import { CATALOG_TYPES, FabricPortal, PortalError, PortalSignInError } from './portal';

/** .vscode-test/live-portal, from out/test/live/portal: the report and screenshots (git-ignored). */
const OUT = path.resolve(__dirname, '../../../../.vscode-test/live-portal');
/** How long a run may take, a Spark session's start included. */
const RUN_TIMEOUT_MS = 10 * 60_000;
/** How long the portal may take to save a change. */
const SAVE_TIMEOUT_MS = 2 * 60_000;

/** What a notebook's `.ipynb` export has once the portal has saved the whole recipe. */
interface Expected {
  /** Each cell: its type, and its source (`undefined`: Fabric's welcome cell, any text). */
  cells: { markdown: boolean; source?: string }[];
  /** IDs its header must have (attachments). */
  ids: string[];
  /** Every code cell has run. */
  ran: boolean;
}

function expected(recipe: NotebookRecipe, made: Made): Expected {
  const cells: Cell[] = [...recipe.cells];
  const ids: string[] = [];
  let ran = false;
  for (const step of recipe.steps) {
    switch (step.do) {
      case 'addCells':
        cells.push(...step.cells);
        break;
      case 'attachDefaultLakehouse':
      case 'attachOtherLakehouse':
        ids.push(made.lakehouses[step.lakehouse].id);
        break;
      case 'attachEnvironment':
        ids.push(made.environmentId);
        break;
      case 'attachEndpoint':
        ids.push(made.endpointId);
        break;
      case 'run':
        ran = true;
        break;
      default:
        throw new Error(`the portal runner can't do "${step.do}"`);
    }
  }
  return { cells: cells.map((c) => ({ markdown: Boolean(c.markdown), ...(c.welcome ? {} : { source: c.source }) })), ids, ran };
}

/** What the export still lacks of `want` (empty when it has everything), and whether a cell has the wrong text (with every cell there). */
function missing(ipynb: string, want: Expected): { lacks: string[]; wrongText: boolean } {
  const notebook = JSON.parse(ipynb) as {
    cells: {
      cell_type: string;
      source: string[] | string;
      execution_count?: number | null;
      outputs?: { output_type?: string; ename?: string; evalue?: string; data?: Record<string, unknown> }[];
    }[];
  };
  // A run that failed won't get better by waiting (e.g. the capacity refusing another session).
  const error = notebook.cells.flatMap((c) => c.outputs ?? []).find((o) => o.output_type === 'error');
  if (want.ran && error) {
    throw new RunError(`the run failed: ${error.ename ?? ''}: ${(error.evalue ?? '').slice(0, 300)}`);
  }
  const lacks: string[] = [];
  let wrongText = false;
  if (notebook.cells.length !== want.cells.length) {
    lacks.push(`${want.cells.length} cells (it has ${notebook.cells.length})`);
  } else {
    want.cells.forEach((cell, i) => {
      const got = notebook.cells[i];
      const source = Array.isArray(got.source) ? got.source.join('') : got.source;
      if ((got.cell_type === 'markdown') !== cell.markdown || (cell.source !== undefined && source !== cell.source)) {
        wrongText ||= (got.cell_type === 'markdown') === cell.markdown;
        lacks.push(`cell ${i + 1}: ${cell.markdown ? 'markdown' : 'code'} ${JSON.stringify(cell.source ?? '(welcome)')} (it has ${got.cell_type} ${JSON.stringify(source)})`);
      }
      if (want.ran && got.cell_type === 'code') {
        // Each run's statement-meta output says how far it got: the portal saves the run's count
        // and a "session_starting" one before the run ends (seen 2026-12-16).
        const states = (got.outputs ?? []).flatMap((o) =>
          Object.entries(o.data ?? {})
            .filter(([type]) => type.endsWith('statement-meta+json'))
            .map(([, meta]) => (meta as { normalized_state?: string }).normalized_state),
        );
        const unfinished = states.find((state) => state !== 'finished');
        if (got.execution_count === null || got.execution_count === undefined || !states.length) {
          lacks.push(`cell ${i + 1}'s run`);
        } else if (unfinished !== undefined) {
          lacks.push(`cell ${i + 1}'s run to finish (it is ${unfinished})`);
        }
      }
    });
  }
  lacks.push(...want.ids.filter((id) => !ipynb.includes(id)).map((id) => `attached ${id}`));
  return { lacks, wrongText };
}

class RunError extends Error {}
/** A cell the portal saved with other text than was typed: waiting won't change it. */
class WrongTextError extends Error {}

/**
 * Waits until Fabric's export is the language's (its Git-format file and kernel), then until it
 * stops changing: the portal saves a switch in steps (the kernel first; Fabric's first cell's
 * new text, when it rewrites it, after), and opening the notebook again in between loses the rest.
 */
async function languageSaved(fabric: LiveFabric, workspaceId: string, id: string, language: Language): Promise<void> {
  const info = LANGUAGES[language];
  const kernel = Object.entries(info.kernel).map(([key, value]) => `"${key}": "${value}"`);
  await waitFor(
    async () => {
      const text = (await exportNotebook(fabric, workspaceId, id))[info.extension];
      return text !== undefined && kernel.every((k) => text.includes(k));
    },
    { what: `the notebook to be saved as ${info.label}`, timeoutMs: SAVE_TIMEOUT_MS, intervalMs: 3000 },
  );
  await stable(fabric, workspaceId, id, 3);
}

/** Waits until `times` exports in a row, 5 s apart, are the same; returns the last. */
async function stable(fabric: LiveFabric, workspaceId: string, id: string, times: number): Promise<CapturedFixture['members']> {
  let previous = JSON.stringify(await exportNotebook(fabric, workspaceId, id));
  let same = 1;
  return waitFor(
    async () => {
      await sleep(5000);
      const next = await exportNotebook(fabric, workspaceId, id);
      const text = JSON.stringify(next);
      same = text === previous ? same + 1 : 1;
      previous = text;
      return same >= times && next;
    },
    { what: 'the notebook to stop changing', timeoutMs: SAVE_TIMEOUT_MS, intervalMs: 0 },
  );
}

/**
 * Waits until the notebook's export has everything the recipe made, and has stopped changing.
 * Fails at once if a run failed, or if a cell has the wrong text in two exports in a row.
 */
async function saved(fabric: LiveFabric, workspaceId: string, id: string, want: Expected): Promise<CapturedFixture['members']> {
  let lacks: string[] = [];
  let failed: Error | undefined;
  let previous: string | undefined;
  await waitFor(
    async () => {
      const { ipynb } = await exportNotebook(fabric, workspaceId, id);
      try {
        const result = missing(ipynb!, want);
        lacks = result.lacks;
        if (result.wrongText && ipynb === previous) {
          failed = new WrongTextError(`a cell has other text than was typed, in two exports in a row: ${lacks.join('; ')}`);
          return true;
        }
      } catch (err) {
        if (err instanceof RunError) {
          failed = err;
          return true;
        }
        throw err;
      }
      previous = ipynb;
      return lacks.length === 0;
    },
    { what: 'the portal to save the notebook', timeoutMs: want.ran ? RUN_TIMEOUT_MS : SAVE_TIMEOUT_MS, intervalMs: 5000 },
  ).catch((err: Error) => {
    throw new Error(`${err.message}; its export still lacks: ${lacks.join('; ')}`);
  });
  if (failed) {
    throw failed;
  }
  return stable(fabric, workspaceId, id, 2);
}

/** Each recipe kind's Fabric item type, to find a sample left by a failed attempt. */
const RECIPE_TYPES: Readonly<Record<Recipe['kind'], string>> = { notebook: 'Notebook', environment: 'Environment', dataflow: 'Dataflow' };

/** Makes one portal recipe's sample in the portal; returns its ID and exports, not yet sanitised. */
async function capturePortal(portal: FabricPortal, fabric: LiveFabric, recipe: Recipe, made: Made, workspaces: LiveWorkspaces): Promise<{ id: string; members: CapturedFixture['members'] }> {
  const ws = workspaces.dev;
  const name = sampleName(recipe);
  if (recipe.kind === 'environment') {
    const id = await portal.createEnvironment(ws.id, name);
    await portal.leave(ws.id);
    return { id, members: await exportEnvironment(fabric, ws.id, id) };
  }
  if (recipe.kind === 'dataflow') {
    throw new Error(`${recipe.name}: the portal runner doesn't make dataflows yet.`);
  }
  const want = expected(recipe, made);
  const id = await portal.createNotebook(ws.id, name);
  if (recipe.language !== 'pyspark') {
    await portal.setLanguage(recipe.language);
    await languageSaved(fabric, ws.id, id, recipe.language);
    await portal.reopen();
  }
  await portal.setCells(recipe.cells);
  // Saved before anything else is done to it, so a typing problem shows here, not after a run.
  await saved(fabric, ws.id, id, { cells: want.cells.slice(0, recipe.cells.length), ids: [], ran: false });
  const workspaceOf = (ref: keyof Made['lakehouses']) => (ref === 'otherWorkspace' ? workspaces.test.displayName : ws.displayName);
  for (const step of recipe.steps) {
    switch (step.do) {
      case 'attachDefaultLakehouse':
      case 'attachOtherLakehouse':
        await portal.addDataItem(made.lakehouses[step.lakehouse].name, CATALOG_TYPES.lakehouse, workspaceOf(step.lakehouse));
        break;
      case 'attachEndpoint':
        await portal.addDataItem(made.lakehouses.main.name, CATALOG_TYPES.endpoint, ws.displayName);
        break;
      case 'attachEnvironment':
        await portal.setEnvironment(made.environmentName, ws.displayName);
        break;
      case 'addCells':
        await portal.addCells(step.cells);
        break;
      case 'run':
        await portal.runAll();
        break;
      default:
        throw new Error(`the portal runner can't do "${step.do}"`);
    }
  }
  const members = await saved(fabric, ws.id, id, want);
  await portal.leave(ws.id);
  return { id, members };
}

/**
 * `capturePortal`, made again once from the start if it fails (the portal's typing and
 * sessions fail now and then): what the failed attempt made is deleted first, and the portal
 * waits for Fabric to free its name (`createNamed` in portal.ts).
 */
async function captureWithRetry(portal: FabricPortal, fabric: LiveFabric, recipe: Recipe, made: Made, workspaces: LiveWorkspaces): ReturnType<typeof capturePortal> {
  try {
    return await capturePortal(portal, fabric, recipe, made, workspaces);
  } catch (err) {
    if (err instanceof PortalSignInError) {
      throw err;
    }
    const shot = err instanceof PortalError ? '' : ` (screenshot: ${await portal.screenshot(recipe.name)})`;
    console.log(`  ${recipe.name} failed in the portal, so it's made again: ${(err as Error).message}${shot}`);
    await portal.leave(workspaces.dev.id);
    const type = RECIPE_TYPES[recipe.kind];
    const left = await fabric.item(workspaces.dev.id, type, sampleName(recipe));
    if (left) {
      await fabric.deleteItem(workspaces.dev.id, left.id);
    }
    return capturePortal(portal, fabric, recipe, made, workspaces);
  }
}

async function main(): Promise<number> {
  const config = readLiveConfig();
  const portalConfig = readPortalConfig(os.homedir());
  const recipes = PORTAL_RECIPES.filter((r) => !portalConfig.only.length || portalConfig.only.includes(r.name));
  const unknown = portalConfig.only.filter((n) => !PORTAL_RECIPES.some((r) => r.name === n));
  if (unknown.length) {
    throw new Error(`No portal recipe is named ${unknown.join(', ')}.`);
  }
  const fabric = new LiveFabric(azureCliSignIn());
  const workspaces = await checkWorkspaces(fabric, config);
  await deleteLeftovers(fabric, workspaces);
  const [account, tenant, person] = await Promise.all([fabric.account(), fabric.tenant(), fabric.displayName()]);
  const portal = await FabricPortal.open({
    stateFile: portalConfig.stateFile,
    screenshotDir: OUT,
    headed: portalConfig.headed,
    user: portalConfig.user,
    password: portalConfig.password,
  });
  console.log(`Making ${recipes.length} samples in the portal in "${config.dev}", each also through the API.`);

  const apiNames = new Set(RECIPES.map((r) => r.name));
  const captured: CapturedFixture[] = [];
  const drop: string[] = [];
  const report: string[] = [];
  const failed: string[] = [];
  try {
    const made = await makeShared(fabric, workspaces.dev.id, workspaces.test.id);
    const sanitiser = new FixtureSanitiser(config, workspaces, made, account, tenant, person);
    for (const recipe of recipes) {
      try {
        const fromPortal = await captureWithRetry(portal, fabric, recipe, made, workspaces);
        const portalMembers = sanitiser.sanitise(fromPortal.id, fromPortal.members);
        const twin = apiTwin(recipe);
        const fromApi = await captureApi(fabric, twin, made);
        const apiMembers = sanitiser.sanitise(fromApi.id, fromApi.members);
        const differences = compareExports(portalMembers, apiMembers);
        // A twin that is one of the API runner's own recipes is that runner's to write.
        const keep = keepTwin(differences) && !apiNames.has(twin.name);
        captured.push(fixture(recipe, portalMembers, 'portal'));
        if (keep) {
          captured.push(fixture(twin, apiMembers, 'portal'));
        } else if (!apiNames.has(twin.name)) {
          drop.push(twin.name);
        }
        report.push(reportSection(recipe.name, twin.name, differences, keep));
        const summary = differences.map((d) => `${d.member} ${d.status}`).join(', ');
        console.log(`  Captured ${recipe.name} (vs API: ${summary}).`);
      } catch (err) {
        if (err instanceof PortalSignInError) {
          failed.push(`${recipe.name} and every recipe after it: ${err.message}`);
          console.log(`  Stopped at ${recipe.name}: ${err.message}`);
          break;
        }
        const shot = err instanceof PortalError ? '' : ` (screenshot: ${await portal.screenshot(recipe.name)})`;
        failed.push(`${recipe.name}: ${(err as Error).message}${shot}`);
        console.log(`  Failed ${recipe.name}: ${(err as Error).message}${shot}`);
        await portal.leave(workspaces.dev.id);
      }
    }
  } finally {
    await portal.close();
    for (const ws of [workspaces.dev, workspaces.test]) {
      const result = await deleteMade(fabric, ws.id);
      failed.push(...result.failed.map((f) => `teardown in "${ws.displayName}": ${f}`));
    }
  }

  printStatus(writeFixtures(captured, drop));
  fs.mkdirSync(OUT, { recursive: true });
  const reportFile = path.join(OUT, 'report.md');
  fs.writeFileSync(reportFile, [`# Portal vs API exports (${new Date().toISOString().slice(0, 10)})`, '', ...report].join('\n'));
  console.log(`How each portal sample differs from its API twin: ${reportFile}`);
  if (failed.length) {
    console.error(`\nFailed (nothing written for these):\n${failed.map((f) => `  ${f}`).join('\n')}\n`);
    return 1;
  }
  return 0;
}

if (require.main === module) {
  runMain(main);
}
