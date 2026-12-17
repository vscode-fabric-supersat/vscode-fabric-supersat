// Shared by the fixture runner (no `vscode`, no Node): the recipes that make each fixture's
// sample in Fabric, and the Git-format files they send. See update.ts.
//
// A recipe is what someone would do to a notebook (create it, attach, detach, add cells),
// written as data. The runner makes it through the API, one request per step, then records
// what Fabric exports, which is the fixture; what the recipe sends is only the input. So
// the input is written here by a small writer of its own, never by the extension's
// (src/notebooks/format.ts), which the fixtures test.
//
// Names are `<LANGUAGE>_<MADE_BY>_<CONTENT>`: only combinations the converter or commands
// treat differently. Runs, outputs and cell magics need the portal: running a notebook
// through the API doesn't change its exports. So `PORTAL_RECIPES` are made in the Fabric
// portal by `npm run test:live-portal` (src/test/live/portal/), each also made through the
// API as its twin (`apiTwin`), so the run can report how the two exports differ.

import { numberedPlaceholder } from './sanitise';
import { PREFIX } from '../safety';

export type Language = 'pyspark' | 'python3.11' | 'python3.12' | 'sparksql' | 'scala' | 'sparkr' | 'tsql';

export interface Cell {
  markdown?: true;
  /**
   * Fabric's own first cell in a notebook made in the portal (`WELCOME`), left as it is.
   * Its API twin sends the same text (`welcomeText`).
   */
  welcome?: true;
  source: string;
}

/** Lakehouses the runner makes for every recipe: two in Dev, one in Test (another workspace). */
export type LakehouseRef = 'main' | 'other' | 'otherWorkspace';

export type NotebookStep =
  | { do: 'attachDefaultLakehouse'; lakehouse: LakehouseRef }
  | { do: 'attachOtherLakehouse'; lakehouse: LakehouseRef }
  | { do: 'removeLakehouses' }
  | { do: 'attachEnvironment' }
  | { do: 'detachEnvironment' }
  /** The main lakehouse's SQL analytics endpoint. */
  | { do: 'attachEndpoint' }
  | { do: 'addCells'; cells: Cell[] }
  /** Run all cells, in the portal (an API twin leaves it out: a run through the API doesn't change the exports). */
  | { do: 'run' };

export interface NotebookRecipe {
  kind: 'notebook';
  name: string;
  /** Made in the portal (`npm run test:live-portal`); else through the API. */
  portal?: true;
  language: Language;
  /** The cells it's created with. */
  cells: Cell[];
  /** Each step is one update of the notebook in Fabric, after it's created. */
  steps: NotebookStep[];
}

export interface EnvironmentRecipe {
  kind: 'environment';
  name: string;
  /** Made in the portal (`npm run test:live-portal`); else through the API. */
  portal?: true;
  /** The definition parts it's created with; none: as Fabric makes a new environment. */
  parts?: Record<string, string>;
}

/**
 * A dataflow (Dataflow Gen2 with CI/CD support): its definition parts are text the recipe
 * writes, with the IDs of what the runner made (`Made`), so they're functions of it.
 */
export interface DataflowRecipe {
  kind: 'dataflow';
  name: string;
  /** Made in the portal (`npm run test:live-portal`); else through the API. */
  portal?: true;
  /** What it's made with, for a person (its fixture's recipe). */
  about: string;
  /** The definition parts it's created with; none: as Fabric makes a new dataflow. */
  parts?: (made: Made) => Record<string, string>;
  /** Then its whole definition replaced by these (one update), if given. */
  update?: { about: string; parts: (made: Made) => Record<string, string> };
}

export type Recipe = NotebookRecipe | EnvironmentRecipe | DataflowRecipe;

/** What the runner made for the recipes to refer to: IDs and names, as Fabric gave them. */
export interface Made {
  workspaceId: string;
  otherWorkspaceId: string;
  lakehouses: Record<LakehouseRef, { id: string; name: string }>;
  endpointId: string;
  environmentId: string;
  environmentName: string;
  /** A warehouse in Dev, for dataflows to refer to. */
  warehouse: { id: string; name: string };
}

