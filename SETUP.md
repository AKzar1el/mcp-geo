# SETUP.md — Deploying digestseo-mcp to Cloudflare Workers

5-minute walkthrough. If you hit a problem, the Troubleshooting section at the bottom likely covers it.

## Prerequisites

- **Node 22.13+** — verify with `node --version`.
- A free **Cloudflare account** — sign up at [dash.cloudflare.com](https://dash.cloudflare.com/sign-up).
- At least one engine API key — see the engine list in [README.md → Step 1 — Get API keys](./README.md#step-1--get-api-keys).

## 1 — Clone and install

```bash
git clone https://github.com/AKzar1el/mcp-geo.git
cd mcp-geo
npm install
```

Wrangler ships as a devDependency, so `npx wrangler` works without a global install.

## 2 — Authenticate wrangler

```bash
npx wrangler login
```

This opens a browser, authorizes wrangler against your Cloudflare account, and stashes credentials locally. One-time per machine.

## 3 — Copy the config template

```bash
cp wrangler.example.jsonc wrangler.jsonc
```

`wrangler.jsonc` is gitignored. Your real IDs go here. The template stays in the repo.

Optional: also copy `.dev.vars.example` to `.dev.vars` if you plan to run `wrangler dev` locally.

```bash
cp .dev.vars.example .dev.vars
```

## 4 — Create the KV namespace

```bash
npx wrangler kv namespace create OAUTH_KV
```

Wrangler will ask three questions after creating the namespace:

- "Would you like Wrangler to add it on your behalf?" → answer **n** (we'll do it manually below).
- "What binding name would you like to use?" → press Enter to accept `OAUTH_KV`.
- "For local dev, do you want to connect to the remote resource instead of a local resource?" → press Enter or answer **n**.

Wrangler prints a JSON snippet like:

```json
"kv_namespaces": [
  {
    "binding": "OAUTH_KV",
    "id": "d260b40c2a9b42ad9ce11a0c8a9ae652"
  }
]
```

**Copy the `id` value**, open `wrangler.jsonc`, and replace `YOUR_OAUTH_KV_ID` with it.

## 5 — Create the D1 database

```bash
npx wrangler d1 create mcp-geo-db
```

Output includes:

```
[[d1_databases]]
binding = "DIGESTSEO_DB"
database_name = "mcp-geo-db"
database_id = "abc12345-1234-1234-1234-abc123456789"
```

**Copy the `database_id` value** and replace `YOUR_D1_DATABASE_ID` in `wrangler.jsonc`.

## 6 — Verify wrangler.jsonc is fully filled in

```bash
grep -E "(YOUR_OAUTH_KV_ID|YOUR_D1_DATABASE_ID)" wrangler.jsonc
```

Expected output: **nothing**. If grep prints any line, you missed one — go back and replace it.

## 7 — Set required secrets

The only secret strictly required is `SEED_SECRET` — it gates the `/admin/*` routes.

```bash
npx wrangler secret put SEED_SECRET
```

Paste any high-entropy string when prompted (e.g. `openssl rand -hex 32`). Save it — you'll need it as the `X-Seed-Secret` header for admin endpoints.

**Strongly recommended:** also set a connect secret. Without it, anyone who discovers your worker URL can connect an MCP client and trigger scans that spend your engine API credits. With it, the browser step of the connect flow asks for the secret before issuing a token.

```bash
npx wrangler secret put CONNECT_SECRET
```

Then add API keys for whichever engines you want to use. Each is opt-in — engines without keys are silently skipped.

```bash
npx wrangler secret put OPENAI_API_KEY      # ChatGPT engine — recommended starter
npx wrangler secret put ANTHROPIC_API_KEY   # Claude engine + prompt generation — recommended starter
npx wrangler secret put GEMINI_API_KEY      # Gemini engine (opt-in; free-tier rate limits, see Troubleshooting)
npx wrangler secret put PERPLEXITY_API_KEY  # Perplexity engine (paid)
npx wrangler secret put XAI_API_KEY         # Grok engine with web search (paid)
npx wrangler secret put SERPAPI_API_KEY     # Google AI Overviews (free tier 250 searches/month)
```

Recommended starting pair is **OpenAI + Anthropic (Claude)**. OpenAI provides grounded ChatGPT visibility through web search and bills search calls plus model tokens; Anthropic also powers prompt generation. Review current provider pricing before estimating recurring scan cost, then add Gemini, Perplexity, Grok, or SerpAPI when you want broader coverage.

## 8 — Configure the `SELF` service binding

When `/admin/run-live` fires, it splits its work into one self-fetch per engine to `/admin/run-engine`. Each self-fetch runs in its own worker invocation, so each engine gets its own free-plan 50-subrequest budget. Without that split, one invocation can try every selected visibility engine across the full active prompt set and burst past the cap mid-run.

Cloudflare blocks a worker from calling its own public URL — `fetch("https://my-worker.workers.dev/...")` from inside that same worker trips error code 1042 and the request never lands. The fix is a **service binding** that points the worker at itself through Cloudflare's internal fabric.

The binding is already set in `wrangler.example.jsonc`:

```jsonc
"services": [
  { "binding": "SELF", "service": "digestseo-mcp" }
]
```

The `service` value **must match** the `name` field at the top of the same file. If you renamed your worker (e.g. to `acme-mcp`), update both:

```jsonc
{
  "name": "acme-mcp",
  ...
  "services": [
    { "binding": "SELF", "service": "acme-mcp" }
  ]
}
```

Service bindings route by request pathname; the host part of the URL doesn't actually have to resolve over public DNS. But `new Request(url, ...)` requires a syntactically valid URL, so the orchestrator still needs to know the canonical hostname. After your first `wrangler deploy` (in Step 10), wrangler will print the URL — paste it back into the `SELF_URL` value at the top of `wrangler.jsonc`:

```jsonc
"vars": {
  "SELF_URL": "https://digestseo-mcp.YOUR-SUBDOMAIN.workers.dev"
}
```

Because the service binding routes by pathname and ignores the host portion of the URL, the first deploy can still use the placeholder. **Before connecting an MCP client, replace `SELF_URL` with the exact public Worker origin and redeploy.** The OAuth provider binds grants and access tokens to `${SELF_URL}/mcp`, so leaving another deployment's hostname here will make the protected-resource identity wrong even though internal service-binding calls can still run.

## 9 — Apply migrations

```bash
npx wrangler d1 migrations apply mcp-geo-db --remote
```

If it asks "Would you like to apply these migrations?" answer **y**.

If `migrations apply` fails because it can't find the migrations table, run each file directly:

```bash
npx wrangler d1 execute mcp-geo-db --remote --file=migrations/0001_initial.sql
npx wrangler d1 execute mcp-geo-db --remote --file=migrations/0002_fail_stuck_runs.sql
npx wrangler d1 execute mcp-geo-db --remote --file=migrations/0003_perplexity_citations.sql
npx wrangler d1 execute mcp-geo-db --remote --file=migrations/0004_response_status.sql
npx wrangler d1 execute mcp-geo-db --remote --file=migrations/0005_brand_alias_exclude.sql
```

## 10 — Deploy

```bash
npx wrangler deploy
```

Wrangler prints the public URL. Looks like `https://digestseo-mcp.YOUR-SUBDOMAIN.workers.dev`. **Save this URL** — you'll need it in every step below.

## 11 — Verify it's alive

```bash
curl https://YOUR-WORKER-NAME.YOUR-SUBDOMAIN.workers.dev/healthz
# → ok
```

If you see `ok`, the Worker is reachable.

## 12 — Seed your first brand

The commands use reserved example domains. Replace them with your intended brand and competitors; do not scan the example as a real brand. Use a fresh brand ID or inspect the existing record before changing it.

```bash
curl -X POST https://YOUR-WORKER-NAME.YOUR-SUBDOMAIN.workers.dev/admin/seed \
  -H "X-Seed-Secret: YOUR_SEED_SECRET" \
  -H "Content-Type: application/json" \
  -d '{
    "brand_id": "acme",
    "name": "Acme Project Tool",
    "domain": "acme.example",
    "category": "Project management software",
    "competitors": ["rival.example"],
    "prompt_generation": "fallback",
    "refresh_frequency": "manual"
  }'
```

Expected response:

```json
{"seeded": true, "brand_id": "acme", "prompts_inserted": 3, "prompt_source": "fallback"}
```

For a new brand, `fallback` intentionally creates provider-free starter questions, even if an Anthropic key is configured. The `manual` cadence prevents scheduled provider calls. Review and replace the starter questions before scanning. Explicit `prompt_generation: "anthropic"` or `/admin/generate-prompts` may incur provider charges; use only with authorization.

If prompt regeneration returns HTTP 409, another edit changed the active prompts or brand category during generation. Review the current prompt set before deciding whether to regenerate. HTTP 500 returns a generic failure message rather than private provider or storage details; check configuration and the current prompt set before retrying.

When you manage more than one brand, inspect the current hosted brand IDs and configuration before changing prompts or starting a scan:

```bash
curl "https://YOUR-WORKER-NAME.YOUR-SUBDOMAIN.workers.dev/admin/list-brands" \
  -H "X-Seed-Secret: YOUR_SEED_SECRET"
```

The read-only response includes each brand's ID, domain, category, competitors, aliases, exclusion terms, refresh frequency, active prompt count, and creation time.

Correct tracked brand metadata without replacing prompts or historical runs:

```bash
curl -X POST https://YOUR-WORKER-NAME.YOUR-SUBDOMAIN.workers.dev/admin/update-brand \
  -H "X-Seed-Secret: YOUR_SEED_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"brand_id":"acme","competitors":["rival.example","second-rival.example"],"refresh_frequency":"manual"}'
```

Pass only fields that need changing (`name`, `domain`, `category`, `competitors`, `aliases`, `exclude_terms`, `refresh_frequency`). Use `null` to clear `category`. Set `refresh_frequency` to `manual` to pause scheduled cron scans without deleting the brand, prompts, or history; manual `/admin/run-live` scans still work. Enable `daily` or `weekly` only after authorizing scheduled provider requests and possible charges. Future scans use the updated metadata; the current prompt set and historical runs stay intact.

If you already have an agreed audit/research question set, replace the active prompts exactly before scanning instead of regenerating them with AI:

```bash
curl -X POST https://YOUR-WORKER-NAME.YOUR-SUBDOMAIN.workers.dev/admin/set-prompts \
  -H "X-Seed-Secret: YOUR_SEED_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"brand_id":"acme","prompts":["Which project management tools are best for agencies?","Which project management platforms support client approvals?"]}'
```

The route accepts 1-50 unique prompts, preserves historical runs, and is idempotent when the submitted set already matches the active prompts.

Verify the exact active measurement set immediately before a scan:

```bash
curl "https://YOUR-WORKER-NAME.YOUR-SUBDOMAIN.workers.dev/admin/list-prompts?brand_id=acme" \
  -H "X-Seed-Secret: YOUR_SEED_SECRET"
```

The response returns the active prompt IDs, text, metadata, and count without changing the measurement set.

## 13 — Trigger a live scan

Connect the client using Step 14 first. Call `visibility.refresh` with `brand_id: "acme"`, your intended `engines` and `preview_only: true`. This makes no provider requests. Check `ready_to_refresh`, `planned_engines`, `active_prompt_count`, `planned_prompt_engine_pairs`, `skipped_unconfigured_engines`, `readiness_warnings` and `cost_note`. If `category_prompt_review_pending` is true, follow `prompt_review_note` and confirm or replace the questions before authorizing a scan. A ready preview may still omit requested engines; it is not a billing estimate. Only for the real brand, after reviewing the exact questions and giving explicit authorization for the configured engine scope and possible charges, run the manual scan below with that same approved engine list (Claude is an example). Do not trigger a scan solely to verify installation.

```bash
curl -X POST https://YOUR-WORKER-NAME.YOUR-SUBDOMAIN.workers.dev/admin/run-live \
  -H "X-Seed-Secret: YOUR_SEED_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"brand_id":"acme","engines":["claude"],"wait_for_completion":true}'
```

`wait_for_completion: true` is recommended for manual/operator scans. It keeps
the authenticated HTTP request open until the per-engine Worker invocations
return instead of relying on Cloudflare's short post-response `waitUntil()`
window. The response includes `failed_engines`: newly started engines whose
dispatch rejected or returned a non-2xx response (empty when none failed).
`engines` lists newly started engines, and `run_ids` also includes reused active
runs. Inspect stored run status and Worker logs before retrying; a transport
failure does not prove that no provider work completed. Omit the flag only when
you intentionally want asynchronous dispatch, which omits `failed_engines`;
wait before reading fresh data.

## 14 — Connect to Claude.ai

Claude.ai → Settings → Connectors → Add custom connector:

```
https://YOUR-WORKER-NAME.YOUR-SUBDOMAIN.workers.dev/mcp
```

The OAuth handshake auto-completes in the OSS build (single dev user, no Google/GitHub round-trip). If you set `CONNECT_SECRET` in Step 7, the browser step shows a one-field form first — enter the secret and the handshake completes.

In a Claude.ai conversation, try:

> Check the AI visibility for brand_id `acme`.

The Worker exposes namespaced tools: Claude will call `visibility.check` and return scores for engines with usable stored observations. Before any authorized scan, `visibility.refresh` with `preview_only: true` verifies the scope without provider requests. Missing evidence is unmeasured, not zero visibility. From there try `visibility.history`, `visibility.compare`, `visibility.citations`, `visibility.observation_evidence`, and `visibility.content_gaps`. The local stdio package exposes the same seven capabilities under the flat names `check_visibility`, `get_visibility_history`, `compare_competitors`, `get_citations`, `get_observation_evidence`, `get_content_gaps`, and `refresh_brand`.

## Troubleshooting

- **`wrangler deploy` says "KV namespace 'YOUR_OAUTH_KV_ID' is not valid"** — you forgot to replace one of the placeholder ids in `wrangler.jsonc`. Run the grep check from Step 6.
- **`wrangler kv namespace create` hangs** — wrangler is waiting for your answer to one of the three interactive prompts. Don't try to script these; run the command directly in your terminal and answer them by typing.
- **`Cannot find module '@cloudflare/workers-oauth-provider'` on deploy** — you skipped `npm install`. Run it from the repo root.
- **`401 unauthorized` from `/admin/*`** — `X-Seed-Secret` header is missing or doesn't match the deployed `SEED_SECRET`. Re-run `npx wrangler secret put SEED_SECRET` and use the value you set.
- **`prompt_source: "fallback"`** in seed response — `ANTHROPIC_API_KEY` isn't set, so Claude Haiku-based prompt generation skipped. Set it via `npx wrangler secret put ANTHROPIC_API_KEY` and the next seed will use real generated prompts.
- **Cron not firing** — Cloudflare dashboard → Workers & Pages → digestseo-mcp → Settings → Triggers. The cron `0 */6 * * *` should be listed. If missing, re-run `npx wrangler deploy`.
- **Custom MCP connector in Claude.ai not connecting** — URL must end in `/mcp`. Try `curl https://YOUR-URL/mcp` and confirm you get a non-error response. If the OAuth loops, remove and re-add the connector.

## Optional: custom domain

Workers `.workers.dev` URLs work, but if you want `mcp.example.com`, see Cloudflare's [custom domains for Workers](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) — a few clicks once your domain is on Cloudflare DNS.
