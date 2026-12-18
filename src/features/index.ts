import { environments } from './environments';
import { dataflows } from './dataflows';
import { environmentTools } from './environmentTools';
import { fabricDataEngineering } from './fabricDataEngineering';
import type { Feature } from './feature';
import { fabricAuth } from './fabricAuth';
import { headerHover } from './headerHover';
import { itemProperties } from './itemProperties';
import { itemsCache } from './itemsCache';
import { log } from './log';
import { notebooks } from './notebooks';
import { notebookNames } from './notebookNames';
import { dataflowNames } from './dataflowNames';
import { dataflowStaging } from './dataflowStaging';
import { notebookSync } from './notebookSync';
import { settings } from './settings';
import { workspace } from './workspace';
import { workspaceSync } from './workspaceSync';
import { workspaceTools } from './workspaceTools';

/** Every feature activated by the extension, in order. Register new features here. */
export const features: readonly Feature[] = [log, settings, fabricAuth, workspace, notebookSync, notebooks, workspaceTools, workspaceSync, environments, environmentTools, dataflows, dataflowStaging, itemsCache, itemProperties, notebookNames, dataflowNames, headerHover, fabricDataEngineering];