interface LanguageInfo {
  label: string;
  /** The Git-format file's extension, and its member's name in the fixture. */
  extension: 'py' | 'sql' | 'scala' | 'r';
  comment: string;
  kernel: Record<string, string>;
  cellLanguage: string;
  group: string;
}

const SPARK = { name: 'synapse_pyspark' };
export const LANGUAGES: Readonly<Record<Language, LanguageInfo>> = {
  pyspark: { label: 'PySpark', extension: 'py', comment: '#', kernel: SPARK, cellLanguage: 'python', group: 'synapse_pyspark' },
  'python3.11': {
    label: 'Python 3.11',
    extension: 'py',
    comment: '#',
    kernel: { name: 'jupyter', jupyter_kernel_name: 'python3.11' },
    cellLanguage: 'python',
    group: 'jupyter_python',
  },
  'python3.12': {
    label: 'Python 3.12',
    extension: 'py',
    comment: '#',
    kernel: { name: 'jupyter', jupyter_kernel_name: 'python3.12' },
    cellLanguage: 'python',
    group: 'jupyter_python',
  },
  sparksql: { label: 'Spark SQL', extension: 'sql', comment: '--', kernel: SPARK, cellLanguage: 'sparksql', group: 'synapse_pyspark' },
  scala: { label: 'Scala', extension: 'scala', comment: '//', kernel: SPARK, cellLanguage: 'scala', group: 'synapse_pyspark' },
  sparkr: { label: 'SparkR', extension: 'r', comment: '#', kernel: SPARK, cellLanguage: 'r', group: 'synapse_pyspark' },
  tsql: { label: 'T-SQL', extension: 'sql', comment: '--', kernel: { name: 'sqldatawarehouse' }, cellLanguage: 'sql', group: 'sqldatawarehouse' },
};

const code = (source: string): Cell => ({ source });
const markdown = (source: string): Cell => ({ markdown: true, source });
/** Fabric's first cell in a notebook made in the portal, left as it is. */
export const WELCOME: Cell = { welcome: true, source: '' };

/** The text of Fabric's first cell in a new notebook made in the portal (`WELCOME`). */
export function welcomeText(language: Language): string {
  const c = LANGUAGES[language].comment;
  return `${c} Welcome to your new notebook\n${c} Type here in the cell editor to add code!\n`;
}

/** Cells the converter treats differently: markdown with blank lines, an empty code cell, code ending in a newline. */
const CELL_KINDS: Cell[] = [markdown('# Title\n\nA paragraph.\n\n- a list item'), code(''), code('x = 1\n'), code('print(x)')];

const notebook = (name: string, language: Language, cells: Cell[], ...steps: NotebookStep[]): NotebookRecipe => ({ kind: 'notebook', name, language, cells, steps });

/** A Spark compute setting as Fabric gives a new environment (runtime 1.3, so it differs from the default). */
const SPARK_SETTINGS = `enable_native_execution_engine: true
driver_cores: 4
driver_memory: 28g
executor_cores: 4
executor_memory: 28g
dynamic_executor_allocation:
  enabled: false
  min_executors: 1
  max_executors: 1
spark_conf:
  spark.sql.shuffle.partitions: '16'
runtime_version: 1.3
`;

/**
 * A dataflow's parts that refer to the runner's lakehouse and warehouse by ID, as a dataflow
 * made in the portal would: a number parameter (`rows`), a query reading the main lakehouse's
 * `sales` table, and one navigating to the warehouse; the first two in a query group.
 * `queryMetadata.json` sends every key, defaults included, to show which ones Fabric keeps.
 */
