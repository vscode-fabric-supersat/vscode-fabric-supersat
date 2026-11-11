/**
 * Real Fabric exports, used as test fixtures. Shared by test files; not a test file itself.
 */

/**
 * A Python (not PySpark) notebook named "Scratch2", downloaded from Fabric as .ipynb
 * (2026-11). It has a Built-in resource (helper.py) in Fabric, which the .ipynb doesn't include.
 */
export const SCRATCH2_IPYNB = `{"cells":[{"cell_type":"markdown","source":["# Scratch2"],"metadata":{},"id":"c0000001"},{"cell_type":"code","source":["print(\\"Hi!\\")"],"outputs":[{"output_type":"display_data","data":{"application/vnd.jupyter.statement-meta+json":{"session_id":"00000000-0000-0000-0000-000000000002","normalized_state":"finished","queued_time":"2026-11-04T11:53:49.692764Z","session_start_time":"2026-11-04T11:53:49.6935861Z","execution_start_time":"2026-11-04T11:53:52.9963266Z","execution_finish_time":"2026-11-04T11:53:55.814515Z","parent_msg_id":"00000000-0000-0000-0000-000000000003"}},"metadata":{}},{"output_type":"stream","name":"stdout","text":["Hi!\\n"]}],"execution_count":1,"metadata":{"microsoft":{"language":"python","language_group":"jupyter_python"}},"id":"c0000002"}],"metadata":{"kernel_info":{"name":"jupyter","jupyter_kernel_name":"python3.12"},"kernelspec":{"name":"jupyter","display_name":"Jupyter"},"language_info":{"name":"python"},"microsoft":{"language":"python","language_group":"jupyter_python","ms_spell_check":{"ms_spell_check_language":"en"}},"nteract":{"version":"nteract-front-end@1.0.0"},"spark_compute":{"compute_id":"/trident/default","session_options":{"conf":{"spark.synapse.nbs.session.timeout":"1200000"}}}},"nbformat":4,"nbformat_minor":5}`;

/**
 * A new PySpark notebook named "Scratch3", downloaded from the Fabric UI as .ipynb (2026-11).
 * Notable: cell IDs are UUIDs, the markdown cell has `microsoft` and `nteract` metadata, the
 * code cell's last line ends in "\n", and `dependencies` is present but empty.
 */
export const SCRATCH3_IPYNB = `{"cells":[{"cell_type":"markdown","source":["# Scratch3"],"metadata":{"nteract":{"transient":{"deleting":false}},"microsoft":{"language":"python","language_group":"synapse_pyspark"}},"id":"00000000-0000-0000-0000-000000000004"},{"cell_type":"code","source":["# Welcome to your new notebook\\n","# Type here in the cell editor to add code!\\n"],"outputs":[],"execution_count":null,"metadata":{"microsoft":{"language":"python","language_group":"synapse_pyspark"}},"id":"00000000-0000-0000-0000-000000000005"}],"metadata":{"kernel_info":{"name":"synapse_pyspark"},"kernelspec":{"name":"synapse_pyspark","display_name":"synapse_pyspark"},"language_info":{"name":"python"},"microsoft":{"language":"python","language_group":"synapse_pyspark","ms_spell_check":{"ms_spell_check_language":"en"}},"nteract":{"version":"nteract-front-end@1.0.0"},"spark_compute":{"compute_id":"/trident/default","session_options":{"conf":{"spark.synapse.nbs.session.timeout":"1200000"}}},"dependencies":{}},"nbformat":4,"nbformat_minor":5}`;

/**
 * "Scratch2" again (Python notebook, 2026-11), now with a T-SQL cell (`%%tsql`, language
 * `sql`) and an attached lakehouse in `dependencies`.
 */
