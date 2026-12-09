import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seedBrand, type SeedBrandInput } from '../../src/core/seed.ts';
import { DomainInputError } from '../../src/core/domain.ts';
import { updateTrackedBrand } from '../../src/core/update-brand.ts';
import { applyExactPromptSet } from '../../src/core/prompt-set.ts';
import { generatePrompts } from '../../src/core/prompt-generation.ts';
import type { Db } from '../../src/db/types.ts';
import { openSqliteDb } from '../../src/db/sqlite.ts';
import { createD1Db } from '../../src/db/d1.ts';

// Execute the D1 adapter's real SQL and emulate transactional batch metadata.
function d1OnSqlite(local: ReturnType<typeof openSqliteDb>): Db {
  type Params = Parameters<ReturnType<typeof local.raw.prepare>['run']>;
  type BoundStatement = { runSync(): { meta: { changes: number } } };
  return createD1Db({
    prepare(sql: string) {
      return {
        bind(...params: Params) {
          const statement = local.raw.prepare(sql);
          const runSync = () => ({ meta: { changes: Number(statement.run(...params).changes) } });
          return { runSync, async run() { return runSync(); }, async first() { return statement.get(...params) ?? null; }, async all() { return { results: statement.all(...params) }; } };
        },
      };
    },
    async batch(statements: BoundStatement[]) {
      local.raw.exec('BEGIN');
      try {
        const results = statements.map((statement) => statement.runSync());
        local.raw.exec('COMMIT');
        return results;
      } catch (error) {
        local.raw.exec('ROLLBACK');
        throw error;
      }
    },
  } as unknown as Parameters<typeof createD1Db>[0]);
}

for (const driver of ['sqlite', 'd1'] as const) {
  test(`concurrent metadata updates reject a stale snapshot even in the same millisecond (${driver})`, async (t) => {
    t.mock.method(Date, 'now', () => 1_800_000_000_000);
    const local = openSqliteDb(':memory:');
    try {
      const db = driver === 'sqlite' ? local : d1OnSqlite(local);
      const brandId = 'concurrent-metadata';
      await seedBrand({ db }, { brand_id: brandId, name: 'Acme', domain: 'acme.example.com' });
      const before = await db.getBrand(brandId);
      assert.ok(before);
      let interleaved = false;
      const staleDb: Db = {
        ...db,
        async getBrand(id) {
          const snapshot = await db.getBrand(id);
          if (!interleaved) {
            interleaved = true;
            await updateTrackedBrand(db, { brand_id: id, category: 'CRM software' });
          }
          return snapshot;
        },
      };
      await assert.rejects(
        updateTrackedBrand(staleDb, { brand_id: brandId, refresh_frequency: 'manual' }),
        /brand metadata changed during update/i,
      );
      const winner = await db.getBrand(brandId);
      assert.ok(winner);
      assert.equal(winner.category, 'CRM software');
      assert.equal(winner.category_prompt_review_pending, true);
      assert.equal(winner.refresh_frequency, before.refresh_frequency);
      assert.ok(winner.updated_at > before.updated_at);

      const retried = await updateTrackedBrand(db, { brand_id: brandId, refresh_frequency: 'manual' });
      assert.equal(retried.brand.category, 'CRM software');
      assert.equal(retried.brand.category_prompt_review_pending, true);
      assert.equal(retried.brand.refresh_frequency, 'manual');
      assert.ok(retried.brand.updated_at > winner.updated_at);
    } finally {
      local.close();
    }
  });

  test(`explicit generation preserves concurrent prompt edits and supports an empty roster (${driver})`, async () => {
    const local = openSqliteDb(':memory:');
    const originalFetch = globalThis.fetch;
    try {
      const db = driver === 'sqlite' ? local : d1OnSqlite(local);
      const brandId = 'explicit-generation';
      await seedBrand({ db }, { brand_id: brandId, name: 'Acme', domain: 'acme.example.com' });
      const brand = await db.getBrand(brandId);
      assert.ok(brand);
      const manual = [{ text: 'Newer manual question?', intent_stage: null, shape: null }];
      const response = () => new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify([{ prompt: 'Generated question one?' }, { prompt: 'Generated question two?' }]) }] }));
      for (const empty of [false, true]) {
        if (empty) await local.replacePrompts(brandId, []);
        let newerIds: string[] = [];
        let providerCalls = 0;
        globalThis.fetch = async () => {
          providerCalls++;
          await local.replacePrompts(brandId, manual);
          newerIds = (await local.getActivePrompts(brandId)).map(({ id }) => id);
          return response();
        };
        await assert.rejects(generatePrompts({ db, ANTHROPIC_API_KEY: 'offline-key' }, brand, 2), /Active prompts changed during generation/);
        assert.equal(providerCalls, 1);
        assert.deepEqual((await db.getActivePrompts(brandId)).map(({ id }) => id), newerIds);
        assert.deepEqual((await db.getActivePrompts(brandId)).map(({ text }) => text), manual.map(({ text }) => text));
      }
      await local.replacePrompts(brandId, []);
      globalThis.fetch = async () => response();
      const generated = await generatePrompts({ db, ANTHROPIC_API_KEY: 'offline-key' }, brand, 2);
      assert.equal(generated.length, 2);
      assert.deepEqual((await db.getActivePrompts(brandId)).map(({ text }) => text).sort(), generated.map(({ text }) => text).sort());
    } finally {
      globalThis.fetch = originalFetch;
      local.close();
    }
  });
}

