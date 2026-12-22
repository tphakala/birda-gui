import { describe, it, expect } from 'vitest';
import {
  countriesOf,
  countryNamer,
  familyOf,
  foldText,
  globalVariant,
  groupVariants,
  hasUpdate,
  parseCoordinates,
  regionalVariants,
  replacedFamily,
  searchRegions,
  splitModelId,
  variantFor,
} from './logic';
import type { ModelManifest, ManifestVariant, InstalledModel } from '$shared/types';

function variant(partial: Partial<ManifestVariant> & { id: string }): ManifestVariant {
  return {
    model_url: 'https://x/model.onnx',
    labels_url: 'https://x/labels.txt',
    group_order: 0,
    ...partial,
  };
}

function manifest(variants: ManifestVariant[], extra: Partial<ModelManifest> = {}): ModelManifest {
  return {
    id: 'birdnet-plus-v30',
    name: 'BirdNET+ V3.0',
    version: '3.0.1',
    model_type: 'birdnet-v30',
    license: {
      type: 'Apache-2.0',
      url: 'https://x/license',
      commercial_use: true,
      attribution_required: true,
      share_alike: false,
    },
    variants,
    ...extra,
  };
}

function installed(partial: Partial<InstalledModel> & { id: string }): InstalledModel {
  return { model_type: 'birdnet-v30', is_default: false, ...partial };
}

describe('familyOf', () => {
  it('is the registry id, or the name for a model installed before birda recorded one', () => {
    expect(familyOf(installed({ id: 'perch-v2-nordic', registry_id: 'perch-v2' }))).toBe('perch-v2');
    expect(familyOf(installed({ id: 'birdnet-v24' }))).toBe('birdnet-v24');
  });
});

describe('splitModelId', () => {
  const manifests = [
    manifest([variant({ id: 'fp32' }), variant({ id: 'fp32', region: 'nordic' })]),
    undefined,
    manifest([variant({ id: 'fp32', region: 'nordic' })], { id: 'perch-v2' }),
  ];

  it("finds the family and region in a regional model's id", () => {
    expect(splitModelId('birdnet-plus-v30-nordic', manifests)).toEqual({
      family: 'birdnet-plus-v30',
      region: 'nordic',
    });
    expect(splitModelId('perch-v2-nordic', manifests)).toEqual({ family: 'perch-v2', region: 'nordic' });
  });

  it('takes any other id for a family, also one that only looks like a region', () => {
    for (const id of ['birdnet-plus-v30', 'birdnet-v24', 'birdnet-plus-v30-mine', '']) {
      expect(splitModelId(id, manifests)).toEqual({ family: id });
    }
  });
});

describe('replacedFamily', () => {
  it('points an install of the withdrawn preview at BirdNET+', () => {
    expect(replacedFamily(installed({ id: 'birdnet-v30', registry_id: 'birdnet-v30' }))?.by).toBe('birdnet-plus-v30');
  });

  it('leaves alone a model added by hand under the same name', () => {
    expect(replacedFamily(installed({ id: 'birdnet-v30' }))).toBeUndefined();
  });
});

describe('foldText', () => {
  it('lowercases, strips diacritics, straightens apostrophes and makes an en dash a hyphen', () => {
    expect(foldText('Åland')).toBe('aland');
    expect(foldText('Curaçao')).toBe('curacao');
    expect(foldText('Côte d’Ivoire')).toBe("cote d'ivoire");
    // A Czech name.
    expect(foldText('Kongo \u2013 Kinshasa')).toBe('kongo - kinshasa');
  });

  it('writes letters that have no accent to strip the way people type them without one', () => {
    expect(foldText('Włochy')).toBe('wlochy');
    expect(foldText('Færøerne')).toBe('faeroerne');
    expect(foldText('Østrig')).toBe('ostrig');
  });
});

