import { describe, expect, test } from 'vitest';
import { buildFeatureConfig } from './feature_config.js';
import { buildTargetSchemas } from '../targets/target_schemas.js';

const target = (domains: { id: string; required?: string[] }[]) =>
  buildTargetSchemas({
    id: 'blue_dot',
    domains: domains.map((d) => ({
      id: d.id,
      item_schemas: { 'profile_1.0': { required: d.required, properties: { name: { type: 'string' }, phone: { type: 'string' } } } },
    })),
  });

describe('buildFeatureConfig', () => {
  test('turns verification on for the seeker domain with its required fields', () => {
    expect(buildFeatureConfig(target([{ id: 'seeker', required: ['name', 'phone'] }]))).toEqual({
      domains: {
        seeker: { verification: { enabled: true, fields: { required: ['name', 'phone'], optional: [] } } },
      },
    });
  });

  test('adds the public field the fixture fills when the required ones are contact fields', () => {
    const config = buildFeatureConfig(
      buildTargetSchemas({
        id: 'blue_dot',
        domains: [
          {
            id: 'seeker',
            item_schemas: {
              'profile_1.0': {
                required: ['name'],
                properties: {
                  name: { type: 'string' },
                  workExperience: { type: 'string', vectorize: true },
                },
              },
            },
          },
        ],
      }),
    );
    expect(config?.domains.seeker?.verification.fields).toEqual({
      required: ['name'],
      optional: ['workExperience'],
    });
  });

  test('leaves verification off for a target with no seeker domain', () => {
    expect(buildFeatureConfig(target([{ id: 'provider', required: ['name'] }]))).toBeNull();
  });

  test('refuses a seeker schema with nothing required to verify', () => {
    expect(() => buildFeatureConfig(target([{ id: 'seeker' }]))).toThrow(/no required field/);
  });
});