for (const driver of ['sqlite', 'd1'] as const) {
  test(`generation preserves prompts when the category changes during the provider call (${driver})`, async () => {
    const local = openSqliteDb(':memory:');
    const originalFetch = globalThis.fetch;
    try {
      const db = driver === 'sqlite' ? local : d1OnSqlite(local);
      for (const empty of [false, true]) {
        const brandId = `generation-category-${empty}`;
        await seedBrand({ db }, {
          brand_id: brandId,
          name: 'Acme',
          domain: 'acme.example.com',
          ...(empty ? {} : { category: 'CRM software' }),
        });
        if (empty) await local.replacePrompts(brandId, []);
        const brand = await db.getBrand(brandId);
        assert.ok(brand);
        const before = await db.getActivePrompts(brandId);
        const newCategory = empty ? 'CRM software' : null;
        let providerCalls = 0;
        globalThis.fetch = async () => {
          providerCalls++;
          await updateTrackedBrand(db, { brand_id: brandId, category: newCategory });
          return new Response(JSON.stringify({
            stop_reason: 'end_turn',
            content: [{ type: 'text', text: JSON.stringify([{ prompt: 'Old category question?' }]) }],
          }));
        };
        await assert.rejects(generatePrompts({ db, ANTHROPIC_API_KEY: 'offline-key' }, brand, 1), /brand category changed/);
        assert.equal(providerCalls, 1);
        assert.deepEqual(await db.getActivePrompts(brandId), before);
        assert.equal((await db.getBrand(brandId))?.category, newCategory);
        assert.equal((await db.getBrand(brandId))?.category_prompt_review_pending, true);
      }
    } finally {
      globalThis.fetch = originalFetch;
      local.close();
    }
  });
}