function dataflowParts(made: Made, rows: number): Record<string, string> {
  // Placeholder-shaped already, so sanitising keeps them.
  const group = numberedPlaceholder('query', 1);
  const query = (n: number) => numberedPlaceholder('query', n + 1);
  const metadata = {
    formatVersion: '202502',
    computeEngineSettings: { allowFastCopy: true },
    name: 'References',
    queryGroups: [{ id: group, name: 'Inputs', description: '', parentId: null, order: 0 }],
    documentLocale: 'en-US',
    gatewayObjectId: null,
    queriesMetadata: {
      Rows: { queryId: query(1), queryName: 'Rows', queryGroupId: group, isHidden: false, loadEnabled: false },
      Sales: { queryId: query(2), queryName: 'Sales', queryGroupId: group, isHidden: false, loadEnabled: true },
      Warehouse: { queryId: query(3), queryName: 'Warehouse', queryGroupId: null, isHidden: false, loadEnabled: false },
    },
    connections: [],
    fastCombine: false,
    allowNativeQueries: true,
    skipAutomaticTypeAndHeaderDetection: false,
    parametric: false,
  };
  const mashup = [
    'section Section1;',
    `shared Rows = ${rows} meta [IsParameterQuery = true, IsParameterQueryRequired = true, Type = type number];`,
    'shared Sales = let',
    '  Source = Lakehouse.Contents([]),',
    `  #"Navigation 1" = Source{[workspaceId = "${made.workspaceId}"]}[Data],`,
    `  #"Navigation 2" = #"Navigation 1"{[lakehouseId = "${made.lakehouses.main.id}"]}[Data],`,
    '  #"Navigation 3" = #"Navigation 2"{[Id = "sales", ItemKind = "Table"]}[Data],',
    '  #"Kept first rows" = Table.FirstN(#"Navigation 3", Rows)',
    'in',
    '  #"Kept first rows";',
    'shared Warehouse = let',
    '  Source = Fabric.Warehouse([]),',
    `  #"Navigation 1" = Source{[workspaceId = "${made.workspaceId}"]}[Data],`,
    `  #"Navigation 2" = #"Navigation 1"{[warehouseId = "${made.warehouse.id}"]}[Data]`,
    'in',
    '  #"Navigation 2";',
    '',
  ].join('\n');
  return { 'queryMetadata.json': `${JSON.stringify(metadata, undefined, 2)}\n`, 'mashup.pq': mashup };
}

/**
 * A dataflow with a lakehouse and a warehouse data destination, as Microsoft's Data destinations
 * page writes a destination: a hidden `<Query>_DataDestination` query navigating to the table,
 * and a `DataDestinations` attribute on the query pointing at it. The page shows only a
 * lakehouse; the warehouse one follows it with `Fabric.Warehouse` (the portal-made
 * DATAFLOW_PORTAL_DESTINATIONS shows what the portal writes).
 */
function destinationParts(made: Made): Record<string, string> {
  const query = (n: number) => numberedPlaceholder('query', n);
  const metadata = {
    formatVersion: '202502',
    name: 'Destinations',
    queriesMetadata: {
      Orders: { queryId: query(1), queryName: 'Orders' },
      Orders_DataDestination: { queryId: query(2), queryName: 'Orders_DataDestination', isHidden: true, loadEnabled: false },
      Regions: { queryId: query(3), queryName: 'Regions' },
      Regions_DataDestination: { queryId: query(4), queryName: 'Regions_DataDestination', isHidden: true, loadEnabled: false },
    },
  };
  const destination = (target: string) =>
    `[DataDestinations = {[Definition = [Kind = "Reference", QueryName = "${target}_DataDestination", IsNewTarget = true], Settings = [Kind = "Automatic", TypeSettings = [Kind = "Table"]]]}]`;
  const mashup = [
    'section Section1;',
    destination('Orders'),
    'shared Orders = #table({"Id", "Name"}, {{1, "a"}, {2, "b"}});',
    'shared Orders_DataDestination = let',
    '  Pattern = Lakehouse.Contents([CreateNavigationProperties = false, EnableFolding = false]),',
    `  Navigation_1 = Pattern{[workspaceId = "${made.workspaceId}"]}[Data],`,
    `  Navigation_2 = Navigation_1{[lakehouseId = "${made.lakehouses.main.id}"]}[Data],`,
    '  TableNavigation = Navigation_2{[Id = "orders", ItemKind = "Table"]}?[Data]?',
    'in',
    '  TableNavigation;',
    destination('Regions'),
    'shared Regions = #table({"Id", "Region"}, {{1, "North"}});',
    'shared Regions_DataDestination = let',
    '  Pattern = Fabric.Warehouse([CreateNavigationProperties = false]),',
    `  Navigation_1 = Pattern{[workspaceId = "${made.workspaceId}"]}[Data],`,
    `  Navigation_2 = Navigation_1{[warehouseId = "${made.warehouse.id}"]}[Data],`,
    '  TableNavigation = Navigation_2{[Schema = "dbo", Item = "regions"]}?[Data]?',
    'in',
    '  TableNavigation;',
    '',
  ].join('\n');
  return { 'queryMetadata.json': `${JSON.stringify(metadata, undefined, 2)}\n`, 'mashup.pq': mashup };
}

