import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';

import { rawLot } from './raw-lot.mjs';
import { createTestServer } from './vite.mjs';

const server = await createTestServer();
after(() => server.close());

const { AttrKey, attrValueComparator, compareAttrValues, extractAttrs, extractDescriptionAttrs } =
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

  it('sorts values with units, mixed fractions, thousands commas, and negatives numerically', () => {
    assert.deepEqual(['1 lb', '10 lb', '2 lb'].toSorted(compareAttrValues), [
      '1 lb',
      '2 lb',
      '10 lb',
    ]);
    assert.deepEqual(
      ['1/2 in', '1 1/2 in', '1 1/4 in', '1 in', '2 1/2 in', '2 in'].toSorted(compareAttrValues),
      ['1/2 in', '1 in', '1 1/4 in', '1 1/2 in', '2 in', '2 1/2 in'],
    );
    assert.deepEqual(['4-1/4"', '4-1/8"', '4"'].toSorted(compareAttrValues), [
      '4"',
      '4-1/8"',
      '4-1/4"',
    ]);
    assert.deepEqual(['200 lb', '1,000 lb', '10 lb', '2,500 lb'].toSorted(compareAttrValues), [
      '10 lb',
      '200 lb',
      '1,000 lb',
      '2,500 lb',
    ]);
    assert.deepEqual(['-7.6 F to 6.8 F', '0 F', '-11~10', '32 F'].toSorted(compareAttrValues), [
      '-11~10',
      '-7.6 F to 6.8 F',
      '0 F',
      '32 F',
    ]);
  });

  it('converts compatible units within an attribute facet group and respects group-label units', () => {
    const weights = ['10 lb', '20 Ounces', '1 lb', '2 lb'];
    assert.deepEqual(weights.toSorted(attrValueComparator(weights, 'Weight')), [
      '1 lb',
      '20 Ounces',
      '2 lb',
      '10 lb',
    ]);

    const widths = ['2.5 in', '3 ft', '4 in', '23.03 in'];
    assert.deepEqual(widths.toSorted(attrValueComparator(widths, 'Product Width')), [
      '2.5 in',
      '4 in',
      '23.03 in',
      '3 ft',
    ]);

    const lengths = ['24.55 in', '40 ft', '300 ft', '480 in'];
    assert.deepEqual(lengths.toSorted(attrValueComparator(lengths, 'Product Length')), [
      '24.55 in',
      '40 ft',
      '480 in',
      '300 ft',
    ]);

    const nominalFeet = ['3', '1 ft', '3/5', '7-1/4'];
    assert.deepEqual(
      nominalFeet.toSorted(attrValueComparator(nominalFeet, 'Nominal Product Length (ft.)')),
      ['3/5', '1 ft', '3', '7-1/4'],
    );
  });

  it('replaces description attributes with manualAttrs of the same name case-insensitively', () => {
    const attrs = extractAttrs(
      rawLot({
        title: '16-Gauge Black Extension Cord',
        description: 'Wire Gauge: 16. Color: Black. Pack Size: 1.',
        manualAttrs: {
          'wire gauge': ['14', '12'],
          Length: ['50 ft'],
        },
      }),
    );
    assert.equal(attrs['Wire Gauge'], undefined);
    assert.deepEqual(attrs['wire gauge'], ['14', '12']);
    assert.deepEqual(attrs['Color'], ['Black']);
    assert.deepEqual(attrs['Pack Size'], ['1']);
    assert.deepEqual(attrs['Length'], ['50 ft']);
    assert.equal(AttrKey.of('Wire Gauge', '14'), 'wire gauge:14');
  });

  it('extracts space-delimited Lowe’s specs while ignoring all-caps headings and Prop 65 prose', () => {
    const vigo =
      "Sleek yet functional, VIGO's Vessel Bathroom Sink Drain supports easy draining for vessel sinks. IMPORTANT: Measure your sink drain opening diameter to ensure it matches the required 1,75-in for this pop-drain to fit correctly for proper fit OVERFLOW: Designed exclusively for use with bathroom sinks that include an integrated overflow drain system to control water level and prevent spills. COMPATIBILITY NOTE: This product cannot be used with any vessel sinks or sinks without overflow. SEAMLESS DRAINING: Engineered to support quick and complete water drainage SIMPLE PRESS-SEAL: One-touch operation secures or releases the drain plug instantly for effortless water control. California Residents: See Prop 65 WARNINGS for more information. Manufacturer Color/Finish: Matte Black Type: Sink pop up drain Actual Inner Diameter (Inches): 1.25 Actual Outer Diameter (Inches): 2.5 Depth (Inches): 2.5 Height (Inches): 8 Outside Diameter (Inches): 2-1/2-in Drain Included: Yes For Use with Mobile Homes: No For Use with RVs: No Lift Rod Included: No Lift Rod Strap Included: No Material: Brass Nuts Included: Yes Package Contents: Drain Package Quantity: 1 Plunger Included: No Pop-Up Body Included: Yes Rod and Ball Included: No Sink Type: Bathroom Tailpiece Included: Yes Universal Fit: No Washers Included: Yes Brand/Model Compatibility: VIGO Bathroom sinks CA Residents: Prop 65 Warning(s): Yes UNSPSC: 30181600";
    assert.deepEqual(extractDescriptionAttrs(vigo), {
      'Manufacturer Color/Finish': ['Matte Black'],
      Type: ['Sink pop up drain'],
      'Actual Inner Diameter (Inches)': ['1.25'],
      'Actual Outer Diameter (Inches)': ['2.5'],
      'Depth (Inches)': ['2.5'],
      'Height (Inches)': ['8'],
      'Outside Diameter (Inches)': ['2-1/2-in'],
      'Drain Included': ['Yes'],
      'For Use with Mobile Homes': ['No'],
      'For Use with RVs': ['No'],
      'Lift Rod Included': ['No'],
      'Lift Rod Strap Included': ['No'],
      Material: ['Brass'],
      'Nuts Included': ['Yes'],
      'Package Contents': ['Drain'],
      'Package Quantity': ['1'],
      'Plunger Included': ['No'],
      'Pop-Up Body Included': ['Yes'],
      'Rod and Ball Included': ['No'],
      'Sink Type': ['Bathroom'],
      'Tailpiece Included': ['Yes'],
      'Universal Fit': ['No'],
      'Washers Included': ['Yes'],
      'Brand/Model Compatibility': ['VIGO Bathroom sinks'],
      'CA Residents: Prop 65 Warning(s)': ['Yes'],
      UNSPSC: ['30181600'],
    });
  });

  it('rejects all-uppercase marketing headings before a real spec block (lot 274684)', () => {
    const desc =
      'POP & LOCK TM: With one simple push, press to completely seal or push for immediate release. SEAMLESS DRAINING: Engineered to support quick and complete water drainage. RUBBER SEALS: Includes two rubber seal rings for additional security. ALL PARTS INCLUDED: This pop-up drain set includes two rubber seal rings, a tailpiece, and nut. CERTIFIED SAFE: cUPC certified by IAPMO. Application: Bathroom Sink. Material: Brass. Plumbing Part Type: Bath Drain/Drain Assembly.';
    assert.deepEqual(extractDescriptionAttrs(desc), {
      Application: ['Bathroom Sink'],
      Material: ['Brass'],
      'Plumbing Part Type': ['Bath Drain/Drain Assembly'],
    });
  });

  it('extracts Target space-delimited Specifications blocks including 2-field known blocks', () => {
    const target =
      'Highlights: SmoothTouch Controls EasyClean Interior Specifications: Dimensions (Overall): 13.0 inches (H) x 18.6 inches (W) x 25.6 inches (D) Weight: 32.2 pounds Capacity (Volume): 1.5 cubic-ft Electronics Condition: New Required, Not Included: Trim Kit Wattage Output: 1200 watts.';
    assert.deepEqual(extractDescriptionAttrs(target), {
      'Dimensions (Overall)': ['13.0 inches (H) x 18.6 inches (W) x 25.6 inches (D)'],
      Weight: ['32.2 pounds'],
      'Capacity (Volume)': ['1.5 cubic-ft'],
      'Electronics Condition': ['New'],
      'Required, Not Included': ['Trim Kit'],
      'Wattage Output': ['1200 watts'],
    });

    const twoField =
      'Durable and Reliable: Built for daily use. Specifications: Dimensions (Overall): 11.1 inches (H) x 5.3 inches (W) x 2.4 inches (D) Weight: 1.44 pounds.';
    assert.deepEqual(extractDescriptionAttrs(twoField), {
      'Dimensions (Overall)': ['11.1 inches (H) x 5.3 inches (W) x 2.4 inches (D)'],
      Weight: ['1.44 pounds'],
    });
  });

  it('extracts zero-space concatenated JCPenney blocks without splitting compound keys', () => {
    const jcp =
      'Includes installation instructions.Included: 2 Finial(s), 3 Bracket(s)Features: Easy InstallationUse: IndoorWall Clearance: 3 1/4 InRod Diameter: 1"Finial Length: 1 5/8 InBase Material: 95% Steel, 5% PlasticMetal Finish: BlackCare: Wipe CleanCountry of Origin: Imported.';
    assert.deepEqual(extractDescriptionAttrs(jcp), {
      Included: ['2 Finial(s)', '3 Bracket(s)'],
      Features: ['Easy Installation'],
      Use: ['Indoor'],
      'Wall Clearance': ['3 1/4 In'],
      'Rod Diameter': ['1"'],
      'Finial Length': ['1 5/8 In'],
      'Base Material': ['95% Steel', '5% Plastic'],
      'Metal Finish': ['Black'],
      Care: ['Wipe Clean'],
      'Country of Origin': ['Imported'],
    });
  });

  it('extracts pipe-delimited, semicolon-delimited Specs, and dash-delimited blocks', () => {
    const piped =
      'Product Dimensions Lens Width: 54 MM (2.13 inches) | Lens Height: 40 MM (1.57 inches) | Temple Length: 145 MM (5.71 inches) | Nose Bridge: 17 MM (0.67 inches).';
    assert.deepEqual(extractDescriptionAttrs(piped), {
      'Lens Width': ['54 MM (2.13 inches)'],
      'Lens Height': ['40 MM (1.57 inches)'],
      'Temple Length': ['145 MM (5.71 inches)'],
      'Nose Bridge': ['17 MM (0.67 inches)'],
    });

    const semi =
      'Portable speaker. Specs: Dimensions: 41.5 x 15.9 x 5.3 in.; weight: 3.06 lbs.; power: 25W; input: 5V/2A; charging time: approximately 3.5 hours; Includes USB-C charging cable.';
    assert.deepEqual(extractDescriptionAttrs(semi), {
      Dimensions: ['41.5 x 15.9 x 5.3 in'],
      weight: ['3.06 lbs'],
      power: ['25W'],
      input: ['5V/2A'],
      'charging time': ['approximately 3.5 hours'],
    });

    const dashed =
      'ENERGY STAR Certified: No - Safety Listing: UL safety listing - Title 24 Compliant: Yes - UNSPSC: 39111500';
    assert.deepEqual(extractDescriptionAttrs(dashed), {
      'ENERGY STAR Certified': ['No'],
      'Safety Listing': ['UL safety listing'],
      'Title 24 Compliant': ['Yes'],
      UNSPSC: ['39111500'],
    });
  });

  it('handles Home Depot edge cases that previously truncated spec blocks', () => {
    const desc =
      'Color Family: White. Quantity: 1. MERV Rating (Minimum Efficiency Reporting Value): MERV 13. AC\\DC: AC. Dry To Touch Time (hh:mm): 01:00. Pricing_Length x Pack Size: 75. Faucet Hole Spacing (in.): 4 in. Faucet Hole Spacing. AC Rating: AC3: Residential Heavy Traffic. Reconditioned: No. Material: Brass.';
    assert.deepEqual(extractDescriptionAttrs(desc), {
      'Color Family': ['White'],
      Quantity: ['1'],
      'MERV Rating (Minimum Efficiency Reporting Value)': ['MERV 13'],
      'AC\\DC': ['AC'],
      'Dry To Touch Time (hh:mm)': ['01:00'],
      'Pricing_Length x Pack Size': ['75'],
      'Faucet Hole Spacing (in.)': ['4 in. Faucet Hole Spacing'],
      'AC Rating': ['AC3: Residential Heavy Traffic'],
      Reconditioned: ['No'],
      Material: ['Brass'],
    });
  });

  it('rejects mixed-case Amazon marketing bullet lists', () => {
    const prose =
      'Versatile use: Use it as a side table, nightstand, or coffee table in any living space. Solid wood construction: Made from durable wood, this table is built to last for years. Tray top: The tray top design adds a unique touch and provides reliable everyday stability. Burnt finish: The burnt finish enhances the rustic appeal and adds warmth to your home.';
    assert.deepEqual(extractDescriptionAttrs(prose), {});
  });
});
