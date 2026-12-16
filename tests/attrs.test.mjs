import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';

import { rawLot } from './raw-lot.mjs';
import { createTestServer } from './vite.mjs';

const server = await createTestServer();
after(() => server.close());

const { AttrKey, compareAttrValues, extractAttrs, extractDescriptionAttrs } =
  await server.ssrLoadModule('/src/shared/attrs.ts');

const APOLLO_PEX_DESC =
  'ApolloPEX tubing is cross-linked polyethylene tubing primarily used in radiant and hydronic heating applications (indicated by orange color). An oxygen diffusion barrier designed within the exterior of the pipe limits oxygen permeation through the tubing wall in hydronic heating applications, which assists in the prevention of corrosion of ferrous parts within the piping system. The ApolloPEX system is a comprehensive piping system comprised of brass fittings, poly alloy fittings, manifolds, valves, fasteners, tools and tubing designed for implementation in water delivery systems, simple or complex. Application: Potable Water. Color Family: Orange. Color/Finish: Orange. Connectivity: Barb. Material: Cross-Linked Polyethylene (PEX). Maximum Flow Rate (gallons per minute): 2.3. Maximum Working Temperature (F): 200. Maximum working pressure (psi): 160. Minimum working temperature (F): 32. PEX Type: B. Pack Size: 1. Pipe Features: Corrosion Resistant, Flexible. Pipe or Fitting Product Type: Pipe & Tubing. Product Weight (lb.): 53.4 lb. Certifications and Listings: CSA Listed, NSF Listed. Actual inside diameter (in.): .485. Actual outside diameter (in.): .625. Nominal Inside Pipe Diameter (In.): 1/2". Pipe Wall Thickness (In.): 0.07. Product Length (ft.): 1000 ft. Nominal Inside Pipe Diameter (In.): 1/2". Product Length (ft.): 1000 ft. PEX Type: B. Actual outside diameter (in.): .625. Actual inside diameter (in.): .485. Connectivity: Barb. Pipe Features: Flexible. Application: Potable Water.';

