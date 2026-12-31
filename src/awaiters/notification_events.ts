import { createHmac } from 'node:crypto';

/**
 * What notification-service recorded about the events it accepted.
 *
 * Delivered mail proves a message reached an inbox; it does not say which
 * event signals-dpg sent. The event type is the contract between the two
 * services -- the catalogue chooses the template -- so a journey can assert
 * that signals-dpg described the change correctly, independently of copy.
 */
export type RecordedEvent = {
  eventType: string;
  /** The recipient domain the event named; null for a network-wide event. */
  domain: string | null;
};

export type NotificationEvents = {
  /** Every event addressed to `email`, oldest first, or null when unreadable. */
  eventsFor: (email: string) => Promise<RecordedEvent[] | null>;
};

/**
 * How notification-service stores an email address: a keyed hash of it in
 * lower case, never the address (its lib/audit/recipient.ts).
 */
const storedHash = (email: string, key: string) =>
  `hmac-sha256:${createHmac('sha256', key).update(email.trim().toLowerCase()).digest('hex')}`;

/**
 * Read through the compose stack's own notification-postgres, by service
 * name. That database publishes no port, and nothing else in the harness
 * needs one.
 */
export function createNotificationEvents(deps: {
  exec: (service: string, cmd: readonly string[]) => Promise<string>;
  /** notification-service's NS_RECIPIENT_HASH_KEY. */
  recipientHashKey: string;
}): NotificationEvents {
  return {
    async eventsFor(email) {
      // One row per line, "event_type|domain"; psql -A prints NULL as empty.
      const sql =
        `select event_type || '|' || coalesce(domain, '') from notification_event ` +
        `where payload->'to'->'email'->>'hash' = '${storedHash(email, deps.recipientHashKey)}' and event_type is not null ` +
        `order by created_at`;
      try {
        const out = await deps.exec('notification-postgres', [
          'psql', '-U', 'notification', '-d', 'notification', '-tAc', sql,
        ]);
        return out
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .map((line) => {
            const [eventType = '', domain = ''] = line.split('|');
            return { eventType, domain: domain || null };
          });
      } catch {
        return null;
      }
    },
  };
}