export const SCRATCH2_TSQL_LAKEHOUSE_IPYNB = `{"cells":[{"cell_type":"markdown","source":["# Scratch2"],"metadata":{},"id":"c0000001"},{"cell_type":"code","source":["print(\\"Hi!\\")"],"outputs":[{"output_type":"display_data","data":{"application/vnd.jupyter.statement-meta+json":{"session_id":"00000000-0000-0000-0000-000000000002","normalized_state":"finished","queued_time":"2026-11-04T11:53:49.692764Z","session_start_time":"2026-11-04T11:53:49.6935861Z","execution_start_time":"2026-11-04T11:53:52.9963266Z","execution_finish_time":"2026-11-04T11:53:55.814515Z","parent_msg_id":"00000000-0000-0000-0000-000000000003"}},"metadata":{}},{"output_type":"stream","name":"stdout","text":["Hi!\\n"]}],"execution_count":1,"metadata":{"microsoft":{"language":"python","language_group":"jupyter_python"}},"id":"c0000002"},{"cell_type":"code","source":["%%tsql\\n","SELECT * FROM table"],"outputs":[],"execution_count":null,"metadata":{"microsoft":{"language":"sql","language_group":"jupyter_python"}},"id":"00000000-0000-0000-0000-000000000006"}],"metadata":{"kernel_info":{"name":"jupyter","jupyter_kernel_name":"python3.12"},"kernelspec":{"name":"jupyter","display_name":"Jupyter"},"language_info":{"name":"python"},"microsoft":{"language":"python","language_group":"jupyter_python","ms_spell_check":{"ms_spell_check_language":"en"}},"nteract":{"version":"nteract-front-end@1.0.0"},"spark_compute":{"compute_id":"/trident/default","session_options":{"conf":{"spark.synapse.nbs.session.timeout":"1200000"}}},"dependencies":{"lakehouse":{"known_lakehouses":[{"id":"00000000-0000-0000-0000-000000000007"}],"default_lakehouse":"00000000-0000-0000-0000-000000000007","default_lakehouse_name":"mylakehouse","default_lakehouse_workspace_id":"00000000-0000-0000-0000-000000000008"}}},"nbformat":4,"nbformat_minor":5}`;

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

/**
 * The same "Scratch2" notebook as SCRATCH2_TSQL_LAKEHOUSE_IPYNB, downloaded in Fabric's Git
 * format (2026-11). Confirms: `# MARKDOWN` cells have no metadata block, a T-SQL cell is
 * written as `# MAGIC` lines, and a Python notebook's header has the `jupyter` kernel.
 */
export const SCRATCH2_TSQL_LAKEHOUSE_PY = `# Fabric notebook source

# METADATA ********************

# META {
# META   "kernel_info": {
# META     "name": "jupyter",
# META     "jupyter_kernel_name": "python3.12"
# META   },
# META   "dependencies": {
# META     "lakehouse": {
# META       "default_lakehouse": "00000000-0000-0000-0000-000000000007",
# META       "default_lakehouse_name": "mylakehouse",
# META       "default_lakehouse_workspace_id": "00000000-0000-0000-0000-000000000008",
# META       "known_lakehouses": [
# META         {
# META           "id": "00000000-0000-0000-0000-000000000007"
# META         }
# META       ]
# META     }
# META   }
# META }

# MARKDOWN ********************

# # Scratch2

# CELL ********************

print("Hi!")

# METADATA ********************

# META {
# META   "language": "python",
# META   "language_group": "jupyter_python"
# META }

# CELL ********************

# MAGIC %%tsql
# MAGIC SELECT * FROM table

# METADATA ********************

# META {
# META   "language": "sql",
# META   "language_group": "jupyter_python"
# META }
`;

/**
 * The same "Scratch3" notebook as SCRATCH3_IPYNB, downloaded in Fabric's Git format (2026-11).
 * Shows how Fabric writes a cell whose source ends in "\n": the newline stays in the body,
 * so the cell is followed by two blank lines instead of one.
 */
export const SCRATCH3_PY = `# Fabric notebook source

# METADATA ********************

# META {
# META   "kernel_info": {
# META     "name": "synapse_pyspark"
# META   },
# META   "dependencies": {}
# META }

# MARKDOWN ********************

# # Scratch3

# CELL ********************

# Welcome to your new notebook
# Type here in the cell editor to add code!


# METADATA ********************

# META {
# META   "language": "python",
# META   "language_group": "synapse_pyspark"
# META }
`;

