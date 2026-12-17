/**
 * A Dataflow Gen2's definition as local files: its `PartsSpec` for the shared parts-as-files
 * code (`src/items/parts/`). No `vscode` dependency.
 *
 * Each part of Fabric's definition is kept as a file at its own path below the dataflow's
 * folder, byte for byte (the M code isn't split per query):
 *
 * ```
 * src/Dataflows/<Name>/
 *   <Name>.yaml          the dataflow's description and folder (this extension's)
 *   queryMetadata.json   query options and metadata (formatVersion "202502")
 *   mashup.pq            the M code: every query, as one section document
 *   <transform>.mdf      Mapping Data Flow transforms (JSON), if any
 * ```
 *
 * `.platform` isn't kept, as for notebooks. Only dataflows with CI/CD support have a
 * definition; for others Fabric answers `OperationNotSupportedForItem`.
 * ([Microsoft: Dataflow definition](https://learn.microsoft.com/rest/api/fabric/articles/item-management/definitions/dataflow-definition))
 */
import { FabricApiError } from '../fabric/client';
import type { ItemFile, PartsSpec } from '../items/parts/definition';

export const QUERY_METADATA_PART = 'queryMetadata.json';
export const MASHUP_PART = 'mashup.pq';
/** Mapping Data Flow transforms: JSON files at the top of the folder. */
const MDF_PART = /^[^/]+\.mdf$/i;

/**
 * A dataflow's parts: its content is `queryMetadata.json`, `mashup.pq` and any `.mdf`
 * transforms, the parts Microsoft documents (other files in the folder are your own); all
 * text, the JSON ones compared by content, `queryMetadata.json` without the keys that mean
 * the same as missing (see `withoutDefaults`).
 */
export const DATAFLOW_PARTS: PartsSpec = {
  kind: 'dataflow',
  isContent: (path) => path === QUERY_METADATA_PART || path === MASHUP_PART || MDF_PART.test(path),
  isDocumented: (path) => path === QUERY_METADATA_PART || path === MASHUP_PART || MDF_PART.test(path),
  textPart: /\.(json|pq|mdf)$/i,
  jsonPart: /\.(json|mdf)$/i,
  jsonNormalise: (path, value) => (path === QUERY_METADATA_PART ? withoutDefaults(value) : value),
};

/**
 * Keys of `queryMetadata.json` that mean the same set or missing: when Fabric saves the part it
 * leaves out every key that holds its default (fixtures `DATAFLOW_API_REFERENCES`, sent with
 * every key), so a file with them and Fabric's copy without them are the same dataflow. The
 * defaults are Microsoft's (Dataflow definition, 2026-06): `allowFastCopy`, `allowNativeQueries`
 * and `loadEnabled` default to `true` (left out means on), the other flags to `false`. The
 * nulls, a query group's `order: 0` and empty lists have no stated default; Fabric leaves them
 * out (or keeps an empty list) all the same. Any other value, such as `allowFastCopy: false`
 * (which Fabric writes for a new dataflow), counts.
 */
const DEFAULTS: { top: Record<string, unknown>; engine: Record<string, unknown>; group: Record<string, unknown>; query: Record<string, unknown> } = {
  top: { fastCombine: false, allowNativeQueries: true, skipAutomaticTypeAndHeaderDetection: false, parametric: false, gatewayObjectId: null },
  engine: { allowFastCopy: true },
  group: { parentId: null, order: 0 },
  query: { isHidden: false, loadEnabled: true, queryGroupId: null },
};
/** Optional lists and maps that mean the same empty or missing. */
const EMPTY_AS_MISSING = ['computeEngineSettings', 'queryGroups', 'queriesMetadata', 'connections'];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isEmpty = (value: unknown) => (Array.isArray(value) ? !value.length : isRecord(value) && !Object.keys(value).length);

/** A record without the keys that hold the default given for them. */
function dropDefaults(value: unknown, defaults: Record<string, unknown>): unknown {
  return isRecord(value) ? Object.fromEntries(Object.entries(value).filter(([key, v]) => !(key in defaults && defaults[key] === v))) : value;
}

/** `queryMetadata.json`'s value without the keys that mean the same as missing (see `DEFAULTS`). */
export function withoutDefaults(value: unknown): unknown {
  if (!isRecord(value)) {
    return value;
  }
  const top = dropDefaults(value, DEFAULTS.top) as Record<string, unknown>;
  if (isRecord(top.computeEngineSettings)) {
    top.computeEngineSettings = dropDefaults(top.computeEngineSettings, DEFAULTS.engine);
  }
  if (Array.isArray(top.queryGroups)) {
    top.queryGroups = top.queryGroups.map((g) => dropDefaults(g, DEFAULTS.group));
  }
  if (isRecord(top.queriesMetadata)) {
    top.queriesMetadata = Object.fromEntries(Object.entries(top.queriesMetadata).map(([name, q]) => [name, dropDefaults(q, DEFAULTS.query)]));
  }
  for (const key of EMPTY_AS_MISSING) {
    if (isEmpty(top[key])) {
      delete top[key];
    }
  }
  return top;
}

/**
 * Why Fabric gives a dataflow no definition, or `undefined` for any other failure: a dataflow
 * without CI/CD support (Microsoft documents `OperationNotSupportedForItem` for this).
 */
export function noDataflowDefinitionReason(err: unknown): string | undefined {
  return err instanceof FabricApiError && err.errorCode === 'OperationNotSupportedForItem'
    ? `Fabric doesn't give its definition (${err.message}). Only dataflows with CI/CD support can be downloaded: save it as a Dataflow Gen2 with CI/CD in Fabric first.`
    : undefined;
}

/**
 * Why a dataflow's content files can't be uploaded (to finish `Dataflow "<Name>" …`), or
 * `undefined` if they can: Microsoft documents `queryMetadata.json` and `mashup.pq` as required.
 */
export function dataflowUploadProblem(name: string, files: readonly ItemFile[]): string | undefined {
  const missing = [QUERY_METADATA_PART, MASHUP_PART].filter((part) => !files.some((f) => f.path === part));
  if (missing.length === 2) {
    return `has nothing to upload: no ${MASHUP_PART} or ${QUERY_METADATA_PART} in ${name}/. Download it from Fabric first.`;
  }
  return missing.length ? `can't be uploaded without ${name}/${missing[0]}, which Fabric requires. Download it from Fabric first.` : undefined;
}

/**
 * A new dataflow's parts, as Fabric makes a new one (fixture `DATAFLOW_API_BLANK`): an empty
 * section, fast copy and native queries off. Fabric gives a new dataflow no `name`.
 */
export const NEW_DATAFLOW_PARTS: readonly { path: string; text: string }[] = [
  { path: MASHUP_PART, text: 'section Section1;\n' },
  {
    path: QUERY_METADATA_PART,
    text: `${JSON.stringify({ formatVersion: '202502', computeEngineSettings: { allowFastCopy: false }, name: null, allowNativeQueries: false }, undefined, 2)}\n`,
  },
];
