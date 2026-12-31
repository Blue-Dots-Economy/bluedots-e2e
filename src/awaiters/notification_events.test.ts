import { describe, expect, test } from 'vitest';
import { createNotificationEvents } from './notification_events.js';

const KEY = 'a-recipient-hash-key-for-tests-32ch';

describe('createNotificationEvents', () => {
  test('reads the event types recorded for a recipient from its own database', async () => {
    const calls: { service: string; cmd: readonly string[] }[] = [];
    const events = createNotificationEvents({
      recipientHashKey: KEY,
      exec: async (service, cmd) => {
        calls.push({ service, cmd });
        return 'item.onboarded_by_aggregator|seeker\nsupport.request|\n';
      },
    });

    // An empty domain column is null: a network-wide event, not a missing read.
    expect(await events.eventsFor('seeker@example.test')).toEqual([
      { eventType: 'item.onboarded_by_aggregator', domain: 'seeker' },
      { eventType: 'support.request', domain: null },
    ]);
    expect(calls[0]!.service).toBe('notification-postgres');
    const sql = calls[0]!.cmd.at(-1)!;
    // Only the keyed hash is stored, so only the hash can be looked up.
    expect(sql).toContain("payload->'to'->'email'->>'hash' = 'hmac-sha256:");
    expect(sql).not.toContain('seeker@example.test');
    // The event type, never the template key: the catalogue chooses the
    // template, and the contract between the two services is the event.
    expect(sql).toContain('event_type');
    expect(sql).toContain('domain');
    expect(sql).not.toContain('template_key');
  });

  test('looks an address up whatever its case, as it is hashed in lower case', async () => {
    const sql: string[] = [];
    const events = createNotificationEvents({
      recipientHashKey: KEY,
      exec: async (_s, cmd) => {
        sql.push(cmd.at(-1)!);
        return '';
      },
    });

    await events.eventsFor('Seeker@example.test');
    await events.eventsFor('seeker@example.test');

    expect(sql[0]).toBe(sql[1]);
  });

  test('answers null, never an empty list, when the database cannot be read', async () => {
    const events = createNotificationEvents({
      recipientHashKey: KEY,
      exec: async () => {
        throw new Error('container gone');
      },
    });

    expect(await events.eventsFor('x@example.test')).toBeNull();
  });
});