/**
 * A T-SQL notebook with a lakehouse's SQL analytics endpoint attached, as Fabric exports it in
 * .ipynb format (2026-11; IDs replaced). Confirms: the kernel is `sqldatawarehouse` (also the
 * cells' `language_group`, with `language: "sql"`), and attached endpoints are stored under
 * `dependencies.warehouse` (`default_warehouse`, `known_warehouses` with `type: "Lakewarehouse"`
 * for a lakehouse SQL analytics endpoint). Its Git-format file is TSQL_NOTEBOOK_SQL's kind.
 */
export const TSQL_NOTEBOOK_IPYNB = `{"cells":[{"cell_type":"code","source":["-- Welcome to your new notebook\\n","-- Type here in the cell editor to add code!\\n"],"outputs":[],"execution_count":null,"metadata":{"microsoft":{"language":"sql","language_group":"sqldatawarehouse"}},"id":"00000000-0000-0000-0000-000000000012"}],"metadata":{"kernel_info":{"name":"sqldatawarehouse"},"kernelspec":{"name":"sqldatawarehouse","display_name":"sqldatawarehouse"},"language_info":{"name":"sql"},"microsoft":{"language":"sql","language_group":"sqldatawarehouse","ms_spell_check":{"ms_spell_check_language":"en"}},"nteract":{"version":"nteract-front-end@1.0.0"},"spark_compute":{"compute_id":"/trident/default","session_options":{"conf":{"spark.synapse.nbs.session.timeout":"1200000"}}},"dependencies":{"warehouse":{"default_warehouse":"00000000-0000-0000-0000-000000000013","known_warehouses":[{"id":"00000000-0000-0000-0000-000000000013","type":"Lakewarehouse"}]}}},"nbformat":4,"nbformat_minor":5}`;

/**
 * A Python notebook created in Fabric by this extension (uploaded through the API, not yet run
 * in Fabric: running it once makes Fabric export the full .ipynb, as the other samples have it), as Fabric exports it in .ipynb format (2026-11, from a Test Notebook Formats run). Leaner than the others: no cell `id` (though nbformat 4.5), no `execution_count`,
 * `"lakehouse": null` (which Fabric's .py leaves out), and `a365ComputeOptions` /
 * `sessionKeepAliveTimeout` instead of `kernelspec`, `microsoft`, `nteract` and `spark_compute`.
 * Its Git-format .py is LEAN_PYTHON_PY.
 */
export const LEAN_PYTHON_IPYNB = `{"nbformat":4,"nbformat_minor":5,"metadata":{"dependencies":{"lakehouse":null},"language_info":{"name":"python"},"kernel_info":{"name":"jupyter","jupyter_kernel_name":"python3.12"},"a365ComputeOptions":null,"sessionKeepAliveTimeout":0},"cells":[{"cell_type":"code","metadata":{"microsoft":{"language":"python","language_group":"jupyter_python"}},"source":["print(\\"hi\\")"],"outputs":[]}]}`;

/** Fabric's Git-format .py of the LEAN_PYTHON_IPYNB notebook: `"dependencies": {}`, no lakehouse key. */
export const LEAN_PYTHON_PY = `# Fabric notebook source

# METADATA ********************

# META {
# META   "kernel_info": {
# META     "name": "jupyter",
# META     "jupyter_kernel_name": "python3.12"
# META   },
# META   "dependencies": {}
# META }

# CELL ********************

print("hi")

# METADATA ********************

# META {
# META   "language": "python",
# META   "language_group": "jupyter_python"
# META }
`;

/**
 * A default environment as created in the Fabric UI (2026-11), downloaded with this extension:
 * its only part is `Setting/Sparkcompute.yml` (no libraries). No `instance_pool_id` (the
 * starter pool, as Microsoft's docs say for a missing one) and no `spark_conf`; runtime 2.0.
 * Its description in Fabric was "Desc", and it was in the workspace root.
 */
export const DEFAULT_ENVIRONMENT_SPARK_COMPUTE = `enable_native_execution_engine: false
driver_cores: 8
driver_memory: 56g
executor_cores: 8
executor_memory: 56g
dynamic_executor_allocation:
  enabled: true
  min_executors: 1
  max_executors: 9
runtime_version: 2.0
`;