export const RECIPES: readonly Recipe[] = [
  // Every language, one code cell, nothing attached.
  notebook('PYSPARK_API_ONE_CELL', 'pyspark', [code('print("hi")')]),
  notebook('PYTHON_API_ONE_CELL', 'python3.12', [code('print("hi")')]),
  notebook('PYTHON311_API_ONE_CELL', 'python3.11', [code('print("hi")')]),
  notebook('SPARKSQL_API_ONE_CELL', 'sparksql', [code('SELECT 1 AS one')]),
  notebook('SCALA_API_ONE_CELL', 'scala', [code('println("hi")')]),
  notebook('SPARKR_API_ONE_CELL', 'sparkr', [code('print("hi")')]),
  notebook('TSQL_API_ONE_CELL', 'tsql', [code('SELECT 1 AS one')]),
  // Cells.
  notebook('PYSPARK_API_CELLS', 'pyspark', CELL_KINDS),
  notebook('PYTHON_API_CELLS', 'python3.12', CELL_KINDS),
  // A new notebook as Create New Fabric Notebook uploads it: one empty cell.
  notebook('PYSPARK_API_EMPTY_CELL', 'pyspark', [code('')]),
  notebook('PYTHON_API_EMPTY_CELL', 'python3.12', [code('')]),
  notebook('TSQL_API_EMPTY_CELL', 'tsql', [code('')]),
  // Headers.
  notebook('PYSPARK_API_DEFAULT_LAKEHOUSE', 'pyspark', [code('print("hi")')], { do: 'attachDefaultLakehouse', lakehouse: 'main' }),
  notebook('PYTHON_API_DEFAULT_LAKEHOUSE', 'python3.12', [code('print("hi")')], { do: 'attachDefaultLakehouse', lakehouse: 'main' }),
  notebook(
    'PYSPARK_API_OTHER_LAKEHOUSES',
    'pyspark',
    [code('print("hi")')],
    { do: 'attachOtherLakehouse', lakehouse: 'main' },
    { do: 'attachOtherLakehouse', lakehouse: 'other' },
  ),
  notebook(
    'PYSPARK_API_LAKEHOUSES_REMOVED',
    'pyspark',
    [code('print("hi")')],
    { do: 'attachDefaultLakehouse', lakehouse: 'main' },
    { do: 'removeLakehouses' },
  ),
  notebook('PYSPARK_API_OTHER_WORKSPACE_LAKEHOUSE', 'pyspark', [code('print("hi")')], { do: 'attachDefaultLakehouse', lakehouse: 'otherWorkspace' }),
  notebook('PYSPARK_API_ENVIRONMENT', 'pyspark', [code('print("hi")')], { do: 'attachEnvironment' }),
  notebook('PYSPARK_API_ENVIRONMENT_DETACHED', 'pyspark', [code('print("hi")')], { do: 'attachEnvironment' }, { do: 'detachEnvironment' }),
  notebook(
    'PYSPARK_API_LAKEHOUSE_ENVIRONMENT',
    'pyspark',
    [code('print("hi")')],
    { do: 'attachDefaultLakehouse', lakehouse: 'main' },
    { do: 'attachOtherLakehouse', lakehouse: 'other' },
    { do: 'attachEnvironment' },
  ),
  notebook('TSQL_API_ENDPOINT', 'tsql', [code('SELECT 1 AS one')], { do: 'attachEndpoint' }),
  notebook(
    'SCALA_API_LAKEHOUSE_ENDPOINT',
    'scala',
    [markdown('# Title'), code('println("hi")')],
    { do: 'attachDefaultLakehouse', lakehouse: 'main' },
    { do: 'attachEndpoint' },
  ),
  // Environments.
  { kind: 'environment', name: 'ENVIRONMENT_API_DEFAULT' },
  { kind: 'environment', name: 'ENVIRONMENT_API_SPARK_SETTINGS', parts: { 'Setting/Sparkcompute.yml': SPARK_SETTINGS } },
  {
    kind: 'environment',
    name: 'ENVIRONMENT_API_PUBLIC_LIBRARY',
    parts: { 'Libraries/PublicLibraries/environment.yml': 'dependencies:\n  - pip:\n      - pyyaml==6.0.2\n' },
  },
  {
    kind: 'environment',
    name: 'ENVIRONMENT_API_CUSTOM_LIBRARY',
    parts: { 'Libraries/CustomLibraries/custom.py': 'def greet(name):\n    return f"Hello, {name}!"\n' },
  },
  // Dataflows.
  { kind: 'dataflow', name: 'DATAFLOW_API_BLANK', about: 'no definition' },
  {
    kind: 'dataflow',
    name: 'DATAFLOW_API_REFERENCES',
    about: 'a parameter and a lakehouse query in a query group, and a warehouse query; every queryMetadata.json key sent, defaults included',
    parts: (made) => dataflowParts(made, 5),
  },
  {
    kind: 'dataflow',
    name: 'DATAFLOW_API_DESTINATIONS',
    about: 'a lakehouse destination as Microsoft documents it, and a warehouse destination in the same form',
    parts: (made) => destinationParts(made),
  },
  {
    kind: 'dataflow',
    name: 'DATAFLOW_API_UPDATED',
    about: 'the queries of DATAFLOW_API_REFERENCES',
    parts: (made) => dataflowParts(made, 5),
    update: { about: 'the parameter changed from 5 to 7', parts: (made) => dataflowParts(made, 7) },
  },
];

