import { describe, expect, it } from 'vitest';
import { agreementKeys } from './model-terms';
import type { ModelDocument } from './types';

const policy = (extra: Partial<ModelDocument> = {}): ModelDocument => ({
  kind: 'acceptable_use',
  requires_agreement: true,
  url: 'https://x/AUP',
  ...extra,
});

describe('agreementKeys', () => {
  it('is the checksum of every document that requires agreement', () => {
    const license = { kind: 'license', requires_agreement: false, url: 'https://x/LICENSE', sha256: 'license' };
    expect(agreementKeys([license, policy({ sha256: 'policy', revision: 'r1' })])).toEqual(['policy']);
    expect(agreementKeys(undefined)).toEqual([]);
  });

  it('asks again for a new revision of a document without a checksum', () => {
    expect(agreementKeys([policy({ revision: 'r2' })])).not.toEqual(agreementKeys([policy({ revision: 'r1' })]));
    expect(agreementKeys([policy()])).toEqual(['https://x/AUP']);
  });
});