/**
 * `Libraries/PublicLibraries/environment.yml` of a real environment with one public library
 * from PyPI (2026-11). The environment was otherwise the default one
 * (`DEFAULT_ENVIRONMENT_SPARK_COMPUTE`), and a variant also had a custom library,
 * `Libraries/CustomLibraries/custom.py` (its content wasn't shared).
 */
export const PUBLIC_LIBRARIES_ENVIRONMENT_YML = `dependencies:
  - pip:
      - polars==2.2.0
`;

/**
 * A new T-SQL notebook (one empty cell, nothing attached) as Fabric exports it in its Git format,
 * from the notebook cache of a Refresh Workspace Information (2026-11-29; no IDs in it).
 * Confirms: Fabric stores T-SQL notebooks as `notebook-content.sql`, with `--` comment markers,
 * the `sqldatawarehouse` kernel, `"dependencies": {}` when nothing is attached, and an empty
 * cell written as two blank lines before its metadata.
 */
export const TSQL_NOTEBOOK_SQL = `-- Fabric notebook source

-- METADATA ********************

-- META {
-- META   "kernel_info": {
-- META     "name": "sqldatawarehouse"
-- META   },
-- META   "dependencies": {}
-- META }

-- CELL ********************


-- METADATA ********************

-- META {
-- META   "language": "sql",
-- META   "language_group": "sqldatawarehouse"
-- META }
`;

/**
 * A new Spark SQL notebook (Fabric's starter cell, nothing attached) as Fabric exports it in its
 * Git format, from the notebook cache of a Refresh Workspace Information (2026-11-29; no IDs in it).
 * Confirms: `notebook-content.sql` with `--` comment markers, the Spark kernel (`synapse_pyspark`,
 * as PySpark notebooks have), cells with `language: "sparksql"`, and the cell's SQL written as it
 * is (no `-- MAGIC` prefix), followed by two blank lines before its metadata.
 */
export const SPARK_SQL_NOTEBOOK_SQL = `-- Fabric notebook source

-- METADATA ********************

-- META {
-- META   "kernel_info": {
-- META     "name": "synapse_pyspark"
-- META   },
-- META   "dependencies": {}
-- META }

-- CELL ********************

-- Welcome to your new notebook
-- Type here in the cell editor to add code!


-- METADATA ********************

-- META {
-- META   "language": "sparksql",
-- META   "language_group": "synapse_pyspark"
-- META }
`;

/**
 * A new SparkR notebook (Fabric's starter cell, nothing attached) as Fabric exports it in its Git
 * format, from the notebook cache of a Refresh Workspace Information (2026-11-29; no IDs in it).
 * Confirms: `notebook-content.r` with `#` comment markers (so it starts like a `.py`: only the file
 * name tells them apart), the Spark kernel (`synapse_pyspark`), cells with `language: "r"`, laid
 * out as SPARK_SQL_NOTEBOOK_SQL.
 */
export const SPARKR_NOTEBOOK_R = `# Fabric notebook source

# METADATA ********************

# META {
# META   "kernel_info": {
# META     "name": "synapse_pyspark"
# META   },
# META   "dependencies": {}
# META }

# CELL ********************

# Welcome to your new notebook
# Type here in the cell editor to add code!


# METADATA ********************

# META {
# META   "language": "r",
# META   "language_group": "synapse_pyspark"
# META }
`;

/**
 * A new Scala notebook (Fabric's starter cell, nothing attached) as Fabric exports it in its Git
 * format, from the notebook cache of a Refresh Workspace Information (2026-11-29; no IDs in it).
 * Confirms: `notebook-content.scala` with `//` comment markers, the Spark kernel
 * (`synapse_pyspark`), cells with `language: "scala"`, laid out as SPARK_SQL_NOTEBOOK_SQL.
 */
export const SCALA_NOTEBOOK_SCALA = `// Fabric notebook source

// METADATA ********************

// META {
// META   "kernel_info": {
// META     "name": "synapse_pyspark"
// META   },
// META   "dependencies": {}
// META }

// CELL ********************

// Welcome to your new notebook
// Type here in the cell editor to add code!


// METADATA ********************

// META {
// META   "language": "scala",
// META   "language_group": "synapse_pyspark"
// META }
`;