const portalNotebook = (name: string, language: Language, cells: Cell[], ...steps: NotebookStep[]): NotebookRecipe => ({
  kind: 'notebook',
  name,
  portal: true,
  language,
  cells,
  steps,
});

/**
 * Made in the Fabric portal, for what only the portal makes: its full `.ipynb`, runs and their
 * outputs, the metadata it gives cell magics, and its own lakehouse and environment pickers.
 * Each is also made through the API as its twin (`apiTwin`).
 */
export const PORTAL_RECIPES: readonly Recipe[] = [
  // A new notebook, as the portal makes it (PySpark, its default).
  portalNotebook('PYSPARK_PORTAL_NEW', 'pyspark', [markdown('# Title'), WELCOME]),
  // Each other language, one cell, as the API recipes of the same names (their twins). The portal
  // makes every notebook PySpark, then switches it; it may or may not rewrite its first cell for the
  // new language (seen both ways, 2026-12), so recipes that switch type their own cells.
  portalNotebook('PYTHON_PORTAL_ONE_CELL', 'python3.12', [code('print("hi")')]),
  portalNotebook('SPARKSQL_PORTAL_ONE_CELL', 'sparksql', [code('SELECT 1 AS one')]),
  portalNotebook('SPARKR_PORTAL_ONE_CELL', 'sparkr', [code('print("hi")')]),
  // Runs: the full .ipynb with outputs.
  portalNotebook('PYTHON_PORTAL_RUN', 'python3.12', [markdown('# Title'), code('print("hi")')], { do: 'run' }),
  portalNotebook('PYSPARK_PORTAL_RUN', 'pyspark', [code('print("hi")'), code('%%sql\nSELECT 1 AS one')], { do: 'run' }),
  // Cell magics.
  portalNotebook('PYSPARK_PORTAL_MAGICS', 'pyspark', [
    code('%%sql\nSELECT 1 AS one'),
    code('%%spark\nprintln("hi")'),
    code('%%sparkr\nprint("hi")'),
    code('%%pyspark\nprint("hi")'),
    code('%%csharp\nConsole.WriteLine("hi");'),
    // An IPython cell magic, not a language: is it written as MAGIC lines too?
    code('%%time\nx = 1'),
  ]),
  portalNotebook(
    'PYTHON_PORTAL_TSQL_LAKEHOUSE',
    'python3.12',
    [markdown('# Title'), code('print("hi")'), code('%%tsql\nSELECT 1 AS one')],
    { do: 'attachDefaultLakehouse', lakehouse: 'main' },
  ),
  // Attached in the portal's own pickers.
  portalNotebook(
    'PYSPARK_PORTAL_LAKEHOUSE_ENVIRONMENT',
    'pyspark',
    [code('print("hi")')],
    { do: 'attachDefaultLakehouse', lakehouse: 'main' },
    { do: 'attachOtherLakehouse', lakehouse: 'other' },
    { do: 'attachEnvironment' },
  ),
  portalNotebook('TSQL_PORTAL_ENDPOINT', 'tsql', [code('SELECT 1 AS one')], { do: 'attachEndpoint' }),
  portalNotebook(
    'SCALA_PORTAL_LAKEHOUSE_ENDPOINT',
    'scala',
    [markdown('# Title'), code('println("hi")')],
    { do: 'attachDefaultLakehouse', lakehouse: 'main' },
    { do: 'attachEndpoint' },
  ),
  { kind: 'environment', name: 'ENVIRONMENT_PORTAL_DEFAULT', portal: true },
];