for (const driver of ['sqlite', 'd1'] as const) {
  test(`seedBrand: opt-in enrollment preserves atomic starters and newer manual prompts (${driver})`, async () => {
    const local = openSqliteDb(':memory:');
    const originalFetch = globalThis.fetch;
    try {
      const db = driver === 'sqlite' ? local : d1OnSqlite(local);
      const input = { brand_id: 'optin', name: 'Opt-in', domain: 'optin.example.com', prompt_generation: 'anthropic' as const };
      let providerCalls = 0;
      globalThis.fetch = async () => {
        providerCalls++;
        return new Response('synthetic provider failure', { status: 503 });
      };
      local.raw.exec(`CREATE TRIGGER fail_optin_starters BEFORE INSERT ON prompts
        WHEN NEW.brand_id = 'optin' AND NEW.intent_stage = 'comparison'
        BEGIN SELECT RAISE(ABORT, 'synthetic starter failure'); END`);
      await assert.rejects(seedBrand({ db, ANTHROPIC_API_KEY: 'offline-key' }, input, 1), /synthetic starter failure/);
      assert.equal(await local.getBrand('optin'), null);
      assert.equal(providerCalls, 0);
      local.raw.exec('DROP TRIGGER fail_optin_starters');

      const fallback = await seedBrand({ db, ANTHROPIC_API_KEY: 'offline-key' }, input, 1);
      assert.equal(fallback.prompt_source, 'fallback');
      assert.equal(providerCalls, 1);
      assert.equal((await local.getActivePrompts('optin')).length, 3);

      const manual = ['Manual question?', 'Another manual question?', 'Third manual question?']
        .map((text) => ({ text, intent_stage: null, shape: null }));
      const response = () => new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify([{ prompt: 'Generated question?', intent_stage: 'awareness', shape: 'best X' }]) }] }));
      globalThis.fetch = async () => {
        providerCalls++;
        await local.replacePrompts('concurrent', manual);
        return response();
      };
      const concurrent = await seedBrand({ db, ANTHROPIC_API_KEY: 'offline-key' }, { ...input, brand_id: 'concurrent' }, 1);
      assert.equal(concurrent.seeded, true);
      assert.match(concurrent.reason ?? '', /changed/i);
      assert.equal(concurrent.prompt_source, undefined);
      assert.deepEqual((await local.getActivePrompts('concurrent')).map(({ text }) => text), manual.map(({ text }) => text));

      globalThis.fetch = async () => { providerCalls++; return response(); };
      const generated = await seedBrand({ db, ANTHROPIC_API_KEY: 'offline-key' }, { ...input, brand_id: 'generated' }, 1);
      assert.equal(generated.prompt_source, 'generated');
      assert.deepEqual((await local.getActivePrompts('generated')).map(({ text }) => text), ['Generated question?']);
      assert.equal(providerCalls, 3);

      local.raw.exec(`CREATE TRIGGER fail_generated BEFORE INSERT ON prompts
        WHEN NEW.brand_id = 'rollback' AND NEW.text = 'Generated question?'
        BEGIN SELECT RAISE(ABORT, 'synthetic generated insert failure'); END`);
      let initialIds: string[] = [];
      globalThis.fetch = async () => {
        providerCalls++;
        initialIds = (await local.getActivePrompts('rollback')).map(({ id }) => id);
        assert.equal(initialIds.length, 3);
        return response();
      };
      const rolledBack = await seedBrand({ db, ANTHROPIC_API_KEY: 'offline-key' }, { ...input, brand_id: 'rollback' }, 1);
      assert.equal(rolledBack.prompt_source, 'fallback');
      assert.deepEqual((await local.getActivePrompts('rollback')).map(({ id }) => id), initialIds);
      assert.equal(providerCalls, 4);

      const changedBeforeGeneration: Db = {
        ...db,
        async createBrand(brand, prompts) {
          const inserted = await db.createBrand(brand, prompts);
          if (inserted) await local.replacePrompts(brand.id, manual);
          return inserted;
        },
      };
      const changed = await seedBrand({ db: changedBeforeGeneration, ANTHROPIC_API_KEY: 'offline-key' }, { ...input, brand_id: 'early-edit' }, 1);
      assert.equal(changed.seeded, true);
      assert.match(changed.reason ?? '', /changed/i);
      assert.equal(changed.prompt_source, undefined);
      assert.equal(providerCalls, 4, 'skip provider generation if the initial roster was already replaced');
      assert.deepEqual((await local.getActivePrompts('early-edit')).map(({ text }) => text), manual.map(({ text }) => text));
    } finally {
      globalThis.fetch = originalFetch;
      local.close();
    }
  });
}

