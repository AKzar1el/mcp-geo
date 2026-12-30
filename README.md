# DigestSEO — AI Visibility MCP for SEO & GEO

[![CI](https://github.com/AKzar1el/mcp-geo/actions/workflows/ci.yml/badge.svg)](https://github.com/AKzar1el/mcp-geo/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/%40digestseo%2Fmcp-geo)](https://www.npmjs.com/package/@digestseo/mcp-geo)
[![MCP Registry](https://img.shields.io/badge/MCP_Registry-io.github.AKzar1el%2Fmcp--geo-0098FF)](https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.AKzar1el/mcp-geo)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-007ACC?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/)
[![MCP](https://img.shields.io/badge/MCP-Server-blueviolet)](https://modelcontextprotocol.io/)
[![mcp-geo MCP server](https://glama.ai/mcp/servers/AKzar1el/mcp-geo/badges/score.svg)](https://glama.ai/mcp/servers/AKzar1el/mcp-geo)
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-akzar1el-mcp-geo-0608bb33/badge.svg)](https://www.tensorblock.co/mcp/servers/github-akzar1el-mcp-geo-0608bb33)
[![Wellknown reliability](https://wellknown.network/agents/geo-tracker-by-digestseo/badge.svg)](https://wellknown.network/agents/geo-tracker-by-digestseo)
[![GitHub stars](https://img.shields.io/github/stars/AKzar1el/mcp-geo?style=social)](https://github.com/AKzar1el/mcp-geo/stargazers)

**Start here:** [Install locally](#quick-install) · [See an example audit](#see-your-first-result) · [Tool reference](#available-tools) · [Self-hosting](#getting-started) · [Troubleshooting](#troubleshooting).

The `main` branch documents development work as well as shipped features. The npm version badge above identifies the current registry release; check [release notes](CHANGELOG.md) before relying on a newer source-only capability.

## See your first result

**mcp-geo** is a free, self-hostable MCP server for measuring brand mentions and, where providers return them, source citations across supported AI answer surfaces. It helps SEO practitioners and agencies compare observations by engine and inspect the underlying evidence. A scan is a point-in-time sample, not a guaranteed ranking or citation outcome.

[![Example AI visibility report](https://raw.githubusercontent.com/AKzar1el/mcp-geo/main/docs/demo-report-hero.png)](https://github.com/AKzar1el/mcp-geo/blob/main/docs/demo-report-full.png)

*[Open the full example report](https://github.com/AKzar1el/mcp-geo/blob/main/docs/demo-report-full.png) · [How the methodology works](https://github.com/AKzar1el/mcp-geo/blob/main/docs/ai-visibility-audit-methodology.md)*. This is an example report generated through the MCP tools, not a customer testimonial or a promised result.

**Your first local scan, after connecting the stdio MCP server:**

1. **Track:** ask your MCP client to run `track_brand` with your own `brand_id`, name, domain, and ideally a precise `category`. By default it creates three provider-free category-anchored starter questions, not a validated measurement sample. Without a category, its brand-name placeholders can bias scores: replace those prompts before scanning. The read-only `list_prompts.prompt_review` advisory flags missing categories and prompts naming the tracked brand; it does not certify that other questions are representative.
2. **Measure:** after reviewing and, when needed, replacing the starter questions with representative independent buyer prompts, call `refresh_brand` with `preview_only=true` to inspect configured engines and planned prompt-engine pairs **without provider requests**. Even before setting API keys or activating prompts, the preview returns `ready_to_refresh=false` with actionable `readiness_warnings` instead of attempting a scan. An explicitly requested mix of configured and unconfigured engines produces a partial-scope warning; `ready_to_refresh=true` then means only the configured subset can run, not that every requested engine is available. This scope preview is not a billing quote: actual requests, retries, token usage and charges may differ. Then run `refresh_brand` without the preview flag when ready. **Live scans use your provider API keys and may incur charges.** Engines without keys are skipped; Google AI Mode requires a separate explicit opt-in. Retrying after a partial scan makes fresh provider requests for **all active prompts** on the selected engines, including ones that previously succeeded; old successful answers are not reused as new evidence. Review partial coverage with `check_visibility` before choosing whether and when to retry.
3. **Inspect:** run `check_visibility` with the same `brand_id` to view available per-engine scores and evidence. Use `get_citations` to inspect citation records where providers supply sources.

Winning prompts now distinguish `engines_mentioned_in` (brand named in the answer) from `engines_with_brand_link` (the answer or provider sources included a brand-domain link). The older `engines_cited_in` field is retained for compatibility but counts **mentions**, not verified citations. A linked source alone is not scored as an answer mention.

`check_visibility.prompt_set_comparability` warns when the latest scored observations include prompts no longer in the active prompt set, such as after replacing buyer-intent questions. Its `engines_with_retired_prompt_evidence` identifies affected engines without rewriting historical measurements. Missing or failed answers are handled separately by per-engine `coverage`, not misclassified as retired prompts. Rerun the affected engines when a current-prompt comparison is needed; this uses your configured providers and may incur charges.

For an audit with missing AI surfaces, `check_visibility.unmeasured_engine_reasons` associates each unmeasured engine with the observed limitation: incompatible request/run-mode selection, no eligible stored run, a run with no stored responses, stale brand identity, no successful responses for active buyer prompts, or no usable stored responses. This helps distinguish a filter/configuration mismatch from absent evidence before choosing a new scan. A missing eligible run does **not** prove that the provider was never configured or attempted; the reasons use stored data only and trigger no API calls.

`check_visibility.score_uncertainty` gives deterministic minimum/maximum possible overall scores over **missing prompt slots in the engines that actually returned usable answers**. For example, one positive answer out of five expected prompts still has a displayed observed score of 100, but a possible complete-sample range of 20 to 100. `by_engine` supplies each measured surface's observed score, possible minimum/maximum, and usable/expected prompt counts, so audit reviewers can identify which surface has an incomplete sample. `by_measurement_mode` separately aggregates the ranges for search-requested and model-only engines, without mixing the two kinds of evidence; a `null` mode has no measured engines, not a zero score. The bounds assume every missing answer would either mention or not mention the brand; they are **not statistical confidence intervals or forecasts**, do not include entirely unmeasured engines, and do not make historical prompt sets comparable. Calculating them uses only stored observations, with no new provider requests.

`check_visibility.per_engine[].refreshed_at` and `freshness` use the latest successful stored response capture time for the selected prompt cohort, rather than treating a delayed run-status completion as newly observed evidence. Older records without a usable capture timestamp fall back to the run completion/start time. These timestamps describe stored evidence, not proof of provider freshness or a successful scheduled refresh; inspecting them makes no provider requests.

`compare_competitors` uses the full historical response window by default, including observations of retired prompts. Set `active_prompts_only=true` to compare only responses to currently active buyer questions without buying a new scan; `prompt_set_scope` reports the selected cohort and the number of excluded observations. This does not make old responses fresh or establish that all active questions have been measured.

`compare_competitors.per_engine_comparison` breaks down the same scoped, deduplicated observations by engine: usable responses, total compared brand mentions, your mention count/share, and each competitor's mention count/share and `responses_where_brand_absent`. Use this to identify engine-specific gaps that an aggregate share can hide. Shares are rounded percentages of **compared mentions**, not of responses; `null` means no compared brand was mentioned on an observed engine. Unmeasured engines are omitted, and competitor losses can overlap when multiple competitors appear in one response. Historical competitor tracking caveats still apply. No provider requests are made.

`compare_competitors.mention_evidence_samples` gives up to five newest stored response references for the tracked brand and each compared competitor, using the same engine, request-mode, identity, active-prompt and retry-deduplication filters as the reported mention counts. Each reference includes the buyer question, measurement mode, engine, run ID, response ID, prompt ID and capture time, without copying a model answer. The question and mode make each sample interpretable in a client audit without a separate ID lookup; they do **not** constitute source citations or replace the full-window counts. Empty samples mean no eligible mentions in the selected cohort, not proof of absence across all AI surfaces. This uses stored data only and makes no provider requests.

`get_observation_evidence` accepts `brand_id`, `run_id` and `response_id` from competitor or content-gap references and returns a short credential-redacted excerpt of that exact successful stored observation, with buyer question, request mode, capture time, active-prompt status and historical identity scope. Optionally pass `focus_competitor` using a domain from that observation's `competitors_mentioned` to prioritize a distant competitor reference over the default tracked-brand excerpt. The returned `requested_competitor` identifies the requested focus; matching is best effort, and its absence from the short excerpt does not negate the recorded mention. Unrecorded competitor guesses are rejected rather than used to inspect arbitrary response slices. It also exposes up to five distinct provider-native HTTP(S) source URLs from that response, with total eligible source count, truncation and URL-redaction indicators. Invalid, local and userinfo-bearing links are excluded; named credential query/fragment values are masked. The run must belong to the requested brand and the response to that run; foreign and failed observations are not disclosed. Excerpts and provider-returned URLs are **not independently verified source citations** or full provider answers, and may reflect retired prompts or previous brand identities. The lookup makes no provider requests.

`get_visibility_history.prompt_set_comparability.current_active_roster` compares the most recent stored run's prompt roster per engine against today's active buyer questions. `matches` confirms a complete latest roster used those IDs, `differs` flags an outdated measured cohort, and `unverified` means a partial or missing roster cannot prove either. Historical scores remain the default. Optional `active_prompts_only=true` reaggregates stored trends for current buyer questions, excluding retired-only runs as unmeasured; `prompt_set_scope` reports exclusions. This does not initiate a paid scan or prove current questions were comprehensively measured; a fresh scan may still be needed.

`check_visibility.configuration_comparability` separately identifies engines whose latest scans started before the tracked brand's most recent settings update. Its warning is conservative: a refresh-cadence-only edit can trigger it. For recorded name, domain, alias or exclusion changes, `identity_attribution.stale_engines` lists scans excluded from **current-brand** scoring. If no usable post-change evidence exists, `check_visibility` requests a fresh scan rather than returning an old-identity score. Historical runs remain available in `get_visibility_history`, with optional `current_identity_only=true` for a same-identity trend based on recorded run start times. `identity_scope` reports excluded and unknown-start runs. No recorded identity boundary means history is retained and older identity changes may be unknown. Filtering stored evidence requires no provider calls; rescanning uses your provider keys and may incur charges.

**Choose your setup:** [Quick Install and client-specific instructions](#quick-install) for local MCP hosts · [Getting Started](#getting-started) for provider keys and optional Cloudflare hosting · [What the report contains](#what-it-produces) · [Privacy](#privacy-policy). Hosted remote MCP deployments manage brands through their protected admin routes rather than local `track_brand`.


## Quick Install

Runs locally over stdio with your own API keys. Brands, scan history, and cached responses are stored on your machine; scan prompts are sent to the AI providers you configure (see [Privacy Policy](#privacy-policy)). Set at least one engine key (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `PERPLEXITY_API_KEY`, `XAI_API_KEY`, `SERPAPI_API_KEY`); engines without a key skip gracefully.

**Runtime:** Node.js 22.13+ (CI exercises Node 22 and 24).

**Local installation check:** In a source checkout, run `npm run build`, then `node dist/cli.js --version` to confirm the package version or `node dist/cli.js --help` to see the startup options. These commands exit without opening a database or making provider requests. Releases containing this feature also support `digestseo-mcp --version` and `digestseo-mcp --help` when the package binary is on your PATH. Leave these flags out of your MCP client configuration: the no-argument command starts the actual stdio server.

**Check engine configuration before connecting:** After building a source checkout, run `node dist/cli.js --check-config`. Releases containing this feature also support `digestseo-mcp --check-config` on your PATH. The JSON report lists the engines enabled by the current process environment and, for each unavailable engine, the missing key name or Google AI Mode opt-in setting. It never prints credential values, opens a database or makes provider requests. Exit code 0 means the check ran successfully, even when no engines are configured; it does not verify credentials, quota, billing or scan readiness. Run it with the same environment your MCP client will supply. Leave the flag out of the client configuration to start the actual server.

**Require the engines planned for an audit:** Run `node dist/cli.js --check-config --require-engines chatgpt,claude` (or `digestseo-mcp --check-config --require-engines chatgpt,claude` in a release containing this feature). The JSON report also includes `required_engines`, `missing_required_engines` and `required_engines_configured`. Exit code 0 means all selected engines have the required environment settings; exit code 1 means one or more are missing (see `unavailable_engines` for the settings); exit code 2 means invalid arguments. Unselected engines do not affect the exit code. This is a configuration gate only, not a credential, quota or scan-readiness check, and makes no provider requests or database changes. Use it before starting the MCP client, not as the client command.


**Try an audit without keys:** In a built source checkout, set the MCP client command to `node` with args `["/absolute/path/to/dist/cli.js", "--demo"]` (or use `digestseo-mcp --demo` in releases containing this feature). Ask the client to list brands and inspect `synthetic-demo` with `check_visibility`, `compare_competitors`, `get_citations`, and `get_observation_evidence`. The sample contains a complete search-requested engine and an incomplete model-only engine, including fictional sources on reserved example domains. It uses a separate in-memory database, ignores provider keys and `DIGESTSEO_DB_PATH`, and makes no provider requests. All results are synthetic, not actual brand visibility or independently verified citations; never use them in a client audit. Restart without `--demo` to work with your real local data. The demo is discarded on exit.

**No MCP client yet?** Run `node dist/cli.js --demo-report` in the built checkout (or `digestseo-mcp --demo-report` in a release containing this feature). It prints one JSON evidence bundle and exits: the same scoped visibility and competitor results, content gaps, citation coverage, and exact stored source observations resolved through the MCP tools. The comparison and citations use a 30-day window, while the visibility and gaps use the latest eligible runs. The synthetic sample includes three active questions and only two usable Claude answers; the missing answer is not zero visibility. No real data is accessed and no provider calls are made. The JSON is deliberately marked synthetic and is not a client audit or an independently verified source report.

**Rehearse saving and reviewing evidence without keys:** Run `node dist/cli.js --demo-report --output demo-evidence.json`, then `node dist/cli.js --render-report demo-evidence.json` to review the saved bundle. To save a readable synthetic report directly, run `node dist/cli.js --demo-report --output demo-summary.md --markdown`. Choose new filenames in an existing writable directory on a filesystem that supports hard links. Both save commands exit 0 with empty stdout on success, refuse to overwrite existing files, and exit 1 if saving fails. They ignore provider credentials and the local database; the evidence remains explicitly synthetic. These commands exercise the same file-saving workflow as the real audit export below without starting a scan or producing a client audit.

**Rehearse a baseline and follow-up before collecting data:** Run `node dist/cli.js --demo-comparison` (or `digestseo-mcp --demo-comparison` in a release containing this feature). The real saved-report comparator processes two fixed fictional snapshots with matching question rosters: one engine improves, another declines, and an incomplete engine prevents an overall delta. Append `--json` for the same structured result used by `--compare-reports`. These illustrative inputs are not full audit exports; no source-window evidence is supplied. No files, database, provider keys or network are needed. Exit 0 means the example rendered, not that every engine is comparable. The output is explicitly synthetic; never use it as client evidence. To compare your own observations, save two real audit reports and use `--compare-reports` below.

**Rehearse the actual saved-file comparison workflow:** Generate the same two fictional input snapshots, then run the ordinary comparator and question-review commands:

```bash
node dist/cli.js --demo-comparison-input baseline --output demo-baseline.json
node dist/cli.js --demo-comparison-input follow-up --output demo-follow-up.json
node dist/cli.js --compare-reports demo-baseline.json demo-follow-up.json --require-comparable
node dist/cli.js --review-report-questions demo-baseline.json demo-follow-up.json
```

The comparison intentionally exits 1 with a readable diagnostic because one selected engine has incomplete question coverage. The question review reports a matching roster. Each input is explicitly synthetic, contains only comparison fields (not a full audit or citation export), and can also be printed as JSON by omitting `--output`. The safe file writer refuses to overwrite an existing file; choose new filenames for another export. No database or provider requests are needed. Do not mix these fictional inputs with real evidence.

**Rehearse the audit readiness gate before configuring keys:** Run `node dist/cli.js --demo-readiness --markdown` (or `digestseo-mcp --demo-readiness --markdown` in a release containing this feature). It uses the real readiness check against the in-memory synthetic audit, defaulting to ChatGPT (3/3 questions) and Claude (2/3). Add `--require-ready` to see the diagnostic retained with exit code 1 for partial coverage; select `--engines chatgpt --require-ready` to rehearse a passing gate. The same optional measurement-mode and capture-age flags as `--audit-readiness` are supported; omit `--markdown` for JSON marked `synthetic: true`. Invalid arguments exit 2. Neither a passing nor a blocked demo describes your brand or verifies your credentials; no existing database or provider is accessed. Use `--audit-readiness` on your own tracked brand when ready.

**Find your tracked brand ID:** Run `node dist/cli.js --list-brands` (or `digestseo-mcp --list-brands` in a release containing this feature). This reads an existing local database without changing it or contacting providers, and returns JSON with brand IDs, names, domains, active prompt counts and whether category prompt review is pending. Use the returned `brand_id` in the audit export command below. An active prompt count alone does not establish that a scan has succeeded. An empty list means no brands have been tracked; a missing database is reported as an error rather than created. Review private brand details before sharing the list.

**Review active buyer questions before a scan:** Run `node dist/cli.js --list-prompts YOUR_BRAND_ID` (or `digestseo-mcp --list-prompts YOUR_BRAND_ID` in a release containing this feature). The JSON is the same active question roster and `prompt_review` advisory as the local `list_prompts` MCP tool, including missing category, brand-naming questions and pending category review. Append `--markdown` for a readable private review with the question text, recorded intent stage and shape, numbered rows and advisory context. Row numbers are not stored IDs; use JSON when exact IDs are needed. Both formats work before the first scan, ignore provider keys and open only an existing database read-only. An empty roster is not ready to scan; a lack of advisory warnings does not validate question representativeness. Review and confirm or replace questions in your MCP client using `set_prompts` before authorizing a scan. Both formats contain private question text; JSON also includes IDs. Review before sharing.

**Check stored audit readiness:** Run `node dist/cli.js --audit-readiness YOUR_BRAND_ID --engines chatgpt,claude` (or `digestseo-mcp --audit-readiness YOUR_BRAND_ID` in a release containing this feature). It works even before a first successful scan and returns the active question count, pending category review, and latest eligible stored coverage per selected engine. Use the same optional `--engines` and `--measurement-mode` as the planned audit export (default: all). Evidence status distinguishes no active questions, no usable observations, partial and complete coverage; each engine distinguishes incomplete coverage, no eligible run, stale identity, no usable active responses and incompatible request mode. Append `--markdown` for a readable coverage table and suggested next steps, without brand IDs, question text or observation receipts. JSON remains the default. Complete coverage does not guarantee fresh results, a completed prompt review or a successful full export. Missing questions are not zero visibility. Both formats open the existing database read-only, ignore provider keys and omit questions, excerpts and observation receipts. Neither performs nor authorizes a scan.

**Gate an automated audit export on stored readiness:** Add `--require-ready`, for example `node dist/cli.js --audit-readiness YOUR_BRAND_ID --engines chatgpt,claude --require-ready`. Exit code 0 requires complete active-question coverage on every selected engine, no pending category prompt review, and no selected engine's historical settings warning. Exit code 1 means a readiness condition failed or the stored data could not be read; exit code 2 means invalid arguments. On a successful read, the JSON or Markdown diagnostic is unchanged, including when the gate fails, so inspect it for the reason. A settings warning may reflect a cadence-only edit; review it rather than automatically buying a new scan. This gate does not establish freshness, source accuracy, credential validity or export success, and a later export may read a different snapshot. Without the flag, a successful diagnostic still exits 0 regardless of coverage. No provider requests or database changes occur.

**Set a maximum age for recurring audits:** Add `--max-capture-age-hours 24` to the same `--require-ready` command. The optional integer limit (1-2160 hours, inclusive) also requires each selected engine's latest eligible stored timestamp to fall within that age at the time of the check. Old, missing or future-dated timestamps block the gate with exit 1; JSON adds `capture_age_check` with the check time, limit, exact age in milliseconds where available and per-engine status, while `--markdown` displays the corresponding diagnostic. Without the age flag, the existing readiness gate and output are unchanged. Older observations may use a run timestamp fallback. Passing this check does not establish that every answer is recent, that a provider returned fresh data, or that a later export reads the same snapshot. No scan is started or authorized by this check.

**Export a tracked local brand:** Run `node dist/cli.js --audit-report YOUR_BRAND_ID > audit-evidence.json` (or `digestseo-mcp --audit-report YOUR_BRAND_ID` in a release containing this feature). It opens the existing, up-to-date SQLite database read-only (honoring `DIGESTSEO_DB_PATH`), ignores provider credentials, and reads one consistent database snapshot. It includes the current prompt roster, all supported surfaces, latest stored visibility and gaps, 30-day competitor and current-identity citation evidence, and representative source observations. The first 100 citation rows and whole-window top sources are returned; if `citations.has_more` is true, use `get_citations` with the same scope and `next_cursor` to review further pages. No new scan, migration, paid request, or independent citation verification occurs. The report can contain private prompt text and stored answer excerpts; review it before sharing. Missing measurements remain unmeasured, not zero.

**Require readiness in the same export snapshot:** For automated delivery, run `node dist/cli.js --audit-report YOUR_BRAND_ID --engines chatgpt,claude --require-ready` (optionally with `--max-capture-age-hours 24` and trailing `--markdown`). The same coverage, category-review, settings and optional timestamp checks as `--audit-readiness` are applied inside the export's read-only SQLite snapshot. Exit 0 means the gated report was produced; if readiness fails, exit 1 emits only an aggregate Markdown diagnostic on stderr and no report on stdout. Other export failures also exit 1, and invalid arguments exit 2. A shell redirection may still create or truncate its destination on failure; check the exit code before accepting or replacing a saved report. A successful gated export records an additive `readiness_gate` receipt in JSON (`status`, UTC `checked_at`, and `max_capture_age_hours`, null when no age limit was required). Direct Markdown and `--render-report` show the recorded gate and limit; this is metadata from the export, not a new verification or proof of authenticity. Older or ungated reports have no receipt and do not establish that the gate was applied. This does not verify provider freshness, every answer's age or citation accuracy, and never starts a scan.

**Save recurring audit evidence without overwriting an earlier report:** Use `node dist/cli.js --audit-report YOUR_BRAND_ID --engines chatgpt,claude --require-ready --output audit-2026-12-14.json` instead of shell redirection. Choose a new filename in an existing writable directory on a filesystem that supports hard links. The CLI writes UTF-8 output to a temporary file in that directory and publishes the completed file without replacing an existing destination, including when two exports target the same name. A readiness failure leaves the destination untouched; an existing destination or file-write failure exits 1. Success exits 0 with empty stdout. Add trailing `--markdown` to save a summary instead. The directory may contain private evidence, including a temporary file left by an interrupted process; keep it private. This is not a power-loss durability guarantee. No provider requests or database changes occur.

**Review a readable summary:** Append `--markdown` to either report command, for example `node dist/cli.js --demo-report --markdown` or `node dist/cli.js --audit-report YOUR_BRAND_ID --markdown > audit-summary.md`. This prints aggregate Markdown tables of visibility scores, prompt coverage and possible score ranges, competitor mention shares and their denominators, and stored source availability. It omits raw prompts, answer excerpts, individual source URLs and record IDs; brand and competitor domains and aggregate measurements remain visible, so review before sharing. Missing measurements, measured zeros and undefined mention shares are kept distinct. The default JSON format is unchanged and remains the evidence bundle for verifying individual claims. Synthetic summaries are labeled as demonstrations, not client audits. No provider calls or database writes are made by either format.

**Reproduce the summary from the exact saved evidence:** Run `node dist/cli.js --render-report audit-evidence.json > audit-summary.md` (or `digestseo-mcp --render-report audit-evidence.json` in a release containing this feature). It uses the same Markdown renderer on an existing `--audit-report` or `--demo-report` JSON file instead of rereading the database, so later scans or changed settings cannot alter the summary of that saved bundle. It accepts regular files up to 32 MiB in UTF-8 (optional BOM) or BOM-marked UTF-16LE, including Windows PowerShell 5 redirected output. No database or provider credentials are needed. The source-evidence section reports whether the requested identity filter was actually applied; if not, historical evidence may be present. Older files without recorded scope are labeled as unavailable rather than assumed to be filtered. The renderer validates the fields it consumes, not the authenticity of the source file or accuracy of provider evidence; review both artifacts before sharing and retain the original private JSON for traceability. Synthetic bundles remain labeled synthetic. Incompatible, malformed or oversized files fail without emitting a partial summary.

**Review citation evidence before sharing:** The Markdown summary groups the exported citation page by engine and request mode, distinguishing mention-only observations, mentions with a recorded link flag, link-only observations, provider-source versus answer-text URL provenance, missing displayed URLs and redacted URLs. The page count is shown against all matching rows in the selected window; these are page counts, not a citation rate or full-window counts. A recorded link flag does not guarantee a displayed URL, and neither URL provenance nor a link flag establishes independent verification. Older bundles missing provenance disclose the gap rather than inferring counts. Review the private original JSON for individual evidence.

**Identify which engines list each recurring source:** The Markdown summary includes a ranked source attribution table when the saved evidence contains engine-level counts. Each row shows the domain, engine, responses listing that domain over all successful responses on that engine, distinct stored prompt IDs, and last stored capture time (UTC). This uses the full selected citation window, not just the first citation page, and helps prioritize sources for manual verification without sharing individual URLs or receipt IDs. Only observed domain-engine pairs from the bounded ranked list appear; missing pairs are not proof of absence. Older bundles without attribution retain their aggregate domain totals and disclose the missing detail. These are stored provider-listed source observations, not independently verified citations or search rankings.

**Prioritize competitor-only questions:** The Markdown summary groups the bounded content-gap shortlist by competitor, engine and request mode, alongside the number of usable active questions in each latest eligible run. Rows are ordered by shortlisted question count. These counts are not complete loss counts, loss rates or verified citations; a question may appear for multiple competitors and engines, and missing rows do not establish absence. Use the private JSON evidence to inspect the exact questions before planning content. No question text or receipt IDs appear in this table.

**Compare two saved audits:** Save the JSON from an earlier and a later `--audit-report` for the same tracked brand, then run `node dist/cli.js --compare-reports baseline.json follow-up.json > audit-comparison.md` (or `digestseo-mcp --compare-reports baseline.json follow-up.json` in a release containing this feature). The first file is the baseline. The table shows each selected engine's score, prompt coverage, request mode and capture time; a percentage-point change is shown only for a newer observation with the same recorded active prompt IDs and text, settings and identity boundary, matching request mode, and complete prompt coverage in both files. Other rows explain why a delta is unavailable, including unmeasured and out-of-scope engines. For otherwise comparable partial samples with exact stored mention counts, the assessment includes the possible complete-sample change across all missing-answer outcomes. For example, two mentions from two of five questions followed by zero mentions from four of five questions gives a possible change of -100 to -20 percentage points in rounded full-sample scores. The observed delta remains unavailable: this range is neither a measured change nor a confidence interval. A range including zero cannot rule out no change; missing exact counts or incompatible evidence suppress the range. This compares latest eligible visibility observations, not the rolling history, competitor shares or citation counts. Even comparable observations are not proof of causal impact. Synthetic bundles remain labeled and cannot be mixed with stored reports. Both files follow the same size and encoding limits as `--render-report`; the comparison omits prompt text, answer excerpts, source URLs and record IDs and requires neither a database nor provider calls. Keep the private original JSON for evidence review.

**Diagnose active question changes:** The comparison shows recorded baseline and follow-up roster sizes and counts of unchanged, edited, added and removed questions, matched by recorded question ID and exact text. Reordering does not count as a change; a replaced ID counts as one removal and one addition, even if the question text matches. Changed rosters require reviewing the private originals or establishing a new baseline, not interpreting a score delta. Empty and unavailable rosters are distinct; missing roster evidence never implies zero changes. Neither output exposes question IDs or text.

**Inspect exactly which questions changed:** Run `node dist/cli.js --review-report-questions baseline.json follow-up.json` (or `digestseo-mcp --review-report-questions baseline.json follow-up.json` in a release containing this feature). This separate, explicitly private JSON review lists added and removed question IDs and text, plus the old and new text of edited questions. Unchanged question text is omitted. If either roster is unavailable, `changes` is `null`, not an empty change list. Synthetic evidence remains marked, and incompatible brands or evidence types are rejected. The command uses the same saved-file validation and question matching as `--compare-reports`, without opening the database or calling providers. Review before sharing: the default comparison remains aggregate-only, and the private review does not establish visibility comparability or scan readiness.

**Compare search-requested and model-only evidence separately:** The comparison includes a table and additive `measurement_mode_comparisons` JSON object with the recorded engine cohort, baseline and follow-up rounded engine means, change in percentage points, and assessment for each mode. A complete search-requested cohort can have a comparable change even when a model-only cohort is incomplete, without implying an all-engine change. Each cohort must pass the same per-engine comparison gates; a changed mode blocks both affected cohorts. If a selected engine is unmeasured and its mode is not recorded by the report's filter, both mode aggregates are withheld and `unclassified_engines` lists the affected engines. A mode with no engines is unavailable, not zero. `--require-comparable` still requires every selected engine to pass; a passing mode cohort alone does not satisfy it. These scores are not citation rates or causal evidence.

**Save a comparison without overwriting evidence:** Prefer `node dist/cli.js --compare-reports baseline.json follow-up.json --output audit-comparison.md` over shell redirection when preserving earlier files. Add `--json` for a structured comparison. The command writes UTF-8 to a new file in an existing writable directory on a filesystem supporting hard links; stdout stays empty. Existing files (including either input) are never overwritten. With `--require-comparable`, a valid but blocked comparison is still saved as a diagnostic and exits 1; it is not proof of comparability. Invalid input or a failed save exits 1 without publishing a new comparison. Invalid flags exit 2. No database or provider calls are made.

**Diagnose recorded configuration changes:** Both comparison formats distinguish historical settings warnings in either file, unequal recorded brand update markers, and unequal recorded identity boundaries. The additive JSON `configuration_comparison` object reports `matching_recorded_markers` or `blocked` and an array of all applicable reason codes (`baseline_historical_settings_warning`, `follow_up_historical_settings_warning`, `brand_update_marker_differs`, `identity_boundary_differs`). No raw marker values are included. A marker difference does not establish which settings changed, and matching markers do not prove that unrecorded settings stayed the same. The existing conservative score-delta and partial-range eligibility rules are unchanged; review private originals before establishing a comparable baseline.

**Review citation evidence availability alongside visibility:** Saved-audit comparisons show each report's rolling source window, request-mode filter, recorded identity-boundary filter status, and per-engine count of successful responses containing at least one rankable provider-listed source out of all successful responses. A measured 0% means usable answers but no rankable stored sources; an empty denominator is unmeasured. The additive JSON `source_window_context` has independent `baseline` and `follow_up` summaries; either is `null` if the source-window metadata is absent or inconsistent. Different or overlapping windows are context only, not citation gains, losses, citation rates, or independently verified sources. This does not change `--require-comparable` or the score delta rules, and adds no source URLs, prompt text, receipts, database access or provider requests.

**Automate saved-audit comparisons:** Append `--json` to `--compare-reports baseline.json follow-up.json` for structured output (`schema_version: 1`). Each engine row includes baseline and follow-up measurement status, score and coverage when measured, a machine-readable assessment, `change_pp` (null when unavailable, zero for measured no change), and `possible_complete_sample_change_pp` (a minimum/maximum range or null). The additive `prompt_roster_comparison` object records status (`matching`, `changed`, `empty` or `unavailable`), baseline and follow-up counts, and aggregate change counts; unavailable counts are null. These fields use the same eligibility rules as the default Markdown comparison. The `synthetic` flag and interpretation notes travel with the output; no private brand identifiers, question text, source URLs or observation receipts are included. Keep the original JSON evidence separately.

**Compare overall visibility without changing the engine cohort:** Both comparison formats show an overall visibility change only when the selected engine sets match and every selected engine has a comparable newer stored sample. The score for each file is the rounded arithmetic mean of its per-engine scores, not a pooled mention rate; the change is the difference of those rounded means. The additive JSON `overall_visibility_comparison` records the selected engine union, assessment, baseline and follow-up scores, and `change_pp`. All three numeric fields are null when engine scopes differ or any selected sample is not comparable; no aggregate change is inferred from a subset. Individual engine assessments remain available, and `--require-comparable` is unchanged. This is a point-in-time comparison, not proof of causal impact.

**Gate automated comparisons:** Add `--require-comparable`, for example `node dist/cli.js --compare-reports baseline.json follow-up.json --json --require-comparable`. Exit 0 requires a comparable newer stored sample for every engine selected in either report. A measured zero change passes; unmeasured or out-of-scope engines, incomplete coverage, changed rosters or settings, different request modes and non-newer observations fail. Exit 1 indicates a blocked comparison or unreadable/incompatible evidence; exit 2 indicates invalid arguments. On a successful read, the diagnostic JSON or Markdown is unchanged even when the gate fails. Without the flag, a successful diagnostic still exits 0. This checks stored-sample comparability, not freshness, causality or citation accuracy; synthetic reports remain labeled. No database or provider requests are needed.

**Match the audit scope:** For an export of selected surfaces and a shorter or longer evidence window, run `node dist/cli.js --audit-report YOUR_BRAND_ID --engines chatgpt,claude,perplexity --days 14 --markdown`. The optional `--engines` list accepts distinct IDs (`chatgpt`, `claude`, `perplexity`, `gemini`, `grok`, `ai_overviews`, `ai_mode`) and applies to all evidence sections; omitted engines are outside the audit scope, not unmeasured. The optional `--days` integer (1-90, default 30) applies to weekly history, competitor comparisons and citations. History uses UTC calendar days; comparison and citations use their stored rolling windows. Latest visibility and content gaps still use the latest eligible runs, even outside the selected window, and the current prompt roster is retained. The selected engine set is reported in JSON `scope.engines` and the Markdown header. Both flags are for `--audit-report` only; the default all-engine export and fixed synthetic demo remain unchanged. Keep `--markdown` last. Invalid or repeated flags are rejected before database access.

**Compare like-for-like request modes:** Add `--measurement-mode search_requested` or `--measurement-mode model_only` to a stored report, for example `node dist/cli.js --audit-report YOUR_BRAND_ID --measurement-mode search_requested --days 14 --markdown`. The selected mode filters latest visibility, weekly history, competitor comparisons, citations and content gaps, including the resolved representative observations. Latest visibility and gaps select the latest eligible run matching the mode, even if a newer run used another mode. The selection appears in JSON `scope.measurement_mode` and the Markdown header. Other modes are outside the scope; a selected mode with no eligible visibility observations does not produce a zero-score report. Omit the flag for the existing all-mode behavior. Search-requested describes a request path, not proof of search or a citation. This filter makes no provider calls and is not available for the fixed synthetic demo.

**Continue citation evidence offline:** If the audit JSON has `citations.has_more=true`, copy its `citations.next_cursor` and use `node dist/cli.js --citation-page YOUR_BRAND_ID --engines chatgpt,claude --days 14 --measurement-mode search_requested --cursor "NEXT_CURSOR"`, matching the original report's engine, day and request-mode selections (omit the flags that used defaults). This prints only the next JSON citation page, without rebuilding the report or needing provider keys. Omit `--cursor` to start a citation-only read; optionally set `--limit 1` through `--limit 100` (default 100). Repeat with each returned `next_cursor` until `has_more` is false. The cursor preserves the original time window and rejects incompatible scope, brand identity or active prompt roster changes. Restart from the first page if those change; pages read the current database, not an immutable cross-process snapshot. Matching rows include brand mentions without links, not just verified citations. Review private evidence before sharing. The existing database is opened read-only. For a privacy-preserving aggregate review without first saving private JSON, append `--markdown` (for example `node dist/cli.js --citation-page YOUR_BRAND_ID --engines chatgpt --markdown`). The same option works with a known continuation cursor. Markdown uses the same page-only review as `--render-citation-page` below, omits individual evidence and cursors, and cannot be used to continue pagination by itself. Use JSON when you need the exact evidence or next cursor; a later read may see a changed database.

**Save citation pages without overwriting evidence:** Add `--output citations-page-01.json` to `--citation-page YOUR_BRAND_ID` with your chosen scope and limit. Read the saved JSON for `next_cursor`, then pass that cursor with the same scope and a new filename (for example `--output citations-page-02.json`). For an aggregate review instead, use `--output citation-review.md --markdown`, keeping `--markdown` last. The CLI writes UTF-8 to a new file in an existing writable directory on a filesystem supporting hard links; stdout stays empty. Existing files, including the database and earlier pages, are not overwritten. Invalid scope, unavailable evidence or failed saves exit 1 without publishing a new page; invalid flags exit 2. This does not freeze the database across pages, verify citations or make private JSON safe to share. No provider calls are made.

**Look up a specific ranked source domain offline:** Run `node dist/cli.js --citation-page YOUR_BRAND_ID --engines chatgpt --days 14 --ranked-source-domain example.com --limit 1` to retrieve that exact normalized domain's ranked source summary even when it falls outside the default top-source shortlist. `ranked_source_domain_match_found` distinguishes a stored match from no match in the selected window; `top_sources` contains only the matching domain, with its stored observation counts and representative receipts. The lookup does not filter citation rows, change full-window counts or establish that a domain has never been cited. Copy a representative run and response ID into `--observation` to inspect the stored answer and source evidence. Keep the same domain and original scope if continuing with a cursor. This option takes a bare domain, is JSON-only (not `--markdown`), and makes no provider requests or database changes.

**Review a saved citation page offline:** Save the JSON from any `--citation-page` call, including a continuation or final page, then run `node dist/cli.js --render-citation-page page.json > page-review.md` (or `digestseo-mcp --render-citation-page page.json` in a release containing this feature). The Markdown groups that page's recorded citation types and URL provenance by engine and request mode, reports whether further pages were recorded and whether the requested identity filter was applied, and omits brand IDs, URLs, excerpts, prompts, response IDs and cursors. It does not imply that earlier pages were captured or reviewed, establish zero visibility, or verify links. Keep the private original JSON to continue pagination and verify evidence. Like `--render-report`, this accepts UTF-8 or BOM-marked UTF-16LE JSON up to 32 MiB, without a database or provider calls.

**Review ranked source domains without exporting a full audit:** Run `node dist/cli.js --render-source-window page.json` (or `digestseo-mcp --render-source-window page.json`) on saved citation-page JSON. This private Markdown view shows full-window source availability, the bounded ranked domain list (or an exact `--ranked-source-domain` lookup and its match status), and per-engine attribution with successful-response denominators, distinct prompt counts and capture times. It does not count paginated citation rows as source observations, infer missing sources, or independently verify citations. Domains and aggregate counts can be sensitive; review before sharing. URLs, paths, prompts, excerpts and receipt IDs are omitted. Use `--render-citation-page` instead for the individual page's aggregate URL provenance. Both views work without the original database or provider credentials; the source-window view requires compatible scope and ranking metadata, and fails without partial output when that evidence is inconsistent.

**Review citations directly from a saved audit:** Both `--render-citation-page audit-evidence.json` and `--render-source-window audit-evidence.json` also accept the original JSON from `--audit-report` or `--demo-report`. They review its embedded first page or full-window ranking without a separate export, so the review uses the same captured evidence as the audit. The saved scope must agree with the citation section (brand, engines, days and request mode); incompatible evidence fails without partial output. Synthetic audit reviews retain their demonstration-only warning, and cannot be continued using a real brand database. Keep the original JSON private for individual evidence and any real continuation cursor. No database or provider calls are made.

**Inspect an exact stored response offline:** Copy the `run_id` and `response_id` from any citation-page row or observation reference and run `node dist/cli.js --observation YOUR_BRAND_ID RUN_ID RESPONSE_ID`. The command returns the same JSON evidence as `get_observation_evidence`, including the measurement mode, prompt and identity scope, credential-redacted response excerpt, and up to five recorded provider source URLs. Optionally add `--focus-competitor DOMAIN` or `--focus-source-url "EXACT_REDACTED_URL"` to prioritize recorded evidence. Use the original brand and receipt IDs; mismatched, unsuccessful or missing observations and unrecorded focuses are rejected. This is a read-only inspection of stored evidence, not a fresh provider request, full answer or independent citation verification. Review private evidence before sharing.

**Inspect an observation using only a saved audit:** Run `node dist/cli.js --list-report-observations audit-evidence.json` to find the unique embedded run/response receipt pairs, their engines, measurement modes and evidence roles without printing excerpts, questions or URLs. The index is private because it contains receipt IDs. It covers representative embedded evidence only, not the complete observation inventory; an empty index does not establish zero visibility. Then run `node dist/cli.js --inspect-report-observation audit-evidence.json RUN_ID RESPONSE_ID` (or `digestseo-mcp --inspect-report-observation audit-evidence.json RUN_ID RESPONSE_ID` in a release containing this feature). The command returns all embedded copies for that exact pair, labeled as source examples, brand mentions, competitor mentions or content gaps, preserving their separately focused excerpts. These roles can describe the same response and must not be counted separately. Both outputs retain the synthetic label when applicable. The commands check receipt scope, not the authenticity of the file or accuracy of citations. Exit 1 with no output means the evidence could not be read or, for inspection, the receipt was not embedded. Use `--observation` with the original database if needed. The input follows the same 32 MiB and encoding limits as `--render-report`; no database access or provider calls occur.

Both report modes also include weekly visibility history for the selected window (30 UTC calendar days by default; Monday-start weeks, including partial boundary weeks), scoped to the current brand identity and currently active buyer questions. The JSON `history` section contains the underlying `get_visibility_history` result, including request-mode breakdowns and prompt-roster comparability. Markdown lists each measured week, engine and request mode separately, with brand mentions, usable responses and score. Missing weeks, selected engines and modes are unmeasured, not zero; a change in sample size, prompt roster or request mode limits like-for-like comparisons. This is stored evidence, not a fresh scan or a ranking history.

Both JSON report modes include `comparison_observations` (the returned brand and competitor mention samples, up to five per target) and `content_gap_observations` (the returned shortlist of competitor-only losses). Each resolves the original run and response IDs through `get_observation_evidence`. Competitor samples prioritize the named competitor; gap excerpts prioritize one recorded competitor per observation. Inspect the measurement mode, identity scope and excerpt before quoting. These are bounded, best-effort excerpts, not exhaustive loss counts or independently verified source citations. Stored export requires at least one successful eligible visibility observation; a brand without such evidence cannot yet produce this report.

**Portable Agent Skill (optional):** Assistants supporting [Agent Skills](https://agentskills.io/) can install this repository's GEO workflow guidance using `npx skills add AKzar1el/mcp-geo --skill mcp-geo`. This installs instructions only, not the MCP server or provider credentials; configure `npx -y @digestseo/mcp-geo` separately in your MCP host.

**Claude Desktop / any MCP client (npx):**

```json
{
  "mcpServers": {
    "digestseo": {
      "command": "npx",
      "args": ["-y", "@digestseo/mcp-geo"],
      "env": {
        "OPENAI_API_KEY": "sk-...",
        "GEMINI_API_KEY": "your_key_here"
      }
    }
  }
}
```

**ChatGPT (remote MCP):** ChatGPT does not connect directly to local STDIO MCP servers. For ChatGPT, use the [self-hosted remote MCP setup](#chatgpt-remote-mcp) below, or the [OpenAI Secure MCP Tunnel setup](#chatgpt-localprivate-via-openai-secure-mcp-tunnel) for a server running on a local/private machine. The public `geo-mcp.digestseo.com/mcp` endpoint is not a turnkey no-key fresh-scan service.

**Perplexity Computer (remote MCP):** Perplexity Computer supports custom remote MCP connectors on eligible plans. After self-hosting mcp-geo, open **Account settings > Connectors > + Custom connector**, choose **Remote**, name it `digestseo`, and enter your own deployment's `https://<worker-host>/mcp` URL. Use the connector's OAuth option for the Worker flow; configure the required `CONNECT_SECRET` in your Worker and enter it in the browser gate during connection. Do not use the public `geo-mcp.digestseo.com/mcp` endpoint as a turnkey no-key scan service. See Perplexity's current [Computer connector guidance](https://www.perplexity.ai/changelog/what-we-shipped---march-13-2026).

**Perplexity Portable Computer (local STDIO):** On supported hardware with a Perplexity Pro/Max local model, open **Settings > MCP servers > Add server > Local (stdio)** and name the server `digestseo`. Portable requires an **absolute Command path**: on Windows use `C:\Windows\System32\cmd.exe` with arguments `/d`, `/s`, `/c`, and `npx -y @digestseo/mcp-geo` (each on its own line); on Linux use the absolute `npx` path with `-y` and `@digestseo/mcp-geo` as separate arguments. Select **Test**, then **Add**. Node.js 22.13+ is required. No provider keys are needed for tool discovery; engine-backed scans can incur provider charges. Portable's local tools are distinct from cloud Computer's Remote/OAuth connector. See the [local Portable setup guide](llms-install.md#perplexity-portable-computer-local-stdio) and [Perplexity's official instructions](https://www.perplexity.ai/help-center/en/articles/20260915-what-is-portable-computer).

**Replit Agent (remote MCP):** after self-hosting mcp-geo, open **Integrations -> MCP Servers for Replit Agent -> Add MCP server**, name it `digestseo`, and enter your own deployment's `https://<worker-host>/mcp` URL. Choose the OAuth flow when prompted: Replit supports OAuth dynamic client registration (DCR), which the self-hosted Worker exposes through its standard discovery and registration endpoints. Select **Test & Save**, then complete the browser authorization step with the required `CONNECT_SECRET`. Replit supports remote HTTPS MCP servers rather than this package's local stdio process, so use your configured Worker URL and do not treat the public `geo-mcp.digestseo.com/mcp` endpoint as a turnkey provider-key service. See Replit's current [MCP guide](https://docs.replit.com/features/mcp/overview).

**Claude Code:**

```bash
claude mcp add --transport stdio digestseo -s user --env GEMINI_API_KEY=your_key_here -- npx -y @digestseo/mcp-geo
```

Or install the same local MCP integration through this repository's owner-controlled Claude Code marketplace:

```text
/plugin marketplace add AKzar1el/mcp-geo
/plugin install digestseo-geo@digestseo-mcp
```

The marketplace plugin uses the repository's `.mcp.json` to launch `npx -y @digestseo/mcp-geo`. Zero provider keys are enough for tool discovery; for engine-backed scans, make only the provider keys you want available to the Claude Code process. The direct `claude mcp add` command above remains the simplest option when you want to attach provider keys explicitly to the server configuration.

**Codex CLI:**

```bash
codex mcp add digestseo -- npx -y @digestseo/mcp-geo
```

The zero-key command is enough for tool discovery. Add only the provider keys you want with repeated `--env NAME=VALUE` options before the `--` when engine-backed scans are needed.

**Amp CLI:**

```bash
amp mcp add digestseo -- npx -y @digestseo/mcp-geo
```

Amp runs this as a local STDIO MCP server. The zero-key command is enough for tool discovery; before engine-backed scans, make only the provider keys you want available to the Amp process or configure them in Amp's local MCP `env` settings instead of committing secrets. See Amp's current [MCP guide](https://ampcode.com/docs/customize/mcp).

**OpenCode v2:**

```bash
opencode mcp add digestseo --global -- npx -y @digestseo/mcp-geo
```

OpenCode v2 runs this as a local STDIO server. Omit `--global` for project-only configuration. Zero keys are enough for MCP tool discovery. For engine-backed scans, edit the generated OpenCode v2 config and add only the provider variables you want under `mcp.servers.digestseo.environment`, mapping each to an environment reference such as `"OPENAI_API_KEY": "{env:OPENAI_API_KEY}"`; keep the actual secret value in the process environment rather than in the config file. Verify the connection with `opencode mcp list`. See the current [OpenCode v2 MCP guide](https://opencode.ai/v2/docs/mcp-servers).

**Mistral Vibe Code:** add mcp-geo to the user-level `~/.vibe/config.toml` or project-level `./.vibe/config.toml`:

```toml
[[mcp_servers]]
name = "digestseo"
transport = "stdio"
command = "npx"
args = ["-y", "@digestseo/mcp-geo"]
```

The zero-key entry is enough for tool discovery. For engine-backed scans, pass only the provider keys you want through Vibe's STDIO environment configuration or the environment inherited by Vibe instead of committing secrets. Use `/mcp digestseo` (or `/mcp`) in Vibe to verify the server and tools. See Mistral's current [MCP server guide](https://docs.mistral.ai/vibe/code/cli/mcp-servers) and [Vibe configuration reference](https://docs.mistral.ai/vibe/code/cli/configuration).

**LibreChat:** add mcp-geo to `librechat.yaml` as a local STDIO server:

```yaml
mcpServers:
  digestseo:
    type: stdio
    command: npx
    args:
      - -y
      - '@digestseo/mcp-geo'
```

Restart LibreChat after changing `librechat.yaml`. The zero-key entry is enough for MCP tool discovery. Before engine-backed scans, expose only the provider API keys you intend to use to the LibreChat process rather than committing secret values into the YAML file. See LibreChat's current [MCP configuration guide](https://www.librechat.ai/docs/configuration/librechat_yaml/object_structure/mcp_servers) and [MCP feature guide](https://www.librechat.ai/docs/features/mcp).

**AnythingLLM:** add mcp-geo from **Settings -> Agent Configuration -> MCP**, or merge this entry into `anythingllm_mcp_servers.json` in AnythingLLM's storage `plugins` directory:

```json
{
  "mcpServers": {
    "digestseo": {
      "command": "npx",
      "args": ["-y", "@digestseo/mcp-geo"]
    }
  }
}
```

AnythingLLM treats command-backed servers as local STDIO MCP servers and can start them when an agent needs their tools. The zero-key entry is enough for MCP discovery; before engine-backed scans, add only the provider environment variables you intend to use through AnythingLLM's MCP configuration or the process environment instead of committing raw secrets. See AnythingLLM's current [MCP compatibility guide](https://docs.anythingllm.com/mcp-compatibility/overview).

**Langflow:** open **Settings -> MCP Servers** (or the MCP sidebar -> **Add MCP Server**), choose **STDIO**, name the server `digestseo`, set Command to `npx`, and add Arguments `-y` and `@digestseo/mcp-geo`. The zero-key server is enough for MCP tool discovery; before engine-backed scans, add only the provider keys you intend to use in Langflow's MCP **Environment Variables** fields rather than storing raw secrets in a flow. Then select the saved server from an **MCP Tools** component and connect its tools to a Langflow Agent. If Langflow itself runs in Docker, its image must include Node.js before it can launch an `npx` server. See Langflow's current [MCP client guide](https://docs.langflow.org/mcp-client).

**Flowise:** for a **local/self-hosted Flowise instance**, add a **Custom MCP** tool to an Agent and use STDIO with `{"command":"npx","args":["-y","@digestseo/mcp-geo"]}`. Refresh **Available Actions** to load the thirteen mcp-geo tools. Zero provider keys are enough for discovery; before engine-backed scans, make only the provider keys you intend to use available to the Flowise process/service environment. Flowise explicitly recommends STDIO only when it is running locally rather than in a cloud service because the `npx` package is launched on the Flowise host. See Flowise's current [Tools & MCP guide](https://docs.flowiseai.com/tutorials/tools-and-mcp).

**Kilo Code:** open **Settings -> Agent Behaviour -> MCP Servers**, add a **Local (stdio)** server named `digestseo`, and launch `npx` with arguments `-y` and `@digestseo/mcp-geo`. The equivalent macOS/Linux `kilo.jsonc` entry is:

```json
{
  "mcp": {
    "digestseo": {
      "type": "local",
      "command": ["npx", "-y", "@digestseo/mcp-geo"],
      "enabled": true
    }
  }
}
```

On Windows, Kilo's current guidance uses `"command": ["cmd", "/c", "npx", "-y", "@digestseo/mcp-geo"]`. Zero provider keys are enough for discovery. Before engine-backed scans, add only the provider keys you intend to use through Kilo's MCP environment settings or the local process environment, and keep raw secrets out of project-level `kilo.jsonc`. See Kilo Code's current [MCP configuration guide](https://kilo.ai/docs/automate/mcp/using-in-kilo-code) and [CLI MCP guide](https://kilo.ai/docs/automate/mcp/using-in-cli).

**Google Antigravity:** Antigravity 2.0, Antigravity CLI, and Antigravity IDE can launch custom local STDIO MCP servers. In the IDE, open the agent panel -> **MCP Servers -> Manage MCP Servers -> View raw config**; from the CLI, `/mcp` opens the interactive MCP manager. Add `digestseo` to the global `~/.gemini/config/mcp_config.json` or a workspace `.agents/mcp_config.json`:

```json
{
  "mcpServers": {
    "digestseo": {
      "command": "npx",
      "args": ["-y", "@digestseo/mcp-geo"]
    }
  }
}
```

The zero-key configuration is enough for MCP tool discovery. Before engine-backed scans, expose only the provider keys you intend to use through the local server environment; if you use workspace `.agents/mcp_config.json`, keep raw secrets out of any shared or committed copy. See Google's current [Antigravity MCP guide](https://www.antigravity.google/docs/mcp).

**Cherry Studio:** open **Settings -> MCP -> MCP Servers -> Add**, choose **STDIO**, name the server `digestseo`, set Command to `npx`, and add Arguments `-y` and `@digestseo/mcp-geo`. The zero-key server is enough for MCP tool discovery. Before engine-backed scans, add only the provider keys you intend to use in Cherry Studio's MCP environment-variable fields rather than putting secrets in prompts or screenshots. Enable the server, inspect its **Tools**, then bind it to the intended Agent under **Work -> Agent -> Edit -> MCP**. See Cherry Studio's current official [MCP configuration guide](https://github.com/CherryHQ/cherry-studio-docs/blob/main/i18n/english/advanced-basic/mcp/config.md) and [MCP workflow guide](https://github.com/CherryHQ/cherry-studio-docs/blob/main/advanced-basic/extensions/mcp/README.md).

**Raycast AI:** open **Install MCP Server** (or **Manage MCP Servers -> Install New Server**), choose **Standard Input/Output**, set Command to `npx`, and set Arguments to `-y` and `@digestseo/mcp-geo`. The zero-key install is enough for tool discovery. Before engine-backed scans, add only the provider keys you want in Raycast's MCP **Environment** fields rather than hard-coding them into shared project files. Restart Raycast if `npx` was added to `PATH` after Raycast started. See Raycast's current [MCP manual](https://manual.raycast.com/ai/model-context-protocol).

**Msty Studio:** open **Toolbox -> Add New Tool**, choose **STDIO / JSON**, and use:

```json
{
  "command": "npx",
  "args": ["-y", "@digestseo/mcp-geo"]
}
```

The zero-key tool is enough for MCP discovery. For engine-backed scans, define only the provider keys you want in Msty Studio **Environments** and attach them to the tool rather than storing raw secrets in shared files. Msty Studio Desktop can run the tool locally; Studio Web needs its documented Desktop/Sidecar connection for local MCP tools. See Msty Studio's current [Toolbox MCP guide](https://docs.msty.ai/studio/toolbox/tools) and [environment guide](https://docs.msty.ai/studio/workspaces/environment).

**Jan Desktop / Jan Agent:** in Jan Desktop open **Settings -> MCP Servers -> + Add MCP Server**, choose **STDIO**, set Command to `npx`, and add Args `-y` and `@digestseo/mcp-geo`. The zero-key server is enough for tool discovery; add only the provider keys you intend to use through Jan's MCP **Env** fields. Jan Agent reads the same MCP configuration, or you can add it from the terminal with `jan cli mcp add digestseo --command npx --arg -y --arg @digestseo/mcp-geo` and then enable it. If you run **Path B** on your own Worker, Jan also supports **HTTP** MCP servers at `https://<worker-host>/mcp` and handles advertised OAuth with metadata discovery, dynamic client registration, and authorization-code + PKCE. Do not present the public DigestSEO endpoint as a turnkey provider-key service. See Jan's current [MCP server guide](https://www.jan.ai/docs/desktop/integrations/mcp-servers) and [Agent MCP guide](https://www.jan.ai/docs/agent/mcp).

**Zed:** open **Settings -> AI -> MCP Servers**, choose **Add Server -> Add Local Server**, and configure `digestseo` with command `npx` and arguments `-y`, `@digestseo/mcp-geo`. The zero-key local server is enough for tool discovery; for engine-backed scans, add only the provider keys you intend to use in Zed's local MCP `env` map rather than committing secrets into shared project settings. If you run **Path B** on your own Worker instead, choose **Add Remote Server** and use `https://<worker-host>/mcp`; when no `Authorization` header is configured, Zed uses the standard MCP OAuth flow. Do not treat the public DigestSEO endpoint as a turnkey provider-key service. See Zed's current [MCP guide](https://zed.dev/docs/ai/mcp).

**TraeCode:** open **Settings -> MCP -> Add -> Manually add** and paste this local STDIO configuration, or save the same `mcpServers` object as `.trae/mcp.json` in a trusted project:

```json
{
  "mcpServers": {
    "digestseo": {
      "command": "npx",
      "args": ["-y", "@digestseo/mcp-geo"]
    }
  }
}
```

TraeCode recommends NPX/UVX for local MCP servers and supports `env` values when engine-backed scans need provider keys. The zero-key form is enough for discovery; keep raw provider secrets out of project-level `.trae/mcp.json`. TraeCode CLI can also load that project-level MCP file, or you can add an equivalent `stdio` entry through `traecli config edit` and inspect it with `/mcp`. See TraeCode's current [IDE MCP setup](https://docs.trae.cn/ide_add-mcp-servers) and [CLI MCP guide](https://docs.trae.cn/cli_model-context-protocol).

**Qwen Code:** this repository already ships the portable Agent Plugins v1 metadata that Qwen Code can load directly from GitHub:

```bash
qwen extensions install AKzar1el/mcp-geo
```

Or add only the local MCP server as a user-scoped STDIO entry:

```bash
qwen mcp add --scope user digestseo npx -y @digestseo/mcp-geo
qwen mcp list
```

Qwen Code natively supports Agent Plugins v1, including the repository's root `plugin.json` + `mcp.json`, so the extension path reuses the same `npx -y @digestseo/mcp-geo` server without another wrapper. Direct MCP configuration is stored in `~/.qwen/settings.json`; project-scoped servers can instead live in `.qwen/settings.json` under `mcpServers`. The zero-key setup is enough for tool discovery. Before engine-backed scans, expose only the provider variables you intend to use to the Qwen process, or reference existing environment variables from the MCP `env` map instead of committing raw keys to project settings. Start Qwen Code and run `/mcp` to verify the server and tools. See Qwen Code's current [extension guide](https://qwenlm.github.io/qwen-code-docs/en/users/extension/introduction/) and [MCP server guide](https://qwenlm.github.io/qwen-code-docs/en/users/features/mcp/).

**Augment Code / Auggie:** in the Augment extension for VS Code or JetBrains, open **Settings -> MCP servers** and use **Import from JSON** with:

```json
{
  "mcpServers": {
    "digestseo": {
      "command": "npx",
      "args": ["-y", "@digestseo/mcp-geo"]
    }
  }
}
```

For Auggie CLI, the equivalent user-level install is:

```bash
auggie mcp add digestseo -- npx -y @digestseo/mcp-geo
auggie mcp list
```

Auggie persists MCP servers in `~/.augment/settings.json`; run `/mcp` in an Auggie session to inspect them. The zero-key setup is enough for tool discovery. Before engine-backed scans, add only the provider keys you intend to use through Augment's MCP environment fields or Auggie's `--env NAME=VALUE` option rather than committing raw secrets. If the thirteen local tools consume too much agent context, Augment's optional **MCP Tool Search** can load tool schemas on demand. See Augment's current [MCP setup guide](https://docs.augmentcode.com/setup-augment/mcp) and [Auggie integrations/MCP guide](https://docs.augmentcode.com/cli/integrations).

**GitHub Copilot CLI:**

```bash
copilot mcp add digestseo -- npx -y @digestseo/mcp-geo
```

The base install starts with zero provider keys so tool discovery works. Add only the engine keys you want with Copilot CLI's `--env NAME=VALUE` option before running scans.

**GitHub Copilot cloud agent / code review:** repository administrators can also add mcp-geo under **Settings -> Copilot -> MCP servers**. Use the local npm package rather than the hosted OAuth endpoint, because Copilot cloud agent and code review do not currently support remote MCP servers that rely on OAuth.

Start with a conservative read-only profile because repository MCP tools can run autonomously:

```json
{
  "mcpServers": {
    "digestseo": {
      "type": "local",
      "command": "npx",
      "args": ["-y", "@digestseo/mcp-geo"],
      "tools": [
        "check_visibility",
        "get_visibility_history",
        "compare_competitors",
        "get_citations",
        "list_brands",
        "list_prompts"
      ]
    }
  }
}
```

Copilot code review only accepts tools whose MCP metadata marks them read-only; the tools above already publish `readOnlyHint: true`. This profile is useful when the task has access to an mcp-geo local database created during that run. For a task that should create/refresh visibility data, explicitly add only the mutating tools you intend to permit (for example `track_brand` and `refresh_brand`) and remember that `refresh_brand` can make billable provider calls.

Provider credentials belong in Copilot **Agents secrets/variables**, not in repository JSON. GitHub only exposes names prefixed `COPILOT_MCP_`; map a selected secret into mcp-geo with `env`, for example `"OPENAI_API_KEY": "$COPILOT_MCP_OPENAI_API_KEY"`. See GitHub's current [repository MCP configuration guide](https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/configure-mcp-servers).

**Portable Agent Plugin (GitHub Copilot / VS Code / Kiro and other Agent Plugins 1.0 clients):** this repository now ships the standard root `plugin.json` + `mcp.json` pair. GitHub Copilot CLI can install it directly from GitHub:

```bash
copilot plugin install AKzar1el/mcp-geo
```

In VS Code, run **Chat: Install Plugin from Source** and enter `https://github.com/AKzar1el/mcp-geo`. In Kiro, use **Powers -> Add Custom Power -> Import power from GitHub** with the same repository URL. The portable plugin launches `npx -y @digestseo/mcp-geo`; zero provider keys are enough for discovery, while engine-backed scans inherit only the provider keys you intentionally make available to the host client. Existing native install paths above remain valid.

**Qoder CLI:**

```bash
qoder mcp add digestseo -- npx -y @digestseo/mcp-geo
qoder mcp list
```

Qoder launches this as a local STDIO MCP server. The zero-key command is enough for tool discovery; make only the provider keys you want available to the Qoder process before engine-backed scans. If Qoder is already running, use `/mcp reload` to rediscover the server and tools. See Qoder's current [MCP server guide](https://docs.qoder.com/cli/mcp-servers) and [MCP reference](https://docs.qoder.com/cli/mcp-reference).

**Docker Agent:** Docker Agent can launch local STDIO MCP servers directly from agent YAML. Add this toolset to the agent that should use mcp-geo:

```yaml
toolsets:
  - type: mcp
    command: npx
    args: ["-y", "@digestseo/mcp-geo"]
```

The zero-key form is enough for tool discovery. For engine-backed scans, add only the provider keys you need under the toolset's `env:` map (Docker Agent supports `${env.NAME}` expansion) instead of committing secret values. See Docker's current [local MCP tool documentation](https://docs.docker.com/ai/docker-agent/tools/mcp/).

**goose:** add mcp-geo as a local STDIO extension in `~/.config/goose/config.yaml` (macOS/Linux) or `%APPDATA%\Block\goose\config\config.yaml` (Windows):

```yaml
extensions:
  digestseo-geo:
    type: stdio
    name: digestseo-geo
    enabled: true
    cmd: npx
    args: ["-y", "@digestseo/mcp-geo"]
    timeout: 300
```

The zero-key extension is enough for tool discovery. Before engine-backed scans, configure only the provider environment variables you want for this extension through goose's extension settings / secret storage instead of putting raw API keys in the YAML file. The same server can also be added interactively with `goose configure` -> **Add Extension** -> **Command-Line Extension**. See goose's current [extension setup](https://block.github.io/goose/docs/getting-started/using-extensions/) and [configuration reference](https://block.github.io/goose/docs/guides/config-files/).

**GitLab Duo CLI:** current GitLab Duo CLI releases can consume Claude-compatible plugin marketplaces directly. Register this repository and install the existing `digestseo-geo` plugin:

```bash
glab duo plugin marketplace add https://github.com/AKzar1el/mcp-geo.git
glab duo plugin install digestseo-geo@digestseo-mcp
```

The installed plugin loads the same local `npx -y @digestseo/mcp-geo` MCP server from `.mcp.json`. Zero provider keys allow discovery; make only the provider keys you want available to the GitLab Duo CLI process before engine-backed scans.

**Factory Droid:**

```bash
droid mcp add digestseo "npx -y @digestseo/mcp-geo"
droid mcp list
```

Droid runs this as a local STDIO MCP server. The zero-key install is enough for tool discovery; add only the provider keys you choose in Droid's user-level MCP configuration before engine-backed scans. Keep provider secrets out of project-level `.factory/mcp.json` files.

**Amazon Q Developer (IDE):** open the Q Developer chat panel ? **Tools** ? **+**, choose **STDIO**, name the server `digestseo`, set Command to `npx`, and add Arguments `-y` and `@digestseo/mcp-geo`. Add only the provider environment variables you want before running scans; zero keys still allow MCP tool discovery.

**Amazon Q Developer CLI:** add the same local STDIO server through Q's native MCP manager:

```bash
q mcp add --name digestseo --command npx --args '["-y", "@digestseo/mcp-geo"]'
q mcp list
```

The zero-key server is enough for MCP tool discovery. Before engine-backed scans, add only the provider variables you intend to use to the Q CLI MCP configuration instead of committing secrets to the repository. Amazon Q Developer CLI supports local process-backed MCP servers and manages them through `q mcp`; use `/tools` inside a Q session to inspect the tools that loaded. See AWS's current [Amazon Q Developer MCP guide](https://docs.aws.amazon.com/amazonq/latest/qdeveloper-ug/qdev-mcp.html) and [CLI MCP configuration reference](https://docs.aws.amazon.com/amazonq/latest/qdeveloper-ug/command-line-mcp-config-CLI.html).

**JetBrains AI Assistant (IDE):** open **Settings > Tools > AI Assistant > Model Context Protocol (MCP) > Add**, choose **STDIO**, and use:

```json
{
  "mcpServers": {
    "digestseo": {
      "command": "npx",
      "args": ["-y", "@digestseo/mcp-geo"]
    }
  }
}
```

JetBrains AI Assistant supports local STDIO and NPX MCP servers. The zero-key form is enough for tool discovery; before engine-backed scans, make only the provider keys you want available to the IDE process, or import an already-configured Claude MCP server.

**JetBrains Junie (CLI / IDE):** run `/mcp` in Junie CLI to open the MCP Installation Assistant. You can search the Official MCP Registry for `mcp-geo`, or add the local server manually in `.junie/mcp/mcp.json` for one project or `~/.junie/mcp/mcp.json` for your user:

```json
{
  "mcpServers": {
    "digestseo": {
      "command": "npx",
      "args": ["-y", "@digestseo/mcp-geo"]
    }
  }
}
```

Junie CLI and the Junie IDE plugin use the same MCP configuration. The zero-key server is enough for tool discovery; before engine-backed scans, make only the provider keys you intend to use available to the Junie process and keep raw secrets out of a shared or committed project `.junie/mcp/mcp.json`. Use `/mcp` to verify the active server and tools. See JetBrains' current [Junie CLI MCP guide](https://junie.jetbrains.com/docs/junie-cli-mcp-configuration.html) and [Junie IDE MCP settings](https://junie.jetbrains.com/docs/junie-plugin-mcp-settings.html).

**JetBrains Air:** this repository already ships the standard root `.mcp.json` that launches `npx -y @digestseo/mcp-geo`. In Air, open **Settings > AI > MCP Servers**, enable **MCP support** and **Launch workspace MCP servers**, then use the **Workspace** scope so Air reuses that checked-in file. The repository config contains no provider secrets and is sufficient for zero-key tool discovery. Engine-backed scans still require the selected provider keys in the local server process environment; keep them out of committed `.mcp.json`. See the [JetBrains Air MCP server guide](https://www.jetbrains.com/help/air/mcp-servers.html).

**Visual Studio 2022 17.14+ / Visual Studio 2026:** Visual Studio uses its own `servers`-shaped MCP configuration. Create `%USERPROFILE%\.mcp.json` for a user-wide install or `<SOLUTIONDIR>\.mcp.json` for one solution:

```json
{
  "servers": {
    "digestseo": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@digestseo/mcp-geo"]
    }
  }
}
```

Open GitHub Copilot Chat in **Agent** mode and use the **Tools** menu to verify `digestseo` is available. Zero provider keys are enough for tool discovery; before engine-backed scans, make only the provider keys you want available to the Visual Studio process rather than committing secrets into the solution file. See Microsoft's current [Visual Studio MCP setup](https://learn.microsoft.com/azure/developer/azure-mcp-server/get-started/tools/visual-studio).

**Cursor:**

[![Add to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=digestseo&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkBkaWdlc3RzZW8vbWNwLWdlbyJdLCJlbnYiOnsiT1BFTkFJX0FQSV9LRVkiOiIiLCJBTlRIUk9QSUNfQVBJX0tFWSI6IiIsIkdFTUlOSV9BUElfS0VZIjoiIiwiUEVSUExFWElUWV9BUElfS0VZIjoiIiwiU0VSUEFQSV9BUElfS0VZIjoiIn19)

**Devin (cloud / CLI / Desktop plugin):** install this repository's existing MCP plugin directly:

```bash
devin plugins install AKzar1el/mcp-geo
```

Alternatively, open **Customize > Plugins > Add plugin > From repository** in Devin and enter `AKzar1el/mcp-geo` at a scope you can manage. Devin recognizes this repository's Claude-compatible `.claude-plugin/plugin.json` and `.mcp.json`, which launch `npx -y @digestseo/mcp-geo` (no second server or package needed). Check `digestseo-geo` under **Customize > MCPs** and use a new Devin session to inspect its tools; STDIO servers are tested in a session, not with the remote **Test tools** control. CLI users can first check `devin plugins list`.

Zero provider keys allow tool discovery; engine-backed scans need only the selected provider keys supplied through Devin's supported secret/environment configuration, never committed to the plugin. The plugin uses local STDIO in Devin's session environment; it is not a turnkey connection to the public DigestSEO Worker. See [Devin's plugin instructions](https://docs.devin.ai/product-guides/plugins) and [custom MCP guidance](https://docs.devin.ai/work-with-devin/mcp).

**OpenHands CLI (local STDIO):** OpenHands can run the existing npm package as a local MCP server without a wrapper:

```bash
openhands mcp add digestseo --transport stdio npx -- -y @digestseo/mcp-geo
openhands mcp list
```

Start a new `openhands` conversation and enter `/mcp` to verify the `digestseo` tools. On Windows, use `npx.cmd` if `npx` is not directly executable. Current OpenHands CLI stores server settings in `~/.openhands/mcp.json` (JSON; pre-1.0 TOML configuration needs migration). No provider keys are needed for tool discovery. For engine-backed scans, configure only the required provider keys using OpenHands' `--env` option or a private environment, never a committed file; provider usage may incur costs. This local process is not the hosted DigestSEO OAuth Worker. See the [OpenHands MCP instructions](https://github.com/OpenHands/docs/blob/main/openhands/usage/cli/mcp-servers.mdx).

**Kimi Code CLI (local STDIO):** Add the existing npm server to `~/.kimi-code/mcp.json` (user-wide) or `.kimi-code/mcp.json` in a trusted project:

```json
{
  "mcpServers": {
    "digestseo": {
      "command": "npx",
      "args": ["-y", "@digestseo/mcp-geo"]
    }
  }
}
```

Start a new Kimi Code CLI session and use `/mcp` to inspect the `digestseo` tools; `/mcp-config` manages server entries. Node.js 22.13+ is required. No provider keys are needed for tool discovery. Before engine-backed scans, provide only the optional provider credentials you intend to use through a private environment or Kimi's local `env` configuration, never a committed project file; provider usage may incur charges. Kimi Code prompts for trust when project-level MCP configuration can launch local commands, so inspect it before enabling. This is local STDIO, not a turnkey connection to the hosted DigestSEO OAuth Worker. See the [Kimi Code MCP guide](https://moonshotai.github.io/kimi-code/en/customization/mcp.html).

**Windsurf:** open **Manage MCPs → View raw config** and add the local stdio package:

```json
{
  "mcpServers": {
    "digestseo": {
      "command": "npx",
      "args": ["-y", "@digestseo/mcp-geo"],
      "env": {
        "OPENAI_API_KEY": "sk-..."
      }
    }
  }
}
```

Use only the provider keys you want; zero keys still allow MCP tool discovery.

**Roo Code:** open **MCP Servers > Edit Global MCP**, or create `.roo/mcp.json` for a project-scoped install, and add:

```json
{
  "mcpServers": {
    "digestseo": {
      "command": "npx",
      "args": ["-y", "@digestseo/mcp-geo"]
    }
  }
}
```

Roo Code supports local STDIO MCP servers. The zero-key form is enough for tool discovery; add only the provider keys you want before scans. On Windows, if Roo cannot launch `npx` directly, use `"command": "cmd"` with `"args": ["/c", "npx", "-y", "@digestseo/mcp-geo"]`, matching Roo's documented Windows fallback.

**VS Code:** [Install the local stdio server in VS Code](vscode:mcp/install?%7B%22name%22%3A%22digestseo%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40digestseo%2Fmcp-geo%22%5D%7D). The base install starts with no provider keys so tool discovery works; add only the API keys you want in your VS Code MCP user configuration before running scans.

**LM Studio:** [Add the local stdio server to LM Studio](https://lmstudio.ai/install-mcp?name=digestseo&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkBkaWdlc3RzZW8vbWNwLWdlbyJdfQ%3D%3D). The base install starts with no provider keys so tool discovery works; add only the API keys you want in LM Studio's `mcp.json` before running scans.

**Kiro:** [![Add to Kiro](https://kiro.dev/images/add-to-kiro.svg)](https://kiro.dev/launch/mcp/add?name=digestseo&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40digestseo%2Fmcp-geo%22%5D%7D) for a one-click local install, or open the user MCP config (`~/.kiro/settings/mcp.json`) / workspace config (`.kiro/settings/mcp.json`) and add the local stdio package manually:

```json
{
  "mcpServers": {
    "digestseo": {
      "command": "npx",
      "args": ["-y", "@digestseo/mcp-geo"]
    }
  }
}
```

Kiro supports local STDIO MCP servers across its current surfaces. The zero-key form is enough for discovery; add only the provider environment variables you want before engine-backed scans. For remote use, self-host the Worker below and configure your own deployed `/mcp` URL instead. The public `geo-mcp.digestseo.com/mcp` endpoint is not a turnkey no-key fresh-scan service.

**Claude Desktop extension (one-click):** download the `.mcpb` bundle from the [latest release](https://github.com/AKzar1el/mcp-geo/releases/latest) and double-click it — Claude Desktop prompts for the API keys.

**First run:** ask your client to *"track acme.com as brand `acme` in the project management software category, then review its prompts"* — `track_brand` creates three provider-free starter prompts. Review `list_prompts` and customize with `set_prompts` for representative buyer queries before `refresh_brand` runs the first scan; `check_visibility` then shows scores. To opt in to token-billed Claude prompt generation, specify `prompt_generation='anthropic'`.

**Reading combined scores:** `check_visibility` reports each engine's observation time and a `freshness` range for the combined score. `mixed_age_warning=true` means at least one engine was measured 24 hours or more before the newest engine; `older_engines` identifies which. The overall score still averages available engine scores, not a synchronized new scan. Use `refresh_brand` to update old measurements before comparisons; this may incur configured provider API costs.

**Current buyer-question scores without rescanning:** `check_visibility(active_prompts_only=true)` scores only successful stored responses for the currently active prompt IDs. The default preserves historical scores, including retired buyer questions. `prompt_set_scope` identifies the selection and excluded successful response rows; engines without any observed active questions are unmeasured, not scored as zero. If none of the selected engines measured an active question, the tool explains that no current score can be established. Filtering stored data makes no provider requests, but missing questions still require an optional new scan to measure.

**Historical evidence timestamps:** `get_visibility_history.series[].per_engine_evidence[].observed_at` uses the latest successful, retry-deduplicated response capture time for the selected stored prompt cohort, not a potentially delayed scan completion time. With `active_prompts_only=true`, retired-prompt captures cannot make current buyer-question evidence appear fresh. Older records without capture provenance retain the legacy run completion/start fallback. Daily and weekly chart bucket dates remain completion-based for backward compatibility; they must not be interpreted as independent measurement dates. No extra provider requests or score changes are introduced.

**Search evidence vs. model-only answers:** `check_visibility.measurement_scope` separates the mean visibility score from engines whose live request uses search/SERP (`search_requested`) from engines without live search (`model_only`). The Claude and Gemini adapters currently use model-only generation; ChatGPT batch runs are also model-only. Each `per_engine` record carries its `measurement_mode`. `mixed_modes=true` means the legacy `overall_score` blends these unlike observations. Use optional `check_visibility(measurement_mode='search_requested', engines=[...])` or `measurement_mode='model_only'` to select the latest eligible **stored** run per engine before calculating its headline score; `measurement_scope.measurement_mode_filter` discloses this choice. For example, an older ChatGPT live score can be selected despite a newer batch run. Missing selected-mode engines are unmeasured, not zero. Separately, `run_mode='live'` or `run_mode='batch'` filters dispatch mode; omission preserves latest across modes and `live` does **not** imply search (Claude/Gemini remain model-only). Combining filters narrows evidence to their intersection. Each `get_citations.citations` row also reports `measurement_mode` from its stored run and engine. Even `search_requested` does **not** prove that a response returned verifiable citations: inspect the actual `url_source` and evidence, and never present model-generated links as independently observed AI-search citations. No additional provider calls are made to calculate this disclosure.

**Citation evidence after a brand identity change:** By default `get_citations` preserves the requested historical window, including scans from before a tracked name/domain/alias/exclusion change. When an identity boundary exists, `identity_attribution` states the boundary, each citation row supplies `identity_scope` (`current`, `historical`, or `unattributed`), and `top_sources[].identity_scopes` discloses which evidence periods contributed to that domain's counts. Optional `current_identity_only=true` filters **both citation pages and whole-window top sources** to runs started on or after that boundary, before pagination limits are applied. `identity_filter` discloses whether filtering was applied; without a recorded boundary, the full window is returned with a limitation instead of claiming a current-only result. Attribution uses originating run start, not response capture time; missing provenance is never assumed current. Stored evidence is not a fresh scan and filtering incurs no provider calls.

**Citation evidence for current buyer questions:** Optional `get_citations(active_prompts_only=true)` filters both paginated citations and full-window `top_sources` to currently active prompt IDs *before* applying page limits and source counts. The default includes historical responses from retired prompts; `prompt_set_scope` discloses the selected cohort and active prompt count. If no prompts are active, the active-only result is empty rather than presenting old evidence as current. This selector can be combined with `current_identity_only` and `engines=['claude','perplexity']` to match a selected audit surface set. `engine_scope` lists the requested engines and any without successful source observations in the window; such absence is not measured zero or proof a scan was configured or attempted. The legacy single `engine` parameter remains supported, but cannot be combined with nonempty `engines`. Active-only cursors are invalidated when the buyer-question roster changes, and selected-engine cursors reject a changed engine set; previously issued historical cursors remain supported. Stored observations of active questions may still be old and do not prove a fresh scan; the filters make no provider requests.

AI agents installing this server: follow [llms-install.md](https://github.com/AKzar1el/mcp-geo/blob/main/llms-install.md). Prefer a remote server with cron auto-refresh? Self-host on Cloudflare Workers below.

---

**mcp-geo** is an open-source **AI visibility tracker** that measures how often your brand is cited by ChatGPT, Claude, Perplexity, Gemini, Grok, Google AI Overviews, and Google AI Mode. It's the **GEO** (Generative Engine Optimization) and **AEO** (Answer Engine Optimization) equivalent of Google Search Console — built as an MCP server so you can query your AI visibility data directly inside ChatGPT through a configured remote MCP app, Claude.ai, Claude Desktop, Claude Code, GitHub Copilot CLI, Cursor, Codex CLI, or any MCP-compatible client.

Canonical product page: [DigestSEO mcp-geo — AI Visibility MCP Server](https://digestseo.com/geo-mcp/)

Engineering case study: [DigestSEO MCP Suite — AI visibility, Search Console, web validation, and trend intelligence](https://tomiseregi.si/projects/digestseo-mcp-suite)

The project is part of the [DigestSEO MCP suite](https://digestseo.com/geo-mcp/). For a self-hosted remote server, follow [Getting Started](#getting-started).

---

## What it produces

Connect via MCP and ask an assistant to *"Run an AI visibility analysis on [my brand]"* to synthesize a memo from the per-engine measurements actually available. Results depend on configured providers and successful scans; there is no fixed completion-time or citation guarantee. [Preview the example report above](#see-your-first-result).

*[View the full report including content gaps, engine recommendations, and synthesis →](https://github.com/AKzar1el/mcp-geo/blob/main/docs/demo-report-full.png)*

Want to reproduce the same evidence-first structure with your own data? Use the [reusable AI Visibility Audit report prompt](https://github.com/AKzar1el/mcp-geo/blob/main/docs/ai-visibility-audit-report-prompt.md).

The report above was generated by Claude through the digestseo-mcp MCP server. The conversation chained five hosted tools — `visibility.check`, `visibility.compare`, `visibility.citations` (Perplexity + Claude), and `visibility.content_gaps` — to produce a 4-engine analysis with citation excerpts and a 3-recommendation strategy memo.

---

<a id="whats-new"></a>

## Selected earlier improvements

These entries describe earlier releases. For the full release history and current unreleased changes, see [CHANGELOG.md](CHANGELOG.md).

### [0.3.31] - October 30, 2026

- **Correct brand counts in long AI responses:** links appearing beyond the first 20 retained response-text citation hosts are still counted for brand visibility, without growing the evidence display.
- **More reliable provider-native citations:** brand links beyond the first 30 retained native citation URLs are still recognized across OpenAI, Grok, Perplexity, Google AI Mode, and AI Overviews, with strict host matching.

### [0.3.30] - October 29, 2026

- **More complete Gemini and Claude evidence:** Gemini multipart non-thinking text and Anthropic multiple response text blocks are now aggregated for visibility analysis, with regression tests.
- **Portable Agent Skill setup:** guidance for compatible MCP agents reuses the existing local package and optional provider-key configuration.
- **Safer repository defaults:** root plaintext secret-copy files are ignored to reduce accidental commits; provider credentials remain user-managed.

### [0.3.29] - October 26, 2026

- **Complete OpenAI Batch audit results:** incomplete provider result sets now fail explicitly instead of silently omitting requested prompts, while unknown-ID validation remains enforced.
- **More accurate brand citation matching:** citation URLs ending with sentence punctuation are recognized without counting punctuation as part of the URL.

### [0.3.28] - October 25, 2026

- **Reliable OpenAI Batch terminal status:** failed, expired, and cancelled batches now stop indefinite polling, preserve available partial results where present, and account for missing prompts without claiming successful scans. The existing model and provider settings are unchanged.
- **Broader native MCP onboarding:** first-party instructions for Devin, Perplexity Portable, OpenHands CLI, and Kimi Code CLI reuse the existing local package, with safe optional provider-key guidance.
- **Clearer data handling:** local persistence and third-party API processing are described separately; offline Batch request regression tests protect the existing submission contract.
### [0.3.27] - October 24, 2026

- **MCP input-security hardening:** patched affected MCP SDK dependencies, bounded hosted HTTP requests to 256 KiB across modern and legacy paths, and capped tool-input collection elements to mitigate request-driven memory exhaustion. Existing authenticated and local stdio workflows are preserved.
- **More reliable cost guidance:** Anthropic Haiku estimates are now token- and workload-based, with no assumption of fixed per-prompt cost or guaranteed trial credits.

### [0.3.26] - September 24, 2026

- **OAuth 1.0 resource correctness:** self-hosted Workers now bind OAuth grants and tokens to the canonical `${SELF_URL}/mcp` resource required by `@cloudflare/workers-oauth-provider` 1.0.0, with deployment guidance that prevents resource-host mismatches.
- **Broader coding-agent onboarding:** Google Antigravity, JetBrains Junie, GitHub Copilot cloud agent/code review, Qwen Code, and Augment Code / Auggie now have first-party-aligned local MCP setup paths using the published `npx -y @digestseo/mcp-geo` package.

### [0.3.25] - September 24, 2026

- **Complete hosted safety metadata:** all six hosted visibility tools now explicitly declare read-only, destructive, and open-world behavior for stricter MCP clients and plugin validators.
- **Broader native onboarding:** Langflow, Cherry Studio, Flowise, and Kilo Code setup now reuse the published local/self-hosted mcp-geo paths with zero-key discovery and secret-safe provider configuration.
- **Stronger audit fulfillment:** the reusable report prompt now turns the existing `top_sources` citation summary into recurring-source evidence before individual citation examples, without manufacturing derived metrics.

### [0.3.24] - September 23, 2026

- **Source-domain intelligence:** `get_citations` / `visibility.citations` now summarizes the most frequently cited engine-native source domains across the requested window, with prompt counts, contributing engines, representative URLs, and tracked-brand-domain flags.
- **Clear hosted MCP identity:** modern SDK-v2 discovery now exposes the human-readable GEO Tracker title, concise description, and canonical product URL without changing the stateless transport contract.
- **More native client onboarding:** Replit Agent remote-MCP and Jan Desktop / Jan Agent setup now reuse the existing local or self-hosted mcp-geo paths without introducing another package or hosted turnkey-provider claim.

### [0.3.23] - September 23, 2026

- **Current Grok model:** grounded Grok visibility scans now use xAI's current `grok-4.7` model while preserving the existing Responses API, required Web Search grounding, and BYOK flow.
- **AnythingLLM onboarding:** MCP Management / `anythingllm_mcp_servers.json` setup now covers the published local stdio package with zero-key discovery and secret-safe optional provider configuration.
- **Accurate Perplexity guidance:** setup text now matches the already-shipped Agent API `fast` preset and points to live pricing instead of stale Sonar/fixed per-prompt wording.

### [0.3.22] - September 23, 2026

- **Perplexity retirement-safe:** Perplexity scans now use the Agent API `fast` preset instead of the retiring fixed Sonar model selector, preserving grounded web-search visibility after the September 27 Sonar retirement.
- **Current plugin discovery truth:** portable Agent Plugin and Claude marketplace metadata now include Google AI Mode alongside the other supported AI-search surfaces.
- **Amazon Q Developer CLI:** native `q mcp` onboarding now covers the existing local stdio package with zero-key discovery and secret-safe provider configuration.
- **Accurate self-hosting guidance:** setup documentation now reflects the stateless SDK-v2 hosted MCP path and current manual-refresh scheduling behavior.

### [0.3.21] - September 22, 2026

- **Stateless hosted MCP:** OAuth-protected `/mcp` traffic now uses Cloudflare's SDK-v2 `createMcpHandler` path with legacy stateless compatibility and explicit Host/Origin validation, while the old Durable Object binding remains only as a conservative migration hold.
- **Leaner tool context:** all thirteen MCP tools now expose concise example-led descriptions and complete input-parameter guidance, reducing client context overhead and making tool selection clearer.

### [0.3.20] - September 22, 2026

- **Bounded provider requests:** external AI-provider and SerpAPI calls now time out after 90 seconds instead of allowing a stalled upstream API to hang a scan indefinitely.
- **Durable manual Worker scans:** authenticated `/admin/run-live` requests can set `wait_for_completion: true` so manual/operator refreshes remain attached until service-binding engine work finishes.

### [0.3.19] - September 22, 2026

- **Google AI Mode:** opt in with `SERPAPI_AI_MODE_ENABLED=true` to measure Google AI Mode separately through SerpAPI, including citation/source evidence when returned.
- **Google sampling scope:** Google AI Overviews and AI Mode searches currently use `gl=us` and `hl=en` (US location, English interface). `check_visibility.google_search_sampling` explicitly identifies this scope when those engines have stored results. Do not interpret these samples as worldwide or multilingual visibility measurements.
- **Safe tracked-brand corrections:** local MCP users can call `update_brand` to change identity, competitors, aliases, exclusions, or refresh cadence without replacing prompts or historical runs.
- **Manual scheduling:** set `refresh_frequency` to `manual` to pause self-hosted scheduled scans while keeping explicit `refresh_brand` available.

### [0.3.18] - September 21, 2026

- **Grok visibility coverage:** opt in with XAI_API_KEY to measure grounded Grok answers via xAI Web Search alongside ChatGPT, Claude, Perplexity, Gemini, and Google AI Overviews.

### [0.3.17] - September 21, 2026

- **Exact user-defined measurement sets:** local MCP users can now call `set_prompts` to replace a brand's active prompts with 1-50 agreed buyer questions while preserving historical runs; repeated identical sets are a no-op.

### [0.3.16] - September 21, 2026

- **New-project Gemini compatibility:** Gemini scans now default to `gemini-3.1-flash-lite`, avoiding the Gemini 2.5 access restriction Google applies to some new projects while preserving the same GenerateContent integration.

### [0.3.15] - September 20, 2026

- **Clearer provider setup failures:** an explicit refresh request for an unconfigured engine now names the unavailable engine and explains how to recover instead of reporting that no engines at all are available.
- **Broader local-client onboarding:** copy-paste setup now covers Roo Code, Codex CLI, and OpenCode v2 in addition to the existing MCP clients.
- **Reliable installed README links:** npm-package readers are routed to durable GitHub URLs for documentation and report assets that are intentionally excluded from the tarball.

### [0.3.14] - September 20, 2026

- **Inspectable measurement inputs:** local MCP users can now call `list_prompts` to review the exact active buyer-intent prompt set for a tracked brand without regenerating or changing it.
- **Correct ChatGPT onboarding:** ChatGPT guidance now uses a configured remote MCP server or OpenAI Secure MCP Tunnel for local/private servers instead of advertising unsupported direct local STDIO registration.

### [0.3.13] - September 20, 2026

- **More faithful citation evidence:** get_citations now preserves the exact engine-native cited page URL, including path and query, when the provider returns one.
- **Current Gemini CLI gallery metadata:** the extension manifest now stays version-synchronized with the package, preventing stale gallery version labels after release.

### [0.3.12] - September 20, 2026

- **Better agent workflow guidance:** local and hosted MCP initialize responses now include concise server-level instructions for the correct brand → refresh → visibility flow, asynchronous hosted refresh behavior, and unavailable-engine semantics.

### [0.3.11] - September 19, 2026

- **More reliable scheduled tracking:** per-engine freshness and due-engine fan-out keep stale providers updating without needlessly rescanning fresh ones, while brands can choose daily or weekly cadence.
- **Safer request handling:** duplicate engine selections are deduplicated in hosted refresh and visibility reads, and hosted brand seeding rejects invalid refresh cadence values before persistence.
- **Complete Claude Desktop metadata:** the MCPB manifest now declares all nine fixed local tools, including `track_brand`, `list_brands`, and `generate_prompts`, matching the actual stdio server exposed after install.

### [0.3.10] - September 19, 2026

- **Safer BYOK refreshes:** duplicate engine names are deduplicated before provider dispatch so one request cannot accidentally trigger duplicate scans or provider charges.
- **Stronger MCP contracts:** winning/losing prompt and content-gap structured outputs now publish concrete schemas instead of opaque records, improving client-side validation and agent interoperability.
- **Better Registry installs:** Official MCP Registry metadata now advertises all five supported provider API keys as optional secret configuration for the npm stdio package.

### [0.3.9] - September 19, 2026

- **Transparent snapshot freshness:** visibility snapshots now expose each engine's own observation timestamp so older engine data cannot be mistaken for uniformly fresh results.
- **Auditable history trends:** visibility history now includes the usable-prompt denominator, brand-mention count, and observation time behind every per-engine score.

### [0.3.8] - September 19, 2026

- **More reliable audit evidence:** competitor comparisons now honor their requested multi-day window across all usable runs and return exact mention counts; citation excerpts and provider-free content-gap fallbacks are grounded in the same underlying evidence.
- **Broader local install reach:** added Amazon Q Developer IDE setup for the existing local stdio package.

### [0.3.7] - September 19, 2026

- **Exact audit prompt count:** prompt generation now persists exactly the requested number of unique prompts or leaves the existing prompt set untouched, ensuring the requested prompt count is respected.

### [0.3.6] - September 18, 2026

- **Grounded ChatGPT scans:** live ChatGPT visibility uses web search, and domain-lookalike mention scoring was tightened.
- **Broader local install reach:** added Gemini CLI metadata plus one-click VS Code and LM Studio install paths.

### [0.3.5] - September 17, 2026

- **Provider/runtime correctness:** migrated Perplexity to the Agent API and kept plugin installs on the local stdio package rather than the unconfigured public Worker.
- **Trust/readiness:** added owned privacy disclosure, production-only MCPB packaging, and transparent audit score formulas.

### [0.3.4] - September 15, 2026

- **Claude Desktop MCPB portability:** the bundle no longer ships `better-sqlite3` native binaries; local storage uses built-in `node:sqlite` on Node.js 22.13+.
- **Registry accuracy:** official metadata now advertises the npm stdio package only while the public hosted endpoint is not a turnkey configured fresh-scan service.

### [0.3.2] — July 27, 2026

- **Published scoped package:** `@digestseo/mcp-geo` with synchronized Worker, MCP Registry, and MCPB metadata.
- **Hosted tool metadata:** `visibility.*` namespaces with typed input/output schemas; local stdio tool names remain flat.
- **Distribution and deployment:** dedicated `mcp-geo-db` D1 configuration, Cursor and Claude Code plugin metadata, and patched production dependency pins.

### [0.3.0] — July 2026

- **Local stdio CLI on npm** (`npx -y @digestseo/mcp-geo`): the same MCP tools backed by a local SQLite database (`~/.digestseo/digestseo.sqlite`) — no Cloudflare account needed. Engines run inline with your own API keys.
- **Local brand-management tools** (CLI only): `track_brand`, `list_brands`, `generate_prompts`. Workers deployments keep these behind the `X-Seed-Secret`-gated `/admin/*` routes.
- **Runtime-agnostic core** (`src/core/`) shared by the Worker and the CLI, with a `Db` contract implemented by D1 and better-sqlite3 adapters. All 0.2.1 accuracy and security fixes carry over to both runtimes.
- **Distribution metadata**: official MCP Registry `server.json`, MCPB desktop extension (`.mcpb` bundle), Dockerfile, `llms-install.md` for AI agents, release-publish workflow.

### [0.2.1] — June 2026

- **Historical 0.2.1 behavior:** `CONNECT_SECRET` was optional, and `/authorize` could auto-complete for any client that knew the Worker URL. Current source requires `CONNECT_SECRET` and fails closed without it. See [SECURITY.md](https://github.com/AKzar1el/mcp-geo/blob/main/SECURITY.md).
- **Accurate citation matching.** Brand/competitor mentions now require word boundaries (`acme` no longer matches "acmeshop"), and linked-citation checks require the exact domain or a subdomain (`notacme.com` no longer counts as a link to `acme.com`).
- **Per-brand `aliases` and `exclude_terms`.** Aliases always count as a mention; exclude terms suppress the bare-word match on the brand name and domain root — so "Monday" the brand stops matching "monday" the weekday, while `monday.com` still counts. Apply `migrations/0005_brand_alias_exclude.sql`; existing brands behave exactly as before.
- **`visibility.history` consistency.** Partially-finished runs now count toward history (matching `visibility.check`'s 0.2.0 behavior), and fully-failed runs no longer show up as fake zero scores.
- **CI + unit tests.** GitHub Actions runs `tsc --noEmit` plus a pure-function unit suite (`npm run test:unit`) covering mention matching, citation extraction, and score aggregation on every push.
- **Docs now recommend OpenAI + Anthropic as the starting engine pair** — Gemini capacity varies by model, project, and usage tier, so provider-specific quota variability could produce misleading first-run data as the documented cheapest path.
- Constant-time comparison for `SEED_SECRET` / `CONNECT_SECRET`.

### [0.2.0] — May 2026

- **Per-engine HTTP fan-out.** `/admin/run-live` now creates one runs row per engine and self-fetches `/admin/run-engine` once per engine. Each engine runs in its own worker invocation with its own free-plan 50-subrequest budget — a single-invocation fan-out used to burst past the cap mid-run and lose half the rows.
- **Service binding (`env.SELF`)** dispatches the per-engine fan-out through Cloudflare's internal fabric instead of a public-URL fetch, dodging the "Worker called itself" guard (error 1042) that silently blocks the latter.
- **Status column** on `prompt_responses` (`ok` / `failed` / `skipped`) plus `error_message`. Failed engine calls used to write `raw_response='ERROR: ...'` rows that downstream scoring treated as real zero-mention hits; now they're explicitly excluded.
- **FK-resistant inserts.** `/admin/run-engine` `INSERT OR IGNORE`s its runs row before persisting — D1 is eventually consistent across edge regions, and the upstream `INSERT INTO runs` from `/admin/run-live` doesn't always replicate before the downstream engine call lands. The IGNORE makes the FK happy either way.
- **Bulk D1 batch.** Each engine collects its 20 prompt results in memory then flushes inserts + cache writes + the final `UPDATE runs SET status='completed'` in a single `D1.batch()` call. Drops the per-invocation subrequest count from ~89 to ~26.
- **Relaxed visibility queries.** `getLatestCompletedRun` anchors on `EXISTS(ok rows)` instead of `status='completed'`, so partially-finished runs still surface their data in MCP tool output instead of silently disappearing.
- **New admin route `POST /admin/cleanup-failed-runs`** for one-shot deletion of legacy polluted rows after migrating to 0004.

### [0.1.1] — May 2026

- Manual install is now the canonical path. The unreliable bash setup script was removed; SETUP.md is self-contained and copy-pasteable, with every interactive wrangler prompt documented inline.

### [0.1.0] — May 2026

- Initial public release.
- 5-engine support: ChatGPT (`gpt-4o-mini`), Claude (`claude-haiku-4-5`), Perplexity (`sonar`), Gemini (`gemini-2.5-flash-lite`), and Google AI Overviews (via SerpAPI).
- 6 hosted MCP tools: `visibility.check`, `visibility.history`, `visibility.compare`, `visibility.citations`, `visibility.content_gaps`, `visibility.refresh`.
- Engines are opt-in based on which API keys you provide — set only the credentials you have, the rest skip gracefully.
- Cloudflare Cron Trigger that auto-refreshes tracked brands every 6h, respecting per-brand `refresh_frequency` (daily/weekly).
- D1-backed storage for brands, prompts, runs, citations, and a shared prompt cache.

---

## What Can This Do?

- **See which AI tools cite your brand and which don't** — get a per-engine breakdown of who's citing you for buyer-intent queries.
- **Track AI visibility weekly, automatically** — the built-in Cron Trigger re-runs scans on the cadence you configure per brand.
- **Incomplete scheduled scans** — one successful prompt does not make an entire engine fresh. Failed or missing prompt coverage is eligible for another attempt after at least 24 hours; weekly brands are capped at two attempts per rolling seven days. A retry currently reruns that engine's full active prompt set, not just failed prompts, and can consume provider quota or paid API credits. Set `refresh_frequency='manual'` to avoid automatic provider calls.
- **Compare your AI visibility to competitors** — share-of-voice percentages, prompts you win, prompts they win.
- **Find content gaps** — provider-free recommendations grounded in your actual losing prompts, with optional explicitly requested Claude Haiku analysis.
- **Use it inside Claude.ai conversations** — add the deployed Worker URL as a custom MCP connector and ask in natural language.
- **Self-hosted on your own Cloudflare account** — your API keys, your data, your cost ceiling. The free Workers + D1 tiers cover a single brand with daily refreshes.

*See [the example report above](#what-it-produces) for what this looks like in practice.*

---

## Available Tools

The seven visibility capabilities are shared across both transports, but the exposed MCP names are intentionally transport-specific: hosted/Worker connections use the `visibility.*` namespace, while the local stdio package uses flat names.

| Hosted / Worker | Local stdio | What it does | What you provide |
|---|---|---|---|
| `visibility.check` | `check_visibility` | Latest stored AI visibility snapshot for selected engines and optionally one request-mode cohort, with per-engine scores, winning prompts, and losing prompts. | `brand_id`, optional `engines[]`, `measurement_mode` (`model_only` or `search_requested`), `run_mode` (`live` or `batch`), `active_prompts_only` |
| `visibility.history` | `get_visibility_history` | Daily/weekly stored visibility trends with prompt-roster and model-only/search-requested evidence. Optional `current_identity_only=true` excludes old-identity/unattributable runs, and `active_prompts_only=true` scores only currently active buyer questions. Retired-only runs are unmeasured; historical defaults stay unchanged. Scope metadata discloses exclusions and measurement limitations. | `brand_id`, optional `days` (default 30), `granularity` (`daily`/`weekly`), `current_identity_only` and `active_prompts_only` (both default `false`) |
| `visibility.compare` | `compare_competitors` | Recorded share-of-voice with brand-only, co-mentioned and competitor-only evidence. `observation_coverage.per_engine` discloses successful responses, distinct runs/prompts and latest observation time for each observed engine so uneven sampling is visible; absent engines are not measured zeros. `identity_attribution` excludes old-identity run evidence from current comparison shares using the run start time (even when a response was captured later), while preserving historical runs. `outside_current_tracking` and `historical_coverage_note` warn when historical competitor coverage cannot be verified (new domains are not retroactively scored). | `brand_id`, optional `competitor_domains[]`, optional `days` |
| `visibility.citations` | `get_citations` | Paginated citation events — prompt, engine, excerpt, citation type and brand URL when present. Optional selected `engines`, current-identity and active buyer-prompt cohorts filter citation pages and source rankings before pagination; historical all-engine default retained. | `brand_id`, optional `days`, legacy single `engine` or `engines` (not both), `limit` (1-100), `current_identity_only` and `active_prompts_only` (both default `false`), `cursor` |
| `visibility.observation_evidence` | `get_observation_evidence` | Inspect an exact stored response reference, including a credential-redacted excerpt and up to five native source URLs. No provider requests; neither excerpts nor URLs are independently verified citations. | `brand_id`, `run_id`, `response_id`, optional `focus_competitor`, `focus_source_url` |
| `visibility.content_gaps` | `get_content_gaps` | Evidence-grounded recommendations with `loss_summary` counting all eligible observed competitor-only losses before the up-to-15-prompt evidence/recommendation shortlist (including measured per-engine loss counts, usable-prompt denominators, omitted prompt count and configured competitor count; no configured competitors means no competitive comparison). `losing_prompt_evidence` lists bounded stored prompt/run/response identifiers and each loss observation's `measurement_mode` for audit traceability (record references, **not verified citations**). `observation_coverage` reports usable active-prompt counts, each engine's latest successful active-prompt observation time (`refreshed_at`; run completion/start fallback for legacy undated successes, `null` when no usable observations), and `unmeasured_engines` with no usable selected-cohort/current-identity responses (including all-error runs and scans excluded after a name/domain/alias/exclusion change). `identity_attribution.stale_engines` identifies excluded pre-change scans; historical runs remain available. Neither an as-of timestamp nor an absent engine proves a successful full scan. Optional `measurement_mode` chooses each engine's latest eligible model-only or search-requested stored run, with the selection disclosed in `measurement_scope.measurement_mode_filter`; omission retains legacy mixed evidence. Neither mode proves a citation. `configuration_comparability` warns when usable scans predate brand-settings updates (possibly refresh cadence only). Optional Claude Haiku analysis requires explicit opt-in. | `brand_id`, optional `engines`, `measurement_mode` (`model_only` or `search_requested`), `max_recommendations` (1-10), `ai_analysis` (default `false`; `true` incurs Anthropic token charges and may retry once) |
| `visibility.refresh` | `refresh_brand` | Preview the selected scope without provider requests, or explicitly trigger a fresh scan for the approved configured engines (provider charges may apply). | `brand_id`, optional `engines[]` filter, `preview_only` (default `false`) |

Citation pages default to 50 rows; when `has_more=true`, send the returned `next_cursor` as `cursor` with the same `brand_id`, `days`, `engine` or `engines`, `measurement_mode`, `ranked_source_domain`, `current_identity_only` and `active_prompts_only` selections. A current-identity cursor becomes invalid if the tracked identity boundary changes, an active-prompt cursor if the active prompt IDs change, and an engine-scoped cursor if its selected engine set changes; restart from page one. Changing or dropping the request mode or ranked source lookup also requires restarting from page one, even though a ranked source lookup does not filter citation rows. Previously issued historical cursors remain supported. Pagination uses observation timestamps and stable run/prompt/response identifiers, not shifting offsets, and holds the first page's time window fixed. `top_sources` summarizes the entire selected window/cohort, not only the current page. `measurement_modes` distinguishes model-only from search-requested observations; neither mode proves the URL was independently verified. No extra provider requests are made to page stored evidence.

`source_observation_coverage.per_engine` reports how many successful stored responses contain at least one provider-listed URL eligible for `top_sources`, and how many do not, before page, ranking or exact-domain lookup limits. `with_rankable_sources_percent` uses successful stored observations as its denominator (one count per response regardless of how many links it contains). A measured 0% means no rankable source was stored; `null` means no usable observations for that engine. This is source-evidence availability, not a brand visibility score, live-link verification or proof of a search.

Competitor comparisons retain the legacy `prompts_you_win` field for compatibility; it means **any brand mention**, including responses also mentioning competitors. Use `prompts_brand_only` for brand mentions without tracked competitors and `prompts_co_mentioned` for brand-plus-competitor responses. Within each prompt, `you_mentioned_by` lists engines mentioning the tracked brand and `competitors_mentioned` lists tracked competitors named in those responses. The original `you_cited_by` and `competitors_cited` keys remain as compatible aliases, **not** evidence of linked source citations; use `get_citations` for those records. The cohorts are classified per engine response, so the same prompt can appear in both across different engines. Competitor `prompts_won_against_you` records competitor mentions when the brand is absent; neither field proves an exclusive ranking or recommendation.

The local stdio CLI (npx, desktop extension, Docker) additionally provides brand management — on a Workers deployment the same operations live behind the `X-Seed-Secret`-gated `/admin/*` routes instead:

| Tool (local CLI only) | What it does | What you provide |
|---|---|---|
| `track_brand` | Start tracking a brand with three provider-free category-anchored prompts by default. Returns `starter_prompt_limitations`: an absent category uses brand-name placeholders that may bias visibility scores; even category-specific starters need review. `prompt_generation='anthropic'` explicitly opts in to token-billed Claude generation (at most two attempts). | `brand_id`, `name`, `domain`, optional `category`, `competitors[]`, `aliases[]`, `exclude_terms[]`, `prompt_generation` (`fallback` default or `anthropic`), `prompt_count` (Anthropic only), `refresh_frequency` (`daily`/`weekly`/`manual`, default `weekly`) |
| `update_brand` | Correct an existing brand's domain, name, category, competitors, aliases, exclusions, or refresh cadence without replacing active prompts or historical runs. Set cadence to `manual` to pause scheduled Worker scans while keeping manual refresh available. If settings changed concurrently, review the latest metadata and retry (HTTP 409 for `/admin/update-brand`). | `brand_id` plus any fields to change |
| `list_brands` | List tracked brands with domains, competitors, aliases, exclusions, and active prompt counts. | — |
| `list_prompts` | Inspect the exact active buyer-intent prompts for a tracked brand without changing them. | `brand_id` |
| `set_prompts` | Replace the active prompt set with exact user-supplied buyer questions while preserving historical runs. If the active roster or category changes during review, re-read the current prompts and try again. | `brand_id`, `prompts[]` (1-50 unique questions) |
| `generate_prompts` | Regenerate a brand's prompt set via Claude Haiku (replaces active prompts, keeps history; rejects replacement if the active roster or brand category changed during generation). | `brand_id`, optional `count` (default 20) |

---

## Getting Started

### Step 1 — Get API keys

Engines are opt-in. Pick the ones you want; the rest skip silently.

Provider-backed scans use the operator's own credentials and may consume provider quota or incur charges. Check your account limits and applicable terms before running a live scan. The MCP package is MIT licensed.

- **OpenAI** — ChatGPT engine (`gpt-5-search-api`) with web search. [API documentation](https://developers.openai.com/api/docs/pricing) · [API keys](https://platform.openai.com/api-keys).
- **Anthropic** — Claude engine, prompt generation and optional content-gap analysis (Claude Haiku 4.5). `get_content_gaps` uses stored evidence unless `ai_analysis=true`; that option can make up to two additional provider calls. Anthropic prices Haiku 4.5 by input/output tokens; see the provider's [current terms](https://platform.claude.com/docs/en/about-claude/pricing) and [console](https://console.anthropic.com/).
- **Google AI Studio (Gemini)** — Gemini engine (`gemini-3.1-flash-lite`). Rate limits vary by model, project, and usage tier; check your project's active limits in AI Studio and consult the [rate-limit documentation](https://ai.google.dev/gemini-api/docs/rate-limits).
- **Perplexity** — Agent API `fast` preset for grounded web-search observations. [Agent API documentation](https://docs.perplexity.ai/docs/agent-api/quickstart).
- **xAI** — Grok engine (`grok-4.7`) with required Web Search grounding. [Console](https://console.x.ai/).
- **SerpAPI** — Google AI Overviews and optional Google AI Mode. One key serves both; AI Mode remains disabled by default because it adds a separate search request per prompt. Set `SERPAPI_AI_MODE_ENABLED=true` only when intentionally measuring that surface. [AI Mode API](https://serpapi.com/google-ai-mode-api).

Google AI Overviews and AI Mode currently sample **US location and English interface** (`gl=us`, `hl=en`). This does not measure worldwide or multilingual visibility. `check_visibility`, `get_visibility_history`, and `get_citations` return `google_search_sampling` when Google evidence is represented (or a Google citation engine is explicitly requested), so downstream reports can retain this geographic qualification. This metadata does not trigger another provider request.

**Recommended starting pair: OpenAI + Anthropic (Claude).** OpenAI provides grounded ChatGPT visibility through web search and bills search calls plus model tokens; Anthropic also powers prompt generation and content-gap analysis. Review current provider pricing before estimating recurring scan cost. Add Gemini, Perplexity, Grok, or SerpAPI deliberately once you want more coverage; Gemini capacity varies by model, project, and usage tier, and Google AI Overviews often returns no result (scored as a zero). Google AI Mode is a separate SerpAPI call and stays disabled until `SERPAPI_AI_MODE_ENABLED=true`, preventing an existing SerpAPI setup from silently doubling Google search calls.

### Step 2 — Deploy to your Cloudflare account

The deploy is 6 commands and takes about 5 minutes. See [SETUP.md](https://github.com/AKzar1el/mcp-geo/blob/main/SETUP.md) for the full walkthrough with explanations and troubleshooting, or follow the quick version below.

```bash
# 1. Install deps
npm install

# 2. Log in to Cloudflare
npx wrangler login

# 3. Copy the config template
cp wrangler.example.jsonc wrangler.jsonc

# 4. Create KV namespace + D1 database, paste each printed id into wrangler.jsonc
npx wrangler kv namespace create OAUTH_KV
npx wrangler d1 create mcp-geo-db

# 5. Set the required secret + at least one engine API key
#    Recommended starting pair — OpenAI uses web search plus model tokens; check current pricing:
npx wrangler secret put SEED_SECRET
npx wrangler secret put CONNECT_SECRET      # required for hosted OAuth authorization (see SECURITY.md)
npx wrangler secret put OPENAI_API_KEY      # ChatGPT engine
npx wrangler secret put ANTHROPIC_API_KEY   # Claude engine + prompt generation

# 6. Apply migrations and deploy
npx wrangler d1 migrations apply mcp-geo-db --remote
npx wrangler deploy
```

After deploying your own Worker, use that deployment's `/mcp` URL as the
remote endpoint, for example:

```
https://YOUR-WORKER-NAME.YOUR-SUBDOMAIN.workers.dev/mcp
```

Use your configured Worker URL for directory or client integrations. The
public `geo-mcp.digestseo.com/mcp` endpoint is not a no-key hosted substitute
for a deployment with engine provider credentials.

### Step 3 — Connect to your MCP client

After `wrangler deploy` finishes, you get a URL like
`https://digestseo-mcp.YOUR-SUBDOMAIN.workers.dev`.

#### Claude.ai (web)

Settings → Connectors → Add custom connector. Paste:

```
https://YOUR-WORKER-NAME.YOUR-SUBDOMAIN.workers.dev/mcp
```

Complete the OAuth handshake. The connector turns green when ready.

#### ChatGPT (remote MCP)

ChatGPT custom MCP apps connect to remote MCP servers, so use the `/mcp` URL
from your configured Worker deployment above. In ChatGPT, enable Developer
Mode/custom apps for your workspace and add that remote MCP URL. Availability
depends on your ChatGPT plan and workspace admin policy; OpenAI's current MCP
support does not require special `search` or `fetch` tool names.

```
https://YOUR-WORKER-NAME.YOUR-SUBDOMAIN.workers.dev/mcp
```

#### ChatGPT (local/private via OpenAI Secure MCP Tunnel)

OpenAI Secure MCP Tunnel is the supported bridge when you want ChatGPT to use
the local stdio package without exposing it as a public HTTPS server. Create a
tunnel in OpenAI Platform first, then keep `tunnel-client` running on the same
machine that launches mcp-geo. You need a tunnel ID, a tunnel runtime API key,
and ChatGPT developer-mode/tunnel permissions for the target workspace.

Make whichever provider keys you want to use available to the mcp-geo process,
then initialize a tunnel profile with the local package command:

```text
tunnel-client init --sample sample_mcp_stdio_local --profile digestseo --tunnel-id tunnel_0123456789abcdef0123456789abcdef --mcp-command "npx -y @digestseo/mcp-geo"
tunnel-client doctor --profile digestseo --explain
tunnel-client run --profile digestseo
```

While `tunnel-client run` is healthy, create a developer-mode app in ChatGPT,
choose **Tunnel** as the connection type, and select that tunnel. This path is
for private/local use; it does not publish mcp-geo as a public ChatGPT app.
Follow OpenAI's current [Secure MCP Tunnel guide](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) for tunnel creation, permissions, downloads, and troubleshooting.

#### Claude Code

```bash
claude mcp add --transport http digestseo https://YOUR-WORKER-NAME.YOUR-SUBDOMAIN.workers.dev/mcp
```

Then run `/mcp` inside Claude Code to complete the OAuth handshake in your browser.

#### Claude Desktop

Edit your Claude Desktop config:

- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`

```jsonc
{
  "mcpServers": {
    "digestseo": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://YOUR-WORKER-NAME.YOUR-SUBDOMAIN.workers.dev/mcp"
      ]
    }
  }
}
```

Restart Claude Desktop after editing.

#### Cursor

Edit `~/.cursor/mcp.json`:

```jsonc
{
  "mcpServers": {
    "digestseo": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://YOUR-WORKER-NAME.YOUR-SUBDOMAIN.workers.dev/mcp"
      ]
    }
  }
}
```

Restart Cursor.

#### Codex CLI

Add to `~/.codex/config.toml`:

```toml
[mcp_servers.digestseo]
command = "npx"
args = [
  "-y",
  "mcp-remote",
  "https://YOUR-WORKER-NAME.YOUR-SUBDOMAIN.workers.dev/mcp",
]
```

---

## Environment Variables Reference

| Variable | Required | Default | Description |
|---|---|---|---|
| `OPENAI_API_KEY` | opt-in | unset | Enables the ChatGPT engine. Without it, ChatGPT is skipped. |
| `ANTHROPIC_API_KEY` | opt-in | unset | Enables the Claude engine and permits explicitly requested prompt generation (`prompt_generation='anthropic'`) and content-gap analysis (`ai_analysis=true`). Merely configuring a key does not opt in to these helper calls. |
| `GEMINI_API_KEY` | opt-in | unset | Enables the Gemini engine. Rate limits vary by model, project, and usage tier; check the project's active limits in Google AI Studio (see Troubleshooting). |
| `PERPLEXITY_API_KEY` | opt-in | unset | Enables the Perplexity Agent API `fast` preset. Paid API usage; check current Agent API pricing. |
| `XAI_API_KEY` | opt-in | unset | Enables the Grok engine (`grok-4.7`) with required Web Search grounding. |
| `SERPAPI_API_KEY` | opt-in | unset | Enables Google AI Overviews via SerpAPI. Also provides the credential for Google AI Mode when the explicit flag below is enabled. |
| `SERPAPI_AI_MODE_ENABLED` | no | `false` | Set to `true` to add Google AI Mode as a separate visibility engine. It stays off by default to avoid unexpected extra SerpAPI calls/cost. |
| `SEED_SECRET` | **yes** | unset | Shared secret that gates every `/admin/*` route. Pick a high-entropy string. |
| `CONNECT_SECRET` | **yes (hosted OAuth)** | unset | The OAuth authorization endpoint returns HTTP 503 until this secret is configured. The browser flow then requires it before issuing a token. Existing OAuth tokens are not automatically revoked. See [SECURITY.md](https://github.com/AKzar1el/mcp-geo/blob/main/SECURITY.md). |
| `TURNSTILE_SITE_KEY` | no | unset | Reserved for forks that add a public `/check` form. Unused by the OSS build. |
| `TURNSTILE_SECRET_KEY` | no | unset | Same — reserved for forks. |

Provider credentials are set via `wrangler secret put VAR` in production or `.dev.vars` locally. `SERPAPI_AI_MODE_ENABLED` is a non-secret runtime flag and may be stored under Wrangler `vars` or set in the local process environment.

---

## Architecture

```mermaid
flowchart LR
    C["MCP client<br/>(Claude.ai / Claude Code / Cursor / ...)"] -- "MCP over HTTP + OAuth" --> W["Cloudflare Worker<br/>digestseo-mcp"]
    CRON["Cron Trigger<br/>every 6h"] --> W
    W --> MCP["Stateless MCP handler<br/>(SDK v2, 6 hosted tools)"]
    W -- "one self-fetch per engine<br/>via SELF service binding" --> RE["/admin/run-engine<br/>(own invocation per engine)"]
    RE --> E1["OpenAI"]
    RE --> E2["Anthropic"]
    RE --> E3["Gemini"]
    RE --> E4["Perplexity"]
    RE --> E5["xAI<br/>(Grok)"]
    RE --> E6["SerpAPI<br/>(AI Overviews / AI Mode)"]
    RE --> DB[("D1<br/>brands / prompts / runs /<br/>responses / cache")]
    MCP --> DB
```

The legacy `GeoMcpAgent` / `MCP_OBJECT` Durable Object binding is retained temporarily for migration compatibility, but current `/mcp` traffic is served by the stateless SDK v2 handler shown above.

Each engine runs in its own Worker invocation with its own free-plan 50-subrequest budget; results are flushed in a single `D1.batch()` per engine. The whole system fits the Cloudflare free tier for a single brand on a daily cadence.

---

## Security

- `/admin/*` is gated by `SEED_SECRET` (constant-time compared).
- `/mcp` requires OAuth; `CONNECT_SECRET` is required for new authorization grants. Without it, `/authorize` fails closed with HTTP 503. Connected clients can call `visibility.refresh` and spend your engine API credits, so protect and rotate the secret if compromised. Existing OAuth tokens are not revoked automatically.
- Engine keys live in Cloudflare's encrypted secret store, and brands, scan history, and cached responses are stored in your own D1 database. Scan prompts are sent to the AI providers you configure; see the [Privacy Policy](#privacy-policy).

Full details and vulnerability reporting: [SECURITY.md](https://github.com/AKzar1el/mcp-geo/blob/main/SECURITY.md).

---

## Sample Prompts

*The [example report above](#what-it-produces) was generated by the first prompt below.*

Once the connector is live in Claude.ai (or any MCP client), try:

| Tool | Example prompt |
|---|---|
| `visibility.check` | "How visible is brand_id `acme` on AI right now?" |
| `visibility.history` | "Show me the visibility trend for `acme` over the last 60 days, daily." |
| `visibility.compare` | "Compare `acme` against asana.com and monday.com over the last 14 days." |
| `visibility.citations` | "Show me real Perplexity citations for `acme` from the last week." |
| `visibility.content_gaps` | "What content should `acme` publish to close its visibility gap? Give me the top 5." |
| `visibility.refresh` | "Refresh `acme` across every available engine right now." |
| `visibility.refresh` | "Refresh `acme` but only for Gemini and Claude." |

---

## Hosted Version

The hosted implementation uses Cloudflare Workers and D1. See the [self-hosted setup](#getting-started) and [security guidance](#security) for deployment requirements. The public demonstration is not a turnkey scan endpoint; live measurements use the operator's configured providers.

---

## Troubleshooting

- **Worker deploys but tools return empty data** — at least one engine API key is missing. Check `wrangler secret list` and add the keys you intend to use. Engines without keys are silently skipped, which can leave `visibility.check` with no data.
- **`no engines available` error in logs** — no engine API keys are set at all. Set at least one of `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `PERPLEXITY_API_KEY`, `XAI_API_KEY`, `SERPAPI_API_KEY`.
- **D1 migration fails** — make sure you've run `npx wrangler d1 migrations apply mcp-geo-db --remote` (and also `--local` for `wrangler dev`). For ad-hoc fixes, `npx wrangler d1 execute mcp-geo-db --remote --file=migrations/0001_initial.sql`.
- **Custom MCP connector in Claude.ai not connecting** — the URL must end in `/mcp`. The hosted OAuth step requires `CONNECT_SECRET`: if `/authorize` returns HTTP 503, configure it with `npx wrangler secret put CONNECT_SECRET`; then enter it in the browser form. If the flow loops, clear the connector and re-add it. Double-check the Worker is publicly reachable (`curl https://YOUR-WORKER-NAME.YOUR-SUBDOMAIN.workers.dev/healthz` should return `ok`).
- **Cron not firing** — check the Cloudflare dashboard at **Workers & Pages → digestseo-mcp → Settings → Triggers**. The "Cron Triggers" section should list `0 */6 * * *`. If it's missing, run `npx wrangler deploy` again — the trigger is registered on deploy. The handler also only dispatches engines for brands whose `refresh_frequency` cadence has elapsed, so a freshly-seeded brand might not fire on the next 6h boundary.
- **`401 unauthorized` from `/admin/*`** — `X-Seed-Secret` header is missing or doesn't match the deployed `SEED_SECRET`. Re-run `npx wrangler secret put SEED_SECRET` and update your `.env.test`.
- **Worker returns 404 on self-fetch / error code 1042** — the `services` binding in `wrangler.jsonc` is missing or the `service` name doesn't match the worker's `name` field. `/admin/run-live` self-fetches `/admin/run-engine` via `env.SELF` (a Cloudflare service binding) precisely because a public-URL fetch back to your own `workers.dev` hostname is blocked by Cloudflare's "Worker called itself" guard. Confirm the `wrangler.jsonc` you deployed contains `"services": [{ "binding": "SELF", "service": "<your-worker-name>" }]` with the same name you set in the top-level `"name"` field. After fixing, `npx wrangler deploy` and re-run.
- **Gemini rate limit (HTTP 429) on prompts** — Gemini API limits vary by model, project, and usage tier, and Google notes that actual capacity can vary. Check the project's current limits in [Google AI Studio](https://aistudio.google.com/) and Google's [rate-limit documentation](https://ai.google.dev/gemini-api/docs/rate-limits). When a request is rate-limited, mcp-geo records that engine row as failed and excludes it from successful scoring. Google recommends waiting and retrying after a short period or reducing request rate; if the limit is consistently too low for your scan cadence, consider an appropriate paid tier rather than assuming a universal free-tier RPM/RPD quota.
- **`FOREIGN KEY constraint failed` in wrangler tail during `/admin/run-engine`** — the handler defensively `INSERT OR IGNORE`s the runs row before persisting prompt responses. This is an idempotency/FK guard for independently dispatched engine work, so you should not see this on the 0.2.0+ build; if you do, confirm you've deployed the latest `src/index.ts` (`grep -n "INSERT OR IGNORE INTO runs" src/index.ts` should match).

---

## Contributing

Issues and PRs welcome. See [CONTRIBUTING.md](https://github.com/AKzar1el/mcp-geo/blob/main/CONTRIBUTING.md) for the short version.

---

## Privacy Policy

Full policy for the local package and Claude Desktop extension: https://geo-mcp.digestseo.com/privacy

When you run `digestseo-mcp` locally (npx, the desktop extension, or Docker), all of your data — brands, prompts, runs, responses, and the response cache — stays on your machine in a local SQLite database at `~/.digestseo/digestseo.sqlite` (override with `DIGESTSEO_DB_PATH`). The scan prompts are sent only to the AI providers whose API keys you configure (OpenAI, Anthropic, Google, Perplexity, xAI, and/or SerpAPI); their handling of that traffic is governed by their respective privacy policies. Nothing is ever sent to the author of this project: no telemetry, no analytics, no account.


**Data use and storage:** Local brand configuration, prompts, scan runs, responses, and cached responses are used only to provide the MCP server features you invoke. They remain in the local SQLite database described above; this project does not operate an account service or collect telemetry.

**Third-party processing:** Prompt and scan traffic is sent only to the AI providers you explicitly configure. Those providers process and retain that traffic under their own privacy policies; the project author does not receive copies of it. Independent Grok and Perplexity Agent API scans use `store:false` to avoid later response retrieval. This is **not** Zero Data Retention: Perplexity may still persist response state, and xAI separately documents default 30-day abuse-audit retention.

**Retention and deletion:** Local data remains on your machine until you delete the SQLite database (or the custom `DIGESTSEO_DB_PATH` you configured). Removing that local database removes mcp-geo's stored local history and cache. Provider-side retention is controlled by each configured provider.

**Contact:** Privacy questions about mcp-geo can be sent to `info@tomiseregi.si`.

---

## License

[MIT](./LICENSE).

Built and maintained by [Tomi Šeregi](https://tomiseregi.si).

---

## Changelog

See [CHANGELOG.md](https://github.com/AKzar1el/mcp-geo/blob/main/CHANGELOG.md) for the full version history.

### [0.3.2] — July 27, 2026

- Published `@digestseo/mcp-geo` with synchronized Worker, MCP Registry, and MCPB metadata.
- Hosted `visibility.*` tool namespaces with typed input/output schemas; local stdio names remain flat.
- Dedicated `mcp-geo-db` D1 configuration and Cursor/Claude Code plugin metadata.
- Patched production dependency pins.

### [0.3.0] — July 2026

- Local stdio CLI on npm (`npx -y @digestseo/mcp-geo`) with SQLite storage and inline engine runs.
- Local brand-management tools: `track_brand`, `list_brands`, `generate_prompts`.
- Runtime-agnostic core shared by Worker and CLI; D1 + better-sqlite3 `Db` adapters.
- MCP Registry `server.json`, MCPB desktop extension, Dockerfile, `llms-install.md`.

### [0.2.1] — June 2026

- Optional `CONNECT_SECRET` gate on the OAuth connect flow.
- Word-boundary brand/competitor matching; exact-domain-or-subdomain linked-citation checks.
- Per-brand `aliases` and `exclude_terms` (migration 0005) for homograph brands like Monday/Notion.
- `visibility.history` includes partial runs and drops fully-failed runs.
- CI workflow (typecheck + unit tests) and a pure-function unit test suite.
- Docs recommend OpenAI + Anthropic as the starting engine pair.
- Constant-time secret comparison.

### [0.2.0] — May 2026

- Per-engine HTTP fan-out via `env.SELF` service binding (one worker invocation per engine, dodges Cloudflare's 1042 self-call guard).
- `status` + `error_message` columns on `prompt_responses` — failed engine calls are now explicit rows, no more `ERROR:` strings in `raw_response`.
- `INSERT OR IGNORE` on the runs row inside `/admin/run-engine` (handles D1 cross-region replication lag without dropping prompt_responses to FK violations).
- Bulk D1 batch in each engine's `runLive` (~26 subrequests/invocation instead of ~89; full 20-prompt runs now fit under the free-plan cap).
- `getLatestCompletedRun` anchored on `EXISTS(ok rows)`; partially-finished runs still show their data.
- New `POST /admin/cleanup-failed-runs` admin route.

### [0.1.1] — May 2026

- Removed the unreliable bash setup script. Manual install via SETUP.md is now the canonical path.

### [0.1.0] — May 2026

- Initial public release.
- 5-engine support: ChatGPT, Claude, Perplexity, Gemini, Google AI Overviews.
- 6 MCP tools.
- Engines opt-in based on which API keys you provide.
- Cloudflare Cron Trigger for auto-refresh.
