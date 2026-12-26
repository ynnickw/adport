# Adport for Hermes

Connect your advertising accounts at [Adport](https://adport.dev) and configure
ADPORT_API_KEY in Hermes with a project key restricted to tools:read.
Ask “How much did we spend yesterday and what was the return by currency?”
The plugin sends the selected period and key to app.adport.dev over HTTPS.
It returns grouped totals, account identifiers, dates and warnings to your agent.
A missing return means attribution data is unavailable. No campaign writes.