/**
 * A portal recipe made through the API instead: the same name with `_API_` for `_PORTAL_`, the
 * same cells (Fabric's welcome cell sent as its text) and steps, without runs.
 */
export function apiTwin(recipe: Recipe): Recipe {
  const name = recipe.name.replace('_PORTAL_', '_API_');
  if (recipe.kind === 'environment') {
    return { kind: 'environment', name, ...(recipe.parts ? { parts: recipe.parts } : {}) };
  }
  if (recipe.kind === 'dataflow') {
    return { ...recipe, name, portal: undefined };
  }
  const cells = (list: Cell[]) => list.map((c) => (c.welcome ? code(welcomeText(recipe.language)) : c));
  return {
    kind: 'notebook',
    name,
    language: recipe.language,
    cells: cells(recipe.cells),
    steps: recipe.steps.filter((s) => s.do !== 'run').map((s) => (s.do === 'addCells' ? { do: 'addCells', cells: cells(s.cells) } : s)),
  };
}

/**
 * A sample a person makes by hand in Dev's portal, for what the portal runner doesn't drive
 * (a dataflow's editor), exported by `npm run test:live-export-manual`. Its items' names have
 * the live tests' prefix, so the next live run deletes them.
 */
export interface ManualRecipe {
  kind: 'dataflow';
  name: string;
  portal: true;
  /** The sample's name in Dev. */
  item: string;
  /** The items in Dev it refers to by ID, by the placeholder role their IDs get. */
  refers: Partial<Record<'lakehouse' | 'warehouse', { type: 'Lakehouse' | 'Warehouse'; name: string }>>;
  /** How to make it again, for a person (its fixture's recipe); names as the fixture has them. */
  steps: string[];
}

