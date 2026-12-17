// `npm run test:live-export-manual`: exports the samples a person made by hand in the live Dev
// workspace (`MANUAL_RECIPES` in recipes.ts: what the portal runner doesn't drive), sanitises
// them, and writes their generated fixture modules in src/test/suite/fixtures/fabric/. A plain
// Node script (no VS Code), with the live tests' variables and safety check. It only reads:
// it makes and deletes nothing, so the items stay until the next live run deletes them.
//
// A sample that isn't in Dev is skipped (its module is kept as it is); one that fails, or
// whose sanitised text still has something identifying in it, isn't written, and the run fails.
import { azureCliSignIn } from '../azureCli';
import { readLiveConfig } from '../config';
import { LiveFabric } from '../fabricRest';
import { checkWorkspaces, PREFIX } from '../safety';
import { type CapturedFixture } from './module';
import { MANUAL_RECIPES, type ManualRecipe } from './recipes';
import { dataflowVolatileIds, type IdRole, Sanitiser } from './sanitise';
import { exportDataflow, forbiddenTexts, printStatus, runMain, writeFixtures } from './run';

const neutral = (name: string) => (name.startsWith(PREFIX) ? name.slice(PREFIX.length) : name);

/** The fixture of a manual sample, from its sanitised exports. */
export const manualFixture = (recipe: ManualRecipe, members: CapturedFixture['members']): CapturedFixture => ({
  name: recipe.name,
  kind: recipe.kind,
  madeBy: 'portal',
  runner: 'manual',
  recipe: recipe.steps,
  members,
});

async function main(): Promise<number> {
  const config = readLiveConfig();
  const fabric = new LiveFabric(azureCliSignIn());
  const workspaces = await checkWorkspaces(fabric, config);
  const [account, tenant] = await Promise.all([fabric.account(), fabric.tenant()]);
  const forbidden = forbiddenTexts(config, workspaces, account, tenant);
  const ws = workspaces.dev.id;

  const captured: CapturedFixture[] = [];
  const failed: string[] = [];
  for (const recipe of MANUAL_RECIPES) {
    try {
      const item = await fabric.item(ws, 'Dataflow', recipe.item);
      if (!item) {
        console.log(`  Skipped ${recipe.name}: no dataflow "${recipe.item}" in "${config.dev}".`);
        continue;
      }
      const ids = new Map<string, IdRole>([
        [ws, 'workspace'],
        [item.id, 'item'],
      ]);
      const names = new Map([[recipe.item, neutral(recipe.item)]]);
      for (const [role, ref] of Object.entries(recipe.refers)) {
        const found = await fabric.item(ws, ref.type, ref.name);
        if (!found) {
          throw new Error(`no ${ref.type.toLowerCase()} "${ref.name}" in "${config.dev}"`);
        }
        ids.set(found.id, role as IdRole);
        names.set(ref.name, neutral(ref.name));
      }
      const members = await exportDataflow(fabric, ws, item.id);
      const sanitiser = new Sanitiser({ ids, numbered: dataflowVolatileIds(members.parts?.['queryMetadata.json'] ?? ''), names, forbidden });
      const parts = Object.fromEntries(Object.entries(members.parts ?? {}).map(([p, t]) => [p, sanitiser.sanitise(t)]));
      const problems = [...new Set(Object.entries(parts).flatMap(([p, t]) => [...sanitiser.problems(p), ...sanitiser.problems(t)]))];
      if (problems.length) {
        throw new Error(`after sanitising it still has ${problems.join(', ')}`);
      }
      captured.push(manualFixture(recipe, { parts }));
      console.log(`  Captured ${recipe.name}.`);
    } catch (err) {
      failed.push(`${recipe.name}: ${(err as Error).message}`);
      console.log(`  Failed ${recipe.name}: ${(err as Error).message}`);
    }
  }

  printStatus(writeFixtures(captured));
  if (failed.length) {
    console.error(`\nFailed (nothing written for these):\n${failed.map((f) => `  ${f}`).join('\n')}\n`);
    return 1;
  }
  return 0;
}

if (require.main === module) {
  runMain(main);
}