for (const driver of ['sqlite', 'd1'] as const) {
  test(`seedBrand: starter insertion failure leaves no stranded brand (${driver})`, async () => {
    const local = openSqliteDb(':memory:');
    try {
      const db = driver === 'sqlite' ? local : d1OnSqlite(local);
      const input = { brand_id: 'atomic', name: 'Atomic', domain: 'atomic.example.com' };
      local.raw.exec(`CREATE TRIGGER fail_starter BEFORE INSERT ON prompts
        WHEN NEW.brand_id = 'atomic' AND NEW.intent_stage = 'comparison'
        BEGIN SELECT RAISE(ABORT, 'synthetic starter failure'); END`);
      await assert.rejects(seedBrand({ db }, input), /synthetic starter failure/);
      assert.equal(await local.getBrand('atomic'), null);
      assert.equal((await local.getActivePrompts('atomic')).length, 0);

      local.raw.exec('DROP TRIGGER fail_starter');
      const retry = await seedBrand({ db }, input);
      assert.equal(retry.seeded, true);
      assert.equal(retry.prompts_inserted, 3);
      const prompts = await local.getActivePrompts('atomic');
      assert.equal(prompts.length, 3);

      const duplicate = await seedBrand({ db }, { ...input, name: 'Duplicate' });
      assert.equal(duplicate.seeded, false);
      assert.equal((await local.getBrand('atomic'))?.name, 'Atomic');
      assert.deepEqual(await local.getActivePrompts('atomic'), prompts);
    } finally {
      local.close();
    }
  });
}

for (const driver of ['sqlite', 'd1'] as const) {
  test(`seedBrand: only the insertion winner seeds prompts (${driver})`, async () => {
    const local = openSqliteDb(':memory:');
    try {
      const adapter = driver === 'sqlite' ? local : d1OnSqlite(local);
      let initialReads = 0;
      let release!: () => void;
      const barrier = new Promise<void>((resolve) => { release = resolve; });
      let replacements = 0;
      let initializations = 0;
      const db: Db = {
        ...adapter,
        async getBrand(id) {
          const row = await adapter.getBrand(id);
          if (id === 'acme' && ++initialReads <= 2) {
            assert.equal(row, null);
            if (initialReads === 2) release();
            await barrier;
          }
          return row;
        },
        async replacePrompts(id, prompts) {
          replacements++;
          return local.replacePrompts(id, prompts);
        },
        async createBrand(input, initialPrompts) {
          const inserted = await adapter.createBrand(input, initialPrompts);
          if (inserted && initialPrompts?.length) initializations++;
          return inserted;
        },
      };
      const input = { brand_id: 'acme', name: 'Acme', domain: 'acme.com' };
      const results = await Promise.all([
        seedBrand({ db }, input),
        seedBrand({ db }, { ...input, name: 'Other', domain: 'other.com' }),
      ]);
      assert.equal(results.filter((result) => result.seeded).length, 1);
      assert.equal(results.find((result) => !result.seeded)?.reason, 'already exists');
      assert.equal(initializations, 1);
      assert.equal(replacements, 0);
      const brand = await local.getBrand('acme');
      assert.equal(brand?.name, results[0].seeded ? 'Acme' : 'Other');
      const prompts = await local.getActivePrompts('acme');
      assert.equal(prompts.length, 3);
      assert.ok(prompts.every(({ text }) => text.includes(brand!.name)));
      assert.equal((await seedBrand({ db }, input)).seeded, false);
      assert.equal(initializations, 1);
      assert.equal(replacements, 0);
      assert.deepEqual(await local.getActivePrompts('acme'), prompts);
      const other = await seedBrand({ db }, { ...input, brand_id: 'beta' });
      assert.equal(other.seeded, true);
      assert.equal(initializations, 2);
      assert.equal(replacements, 0);
    } finally {
      local.close();
    }
  });
}

for (const field of ['category', 'name'] as const) {
  test(`seedBrand preserves literal replacement tokens in fallback ${field}`, async () => {
    for (const label of ['Tools $&', 'Tools $$', 'Tools $`', "Tools $'", 'Tools $CATEGORY']) {
      const input = {
        brand_id: 'acme', name: 'Acme', domain: 'acme.com', [field]: label,
      };
      let stored: unknown = null;
      let texts: string[] = [];
      const db = {
        getBrand: async () => stored,
        upsertUser: async () => {},
        createBrand: async (brand: unknown, prompts: Array<{ text: string }>) => {
          stored = brand;
          texts = prompts.map((prompt) => prompt.text);
          return true;
        },
        replacePrompts: async () => { throw new Error('unexpected non-atomic starter write'); },
      } as unknown as Db;
      const result = await seedBrand({ db }, input);
      assert.equal(result.prompt_source, 'fallback');
      assert.equal(result.prompts_inserted, 3);
      assert.deepEqual(texts, [
        `best tools for ${label}`,
        `top alternatives in ${label}`,
        `most popular ${label} options for small teams`,
      ], label);
    }
  });
}

