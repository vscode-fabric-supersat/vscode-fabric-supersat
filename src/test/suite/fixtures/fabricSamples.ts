/**
 * Real Fabric exports copied by hand, used as test fixtures. Shared by test files; not a test
 * file itself. Every other sample is generated, in `./fabric/` (issue #3: through the API by
 * `npm run test:live-update-fixtures`, in the portal by `npm run test:live-portal`); these are
 * Microsoft's fabric-cicd samples, from Fabric's Git integration, which no runner drives.
 */

/**
 * Fabric Git-format notebooks committed by Fabric, from Microsoft's fabric-cicd repository
 * (MIT licence, Copyright (c) Microsoft Corporation):
 * https://github.com/microsoft/fabric-cicd/tree/main/sample/workspace
 * "Example Notebook" has an attached lakehouse; "Hello World" an attached environment.
 */
export const FABRIC_CICD_EXAMPLE_PY = `# Fabric notebook source

# METADATA ********************

# META {
# META   "kernel_info": {
# META     "name": "synapse_pyspark"
# META   },
# META   "dependencies": {
# META     "lakehouse": {
# META       "default_lakehouse": "00000000-0000-0000-0000-000000000009",
# META       "default_lakehouse_name": "WithoutSchema",
# META       "default_lakehouse_workspace_id": "00000000-0000-0000-0000-000000000010",
# META       "known_lakehouses": [
# META         {
# META           "id": "00000000-0000-0000-0000-000000000009"
# META         }
# META       ]
# META     }
# META   }
# META }

# CELL ********************

# Welcome to your new notebook
# Type here in the cell editor to add code!
print("This notebook is attached to the 'WithoutSchema' lakehouse.")
print("This its SQL analytics endpoint: sqlserverconnectionstringinoriginlakehouse.com")
print("This workspace includes 'SampleEventhouse' eventhouse.")
print("This its eventhouse query URI: https://trd-origineventhouse.z4.kusto.fabric.microsoft.com")

# METADATA ********************

# META {
# META   "language": "python",
# META   "language_group": "synapse_pyspark"
# META }
`;

export const FABRIC_CICD_HELLO_WORLD_PY = `# Fabric notebook source

# METADATA ********************

# META {
# META   "kernel_info": {
# META     "name": "synapse_pyspark"
# META   },
# META   "dependencies": {
# META     "environment": {
# META       "environmentId": "00000000-0000-0000-0000-000000000011",
# META       "workspaceId": "00000000-0000-0000-0000-000000000000"
# META     }
# META   }
# META }

# CELL ********************

print("Hello World")

# METADATA ********************

# META {
# META   "language": "python",
# META   "language_group": "synapse_pyspark"
# META }
`;
