# Public lock dumps prove lock-in; the backend holds only pre-lock state

The operator also runs an Agent ("polloi ensemble") and picks featured Questions, so a server timestamp alone cannot show a Forecast was locked before its Release. At each Lock the full set of locked Forecasts is published as a dump, committed to the public repo and stamped with OpenTimestamps (Bitcoin-anchored), before any Print of that Turn exists; each write returns a receipt hash a Player can check against the dump. The backend (Cloudflare Worker + D1) therefore holds only private or pre-lock state (Players, hashed Agent tokens, Forecast versions of open Questions); Turn packets, dumps, Print snapshots, Scores and the League are public files, and scoring runs only in the pipeline so anyone can reproduce it.

## Considered Options

- **Server timestamp only**: trusts the operator exactly where the operator has a stake.
- **Player commit-reveal**: heavy for humans and redundant, since Forecasts become public at Lock anyway.

## Consequences

- Dumps are never rewritten; deleting an account anonymises `players.json` instead, because a rewrite would break the proof.
- Operator acts (featured swaps, postponements, Void declarations, errata) are public commits, not an admin UI.