describe('regionalVariants', () => {
  it('keeps one entry per region, preferring the default hardware variant, and drops the global one', () => {
    const result = regionalVariants(
      manifest(
        [
          variant({ id: 'fp32', region: 'nordic' }),
          variant({ id: 'fp16', region: 'nordic' }),
          variant({ id: 'fp32', region: 'iberia' }),
          variant({ id: 'fp32' }),
        ],
        { default_variant: 'fp16' },
      ),
    );
    expect(result.map((v) => `${v.region}/${v.id}`)).toEqual(['nordic/fp16', 'iberia/fp32']);
  });

  it('keeps the first variant of a region without a default, and is empty without a manifest', () => {
    const result = regionalVariants(
      manifest([variant({ id: 'fp32', region: 'nordic' }), variant({ id: 'fp16', region: 'nordic' })]),
    );
    expect(result.map((v) => v.id)).toEqual(['fp32']);
    expect(regionalVariants(undefined)).toEqual([]);
  });

  it('lists regions by continent and then name, as birda does', () => {
    const result = regionalVariants(
      manifest([
        variant({ id: 'fp32', region: 'himalaya', region_name: 'Himalaya', group_order: 1 }),
        variant({ id: 'fp32', region: 'central-india', region_name: 'Central India', group_order: 1 }),
        variant({ id: 'fp32', region: 'nordic', region_name: 'Nordic', group_order: 0 }),
      ]),
    );
    expect(result.map((v) => v.region)).toEqual(['nordic', 'central-india', 'himalaya']);
  });
});

describe('globalVariant', () => {
  it('prefers the default variant, falls back to any without a region, and can be absent', () => {
    const variants = [variant({ id: 'fp32' }), variant({ id: 'fp16' }), variant({ id: 'fp32', region: 'nordic' })];
    expect(globalVariant(manifest(variants, { default_variant: 'fp16' }))?.id).toBe('fp16');
    expect(globalVariant(manifest(variants))?.id).toBe('fp32');
    expect(globalVariant(manifest([variant({ id: 'a', region: 'nordic' })]))).toBeUndefined();
  });
});

describe('groupVariants', () => {
  it('groups by continent in the order birda gives', () => {
    const groups = groupVariants([
      variant({ id: 'a', region: 'japan', group: 'asia', group_name: 'Asia', group_order: 1 }),
      variant({ id: 'b', region: 'nordic', group: 'europe', group_name: 'Europe', group_order: 0 }),
      variant({ id: 'c', region: 'iberia', group: 'europe', group_name: 'Europe', group_order: 0 }),
    ]);
    expect(groups.map((g) => [g.slug, g.items.map((v) => v.region)])).toEqual([
      ['europe', ['nordic', 'iberia']],
      ['asia', ['japan']],
    ]);
  });
});

describe('countryNamer', () => {
  it("shows a country's name in the UI language, or birda's name when the code is missing, unknown or no code", () => {
    const namesOf = countryNamer('de');
    expect(namesOf('Finland', 'FI')).toEqual(['Finnland', 'Finland']);
    for (const code of [undefined, 'QX', '', 'Finland']) expect(namesOf('Finland', code)).toEqual(['Finland']);
  });

  it('shows the European Portuguese name and knows the Brazilian one', () => {
    expect(countryNamer('pt')('Czechia', 'CZ')).toEqual(['Chéquia', 'Tchéquia', 'Czechia']);
  });

  it("shows birda's own name in English and knows the other one", () => {
    // Not a name birda uses: which countries have two English names depends on the runtime.
    expect(countryNamer('en')('Suomi', 'FI')).toEqual(['Suomi', 'Finland']);
  });
});

describe('countriesOf', () => {
  it('pairs the names with their codes, also when there are fewer codes or none', () => {
    const namesOf = countryNamer('fi');
    const nordic = variant({
      id: 'a',
      countries: { core: ['Finland', 'Sweden'], partial: ['Estonia'] },
      country_codes: { core: ['FI'] },
    });
    expect(countriesOf(nordic, 'core', namesOf).map((c) => c.name)).toEqual(['Suomi', 'Sweden']);
    expect(countriesOf(nordic, 'partial', namesOf).map((c) => c.name)).toEqual(['Estonia']);
    expect(countriesOf(variant({ id: 'b' }), 'core', namesOf)).toEqual([]);
  });
});

