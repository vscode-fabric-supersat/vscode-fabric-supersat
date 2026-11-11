// `npm run test:live`: the live suite (suite.ts) in desktop VS Code, signed in with the Azure CLI.
import { azureCliSignIn } from './azureCli';
import { readLiveConfig } from './config';
import { LiveFabric } from './fabricRest';
import { defineLiveSuite } from './suite';

defineLiveSuite({ kind: 'desktop', config: readLiveConfig(), fabric: new LiveFabric(azureCliSignIn()) });