test('seedBrand rejects malformed hosted JSON fields before querying or changing the database', async () => {
  const valid = { brand_id: 'acme', name: 'Acme', domain: 'acme.com' };
  const invalid: Array<[string, unknown]> = [
    ['brand_id', { ...valid, brand_id: 42 }],
    ['brand_id', { ...valid, brand_id: '   ' }],
    ['name', { ...valid, name: 42 }],
    ['domain', { ...valid, domain: 42 }],
    ['category', { ...valid, category: { text: 'software' } }],
    ['competitors', { ...valid, competitors: 'other.com' }],
    ['competitors', { ...valid, competitors: ['other.com', 42] }],
    ['aliases', { ...valid, aliases: 'Acme' }],
    ['exclude_terms', { ...valid, exclude_terms: ['common', 42] }],
  ];

  for (const [field, input] of invalid) {
    let dbCalls = 0;
    const db = {
      getBrand: async () => { dbCalls++; return null; },
      upsertUser: async () => { dbCalls++; },
      createBrand: async () => { dbCalls++; },
      replacePrompts: async () => { dbCalls++; },
    } as unknown as Db;
    await assert.rejects(
      seedBrand({ db }, input as SeedBrandInput),
      (error: unknown) => error instanceof DomainInputError && error.message.includes(field),
      `invalid ${field} must be a typed 400-level input error`,
    );
    assert.equal(dbCalls, 0, `${field} must be validated before database access`);
  }
});

test('seedBrand rejects malformed falsy fields and oversized onboarding metadata before database access', async () => {
  const valid = { brand_id: 'acme', name: 'Acme', domain: 'acme.com' };
  const invalid: Array<[string, Record<string, unknown>]> = [
    ['brand_id', { ...valid, brand_id: 0 }],
    ['name', { ...valid, name: false }],
    ['domain', { ...valid, domain: null }],
    ['brand_id', { ...valid, brand_id: 'a'.repeat(65) }],
    ['name', { ...valid, name: 'n'.repeat(201) }],
    ['category', { ...valid, category: 'c'.repeat(201) }],
    ['competitors', { ...valid, competitors: Array(21).fill('other.com') }],
    ['aliases', { ...valid, aliases: Array(21).fill('Alias') }],
    ['exclude_terms', { ...valid, exclude_terms: ['x'.repeat(101)] }],
    ['competitors', { ...valid, competitors: [''] }],
  ];
  for (const [field, input] of invalid) {
    let dbCalls = 0;
    const db = {
      getBrand: async () => { dbCalls++; return null; },
      upsertUser: async () => { dbCalls++; },
      createBrand: async () => { dbCalls++; },
    } as unknown as Db;
    await assert.rejects(
      seedBrand({ db }, input as SeedBrandInput),
      (error: unknown) => error instanceof DomainInputError && error.message.includes(field),
      `invalid ${field} must be rejected rather than silently ignored`,
    );
    assert.equal(dbCalls, 0, `invalid ${field} must not touch the database`);
  }
});

