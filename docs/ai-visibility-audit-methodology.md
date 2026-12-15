# AI Visibility Audit Methodology

This page explains how the optional **EUR 99 one-time mcp-geo AI Visibility Audit** is run and how to interpret the result. The audit is a bounded, point-in-time diagnostic. It does not claim to predict future AI answers or guarantee rankings, citations, traffic, or commercial outcomes.

## Scope

Each paid audit uses the frozen offer scope:

- one brand/domain;
- up to three named competitors;
- 20 buyer-intent prompts generated or agreed for the brand/category;
- up to five mcp-geo-supported AI surfaces where the configured providers return usable results;
- visibility/share-of-voice comparison;
- citation/source evidence where returned by the engines;
- prioritized content-gap and action recommendations grounded in the observed prompt results;
- a concise delivered report.

Target delivery is within two business days after usable brand and competitor input is received.

## Measurement protocol

1. **Define the prompt set.** Twenty buyer-intent prompts are generated or agreed for the brand and category. The prompt set used for the audit is kept consistent across the engines included in that audit so the per-engine comparison is based on the same questions.
2. **Run the supported engines.** mcp-geo queries each configured AI surface included in the audit. An engine is only represented when its provider returns usable results; missing or failed provider responses are not presented as successful observations.
3. **Record observed visibility.** The report distinguishes whether the brand appears in the returned answers and compares the same prompt set against the named competitors.
4. **Record citation evidence.** Where an engine returns source or citation information, the audit records that evidence so the result is not only a top-line score.
5. **Interpret the gaps.** Losing prompts, competitor appearances, and returned citation/source evidence are used to prioritize the content gaps and next actions in the report.

## What the numbers mean

### Visibility score calculation

The visibility score is a transparent mention-rate calculation, not a proprietary confidence score:

- **Per-engine visibility score:** `round(100 * usable prompt responses that mention the brand / usable prompt responses returned by that engine)`. Failed or skipped provider responses are excluded rather than counted as zero-visibility observations.
- **Overall visibility score:** the rounded arithmetic mean of the included per-engine visibility scores. Engines with no usable responses are not silently filled in.
- **Competitor share of voice:** across the latest usable responses in the comparison window, mcp-geo counts response-level mentions of the tracked brand and requested competitors. Each brand's share is `round(100 * that brand's mention count / total tracked-brand-plus-competitor mention count)`. A response can mention more than one brand, so this is observed mention share, not an exclusive probability.

### How to read an engine comparison

For each measured engine, the competitor comparison reports usable responses, total compared mentions, brand and competitor mention counts, and each competitor's responses where the tracked brand was absent (`per_engine_comparison`). Those loss counts may overlap if several competitors appear in the same response. A measured engine with no compared mentions has an undefined share of voice (`null`), not 0% share; an engine with no usable observations is unmeasured.

Source evidence is a separate measurement. The citation tool's `source_observation_coverage` reports the number and percentage of successful stored responses containing at least one rankable provider-listed URL. Each response counts once, even if it lists many URLs. The denominator covers the full selected evidence window, not just the citation page or top-source shortlist. A measured 0% means no such URLs were stored in those responses; no usable responses yields an undefined percentage. Neither result proves that an engine never cites sources, or that a listed URL is live or independently verified.

**Worked example (synthetic, not a real audit):** Suppose three surfaces were selected for a 20-question audit. For simplicity, the visibility snapshot, competitor comparison and citation window below contain the same single run per engine, with one usable response per answered question and one named competitor.

| Surface | Usable responses (of 20) | Brand mentions | Competitor mentions | Brand visibility | Brand share of voice | Responses with rankable source URLs | Source-evidence coverage |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A | 20 | 10 | 12 | 50% | 45% | 8 | 40% |
| B | 10 | 0 | 0 | 0% | Undefined | 0 | 0% |
| C | 0 | - | - | Unmeasured | Unmeasured | - | Unmeasured |

On A, visibility is 10/20 = 50%, share of voice is 10/22 = 45% (rounded), and source coverage is 8/20 = 40%. The two measured engines yield an overall visibility of (50% + 0%)/2 = 25%, not a pooled mention rate of 10/30. On B, investigate why ten questions lack usable responses before treating the measured zero visibility as representative of all twenty; there are also no compared mentions from which to calculate share of voice. On C, restore measurement before proposing a visibility fix. The eight source-bearing responses on A are a starting point for examining actual domains and evidence, not proof that the brand was cited in eight answers.

Real audits may combine a latest usable visibility snapshot with a longer comparison or citation window, including repeated observations of the same question. Keep the selected engines, prompt roster, request mode and identity scope consistent where supported; label differing time windows and denominators instead of combining them as one sample. Use the actual observation counts and timestamps when interpreting gaps, rather than assuming every configured question or engine was measured.

For saved baseline and follow-up reports, compare the overall score only when both select the same engines and every selected engine has a newer comparable observation with complete prompt coverage, matching recorded question roster, settings, identity boundary and per-engine request mode. Subtract the two rounded arithmetic means, not pooled response counts. Otherwise review the per-engine assessments without inferring an overall change from the measured subset. Even a comparable change is not evidence that a specific intervention caused it.

The saved comparison also reports separate search-requested and model-only engine cohorts. Each mode's aggregate requires every engine assigned to that mode in either report to have a comparable sample in both. A mode change blocks both affected cohorts; an unmeasured selected engine with no recorded mode filter prevents either mode aggregate rather than guessing its mode. A comparable mode cohort can be useful when the other mode is blocked, but does not establish an overall change or satisfy the all-engine comparison gate. Search-requested evidence does not establish that a search or citation was independently verified.

The audit is a snapshot of the answers returned for the defined prompt set at the time it is run. AI answers can vary across time, models, interfaces, provider behavior, geography, and prompt wording. For that reason, the audit is designed for directional diagnosis and evidence review rather than treating one number as a permanent search ranking.

The useful questions are:

- Which buyer-intent prompts mention the brand?
- Which named competitors appear on the same prompts?
- How does visibility differ by engine?
- Which sources or citations are returned where the engine exposes them?
- Which observed gaps are actionable first?

## What the audit does not claim

The audit does **not** claim that:

- one run represents every possible user or AI answer;
- a visibility score is an official ranking published by an AI provider;
- a cited brand is necessarily the brand an AI assistant would recommend;
- a recommendation will cause a future ranking, citation, traffic, lead, or revenue increase;
- all five supported surfaces will always return usable results.

Any engine coverage limitations are stated in the delivered report rather than silently filled in or inferred.

## Evidence and example output

The report is built from mcp-geo's visibility, competitor-comparison, citation, and content-gap capabilities. You can inspect the output style before requesting the paid audit:

- [View the existing sample report](./demo-report-full.png)
- [Use the reusable evidence-first report prompt](./ai-visibility-audit-report-prompt.md)
- [See the mcp-geo tool definitions](../README.md#available-tools)

The sample demonstrates reporting format and evidence depth. A paid audit is run for the buyer's own brand, prompt set, and named competitors.

## Request and payment handoff

To request the fixed-price audit, email `info@tomiseregi.si` with the brand/domain and up to three competitors. After fit and scope are confirmed, normal invoice/payment instructions are sent. An inquiry or invoice is not a completed purchase.

The open-source mcp-geo package remains free under the MIT license; the paid value is the human-operated setup, execution, interpretation, and concise client-ready report.
