import { describe, expect, test } from 'vitest';
import { buildItemState } from './item_state.js';

const SCHEMA = {
  required: ['name', 'mobile', 'age', 'gender', 'tags', 'note'],
  properties: {
    name: { type: 'string', minLength: 1 },
    mobile: { type: 'string', pattern: '^[0-9]{10}$' },
    age: { type: 'integer', minimum: 18, maximum: 60 },
    gender: { type: 'string', enum: ['Male', 'Female', 'Other'] },
    tags: { type: 'array', items: { type: 'string', enum: ['A', 'B'] }, minItems: 1 },
    note: { type: 'string', minLength: 1, vectorize: true },
    optional: { type: 'string' },
  },
};

describe('buildItemState', () => {
  test('fills every required field and no others', () => {
    // The route rejects unknown keys with
    // "Invalid item_state: must NOT have additional properties", so a
    // generator that adds a friendly extra field breaks every journey.
    const state = buildItemState(SCHEMA);

    expect(Object.keys(state).sort()).toEqual(
      ['age', 'gender', 'mobile', 'name', 'note', 'tags'],
    );
  });

  test('respects an enum rather than inventing a value', () => {
    const state = buildItemState(SCHEMA);

    expect(SCHEMA.properties.gender.enum).toContain(state.gender);
  });

  test('respects a string pattern', () => {
    const state = buildItemState(SCHEMA);

    expect(String(state.mobile)).toMatch(/^[0-9]{10}$/);
  });

  test.each([
    '^(\\+[1-9][0-9]{9,14}|[6-9][0-9]{9})$',
    '^(\\+[1-9][0-9]{9,14}|0?[1-9][0-9]{9})$',
    // E.164 only, as the network schemas now require.
    '^\\+[1-9][0-9]{9,14}$',
  ])('generates a phone number the per-country pattern %s accepts', (pattern) => {
    const schema = { required: ['phone'], properties: { phone: { type: 'string', pattern } } };

    for (const seed of ['seed-1', 'seed-2', 'seed-3']) {
      expect(String(buildItemState(schema, seed).phone)).toMatch(new RegExp(pattern));
    }
  });

  test('gives phone numbers distinct values per seed', () => {
    const schema = {
      required: ['phone'],
      properties: { phone: { type: 'string', pattern: '^(\\+[1-9][0-9]{9,14}|[6-9][0-9]{9})$' } },
    };

    expect(buildItemState(schema, 'seed-1').phone).not.toBe(buildItemState(schema, 'seed-2').phone);
  });

  test('still refuses a pattern no generator satisfies, rather than guessing', () => {
    const schema = { required: ['code'], properties: { code: { type: 'string', pattern: '^[A-Z]{3}-[0-9]{2}$' } } };

    expect(() => buildItemState(schema)).toThrow(/FIXTURE_UNSUPPORTED: no generator for pattern/);
  });

  test('respects numeric bounds', () => {
    const state = buildItemState(SCHEMA);

    expect(state.age).toBeGreaterThanOrEqual(18);
    expect(state.age).toBeLessThanOrEqual(60);
  });

  test('produces a non-empty array honouring its item enum', () => {
    const state = buildItemState(SCHEMA);

    expect(Array.isArray(state.tags)).toBe(true);
    expect((state.tags as string[]).length).toBeGreaterThanOrEqual(1);
    expect(SCHEMA.properties.tags.items.enum).toContain((state.tags as string[])[0]);
  });

  test('is deterministic for a given seed, so a failure can be reproduced', () => {
    expect(buildItemState(SCHEMA, 'seed-1')).toEqual(buildItemState(SCHEMA, 'seed-1'));
  });

  test('gives vectorized fields distinct text per seed', () => {
    // Two profiles that embed identically would make a search assertion
    // ambiguous about which item it matched.
    const a = buildItemState(SCHEMA, 'seed-1');
    const b = buildItemState(SCHEMA, 'seed-2');

    expect(a.note).not.toBe(b.note);
  });

  test('makes every generated string seed-distinct', () => {
    // Search filters target `item_state.<field>`, never item_id, so a
    // journey isolates its own item by matching a generated text value.
    const a = buildItemState(SCHEMA, 'seed-1');
    const b = buildItemState(SCHEMA, 'seed-2');

    expect(a.name).not.toBe(b.name);
  });
});

describe('an isolating handle', () => {
  test('adds a searchable field when every required one is a contact field', () => {
    // blue_dot/ka-dhwd requires name and phone, and both are its
    // contact_fields -- signals-dpg masks them, so search holds "j***".
    // With only those two emitted, nothing could isolate the run's item and
    // J2 could not assert anything there.
    const state = buildItemState(
      {
        required: ['name', 'phone'],
        properties: {
          name: { type: 'string' },
          phone: { type: 'string' },
          gender: { type: 'string', enum: ['Other'] },
          nameOfJobRolesInterestedIn: { type: 'string', vectorize: true },
        },
      },
      'abc123',
    );

    expect(state.nameOfJobRolesInterestedIn).toContain('abc123');
  });

  test('prefers a vectorized field, which is what the network declares searchable', () => {
    const state = buildItemState(
      {
        required: ['name'],
        properties: {
          name: { type: 'string' },
          notes: { type: 'string' },
          bio: { type: 'string', vectorize: true },
        },
      },
      'abc123',
    );

    expect(state.bio).toBeDefined();
    expect(state.notes).toBeUndefined();
  });

  test('adds nothing when a required field is already a plain string', () => {
    // purple_dot requires looking_for_details, which survives indexing.
    // Emitting more than the schema requires is surface the journey does
    // not need.
    const state = buildItemState(
      {
        required: ['looking_for_details'],
        properties: {
          looking_for_details: { type: 'string', vectorize: true },
          highest_qualification: { type: 'string', vectorize: true },
        },
      },
      'abc123',
    );

    expect(Object.keys(state)).toEqual(['looking_for_details']);
  });

  test('skips an enum, which cannot carry a seed-distinct value', () => {
    const state = buildItemState(
      {
        required: ['name'],
        properties: {
          name: { type: 'string' },
          category: { type: 'string', enum: ['a', 'b'], vectorize: true },
        },
      },
      'abc123',
    );

    expect(state.category).toBeUndefined();
  });
});