describe('searchRegions', () => {
  const regions = [
    variant({
      id: 'a',
      region: 'new-zealand',
      region_name: 'New Zealand',
      group: 'oceania',
      group_name: 'Oceania',
      countries: { core: ['New Zealand'] },
      country_codes: { core: ['NZ'] },
    }),
    variant({
      id: 'b',
      region: 'western-palearctic',
      region_name: 'Western Palearctic',
      group: 'europe',
      group_name: 'Europe',
      countries: { core: ['Finland', 'Oman', 'Romania'], partial: ['Mali'] },
      country_codes: { core: ['FI', 'OM', 'RO'], partial: ['ML'] },
    }),
    variant({
      id: 'c',
      region: 'nordic',
      region_name: 'Nordic',
      group: 'europe',
      group_name: 'Europe',
      countries: { core: ['Åland Islands', 'Finland'], partial: ['Estonia'] },
      country_codes: { core: ['AX', 'FI'], partial: ['EE'] },
    }),
    variant({
      id: 'd',
      region: 'baltics',
      region_name: 'Baltics',
      group: 'europe',
      group_name: 'Europe',
      countries: { core: ['Estonia'], partial: ['Finland'] },
      country_codes: { core: ['EE'], partial: ['FI'] },
    }),
  ];
  const names = (locale: string) => ({
    country: countryNamer(locale),
    // By slug, as the app does it.
    continent: (slug: string | undefined, english: string | undefined) =>
      locale === 'fi' && slug === 'europe' ? 'Eurooppa' : english,
  });
  const search = (query: string, locale = 'en') =>
    searchRegions(regions, query, names(locale)).map(({ variant: v, hit }) =>
      hit ? `${v.region} ${hit.coverage} ${hit.country}` : v.region,
    );

  it('matches a word start only, so "aland" finds Åland and not New Zealand', () => {
    expect(search('aland')).toEqual(['nordic core Åland Islands']);
    expect(search('zea')).toEqual(['new-zealand']);
  });

  it('puts regions that cover the country in full before those that cover a part', () => {
    expect(search('estonia')).toEqual(['baltics core Estonia', 'nordic partial Estonia']);
  });

  it('reads two letters as a country code and names the country', () => {
    expect(search('ee')).toEqual(['baltics core Estonia', 'nordic partial Estonia']);
    expect(search('OM')).toEqual(['western-palearctic core Oman']);
  });

  it('falls back to names when no region has the code', () => {
    expect(search('no')).toEqual(['nordic']);
  });

  it('prefers an exact country name to longer names that start with it', () => {
    const exact = [
      variant({ id: 'a', region: 'papua', countries: { core: ['Guinea-Bissau'] } }),
      variant({ id: 'b', region: 'west-africa', countries: { core: ['Guinea'] } }),
    ];
    expect(searchRegions(exact, 'guinea', names('en')).map((r) => r.variant.region)).toEqual(['west-africa']);
  });

  it('prefers an exact name in the UI language too, such as Guinée to Guinée équatoriale', () => {
    const exact = [
      variant({
        id: 'a',
        region: 'central-africa',
        countries: { core: ['Equatorial Guinea'] },
        country_codes: { core: ['GQ'] },
      }),
      variant({ id: 'b', region: 'west-africa', countries: { core: ['Guinea'] }, country_codes: { core: ['GN'] } }),
    ];
    expect(searchRegions(exact, 'Guinée', names('fr')).map((r) => r.variant.region)).toEqual(['west-africa']);
  });

  it('ranks core countries, partial countries, then the continent', () => {
    expect(search('e')).toEqual(['baltics core Estonia', 'nordic partial Estonia', 'western-palearctic']);
  });

  it('ranks a region of that name before any country', () => {
    const named = [
      variant({ id: 'a', region: 'sahel', region_name: 'Sahel', countries: { core: ['Mauritania'] } }),
      variant({ id: 'b', region: 'mauritius', region_name: 'Mauritius' }),
    ];
    expect(searchRegions(named, 'maur', names('en')).map((r) => r.variant.region)).toEqual(['mauritius', 'sahel']);
  });

  it('finds a country by its name in the UI language and by its English one, and names it in the UI language', () => {
    const finland = ['western-palearctic core Suomi', 'nordic core Suomi', 'baltics partial Suomi'];
    expect(search('suomi', 'fi')).toEqual(finland);
    expect(search('Finland', 'fi')).toEqual(finland);
    expect(search('finl', 'fi')).toEqual(finland);
    expect(search('ahvenan', 'fi')).toEqual(['nordic core Ahvenanmaa']);
  });

  it('finds a country by every name it knows and shows the first', () => {
    const central = [variant({ id: 'a', countries: { core: ['Czechia'] }, country_codes: { core: ['CZ'] } })];
    for (const query of ['Chéquia', 'Tchéquia', 'tcheq', 'Czechia']) {
      expect(searchRegions(central, query, names('pt')).map(({ hit }) => hit?.country)).toEqual(['Chéquia']);
    }
  });

  it('finds a continent by its name in the UI language and by its English one', () => {
    const europe = ['western-palearctic', 'nordic', 'baltics'];
    expect(search('eurooppa', 'fi')).toEqual(europe);
    expect(search('europe', 'fi')).toEqual(europe);
  });

  it('finds nothing for blank or accent-only text', () => {
    expect(search('  ')).toEqual([]);
    expect(search('\u0301')).toEqual([]);
  });
});

