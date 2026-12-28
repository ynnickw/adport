# Adport for Activepieces

Use Get ad performance with a read-only [Adport](https://adport.dev) project
key. Each run returns account rows and currency-separated summary groups.

If a platform cannot be read, the run returns the others. `summary.complete` is
then false and `errors` names the platform. Check it before you use the totals.
The run fails if no platform returns data.
