[Fabric Supersat](../../README.md) › [Development](../../DEVELOPMENT.md)

# Fabric Requests

Most of a command's time is spent waiting for Fabric, so bulk commands (Download All, Upload All, Refresh Workspace Information, Test Notebook Formats) send many requests at once, within the limits Fabric documents ([Microsoft: Throttling](https://learn.microsoft.com/rest/api/fabric/articles/throttling)). There is no setting to tune: the extension throttles itself automatically, sending as fast as Fabric allows without being blocked, and slowing down only when Fabric says to, so bulk commands run at the best speed the quotas allow.

- **Fabric's quotas are per user, per minute**, in separate buckets: most APIs, and checks on long-running operations. Using one up blocks every request in it until the minute ends, so each bucket has a budget below its quota: a burst, then a steady rate.
- **When Fabric throttles anyway**, that bucket pauses for as long as Fabric asks and its budget drops, climbing back as requests succeed. An overloaded capacity backs off instead.
- **Passing faults** (no connection, 500, 502, 503, 504) are retried a few times.
- **Long-running operations** (such as exporting or updating a notebook) are checked early and then less often, and time out after 10 minutes.
- **One sign-in serves many requests**: requests needing a token while one is being fetched share it.

The user guide's [Speed](../user-guide/diagnostics.md#speed) and [Diagnostic Files](../user-guide/diagnostics.md#diagnostic-files) say how throttling shows in the log and `requests.jsonl`.

## Where to Look

| Where | What |
| --- | --- |
| `src/fabric/requestLimiter.ts` | Fabric's quota buckets, each bucket's budget, the limit on definition requests, how many requests and notebooks run at once (`BULK_CONCURRENCY`), and pausing on throttling. |
| `src/fabric/client.ts` | Retries (throttling, passing faults), long-running operations and their status checks, and the hosts a token may be sent to. |
| `src/auth/service.ts` | `getToken`: requests made while a token is being fetched share it. |
| `src/notebooks/transfer.ts` | Uploads of the same notebook run one at a time. |

## Rules

- **Every request goes through `FabricClient`**, so its limiter counts it. A second client shares the first one's limiter (`FabricClientOptions.limiter`).
- **Bulk commands use `BULK_CONCURRENCY`**, and leave the request rate to the limiter.
- **Fabric's limits are per user**: other windows and tools on the same account count against them too, which is why the budgets stay under the quotas.