const ORDERS = 'let Source = #table(type table [OrderId = Int64.Type, Region = text], {{1, "North"}, {2, "South"}}) in Source';
const REGIONS = 'let Source = #table(type table [Region = text], {{"North"}, {"South"}}) in Source';

export const MANUAL_RECIPES: readonly ManualRecipe[] = [
  {
    kind: 'dataflow',
    name: 'DATAFLOW_PORTAL_DESTINATIONS',
    portal: true,
    item: `${PREFIX}PortalDestinations`,
    refers: {
      lakehouse: { type: 'Lakehouse', name: `${PREFIX}DestLakehouse` },
      warehouse: { type: 'Warehouse', name: `${PREFIX}DestWarehouse` },
    },
    steps: [
      'create lakehouse "DestLakehouse" and warehouse "DestWarehouse" through the API',
      'create a dataflow in the portal with CI/CD support: "PortalDestinations"',
      `add blank query "Orders": ${ORDERS}`,
      `add blank query "Regions": ${REGIONS}`,
      'give "Orders" a lakehouse destination: "DestLakehouse", new table, automatic settings',
      'give "Regions" a warehouse destination: "DestWarehouse", new table, automatic settings',
      'add "Orders_CurrentWorkspace" and "Regions_CurrentWorkspace" (the same queries) with the same destinations, picked in the current workspace',
      'save and run',
    ],
  },
];

/** Every generated fixture's name: the API recipes, the portal recipes, their twins, and the manual ones. */
export const FIXTURE_NAMES: ReadonlySet<string> = new Set([...RECIPES, ...PORTAL_RECIPES, ...PORTAL_RECIPES.map(apiTwin), ...MANUAL_RECIPES].map((r) => r.name));

/** The recipe as steps a person reads, kept in its fixture; names as the fixture has them. */
export function describeRecipe(recipe: Recipe, names: Record<LakehouseRef | 'environment' | 'warehouse', string>): string[] {
  if (recipe.kind === 'dataflow') {
    const where = recipe.portal ? ' in the portal' : '';
    return [
      `create a dataflow${where} with ${recipe.about}${recipe.parts ? `, referring to lakehouse "${names.main}" and warehouse "${names.warehouse}"` : ''}`,
      ...(recipe.update ? [`replace its definition: ${recipe.update.about}`] : []),
    ];
  }
  if (recipe.kind === 'environment') {
    const parts = Object.keys(recipe.parts ?? {});
    const where = recipe.portal ? ' in the portal' : '';
    return [parts.length ? `create an environment${where} with ${parts.join(', ')}` : `create an environment${where} with no definition`];
  }
  const cells = (list: Cell[]) =>
    list.map((c) => (c.welcome ? "Fabric's welcome cell" : c.markdown ? 'markdown' : c.source ? 'code' : 'empty code')).join(', ');
  const lakehouse = (ref: LakehouseRef) => `"${names[ref]}"${ref === 'otherWorkspace' ? ' (in another workspace)' : ''}`;
  return [
    `create a ${LANGUAGES[recipe.language].label} notebook${recipe.portal ? ' in the portal' : ''} with cells: ${cells(recipe.cells)}`,
    ...recipe.steps.map((step) => {
      switch (step.do) {
        case 'attachDefaultLakehouse':
          return `attach default lakehouse ${lakehouse(step.lakehouse)}`;
        case 'attachOtherLakehouse':
          return `attach other lakehouse ${lakehouse(step.lakehouse)}`;
        case 'removeLakehouses':
          return 'remove every lakehouse';
        case 'attachEnvironment':
          return `attach environment "${names.environment}"`;
        case 'detachEnvironment':
          return 'detach the environment';
        case 'attachEndpoint':
          return `attach the SQL analytics endpoint of "${names.main}"`;
        case 'addCells':
          return `add cells: ${cells(step.cells)}`;
        case 'run':
          return 'run all cells';
      }
    }),
  ];
}

