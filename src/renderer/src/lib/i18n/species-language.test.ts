import { describe, expect, it } from 'vitest';
import { speciesLanguages } from './species-language';

const en = { code: 'en', name: 'English' };
const fi = { code: 'fi', name: 'Finnish' };
const sv = { code: 'sv', name: 'Swedish' };

describe('speciesLanguages', () => {
  it.each([
    { what: 'the wanted language when the model has it', offered: [en, fi, sv], wanted: 'sv', selected: 'sv' },
    { what: 'English when the model does not have the wanted one', offered: [fi, en], wanted: 'sv', selected: 'en' },
    { what: 'the first one when the model has no English either', offered: [fi, sv], wanted: 'en', selected: 'fi' },
  ])('selects $what', ({ offered, wanted, selected }) => {
    expect(speciesLanguages(offered, wanted)).toEqual({ choices: offered, selected });
  });

  it('keeps the wanted language as the only choice when the model offers none', () => {
    expect(speciesLanguages([], 'fi')).toEqual({ choices: [fi], selected: 'fi' });
    // birda knows more languages than the user interface does.
    expect(speciesLanguages([], 'ja')).toEqual({ choices: [{ code: 'ja', name: 'ja' }], selected: 'ja' });
  });
});
