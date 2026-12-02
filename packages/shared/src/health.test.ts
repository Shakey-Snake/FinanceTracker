import { describe, expect, it } from 'vitest';
import { healthResponseSchema } from './health';

describe('healthResponseSchema', () => {
  it('accepts a valid payload', () => {
    const parsed = healthResponseSchema.parse({
      status: 'ok',
      version: '0.1.0',
      uptimeSeconds: 1.5,
      database: 'ok',
      akahuConfigured: false,
      time: new Date().toISOString(),
    });
    expect(parsed.status).toBe('ok');
  });

  it('rejects an unknown status', () => {
    expect(() =>
      healthResponseSchema.parse({
        status: 'broken',
        version: '0.1.0',
        uptimeSeconds: 0,
        database: 'ok',
        akahuConfigured: false,
        time: new Date().toISOString(),
      }),
    ).toThrow();
  });
});