describe('extractAttrs', () => {
  it('extracts trailing specification fields from a description and deduplicates repeats', () => {
    const attrs = extractDescriptionAttrs(APOLLO_PEX_DESC);
    assert.deepEqual(attrs, {
      Application: ['Potable Water'],
      'Color Family': ['Orange'],
      'Color/Finish': ['Orange'],
      Connectivity: ['Barb'],
      Material: ['Cross-Linked Polyethylene (PEX)'],
      'Maximum Flow Rate (gallons per minute)': ['2.3'],
      'Maximum Working Temperature (F)': ['200'],
      'Maximum working pressure (psi)': ['160'],
      'Minimum working temperature (F)': ['32'],
      'PEX Type': ['B'],
      'Pack Size': ['1'],
      'Pipe Features': ['Corrosion Resistant', 'Flexible'],
      'Pipe or Fitting Product Type': ['Pipe & Tubing'],
      'Product Weight (lb.)': ['53.4 lb'],
      'Certifications and Listings': ['CSA Listed', 'NSF Listed'],
      'Actual inside diameter (in.)': ['.485'],
      'Actual outside diameter (in.)': ['.625'],
      'Nominal Inside Pipe Diameter (In.)': ['1/2"'],
      'Pipe Wall Thickness (In.)': ['0.07'],
      'Product Length (ft.)': ['1000 ft'],
    });
  });

  it('ignores lot titles and keeps description attributes', () => {
    const attrs = extractAttrs(
      rawLot({
        title: 'Apollo 1/2 in. Orange Brass PEX Tubing',
        description: APOLLO_PEX_DESC,
      }),
    );
    assert.equal(attrs['Color'], undefined);
    assert.deepEqual(attrs['Material'], ['Cross-Linked Polyethylene (PEX)']);
    assert.deepEqual(attrs['PEX Type'], ['B']);
  });

  it('ignores earlier prose colons and non-spec descriptions', () => {
    const withEarlierColon =
      'Note: Read instructions before use. Great for home heating. Color: Red. Material: Steel. Pack Size: 2.';
    assert.deepEqual(extractDescriptionAttrs(withEarlierColon), {
      Color: ['Red'],
      Material: ['Steel'],
      'Pack Size': ['2'],
    });

    assert.deepEqual(
      extractDescriptionAttrs('Note: Batteries not included. Warning: Keep away from children.'),
      {},
    );
    assert.deepEqual(extractDescriptionAttrs('Color: Red. Material: Steel.'), {});
    assert.deepEqual(
      extractDescriptionAttrs(
        'Color: Red. Material: Steel. Pack Size: 2. This sentence at the end breaks the trailing block.',
      ),
      {},
    );
  });

  it('preserves abbreviations, thousands commas, and parenthesized commas in values', () => {
    const desc =
      'Dimensions: 12 in. H x 10 in. W. Manufacturer: Mr. Heater. Length (ft.): 1,000 ft. Finish: Steel (Galvanized, Coated).';
    assert.deepEqual(extractDescriptionAttrs(desc), {
      Dimensions: ['12 in. H x 10 in. W'],
      Manufacturer: ['Mr. Heater'],
      'Length (ft.)': ['1,000 ft'],
      Finish: ['Steel (Galvanized, Coated)'],
    });
  });

  it('splits numeric lists from lot 265495 but preserves correctly grouped numbers', () => {
    const desc =
      'Actual Color Temperature (K): 2700,3000,3500,4000,5000. Lumens: 1100,1300,800. Capacity: 1,250,000 lb.';
    assert.deepEqual(extractDescriptionAttrs(desc), {
      'Actual Color Temperature (K)': ['2700', '3000', '3500', '4000', '5000'],
      Lumens: ['1100', '1300', '800'],
      Capacity: ['1,250,000 lb'],
    });
  });

  it('splits comma lists without spaces and merges repeated keys', () => {
    const desc =
      'Pipe Features: Corrosion Resistant,Flexible. Location: Indoor,Outdoor. Pipe Features: Flexible.';
    assert.deepEqual(extractDescriptionAttrs(desc), {
      'Pipe Features': ['Corrosion Resistant', 'Flexible'],
      Location: ['Indoor', 'Outdoor'],
    });
  });

  it('limits individual values rather than the whole compatibility list from lot 264976', () => {
    const list =
      'Alexa, Alexa, Apple HomeKit, Google, Google, Google Assistant, IFTTT, Logitech Harmony, Samsung SmartThings, Siri';
    const description = value => `Lumens: 5000. Works With: ${value}. Shape: Oval.`;
    assert.deepEqual(extractDescriptionAttrs(description(list)), {
      Lumens: ['5000'],
      'Works With': [
        'Alexa',
        'Apple HomeKit',
        'Google',
        'Google Assistant',
        'IFTTT',
        'Logitech Harmony',
        'Samsung SmartThings',
        'Siri',
      ],
      Shape: ['Oval'],
    });
    assert.deepEqual(extractDescriptionAttrs(description(`Alexa, ${'x'.repeat(101)}`)), {});
  });

  it('keeps Max. and Min. prefixes without cutting off earlier fields', () => {
    const desc =
      'Lumens: 1000. Max. Operating Temperature (F): 104  F. Night Light Theme: Unthemed. Min. Operating Temperature (F): 32 F.';
    assert.deepEqual(extractDescriptionAttrs(desc), {
      Lumens: ['1000'],
      'Max. Operating Temperature (F)': ['104  F'],
      'Night Light Theme': ['Unthemed'],
      'Min. Operating Temperature (F)': ['32 F'],
    });
  });

  it('keeps question-mark labels and the attributes before them', () => {
    const desc =
      'Recessed Lighting Type: Canless. Requires Hub?: Item is a Hub or Smart Assistant. Smart Home: Smart Home Enabled.';
    assert.deepEqual(extractDescriptionAttrs(desc), {
      'Recessed Lighting Type': ['Canless'],
      'Requires Hub?': ['Item is a Hub or Smart Assistant'],
      'Smart Home': ['Smart Home Enabled'],
    });
  });

  it('parses keys containing pipes and rejects leaked trailing text in values', () => {
    const withPipeKey =
      'Great drill. Product Weight (lb.): 5.7 lb. Tool Only| Kit: Kit. Voltage (volts): 18.';
    assert.deepEqual(extractDescriptionAttrs(withPipeKey), {
      'Product Weight (lb.)': ['5.7 lb'],
      'Tool Only| Kit': ['Kit'],
      'Voltage (volts)': ['18'],
    });

    // If an unrecognized key prevents splitting, the preceding value must not swallow it.
    const withUnrecognizedKey =
      'Product Weight (lb.): 5.7 lb. Weird [Key]: Foo. Voltage (volts): 18. Color: Red. Pack Size: 1.';
    assert.deepEqual(extractDescriptionAttrs(withUnrecognizedKey), {
      'Voltage (volts)': ['18'],
      Color: ['Red'],
      'Pack Size': ['1'],
    });

    // Stray section headers or words after a unit period (e.g. "42.5 lb. Pump") must not leak in.
    const withSectionHeader =
      'Product Weight (lb.): 42.5 lb. Pump. Pump Brand: Honda. Max PSI: 3100. Color: Red.';
    const attrs = extractDescriptionAttrs(withSectionHeader);
    assert.equal(attrs['Product Weight (lb.)'], undefined);
    assert.deepEqual(attrs, {
      'Pump Brand': ['Honda'],
      'Max PSI': ['3100'],
      Color: ['Red'],
    });
  });

  it('sorts leading-dot decimals numerically', () => {
    assert.deepEqual(['1.2', '.625', '.485', '1/2"'].toSorted(compareAttrValues), [
      '.485',
      '1/2"',
      '.625',
      '1.2',
    ]);
  });

  it('merges manualAttrs with description attributes case-insensitively', () => {
    const attrs = extractAttrs(
      rawLot({
        title: '16-Gauge Black Extension Cord',
        description: 'Wire Gauge: 16. Color: Black. Pack Size: 1.',
        manualAttrs: {
          'wire gauge': ['16', '14'],
          Length: ['50 ft'],
        },
      }),
    );
    assert.deepEqual(attrs['Wire Gauge'], ['16', '14']);
    assert.deepEqual(attrs['Color'], ['Black']);
    assert.deepEqual(attrs['Length'], ['50 ft']);
    assert.equal(AttrKey.of('Wire Gauge', '16'), 'wire gauge:16');
  });
});
