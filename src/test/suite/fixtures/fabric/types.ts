/**
 * The fixtures in this folder are generated: samples made in Fabric from a recipe and exported
 * by `npm run test:live-update-fixtures` (recipes in src/test/live/fixtures/recipes.ts), then
 * sanitised: every ID is a placeholder named for its role (`IDS` in index.ts), the live tests'
 * name prefix is removed, and times are fixed. Import them from `./fixtures/fabric`.
 * Only this file is written by hand.
 */

interface Fixture {
  /** How the sample was made: through Fabric's API, or in the Fabric portal. */
  madeBy: 'api' | 'portal';
  /** When Fabric's export of it last changed (YYYY-MM-DD). */
  changed: string;
  /** The steps that made it. */
  recipe: readonly string[];
}

/** A notebook: its Git-format file (the member named for its extension) and its `.ipynb`, as Fabric exports them. */
export interface NotebookFixture extends Fixture {
  py?: string;
  sql?: string;
  scala?: string;
  r?: string;
  ipynb: string;
}

/** An environment: its definition parts by path (`.platform` left out), as Fabric exports them. */
export interface EnvironmentFixture extends Fixture {
  parts: Readonly<Record<string, string>>;
}

/** A dataflow: its definition parts by path (`queryMetadata.json`, `mashup.pq`; `.platform` left out), as Fabric exports them. */
export interface DataflowFixture extends Fixture {
  parts: Readonly<Record<string, string>>;
}
