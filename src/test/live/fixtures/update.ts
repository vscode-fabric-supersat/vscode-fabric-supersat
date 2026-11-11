// `npm run test:live-update-fixtures`: makes each recipe's sample in the live Dev workspace
// through Fabric's API, exports it in each format Fabric offers, sanitises it, and rewrites the
// generated fixture modules in src/test/suite/fixtures/fabric/. A plain Node script (no VS Code),
// with the live tests' variables and safety check (docs/development/tests.md, "Live Tests").
// Samples made in the portal are `npm run test:live-portal`'s (../portal/update.ts).
//
// A module is rewritten only when its content changes, so a run that finds Fabric's formats
// unchanged leaves no diff; when it does change one, review the `git diff` of the fixtures
// and run the unit tests again. A sample that fails, or whose sanitised text still has
// something identifying in it (see sanitise.ts), isn't written, and the run fails.
import { azureCliSignIn } from '../azureCli';
import { readLiveConfig } from '../config';
import { LiveFabric } from '../fabricRest';
import { checkWorkspaces, deleteLeftovers, deleteMade } from '../safety';
import { type CapturedFixture } from './module';
import { RECIPES } from './recipes';
import { captureApi, fixture, FixtureSanitiser, makeShared, pool, printStatus, runMain, writeFixtures } from './run';

/** Samples made at once. */
const CONCURRENCY = 4;

async function main(): Promise<number> {
  const config = readLiveConfig();
  const fabric = new LiveFabric(azureCliSignIn());
  const workspaces = await checkWorkspaces(fabric, config);
  await deleteLeftovers(fabric, workspaces);
  const [account, tenant] = await Promise.all([fabric.account(), fabric.tenant()]);
  console.log(`Making ${RECIPES.length} samples in "${config.dev}" (and a lakehouse in "${config.test}").`);

  const captured: CapturedFixture[] = [];
  const failed: string[] = [];
  try {
    const made = await makeShared(fabric, workspaces.dev.id, workspaces.test.id);
    const sanitiser = new FixtureSanitiser(config, workspaces, made, account, tenant);
    await pool(RECIPES, CONCURRENCY, async (recipe) => {
      try {
        const { id, members } = await captureApi(fabric, recipe, made);
        captured.push(fixture(recipe, sanitiser.sanitise(id, members)));
        console.log(`  Captured ${recipe.name}.`);
      } catch (err) {
        failed.push(`${recipe.name}: ${(err as Error).message}`);
        console.log(`  Failed ${recipe.name}: ${(err as Error).message}`);
      }
    });
  } finally {
    for (const ws of [workspaces.dev, workspaces.test]) {
      const result = await deleteMade(fabric, ws.id);
      failed.push(...result.failed.map((f) => `teardown in "${ws.displayName}": ${f}`));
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
