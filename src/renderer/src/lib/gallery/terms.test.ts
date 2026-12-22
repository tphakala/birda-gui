import { describe, expect, it } from 'vitest';
import { readDocument, termsKeys, termsPending } from './terms';
import type { ModelManifest } from '$shared/types';

const manifest = (id: string, sha256: string): ModelManifest => ({
  id,
  name: id,
  version: '1',
  model_type: 'x',
  license: {
    type: 'Apache-2.0',
    url: 'https://x',
    commercial_use: true,
    attribution_required: true,
    share_alike: false,
  },
  variants: [],
  documents: [
    { kind: 'license', requires_agreement: false, url: 'https://x/LICENSE', sha256: 'license' },
    { kind: 'acceptable_use', requires_agreement: true, url: 'https://x/AUP', sha256 },
    { kind: 'terms', requires_agreement: true, url: 'https://x/TERMS', revision: 'r1' },
  ],
});

// Stored by the app, so a changed form asks everyone again for what they accepted.
describe('termsKeys', () => {
  it('names the license and each required document of a family', () => {
    expect(termsKeys(manifest('birdnet', 'v1'))).toEqual([
      'birdnet:Apache-2.0',
      'birdnet:doc:v1',
      'birdnet:doc:https://x/TERMS@r1',
    ]);
  });
});

describe('termsPending', () => {
  const accepted = new Set(['birdnet:Apache-2.0', 'birdnet:doc:v1', 'birdnet:doc:https://x/TERMS@r1']);

  it('asks for the license of a family without documents', () => {
    const { documents: _none, ...perch } = manifest('perch', '');
    expect(termsPending(perch, new Set())).toBe(true);
    expect(termsPending(perch, new Set(['perch:Apache-2.0']))).toBe(false);
  });

  it('asks once for the same terms', () => {
    expect(termsPending(manifest('birdnet', 'v1'), new Set())).toBe(true);
    expect(termsPending(manifest('birdnet', 'v1'), accepted)).toBe(false);
  });

  it('asks again for a new revision of a required document, and for another family', () => {
    expect(termsPending(manifest('birdnet', 'v2'), accepted)).toBe(true);
    expect(termsPending(manifest('perch', 'v1'), accepted)).toBe(true);
  });

  it('asks while one of several required documents is not accepted', () => {
    const partly = new Set([...accepted].slice(0, -1));
    expect(termsPending(manifest('birdnet', 'v1'), partly)).toBe(true);
  });

  it('still asks for the policy when only the license was accepted, as older versions of the app stored', () => {
    expect(termsPending(manifest('birdnet', 'v1'), new Set(['birdnet:Apache-2.0']))).toBe(true);
  });
});

describe('readDocument', () => {
  it('splits headings, lists and paragraphs, joining wrapped lines', () => {
    const text =
      '# Policy\n\nFirst line\nsecond line.\n\nUsers should:\n\n- Obey laws,\n  everywhere\n- Be **kind**\n\n## End';
    expect(readDocument(text)).toEqual([
      { kind: 'heading', level: 1, text: 'Policy' },
      { kind: 'paragraph', text: 'First line second line.' },
      { kind: 'paragraph', text: 'Users should:' },
      { kind: 'list', items: ['Obey laws, everywhere', 'Be kind'] },
      { kind: 'heading', level: 2, text: 'End' },
    ]);
  });

  it('starts a new list after a blank line and a paragraph after a list', () => {
    expect(readDocument('- a\n\n- b\n\ntext')).toEqual([
      { kind: 'list', items: ['a'] },
      { kind: 'list', items: ['b'] },
      { kind: 'paragraph', text: 'text' },
    ]);
  });

  it('keeps the order when a bullet follows a paragraph that follows a list', () => {
    expect(readDocument('- a\n\ntext\n- b')).toEqual([
      { kind: 'list', items: ['a'] },
      { kind: 'paragraph', text: 'text' },
      { kind: 'list', items: ['b'] },
    ]);
  });

  it('keeps fenced text exactly, even when the fence is never closed', () => {
    expect(readDocument('```\n  1. # Terms\n\n- x\n```\nafter')).toEqual([
      { kind: 'verbatim', text: '  1. # Terms\n\n- x' },
      { kind: 'paragraph', text: 'after' },
    ]);
    expect(readDocument('```\nlost?')).toEqual([{ kind: 'verbatim', text: 'lost?' }]);
  });

  // Up to 256 KB, the largest document the main process returns. It takes a few milliseconds.
  it.each(['[', '[a](', '<https:'])(
    'reads a document full of unfinished links (%s) without stalling',
    (part) => {
      const text = part.repeat(256_000 / part.length);
      expect(readDocument(text)).toEqual([{ kind: 'paragraph', text }]);
    },
    2000,
  );

  it('shows where a link goes, and markup as plain text', () => {
    expect(readDocument('See [the site](https://x.org) and <https://y.org>, `code`, <b>bold</b>.')).toEqual([
      { kind: 'paragraph', text: 'See the site (https://x.org) and https://y.org, code, <b>bold</b>.' },
    ]);
    expect(readDocument('[Bird](https://en.wikipedia.org/wiki/Bird_(animal)) and [a](https://x.org/a]b)')).toEqual([
      { kind: 'paragraph', text: 'Bird (https://en.wikipedia.org/wiki/Bird_(animal)) and a (https://x.org/a]b)' },
    ]);
  });
});