for (const driver of ['sqlite', 'd1'] as const) {
  test(`manual prompt review preserves concurrent category and roster edits (${driver})`, async () => {
    const local = openSqliteDb(':memory:');
    try {
      const db = driver === 'sqlite' ? local : d1OnSqlite(local);
      for (const change of ['category', 'roster'] as const) {
        for (const unchanged of [true, false]) {
          const brandId = `manual-${change}-${unchanged}`;
          await seedBrand({ db }, { brand_id: brandId, name: 'Acme', domain: 'acme.example.com', category: 'CRM software' });
          const before = await db.getActivePrompts(brandId);
          const submitted = unchanged ? before.map(({ text }) => text) : ['Another CRM question?'];
          const concurrent = {
            ...db,
            async getActivePrompts(id: string) {
              const snapshot = await db.getActivePrompts(id);
              if (change === 'category') {
                await updateTrackedBrand(db, { brand_id: id, category: null });
              } else {
                await db.replacePrompts(id, [{ text: 'Newer manual question?', intent_stage: null, shape: null }]);
              }
              return snapshot;
            },
          };
          await assert.rejects(applyExactPromptSet(concurrent, brandId, submitted, 'CRM software'), /Active prompts or brand category changed/);
          if (change === 'category') {
            assert.deepEqual(await db.getActivePrompts(brandId), before);
            assert.equal((await db.getBrand(brandId))?.category_prompt_review_pending, true);
          } else {
            assert.deepEqual((await db.getActivePrompts(brandId)).map(({ text }) => text), ['Newer manual question?']);
          }
        }
      }
    } finally {
      local.close();
    }
  });

  test('category review clears only after a successful matching prompt review (' + driver + ')', async () => {
    const local = openSqliteDb(':memory:');
    try {
      const db = driver === 'sqlite' ? local : d1OnSqlite(local);
      const brandId = 'category-review';
      await seedBrand({ db }, { brand_id: brandId, name: 'Acme', domain: 'acme.example.com', category: 'Project management' });
      const initial = await db.getActivePrompts(brandId);
      const originalIds = initial.map(({ id }) => id);
      assert.equal((await db.getBrand(brandId))?.category_prompt_review_pending, false);
      await updateTrackedBrand(db, { brand_id: brandId, category: 'CRM software' });
      assert.equal((await db.getBrand(brandId))?.category_prompt_review_pending, true);
      const next = [{ text: 'Which CRM tools are suitable?', intent_stage: null, shape: null }];
      assert.equal(await db.replacePrompts(brandId, next, ['stale-id'], 'CRM software'), 0);
      assert.equal(await db.confirmCategoryPromptReview!(brandId, ['stale-id'], 'CRM software'), false);
      assert.equal((await db.getBrand(brandId))?.category_prompt_review_pending, true);
      assert.deepEqual((await db.getActivePrompts(brandId)).map(({ id }) => id), originalIds);
      // A generated set from an old category must not replace or confirm the current roster.
      assert.equal(await db.replacePrompts(brandId, next, originalIds, 'Project management'), 0);
      assert.equal((await db.getBrand(brandId))?.category_prompt_review_pending, true);
      assert.deepEqual((await db.getActivePrompts(brandId)).map(({ id }) => id), originalIds);
      const current = await db.getActivePrompts(brandId);
      assert.equal(await db.replacePrompts(brandId, next, current.map(({ id }) => id), 'CRM software'), 1);
      assert.equal((await db.getBrand(brandId))?.category_prompt_review_pending, false);
      await updateTrackedBrand(db, { brand_id: brandId, category: 'Sales tools' });
      const before = await db.getActivePrompts(brandId);
      local.raw.exec("CREATE TRIGGER fail_review_replacement BEFORE INSERT ON prompts WHEN NEW.brand_id = 'category-review' BEGIN SELECT RAISE(ABORT, 'synthetic replacement failure'); END");
      await assert.rejects(db.replacePrompts(brandId, next, before.map(({ id }) => id), 'Sales tools'), /synthetic replacement failure/);
      assert.equal((await db.getBrand(brandId))?.category_prompt_review_pending, true);
      assert.deepEqual((await db.getActivePrompts(brandId)).map(({ id }) => id), before.map(({ id }) => id));
      const confirmed = await applyExactPromptSet(db, brandId, before.map(({ text }) => text), 'Sales tools');
      assert.equal(confirmed.changed, false);
      assert.equal((await db.getBrand(brandId))?.category_prompt_review_pending, false);
      assert.deepEqual((await db.getActivePrompts(brandId)).map(({ id }) => id), before.map(({ id }) => id));
      assert.equal((await applyExactPromptSet(db, brandId, before.map(({ text }) => text), 'Sales tools')).changed, false);
    } finally {
      local.close();
    }
  });
}
