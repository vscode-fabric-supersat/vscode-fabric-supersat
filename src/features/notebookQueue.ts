import { NotebookQueue } from '../notebooks/notebookQueue';
import { getLogger } from '../util/logger';

/**
 * The extension's queue per notebook, for everything that reads or changes a notebook's names
 * and header together (see `notebooks/notebookQueue.ts`): `notebookNames.ts` and
 * `notebookRenames.ts` share it.
 */
export const notebookQueue = new NotebookQueue((line) => getLogger().debug(line));