/** A notebook being made: its header's `dependencies` and its cells, as each step leaves them. */
export interface NotebookState {
  dependencies: Record<string, unknown>;
  cells: Cell[];
}

/** The state after a step. The header's blocks are written as the portal writes them (see src/notebooks/lakehouses.ts and environment.ts). */
export function applyStep(state: NotebookState, step: NotebookStep, made: Made): NotebookState {
  const deps = { ...state.dependencies };
  const lakehouse = deps.lakehouse as { default_lakehouse?: string; default_lakehouse_name: string; default_lakehouse_workspace_id: string; known_lakehouses: { id: string }[] } | undefined;
  const known = lakehouse?.known_lakehouses ?? [];
  const workspaceOf = (ref: LakehouseRef) => (ref === 'otherWorkspace' ? made.otherWorkspaceId : made.workspaceId);
  switch (step.do) {
    case 'attachDefaultLakehouse': {
      const { id, name } = made.lakehouses[step.lakehouse];
      deps.lakehouse = {
        default_lakehouse: id,
        default_lakehouse_name: name,
        default_lakehouse_workspace_id: workspaceOf(step.lakehouse),
        known_lakehouses: [{ id }, ...known.filter((k) => k.id !== id)],
      };
      break;
    }
    case 'attachOtherLakehouse': {
      const { id } = made.lakehouses[step.lakehouse];
      deps.lakehouse = {
        ...(lakehouse?.default_lakehouse ? { default_lakehouse: lakehouse.default_lakehouse } : {}),
        default_lakehouse_name: lakehouse?.default_lakehouse_name ?? '',
        default_lakehouse_workspace_id: lakehouse?.default_lakehouse_workspace_id ?? '',
        known_lakehouses: [...known, { id }],
      };
      break;
    }
    case 'removeLakehouses':
      deps.lakehouse = { default_lakehouse_name: '', default_lakehouse_workspace_id: '', known_lakehouses: [] };
      break;
    case 'attachEnvironment':
      deps.environment = { environmentId: made.environmentId, workspaceId: made.workspaceId };
      break;
    case 'detachEnvironment':
      deps.environment = {};
      break;
    case 'attachEndpoint':
      deps.warehouse = { default_warehouse: made.endpointId, known_warehouses: [{ id: made.endpointId, type: 'Lakewarehouse' }] };
      break;
    case 'addCells':
      return { dependencies: deps, cells: [...state.cells, ...step.cells] };
    case 'run':
      return state;
  }
  // Fabric's order: lakehouse, environment, warehouse.
  const ordered = Object.fromEntries(
    ['lakehouse', 'environment', 'warehouse'].filter((k) => k in deps).map((k) => [k, deps[k]]),
  );
  return { dependencies: { ...ordered, ...deps }, cells: state.cells };
}

/** The notebook's Git-format file, as the recipe sends it: `notebook-content.<extension>`. */
export function renderNotebook(language: Language, state: NotebookState): { path: string; text: string } {
  const info = LANGUAGES[language];
  const c = info.comment;
  const meta = (value: unknown) =>
    JSON.stringify(value, undefined, 2)
      .split('\n')
      .map((line) => `${c} META ${line}`)
      .join('\n');
  const blocks = [`${c} Fabric notebook source`, `${c} METADATA ********************`, meta({ kernel_info: info.kernel, dependencies: state.dependencies })];
  for (const cell of state.cells) {
    if (cell.markdown) {
      blocks.push(`${c} MARKDOWN ********************`, cell.source.split('\n').map((line) => `${c} ${line}`).join('\n'));
    } else {
      // An empty cell is two blank lines between its markers, as Fabric writes it.
      const body = cell.source ? [`${c} CELL ********************`, cell.source] : [`${c} CELL ********************\n`];
      blocks.push(...body, `${c} METADATA ********************`, meta({ language: info.cellLanguage, language_group: info.group }));
    }
  }
  return { path: `notebook-content.${info.extension}`, text: `${blocks.join('\n\n')}\n` };
}
