import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const readme = readFileSync('README.md', 'utf8');
const methodology = readFileSync('docs/ai-visibility-audit-methodology.md', 'utf8');
const reportPrompt = readFileSync('docs/ai-visibility-audit-report-prompt.md', 'utf8');
const setup = readFileSync('SETUP.md', 'utf8');

test('README preserves technical audit guidance without financial solicitation', () => {
  assert.doesNotMatch(readme, /geo-mcp\.digestseo\.com\/audit\b/);
  assert.doesNotMatch(readme, /https:\/\/digestseo\.com\/geo-mcp\//, 'Use neutral repository documentation rather than the commercial landing page');
  assert.doesNotMatch(readme, /\bEUR(?:[ _-]|%20)*99\b/i);
  assert.doesNotMatch(readme, /Payment handoff|invoice\/payment instructions|Want the protocol before buying|paid audit's fixed/i);
  assert.doesNotMatch(readme, /github\.com\/sponsors\/|buymeacoffee\.com|ko-fi\.com|patreon\.com|paypal\.me/i);
  assert.match(
    readme,
    /\[Open the full example report\]\(https:\/\/github\.com\/AKzar1el\/mcp-geo\/blob\/main\/docs\/demo-report-full\.png\)/,
  );
  assert.match(
    readme,
    /\[How the methodology works\]\(https:\/\/github\.com\/AKzar1el\/mcp-geo\/blob\/main\/docs\/ai-visibility-audit-methodology\.md\)/,
  );
  assert.match(
    readme,
    /\[reusable AI Visibility Audit report prompt\]\(https:\/\/github\.com\/AKzar1el\/mcp-geo\/blob\/main\/docs\/ai-visibility-audit-report-prompt\.md\)/,
  );
  assert.match(
    readme,
    /copilot mcp add digestseo -- npx -y @digestseo\/mcp-geo/,
  );
  assert.match(
    readme,
    /\*\*GitHub Copilot cloud agent \/ code review:\*\*[\s\S]*Settings -> Copilot -> MCP servers[\s\S]*"type": "local"[\s\S]*"command": "npx"[\s\S]*@digestseo\/mcp-geo[\s\S]*"check_visibility"[\s\S]*readOnlyHint: true[\s\S]*COPILOT_MCP_OPENAI_API_KEY/,
  );
  assert.match(readme, /remote MCP servers that rely on OAuth/);
  assert.match(readme, /`refresh_brand` can make billable provider calls/);
  assert.match(readme, /docs\.github\.com\/en\/copilot\/how-tos\/copilot-on-github\/customize-copilot\/configure-mcp-servers/);
  assert.match(
    readme,
    /codex mcp add digestseo -- npx -y @digestseo\/mcp-geo/,
  );
  assert.match(
    readme,
    /\*\*OpenCode v2:\*\*[\s\S]*opencode mcp add digestseo --global -- npx -y @digestseo\/mcp-geo[\s\S]*mcp\.servers\.digestseo\.environment[\s\S]*\{env:OPENAI_API_KEY\}[\s\S]*opencode mcp list[\s\S]*opencode\.ai\/v2\/docs\/mcp-servers/,
  );
  assert.match(
    readme,
    /\*\*ChatGPT \(remote MCP\):\*\*[\s\S]*does not connect directly to local STDIO MCP servers[\s\S]*self-hosted remote MCP setup/,
  );
  assert.match(
    readme,
    /\*\*Perplexity Computer \(remote MCP\):\*\*[\s\S]*Account settings > Connectors > \+ Custom connector[\s\S]*choose \*\*Remote\*\*[\s\S]*https:\/\/<worker-host>\/mcp[\s\S]*OAuth[\s\S]*CONNECT_SECRET/,
  );
  assert.match(readme, /perplexity\.ai\/changelog\/what-we-shipped---march-13-2026/);
  assert.match(
    readme,
    /\*\*Replit Agent \(remote MCP\):\*\*[\s\S]*Integrations -> MCP Servers for Replit Agent -> Add MCP server[\s\S]*https:\/\/<worker-host>\/mcp[\s\S]*OAuth dynamic client registration \(DCR\)[\s\S]*Test & Save[\s\S]*CONNECT_SECRET/,
  );
  assert.match(readme, /docs\.replit\.com\/features\/mcp\/overview/);
  assert.match(readme, /Replit supports remote HTTPS MCP servers rather than this package's local stdio process/);
  assert.doesNotMatch(readme, /ChatGPT desktop app:[\s\S]*npx -y @digestseo\/mcp-geo/);
  assert.match(
    readme,
    /#### ChatGPT \(local\/private via OpenAI Secure MCP Tunnel\)[\s\S]*tunnel-client init[\s\S]*--mcp-command "npx -y @digestseo\/mcp-geo"[\s\S]*tunnel-client doctor[\s\S]*tunnel-client run/,
  );
  assert.match(readme, /developers\.openai\.com\/api\/docs\/guides\/secure-mcp-tunnels/);
  assert.match(
    readme,
    /\*\*Windsurf:\*\*[\s\S]*"command": "npx"[\s\S]*"@digestseo\/mcp-geo"/,
  );
  assert.match(
    readme,
    /\*\*Amazon Q Developer \(IDE\):\*\*[\s\S]*choose \*\*STDIO\*\*[\s\S]*`npx`[\s\S]*`@digestseo\/mcp-geo`/,
  );
  assert.match(
    readme,
    /\*\*Amazon Q Developer CLI:\*\*[\s\S]*q mcp add --name digestseo --command npx --args '[^']*@digestseo\/mcp-geo[^']*'[\s\S]*q mcp list[\s\S]*\/tools[\s\S]*command-line-mcp-config-CLI\.html/,
  );
  assert.match(readme, /### \[0\.3\.7\] - September 19, 2026/);

  const quickInstall = readme.indexOf('## Quick Install');
  assert.ok(quickInstall >= 0);
  assert.doesNotMatch(readme, /join waitlist|consolidated billing|prefer zero setup\?/i);
  for (const doc of [methodology, reportPrompt]) {
    assert.doesNotMatch(doc, /EUR(?:\s|%20)*99|paid audit|request and payment handoff|fixed-price audit/i);
  }
});

test('README exposes independently observed MCP reliability', () => {
  assert.match(
    readme,
    /\[!\[Wellknown reliability\]\(https:\/\/wellknown\.network\/agents\/geo-tracker-by-digestseo\/badge\.svg\)\]\(https:\/\/wellknown\.network\/agents\/geo-tracker-by-digestseo\)/,
  );
});

test('README architecture reflects the stateless hosted MCP route', () => {
  const mappedHostedToolCount = [...readme.matchAll(/^\| `visibility\.[a-z_]+` \| `[a-z_]+` \|/gm)].length;
  assert.equal(mappedHostedToolCount, 7);
  assert.match(readme, new RegExp(`Stateless MCP handler<br/>\\(SDK v2, ${mappedHostedToolCount} hosted tools\\)`));
  assert.match(readme, /SerpAPI<br\/>\(AI Overviews \/ AI Mode\)/);
  assert.match(
    readme,
    /current `\/mcp` traffic is served by the stateless SDK v2 handler/,
  );
  assert.doesNotMatch(
    readme,
    /W --> DO\["GeoMcpAgent<br\/>\(Durable Object, 6 MCP tools\)"\]/,
  );
});

test('self-hosted setup does not freeze fan-out guidance to an obsolete engine count', () => {
  assert.match(setup, /every selected visibility engine across the full active prompt set/);
  assert.doesNotMatch(setup, /5 engines × 20 prompts/);
});

test('published README uses durable URLs for files excluded from the npm tarball', () => {
  for (const relativeTarget of [
    './llms-install.md',
    './SECURITY.md',
    './SETUP.md',
    './CONTRIBUTING.md',
    './CHANGELOG.md',
    'docs/demo-report-full.png',
    'docs/demo-report-hero.png',
    'docs/ai-visibility-audit-methodology.md',
    'docs/ai-visibility-audit-report-prompt.md',
  ]) {
    assert.ok(!readme.includes(`](${relativeTarget})`), `README should not link to npm-excluded ${relativeTarget}`);
  }
});
test('audit methodology exposes the score formulas buyers need to verify', () => {
  assert.match(
    methodology,
    /Per-engine visibility score:[\s\S]*round\(100 \* usable prompt responses that mention the brand \/ usable prompt responses returned by that engine\)/,
  );
  assert.match(
    methodology,
    /Overall visibility score:[\s\S]*rounded arithmetic mean of the included per-engine visibility scores/,
  );
  assert.match(
    methodology,
    /Competitor share of voice:[\s\S]*that brand's mention count \/ total tracked-brand-plus-competitor mention count/,
  );
  assert.match(
    methodology,
    /Failed or skipped provider responses are excluded rather than counted as zero-visibility observations/,
  );
  assert.match(
    methodology,
    /\[Use the reusable evidence-first report prompt\]\(\.\/ai-visibility-audit-report-prompt\.md\)/,
  );
});
test('audit report prompt distinguishes cited source paths from response-domain observations', () => {
  assert.match(
    reportPrompt,
    /get_citations[\s\S]*`top_sources` summary[\s\S]*recurring cited domains/,
  );
  assert.match(
    reportPrompt,
    /Domain \| Response-domain observations \| Per-engine observations \| Per-engine source observation % \| Per-engine distinct prompts \| Per-engine last observed \| Per-engine source example \| Distinct cited paths \| Prompts \| Last observed \| Engines \| Evidence modes \| Brand domain\?/,
  );
  assert.match(
    reportPrompt,
    /`citation_count`[\s\S]*`per_engine_citation_count`[\s\S]*`prompt_count`[\s\S]*`engines`[\s\S]*`is_brand_domain`/,
  );
  assert.match(reportPrompt, /Do not infer a citation share or source category/);
  assert.match(reportPrompt, /`distinct_cited_path_count`[\s\S]*ignoring query strings and fragments/);
  assert.match(reportPrompt, /`top_cited_paths`[\s\S]*up to five pathnames[\s\S]*path counts can sum to more than the domain's `citation_count`/);
  assert.match(reportPrompt, /`citation_count` counts stored responses listing that domain/);
  assert.match(reportPrompt, /`per_engine_citation_count` breaks those same response-domain observations down by engine/);
  assert.match(reportPrompt, /`per_engine_source_observation_percent` divides that source's per-engine response count by the same engine's `observation_coverage\.per_engine\.successful_observation_count`/);
  assert.match(reportPrompt, /not a brand visibility score, a representative population estimate/);
  assert.match(reportPrompt, /`per_engine_distinct_prompt_count` shows how many different stored prompt IDs cited that domain on each engine/);
  assert.match(reportPrompt, /`per_engine_last_observed_at` is the latest stored response capture citing \*\*that source on that engine\*\*/);
  assert.match(reportPrompt, /`top_sources\.per_engine_examples`[\s\S]*`url_redacted` flag/);
  assert.match(reportPrompt, /top 10 source domains by default[\s\S]*`total_source_domains`[\s\S]*`top_sources_truncated`/);
  assert.match(reportPrompt, /`get_citations\(top_sources_limit=50\)`[\s\S]*does not trigger provider calls/);
  assert.match(reportPrompt, /must not be summed to infer global `prompt_count`/);
  assert.match(reportPrompt, /`measurement_modes`[\s\S]*model-only versus search-requested evidence/);
  assert.match(reportPrompt, /neither request mode alone verifies that a source was actually cited/);
  assert.match(
    reportPrompt,
    /recurring source domains from `top_sources`, when available/,
  );
});

test('audit report prompt carries prompt bias and evidence-mode caveats into client deliverables', () => {
  assert.match(reportPrompt, /list_prompts[\s\S]*`prompt_review`/);
  assert.match(reportPrompt, /`prompt_review`[\s\S]*before any authorized provider-backed refresh/);
  assert.match(reportPrompt, /`mixed_age_warning`[\s\S]*older engines/);
  assert.match(reportPrompt, /get_content_gaps[\s\S]*`measurement_scope`/);
  assert.match(reportPrompt, /model-only[\s\S]*search-requested[\s\S]*not proof of source citations/);
});

test('copy-paste audit instructions disclose stored observation coverage and evidence record limits', () => {
  const instructions = reportPrompt.match(/## Copy-paste prompt\s+```text\r?\n([\s\S]*?)\r?\n```/)?.[1] ?? '';
  assert.match(instructions, /`observation_coverage`[\s\S]*`active_prompt_count`[\s\S]*`per_engine`/);
  assert.match(instructions, /`refreshed_at`[\s\S]*`incomplete_engines`[\s\S]*`unmeasured_engines`/);
  assert.match(instructions, /`losing_prompt_evidence`[\s\S]*`response_id`[\s\S]*not (?:verified |independently verified )?source citations/i);
  assert.match(instructions, /inspect (?:the )?stored responses before quoting/i);
});

test('copy-paste audit instructions flag configuration age and Google sampling limits', () => {
  const instructions = reportPrompt.match(/## Copy-paste prompt\s+```text\r?\n([\s\S]*?)\r?\n```/)?.[1] ?? '';
  assert.match(instructions, /`configuration_comparability`[\s\S]*`historical_settings_warning`[\s\S]*`engines_scanned_before_update`/);
  assert.match(instructions, /cadence-only/);
  assert.match(instructions, /`google_search_sampling`[\s\S]*`gl=us`[\s\S]*`hl=en`/);
  assert.match(instructions, /(?:other markets or languages|other locales)/);
});

test('client audit guidance excludes pre-identity scans from current scores and content gaps', () => {
  const instructions = reportPrompt.match(/## Copy-paste prompt\s+```text\r?\n([\s\S]*?)\r?\n```/)?.[1] ?? '';
  assert.match(readme, /`identity_attribution\.stale_engines`[\s\S]*excluded/);
  assert.match(instructions, /`check_visibility\.identity_attribution`[\s\S]*`get_content_gaps\.identity_attribution`/);
  assert.match(instructions, /excluded from current-identity scoring and recommendations/);
});

test('client audit prompt selects the same active buyer cohort across evidence tools', () => {
  const instructions = reportPrompt.match(/## Copy-paste prompt\s+```text\r?\n([\s\S]*?)\r?\n```/)?.[1] ?? '';
  assert.match(instructions, /check_visibility[^\n]*active_prompts_only=true/);
  assert.match(instructions, /compare_competitors[^\n]*active_prompts_only=true/);
  assert.match(instructions, /get_citations[^\n]*active_prompts_only=true[^\n]*current_identity_only=true/);
  assert.match(instructions, /get_visibility_history[^\n]*active_prompts_only=true[^\n]*current_identity_only=true/);
  assert.match(instructions, /historical default[^\n]*retired/i);
  assert.match(instructions, /same time window|different time windows/i);
  assert.match(instructions, /unmeasured[^\n]*not zero/i);
  assert.match(instructions, /do not perform a fresh scan|no new provider requests/i);
});

test('client audit prompt scopes stored competitor comparisons to the selected AI surfaces', () => {
  const instructions = reportPrompt.match(/## Copy-paste prompt\s+```text\r?\n([\s\S]*?)\r?\n```/)?.[1] ?? '';
  assert.match(instructions, /compare_competitors\(active_prompts_only=true, engines=\[\.\.\.\]\)/);
  assert.match(instructions, /get_visibility_history\(active_prompts_only=true, current_identity_only=true, engines=\[\.\.\.\]\)/);
  assert.match(instructions, /`engine_scope\.not_observed_engines`/);
  assert.match(instructions, /`engine_scope\.unmeasured_scoped_engines`/);
  assert.match(instructions, /not measured zero|not zero visibility|neither is measured zero/i);
});

test('client audit instructions use selected engines for headline scores and optional trends', () => {
  const instructions = reportPrompt.match(/## Copy-paste prompt\s+```text\r?\n([\s\S]*?)\r?\n```/)?.[1] ?? '';
  assert.match(instructions, /check_visibility\(active_prompts_only=true, engines=\[\.\.\.\]\)/);
  assert.match(instructions, /1\. check_visibility\(active_prompts_only=true, engines=\[\.\.\.\]\)/);
  assert.match(instructions, /5\. get_visibility_history\(active_prompts_only=true, current_identity_only=true, engines=\[\.\.\.\]\)/);
  assert.match(instructions, /overall score[^\n]*selected (?:audit )?engines|selected (?:audit )?engines[^\n]*overall score/i);
});

test('README documents Roo Code local stdio setup and Windows fallback', () => {
  assert.match(readme, /\*\*Roo Code:\*\*[\s\S]*\.roo\/mcp\.json[\s\S]*"command": "npx"[\s\S]*@digestseo\/mcp-geo/);
  assert.match(readme, /"command": "cmd"[\s\S]*Windows fallback/);
});
test('README documents Zed local stdio and self-hosted remote OAuth setup', () => {
  assert.match(
    readme,
    /\*\*Zed:\*\*[\s\S]*Settings -> AI -> MCP Servers[\s\S]*Add Local Server[\s\S]*`npx`[\s\S]*@digestseo\/mcp-geo[\s\S]*Add Remote Server[\s\S]*https:\/\/<worker-host>\/mcp[\s\S]*standard MCP OAuth flow/,
  );
  assert.match(readme, /zed\.dev\/docs\/ai\/mcp/);
  assert.match(readme, /Do not treat the public DigestSEO endpoint as a turnkey provider-key service/);
});
test('README documents TraeCode IDE and CLI local stdio setup', () => {
  assert.match(
    readme,
    /\*\*TraeCode:\*\*[\s\S]*Settings -> MCP -> Add -> Manually add[\s\S]*\.trae\/mcp\.json[\s\S]*"command": "npx"[\s\S]*@digestseo\/mcp-geo[\s\S]*traecli config edit[\s\S]*\/mcp/,
  );
  assert.match(readme, /docs\.trae\.cn\/ide_add-mcp-servers/);
  assert.match(readme, /docs\.trae\.cn\/cli_model-context-protocol/);
});

test('README documents JetBrains AI Assistant local stdio setup', () => {
  assert.match(
    readme,
    /\*\*JetBrains AI Assistant \(IDE\):\*\*[\s\S]*Model Context Protocol \(MCP\)[\s\S]*"command": "npx"[\s\S]*@digestseo\/mcp-geo/,
  );
});
test('README documents JetBrains Junie local stdio setup without committed provider secrets', () => {
  assert.match(
    readme,
    /\*\*JetBrains Junie \(CLI \/ IDE\):\*\*[\s\S]*\/mcp[\s\S]*Official MCP Registry[\s\S]*\.junie\/mcp\/mcp\.json[\s\S]*~\/\.junie\/mcp\/mcp\.json[\s\S]*"command": "npx"[\s\S]*@digestseo\/mcp-geo/,
  );
  assert.match(readme, /keep raw secrets out of a shared or committed project `\.junie\/mcp\/mcp\.json`/);
  assert.match(readme, /junie\.jetbrains\.com\/docs\/junie-cli-mcp-configuration\.html/);
  assert.match(readme, /junie\.jetbrains\.com\/docs\/junie-plugin-mcp-settings\.html/);
});
test('README documents Amp CLI local stdio setup', () => {
  assert.match(
    readme,
    /\*\*Amp CLI:\*\*[\s\S]*amp mcp add digestseo -- npx -y @digestseo\/mcp-geo[\s\S]*ampcode\.com\/docs\/customize\/mcp/,
  );
});
test('README documents Qwen Code local stdio setup without committed provider secrets', () => {
  assert.match(
    readme,
    /\*\*Qwen Code:\*\*[\s\S]*qwen extensions install AKzar1el\/mcp-geo[\s\S]*qwen mcp add --scope user digestseo npx -y @digestseo\/mcp-geo[\s\S]*qwen mcp list[\s\S]*Agent Plugins v1[\s\S]*plugin\.json[\s\S]*mcp\.json[\s\S]*~\/\.qwen\/settings\.json[\s\S]*\.qwen\/settings\.json[\s\S]*mcpServers[\s\S]*\/mcp/,
  );
  assert.match(readme, /instead of committing raw keys to project settings/);
  assert.match(readme, /qwenlm\.github\.io\/qwen-code-docs\/en\/users\/extension\/introduction/);
  assert.match(readme, /qwenlm\.github\.io\/qwen-code-docs\/en\/users\/features\/mcp/);
});
test('README documents Augment Code and Auggie local stdio setup without committed provider secrets', () => {
  assert.match(
    readme,
    /\*\*Augment Code \/ Auggie:\*\*[\s\S]*Settings -> MCP servers[\s\S]*Import from JSON[\s\S]*"command": "npx"[\s\S]*@digestseo\/mcp-geo[\s\S]*auggie mcp add digestseo -- npx -y @digestseo\/mcp-geo[\s\S]*auggie mcp list[\s\S]*~\/\.augment\/settings\.json[\s\S]*\/mcp[\s\S]*MCP Tool Search/,
  );
  assert.match(readme, /Auggie's `--env NAME=VALUE` option rather than committing raw secrets/);
  assert.match(readme, /docs\.augmentcode\.com\/setup-augment\/mcp/);
  assert.match(readme, /docs\.augmentcode\.com\/cli\/integrations/);
});
test('README documents Mistral Vibe Code local stdio setup', () => {
  assert.match(
    readme,
    /\*\*Mistral Vibe Code:\*\*[\s\S]*~\/\.vibe\/config\.toml[\s\S]*\.\/\.vibe\/config\.toml[\s\S]*\[\[mcp_servers\]\][\s\S]*transport = "stdio"[\s\S]*command = "npx"[\s\S]*@digestseo\/mcp-geo[\s\S]*\/mcp digestseo/,
  );
  assert.match(readme, /docs\.mistral\.ai\/vibe\/code\/cli\/mcp-servers/);
  assert.match(readme, /docs\.mistral\.ai\/vibe\/code\/cli\/configuration/);
});
test('README documents LibreChat local stdio setup without committed provider secrets', () => {
  assert.match(
    readme,
    /\*\*LibreChat:\*\*[\s\S]*librechat\.yaml[\s\S]*mcpServers:[\s\S]*digestseo:[\s\S]*type: stdio[\s\S]*command: npx[\s\S]*@digestseo\/mcp-geo[\s\S]*Restart LibreChat/,
  );
  assert.match(readme, /librechat\.ai\/docs\/configuration\/librechat_yaml\/object_structure\/mcp_servers/);
  assert.match(readme, /rather than committing secret values into the YAML file/);
});
test('README documents AnythingLLM local stdio setup without committed provider secrets', () => {
  assert.match(
    readme,
    /\*\*AnythingLLM:\*\*[\s\S]*Agent Configuration -> MCP[\s\S]*anythingllm_mcp_servers\.json[\s\S]*"command": "npx"[\s\S]*@digestseo\/mcp-geo[\s\S]*local STDIO MCP servers/,
  );
  assert.match(readme, /docs\.anythingllm\.com\/mcp-compatibility\/overview/);
  assert.match(readme, /instead of committing raw secrets/);
});
test('README documents Langflow local stdio setup without storing provider secrets in flows', () => {
  assert.match(
    readme,
    /\*\*Langflow:\*\*[\s\S]*Settings -> MCP Servers[\s\S]*Add MCP Server[\s\S]*\*\*STDIO\*\*[\s\S]*`npx`[\s\S]*@digestseo\/mcp-geo[\s\S]*MCP Tools[\s\S]*Langflow Agent/,
  );
  assert.match(readme, /MCP \*\*Environment Variables\*\* fields/);
  assert.match(readme, /Docker[\s\S]*Node\.js[\s\S]*`npx` server/);
  assert.match(readme, /docs\.langflow\.org\/mcp-client/);
});
test('README documents Flowise local Custom MCP stdio setup without implying cloud npx support', () => {
  assert.match(
    readme,
    /\*\*Flowise:\*\*[\s\S]*local\/self-hosted Flowise instance[\s\S]*\*\*Custom MCP\*\*[\s\S]*"command":"npx"[\s\S]*@digestseo\/mcp-geo[\s\S]*Available Actions[\s\S]*thirteen mcp-geo tools/,
  );
  assert.match(readme, /STDIO only when it is running locally rather than in a cloud service/);
  assert.match(readme, /docs\.flowiseai\.com\/tutorials\/tools-and-mcp/);
});
test('README documents Kilo Code local stdio setup including the Windows command wrapper', () => {
  assert.match(
    readme,
    /\*\*Kilo Code:\*\*[\s\S]*Settings -> Agent Behaviour -> MCP Servers[\s\S]*Local \(stdio\)[\s\S]*"type": "local"[\s\S]*"command": \["npx", "-y", "@digestseo\/mcp-geo"\]/,
  );
  assert.match(readme, /"command": \["cmd", "\/c", "npx", "-y", "@digestseo\/mcp-geo"\]/);
  assert.match(readme, /keep raw secrets out of project-level `kilo\.jsonc`/);
  assert.match(readme, /kilo\.ai\/docs\/automate\/mcp\/using-in-kilo-code/);
  assert.match(readme, /kilo\.ai\/docs\/automate\/mcp\/using-in-cli/);
});
test('README documents Google Antigravity local stdio setup without committed workspace secrets', () => {
  assert.match(
    readme,
    /\*\*Google Antigravity:\*\*[\s\S]*Antigravity 2\.0[\s\S]*Antigravity CLI[\s\S]*Antigravity IDE[\s\S]*View raw config[\s\S]*~\/\.gemini\/config\/mcp_config\.json[\s\S]*\.agents\/mcp_config\.json[\s\S]*"command": "npx"[\s\S]*@digestseo\/mcp-geo/,
  );
  assert.match(readme, /keep raw secrets out of any shared or committed copy/);
  assert.match(readme, /antigravity\.google\/docs\/mcp/);
});
test('README documents Cherry Studio local stdio and agent binding', () => {
  assert.match(
    readme,
    /\*\*Cherry Studio:\*\*[\s\S]*Settings -> MCP -> MCP Servers -> Add[\s\S]*\*\*STDIO\*\*[\s\S]*Command to `npx`[\s\S]*@digestseo\/mcp-geo[\s\S]*\*\*Tools\*\*[\s\S]*Work -> Agent -> Edit -> MCP/,
  );
  assert.match(readme, /Cherry Studio's MCP environment-variable fields/);
  assert.match(readme, /CherryHQ\/cherry-studio-docs\/blob\/main\/i18n\/english\/advanced-basic\/mcp\/config\.md/);
  assert.match(readme, /CherryHQ\/cherry-studio-docs\/blob\/main\/advanced-basic\/extensions\/mcp\/README\.md/);
});
test('README documents Raycast local stdio setup without committed provider secrets', () => {
  assert.match(
    readme,
    /\*\*Raycast AI:\*\*[\s\S]*Install MCP Server[\s\S]*Standard Input\/Output[\s\S]*`npx`[\s\S]*`-y`[\s\S]*`@digestseo\/mcp-geo`/,
  );
  assert.match(readme, /Raycast's MCP \*\*Environment\*\* fields/);
  assert.match(readme, /manual\.raycast\.com\/ai\/model-context-protocol/);
});
test('README documents Msty Studio local stdio setup without committed provider secrets', () => {
  assert.match(
    readme,
    /\*\*Msty Studio:\*\*[\s\S]*Toolbox -> Add New Tool[\s\S]*STDIO \/ JSON[\s\S]*"command": "npx"[\s\S]*@digestseo\/mcp-geo/,
  );
  assert.match(readme, /Msty Studio \*\*Environments\*\*/);
  assert.match(readme, /docs\.msty\.ai\/studio\/toolbox\/tools/);
  assert.match(readme, /docs\.msty\.ai\/studio\/workspaces\/environment/);
});
test('README documents Jan local stdio and self-hosted remote OAuth setup', () => {
  assert.match(
    readme,
    /\*\*Jan Desktop \/ Jan Agent:\*\*[\s\S]*Settings -> MCP Servers -> \+ Add MCP Server[\s\S]*\*\*STDIO\*\*[\s\S]*`npx`[\s\S]*@digestseo\/mcp-geo[\s\S]*jan cli mcp add digestseo --command npx --arg -y --arg @digestseo\/mcp-geo[\s\S]*\*\*HTTP\*\*[\s\S]*https:\/\/<worker-host>\/mcp[\s\S]*dynamic client registration[\s\S]*PKCE/,
  );
  assert.match(readme, /jan\.ai\/docs\/desktop\/integrations\/mcp-servers/);
  assert.match(readme, /jan\.ai\/docs\/agent\/mcp/);
  assert.match(readme, /Do not present the public DigestSEO endpoint as a turnkey provider-key service/);
});
test('README documents JetBrains Air workspace MCP reuse', () => {
  assert.match(
    readme,
    /\*\*JetBrains Air:\*\*[\s\S]*standard root `\.mcp\.json`[\s\S]*Launch workspace MCP servers[\s\S]*npx -y @digestseo\/mcp-geo/,
  );
  assert.match(readme, /www\.jetbrains\.com\/help\/air\/mcp-servers\.html/);
});
test('README documents Visual Studio local stdio setup with its native schema', () => {
  assert.match(
    readme,
    /\*\*Visual Studio 2022 17\.14\+ \/ Visual Studio 2026:\*\*[\s\S]*%USERPROFILE%\\\.mcp\.json[\s\S]*"servers"[\s\S]*"type": "stdio"[\s\S]*"command": "npx"[\s\S]*@digestseo\/mcp-geo[\s\S]*Agent[\s\S]*Tools/,
  );
  assert.match(readme, /learn\.microsoft\.com\/azure\/developer\/azure-mcp-server\/get-started\/tools\/visual-studio/);
});
test('README documents Docker Agent local stdio setup', () => {
  assert.match(
    readme,
    /\*\*Docker Agent:\*\*[\s\S]*type: mcp[\s\S]*command: npx[\s\S]*@digestseo\/mcp-geo/,
  );
  assert.match(readme, /docs\.docker\.com\/ai\/docker-agent\/tools\/mcp/);
});
test('README documents goose local stdio setup without committed provider secrets', () => {
  assert.match(
    readme,
    /\*\*goose:\*\*[\s\S]*extensions:[\s\S]*type: stdio[\s\S]*cmd: npx[\s\S]*@digestseo\/mcp-geo/,
  );
  assert.match(readme, /goose configure[\s\S]*Command-Line Extension/);
  assert.match(readme, /instead of putting raw API keys in the YAML file/);
  assert.match(readme, /block\.github\.io\/goose\/docs\/getting-started\/using-extensions/);
});
test('README documents Qoder CLI local stdio setup', () => {
  assert.match(
    readme,
    /\*\*Qoder CLI:\*\*[\s\S]*qoder mcp add digestseo -- npx -y @digestseo\/mcp-geo[\s\S]*qoder mcp list[\s\S]*\/mcp reload/,
  );
  assert.match(readme, /docs\.qoder\.com\/cli\/mcp-servers/);
  assert.match(readme, /docs\.qoder\.com\/cli\/mcp-reference/);
});
test('README documents Factory Droid local stdio setup', () => {
  assert.match(readme, /\*\*Factory Droid:\*\*[\s\S]*droid mcp add digestseo "npx -y @digestseo\/mcp-geo"[\s\S]*droid mcp list/);
  assert.match(readme, /Keep provider secrets out of project-level `\.factory\/mcp\.json` files/);
});
test('README documents Kiro local stdio setup', () => {
  assert.match(
    readme,
    /\*\*Kiro:\*\*[\s\S]*kiro\.dev\/launch\/mcp\/add\?name=digestseo[\s\S]*\.kiro\/settings\/mcp\.json[\s\S]*"command": "npx"[\s\S]*@digestseo\/mcp-geo/,
  );
});
test('README keeps Gemini pricing and rate-limit guidance tied to current provider reality', () => {
  assert.match(readme, /Rate limits vary by model, project, and usage tier/);
  assert.match(readme, /check your project's active limits in AI Studio/i);
  assert.match(readme, /ai\.google\.dev\/gemini-api\/docs\/rate-limits/);
  assert.doesNotMatch(readme, /single-digit requests per minute/);
  assert.doesNotMatch(readme, /more than ~5 prompts/i);
  assert.doesNotMatch(readme, /Gemini(?:'s)? free tier rate-limits/i);
  assert.doesNotMatch(readme, /Free tier is rate-limited for brands/i);
  assert.doesNotMatch(readme, /~€0\.0001 per prompt/);
});

test('README keeps Anthropic cost guidance workload-based and linked to current pricing', () => {
  assert.match(readme, /Anthropic prices Haiku 4\.5 by input\/output tokens/);
  assert.match(readme, /platform\.claude\.com\/docs\/en\/about-claude\/pricing/);
  assert.doesNotMatch(readme, /0\.0002 per prompt/);
  assert.doesNotMatch(readme, /Free trial credits are usually enough to evaluate/);
});

test('README describes the live Perplexity Agent API contract instead of retired Sonar pricing', () => {
  assert.match(readme, /Perplexity[^\n]*Agent API `fast` preset/);
  assert.match(readme, /docs\.perplexity\.ai\/docs\/agent-api\/quickstart/);
  assert.doesNotMatch(readme, /Perplexity Sonar engine/);
  assert.doesNotMatch(readme, /0\.005-0\.008 per prompt/);
});

test('README differentiates Portable Computer local STDIO from Perplexity cloud OAuth', () => {
  assert.match(readme, /\*\*Perplexity Portable Computer \(local STDIO\):\*\*/);
  assert.match(readme, /Settings > MCP servers > Add server > Local \(stdio\)/);
  assert.match(readme, /C:\\Windows\\System32\\cmd\.exe/);
  assert.match(readme, /absolute `npx` path/);
  assert.match(readme, /local Portable setup guide/);
  assert.match(readme, /Portable's local tools are distinct from cloud Computer's Remote\/OAuth connector/);
});

test('README documents Kimi Code CLI local stdio with trusted configuration and no mandatory keys', () => {
  assert.match(readme, /\*\*Kimi Code CLI \(local STDIO\):\*\*/);
  assert.match(readme, /~\/\.kimi-code\/mcp\.json/);
  assert.match(readme, /"args": \["-y", "@digestseo\/mcp-geo"\]/);
  assert.match(readme, /\/mcp-config/);
  assert.match(readme, /project-level MCP configuration can launch local commands/);
  assert.match(readme, /moonshotai\.github\.io\/kimi-code\/en\/customization\/mcp/);
});

test('README describes OpenHands native CLI local STDIO without provider-key prerequisites', () => {
  assert.match(readme, /\*\*OpenHands CLI \(local STDIO\):\*\*/);
  assert.match(readme, /openhands mcp add digestseo --transport stdio npx -- -y @digestseo\/mcp-geo/);
  assert.match(readme, /openhands mcp list/);
  assert.match(readme, /no provider keys are needed/i);
  assert.match(readme, /OpenHands\/docs\/blob\/main\/openhands\/usage\/cli\/mcp-servers\.mdx/);
});


test('README first-audit workflow requires provider-free setup and an authorized preview', () => {
  const firstAudit = readme.split('**First audit, using current source capabilities:**')[1]?.split('<details>')[0] ?? '';
  assert.match(firstAudit, /`prompt_generation='fallback'`/);
  assert.match(firstAudit, /`refresh_frequency='manual'`/);
  assert.match(firstAudit, /`list_prompts`[\s\S]*`set_prompts`[\s\S]*`refresh_brand\(preview_only=true\)`/);
  assert.match(firstAudit, /`category_prompt_review_pending`[\s\S]*`prompt_review_note`/);
  assert.match(firstAudit, /authorizing provider usage[\s\S]*`preview_only=false`/);
  assert.match(firstAudit, /unmeasured, not zero/);
});

test('README explains the full observed loss scope separately from the bounded shortlist', () => {
  const contentGap = readme.split('**Prioritize competitor-only questions:**')[1]?.split('\n\n')[0] ?? '';
  assert.match(contentGap, /`loss_summary`[\s\S]*full eligible stored cohort before the up-to-15-question/);
  assert.match(contentGap, /distinct losing questions, prompt-engine loss observations, measured per-engine denominators and omitted questions/);
  assert.match(contentGap, /Older saved bundles disclose when the full summary is unavailable/);
  assert.match(contentGap, /not complete loss counts, loss rates or independently verified citations/);
});