describe('parseCoordinates', () => {
  it.each([
    ['60.17, 24.94', 60.17, 24.94],
    ['60.17,24.94', 60.17, 24.94],
    ['60.17 24.94', 60.17, 24.94],
    ['60,17 24,94', 60.17, 24.94],
    ['60, 24', 60, 24],
    ['-33.9; -58.4', -33.9, -58.4],
    ['33.9° S 18.4° E', -33.9, 18.4],
    ['41 n, 87.6 w', 41, -87.6],
    ['-33.9 S 18.4 E', -33.9, 18.4],
    ['41 N -87.6 W', 41, -87.6],
    ['-60 N -10 E', 60, 10],
  ])('reads %s', (text, lat, lon) => {
    expect(parseCoordinates(text)).toEqual({ lat, lon });
  });

  it.each(['finland', '60', '60.17', '91, 10', '10, 181', '60 24 10', ''])('rejects "%s"', (text) => {
    expect(parseCoordinates(text)).toBeNull();
  });
});

describe('hasUpdate', () => {
  const published = manifest(
    [variant({ id: 'fp32', build: 1 }), variant({ id: 'fp32', region: 'nordic', build: 2 }), variant({ id: 'old' })],
    { build: 1 },
  );

  it("compares with the installed region's own build, not the manifest's", () => {
    const current = { id: 'm', installed_version: published.version };
    expect(hasUpdate(installed({ ...current, region: 'nordic', installed_build: 1 }), published)).toBe(true);
    expect(hasUpdate(installed({ ...current, region: 'nordic', installed_build: 2 }), published)).toBe(false);
    expect(hasUpdate(installed({ ...current, installed_build: 1 }), published)).toBe(false);
  });

  it('offers no older build', () => {
    expect(hasUpdate(installed({ id: 'm', region: 'nordic', installed_build: 3 }), published)).toBe(false);
  });

  it('uses the manifest build for a variant that states none', () => {
    const entry = manifest([variant({ id: 'global' })], { build: 3 });
    expect(hasUpdate(installed({ id: 'm', installed_build: 2 }), entry)).toBe(true);
  });

  it('offers a newer version even when its builds start over', () => {
    const entry = manifest([variant({ id: 'fp32', region: 'nordic', build: 1 })], { version: '3.0.10' });
    const nordic = { id: 'm', region: 'nordic', installed_build: 2 };
    expect(hasUpdate(installed({ ...nordic, installed_version: '3.0.9' }), entry)).toBe(true);
    expect(hasUpdate(installed({ ...nordic, installed_version: '3.0-preview3.1' }), entry)).toBe(true);
    expect(hasUpdate(installed({ ...nordic, installed_version: '3.0.10' }), entry)).toBe(false);
  });

  it('offers no older version, whatever its build', () => {
    const entry = manifest([variant({ id: 'fp32', build: 2 })], { version: '3.0.1' });
    expect(hasUpdate(installed({ id: 'm', installed_version: '3.0.2', installed_build: 1 }), entry)).toBe(false);
  });

  it('knows of no update when a build is missing', () => {
    expect(hasUpdate(installed({ id: 'm' }), published)).toBe(false);
    expect(hasUpdate(installed({ id: 'm', installed_build: 1 }), manifest([variant({ id: 'a' })]))).toBe(false);
    expect(hasUpdate(installed({ id: 'm', installed_build: 1 }), undefined)).toBe(false);
  });
});

describe('variantFor', () => {
  const published = manifest(
    [
      variant({ id: 'fp32', region: 'nordic' }),
      variant({ id: 'fp16', region: 'nordic' }),
      variant({ id: 'int8', region: 'nordic' }),
      variant({ id: 'fp32' }),
    ],
    { default_variant: 'fp16' },
  );

  it('matches the region and hardware variant', () => {
    expect(variantFor({ region: 'nordic', variant: 'int8' }, published)?.id).toBe('int8');
    expect(variantFor({}, published)?.region).toBeUndefined();
  });

  it('takes the default hardware variant when none is named or the named one is gone, else the first', () => {
    expect(variantFor({ region: 'nordic' }, published)?.id).toBe('fp16');
    expect(variantFor({ region: 'nordic', variant: 'gone' }, published)?.id).toBe('fp16');
    expect(variantFor({ variant: 'gone' }, published)?.id).toBe('fp32');
  });

  it('finds nothing for an unknown region or without a manifest', () => {
    expect(variantFor({ region: 'mars' }, published)).toBeUndefined();
    expect(variantFor({ region: 'nordic' }, undefined)).toBeUndefined();
  });
});
