# Local runtime scripts

Scripts for running and testing the whole platform on one Windows machine
without Docker: portable PostgreSQL, Ollama, the backend API and the web app.

They expect to live in a `local-runtime` folder **next to** this repository:

```
<workspace>/
  allportalsscraper/      this repository
  local-runtime/          copy these scripts here
    pg/                   portable PostgreSQL binaries (bin/postgres.exe, pg_ctl.exe, psql.exe)
    pgdata/               PostgreSQL data directory (initdb), served on port 5433
    ollama/               Ollama for Windows (ollama.exe)
    logs/                 created by start-all.ps1
    qa-login.txt          a test login: lines "email=..." and "password=..." (never commit)
```

The backend reads its settings from `backend/.env` (see `backend/.env.example`).
Point `DATABASE_URL` at `127.0.0.1:5433` and keep `OLLAMA_BASE_URL` at
`http://127.0.0.1:11434`. Pull the models once: `ollama pull qwen2.5:1.5b-instruct`
and `ollama pull all-minilm`.

| Script | What it does |
| --- | --- |
| `start-all.ps1` | Starts PostgreSQL (5433), Ollama (11434), the backend (4000) and the web app (3001), each hidden, logging to `logs\`. Skips anything already running and keeps the previous logs. Build first: `npm run build` in `backend` and `npx next build` in `frontend`. |
| `stop-all.ps1` | Stops the web app, backend and Ollama, and shuts PostgreSQL down cleanly. |
| `search-eval.js` | Logs in with `qa-login.txt` and runs typical buyer searches against the API, printing match type, similarity and AI-suggested terms. `WAIT_FOR_AI=1` waits for the AI query expansion. Pass your own queries as arguments. |
| `smtp-catcher.js` | A local test mail server on port 2525 that saves every email to `mail-outbox\` instead of sending it. |
| `alert-test.js` | End-to-end alert test through `smtp-catcher.js`: runs the alert cycle twice for the QA account only (first run emails matches, second must send nothing), then restores real subscriptions and removes its test data. |
| `q_runs.sql` | Scrape runs of the last 3 hours: `psql -h 127.0.0.1 -p 5433 -d tender_platform -f q_runs.sql`. |
| `zip-extract.js` | Extracts selected files from a remote zip with HTTP range requests (used to fetch `psql`/`pg_dump` from the PostgreSQL Windows zip without downloading all of it). |

Never commit `qa-login.txt`, password files, `pgdata`, `logs` or `mail-outbox`.
