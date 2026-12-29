import { describe, expect, test } from 'bun:test';

import { AttrExtractor, parseExtractedAttrs } from '../../src/server/attrextractor';
import { Labeller } from '../../src/server/itemtypes';
import { parseJsonReply } from '../../src/server/llm';
import {
  isSmartHomeCandidate,
  parseSmartHomeReply,
  SmartHomeTagger,
} from '../../src/server/smarthome';
import { parseCategoryAssignments, TypeCategorizer } from '../../src/server/typecategorizer';
import { KEYS } from '../../src/shared/keys';
import { rawLot } from '../raw-lot.mjs';
import { fakeFetch } from './helpers';
import { testDb } from './pg';

const db = testDb();

function llmJson(payload: unknown): Promise<Response> {
  return Promise.resolve(
    Response.json({
      choices: [{ message: { content: JSON.stringify(payload) } }],
    }),
  );
}

function llmText(text: string): Promise<Response> {
  return Promise.resolve(
    Response.json({
      choices: [{ message: { content: text } }],
    }),
  );
}

describe('parseJsonReply', () => {
  test('handles plain, fenced, prose-wrapped, and invalid JSON', () => {
    expect(parseJsonReply('{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonReply('```json\n{"a":2}\n```')).toEqual({ a: 2 });
    expect(parseJsonReply('Here is the result:\n{"a":3}\nThanks!')).toEqual({ a: 3 });
    expect(parseJsonReply('not json at all')).toBeNull();
  });
});

describe('type categorizer', () => {
  test('parseCategoryAssignments keeps only valid types and category ids', () => {
    const parsed = parseCategoryAssignments(
      JSON.stringify({
        assignments: [
          { type: 'Impact Driver', categoryId: 'cat-drills' },
          { type: 'mystery widget', categoryId: null },
          { type: 'bad cat', categoryId: 'nonexistent' },
          { type: 'unrequested type', categoryId: 'cat-drills' },
        ],
      }),
      new Set(['impact driver', 'mystery widget', 'bad cat']),
      new Set(['cat-drills']),
    );
    expect([...parsed.entries()]).toEqual([
      ['impact driver', 'cat-drills'],
      ['mystery widget', null],
    ]);
  });

  test('Labeller triggers TypeCategorizer only for brand-new item types and bumps settingsRev', async () => {
    const store = await db.openStore();
    await store.replaceAll([
      rawLot({
        id: 1,
        title: 'DeWalt 20V Brushless Impact Driver',
        category: { value: 'tools', label: 'Tools' },
      }),
      rawLot({
        id: 2,
        title: 'Random Novelty Statue',
        category: { value: 'decor', label: 'Decor' },
      }),
      rawLot({
        id: 3,
        title: 'Milwaukee 18V Hammer Drill',
        category: { value: 'tools', label: 'Tools' },
      }),
    ]);
    await store.saveLotDetail({
      id: 1,
      brand: 'DeWalt',
      model: 'DCF887',
      description: 'Brushless impact driver',
    });
    await store.saveLotDetail({
      id: 2,
      brand: 'Acme',
      model: 'STAT-1',
      description: 'Decorative resin statue',
    });
    await store.saveLotDetail({
      id: 3,
      brand: 'Milwaukee',
      model: '2904-20',
      description: 'Hammer drill',
    });
    // Pre-existing item_type that is intentionally NOT in any custom category.
    await store.saveLotTypes([
      [rawLot({ id: 99, title: 'Existing Hammer Drill' }), 'hammer drill'],
    ]);

    await store.putSetting(KEYS.customCategories, [
      { id: 'cat-power', name: 'Power Tools', parent: 'tools', types: ['circular saw'] },
      {
        id: 'cat-drills',
        name: 'Drills & Drivers',
        parent: 'custom:cat-power',
        types: ['drill driver'],
      },
    ]);
    const revBefore = (await store.settings()).rev;

    const labellerFetch = fakeFetch((_url, init) => {
      const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] };
      const user = body.messages[1]!.content;
      if (user.includes('Site category: Tools')) {
        return llmText('1: impact driver\n2: hammer drill');
      }
      return llmText('1: novelty statue');
    });

    const catRequests: string[] = [];
    const catFetch = fakeFetch((_url, init) => {
      const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] };
      catRequests.push(body.messages[1]!.content);
      return llmJson({
        assignments: [
          { type: 'impact driver', categoryId: 'cat-drills' },
          { type: 'novelty statue', categoryId: null },
        ],
      });
    });

    const labeller = new Labeller(store, 'key', undefined, undefined, labellerFetch);
    const categorizer = new TypeCategorizer(store, 'key', undefined, undefined, catFetch);
    labeller.onNewTypes = items => categorizer.enqueue(items);

    await labeller.labelAll({ flush: true });
    const assigned = await categorizer.categorizePending();
    expect(assigned).toBe(1);
    expect(catRequests).toHaveLength(1);
    // Pre-existing 'hammer drill' must NOT be sent to the categorizer.
    expect(catRequests[0]).not.toContain('hammer drill');
    expect(catRequests[0]).toContain('Tools › Power Tools › Drills & Drivers');
    expect(catRequests[0]).toContain('impact driver');
    expect(catRequests[0]).toContain('novelty statue');

    const cats = await store.customCategories();
    const drills = cats.find(c => c.id === 'cat-drills');
    expect(drills?.types).toEqual(['drill driver', 'impact driver']);
    expect((await store.settings()).rev).toBeGreaterThan(revBefore);
  });
});

describe('prose attribute extractor', () => {
  test('parseExtractedAttrs filters smart-home attrs, duplicates, and out-of-range indexes', () => {
    const parsed = parseExtractedAttrs(
      JSON.stringify({
        items: [
          {
            index: 1,
            attrs: [
              { name: 'Color', value: 'Matte Black' },
              { name: 'color', value: 'matte black' },
              { name: 'Matter', value: 'Yes' },
              { name: 'Smart Home Enabled', value: 'Yes' },
              { name: 'Weight Capacity', value: '250 lb' },
            ],
          },
          { index: 99, attrs: [{ name: 'Color', value: 'Red' }] },
        ],
      }),
      2,
    );
    expect(parsed.get(1)).toEqual([
      { name: 'Color', value: 'Matte Black' },
      { name: 'Weight Capacity', value: '250 lb' },
    ]);
    expect(parsed.has(99)).toBe(false);
  });

  test('extracts prose attrs & missing pinned attrs, skips rich spec lots, and keys conflicting titles by lot_id', async () => {
    const store = await db.openStore();
    await store.replaceAll([
      rawLot({ id: 1, title: 'Threshold Matte Black Table Lamp' }),
      rawLot({ id: 2, title: 'Rich Spec Ceiling Fan' }),
      rawLot({ id: 3, title: 'Pinned Attr Cordless Drill' }),
      rawLot({ id: 4, title: 'Duplicate Title Shelf' }),
      rawLot({ id: 5, title: 'Duplicate Title Shelf' }),
    ]);
    await store.saveLotDetail({
      id: 1,
      brand: 'Threshold',
      model: 'LAMP-10',
      description:
        'Bring warm style to any room with this matte black metal table lamp featuring a linen drum shade and rotary switch.',
    });
    await store.saveLotDetail({
      id: 2,
      brand: 'Hunter',
      model: 'FAN-52',
      description:
        'Specifications: Blade Span: 52 in. Color: Brushed Nickel. Mount Type: Downrod. Airflow: 4500 CFM. Number of Blades: 5.',
    });
    await store.saveLotDetail({
      id: 3,
      brand: 'DeWalt',
      model: 'DCD791',
      description:
        'Brushless motor with 2-speed transmission. Specifications: Color: Yellow. Chuck Size: 1/2 in. Battery Included: No. Weight: 3.4 lb.',
    });
    await store.saveLotDetail({
      id: 4,
      brand: null,
      model: null,
      description:
        'Sturdy walnut wood wall shelf with brass brackets, 24 inches wide, holds 30 lb.',
    });
    await store.saveLotDetail({
      id: 5,
      brand: null,
      model: null,
      description:
        'Sturdy white oak wall shelf with matte black brackets, 36 inches wide, holds 45 lb.',
    });
    await store.saveLotTypes([
      [
        {
          ...rawLot({ id: 3, title: 'Pinned Attr Cordless Drill' }),
          brand: 'DeWalt',
          model: 'DCD791',
        },
        'drill driver',
      ],
    ]);
    await store.putSetting(KEYS.customCategories, [
      { id: 'cat-drills', name: 'Drills', types: ['drill driver'], pinnedAttrs: ['motor type'] },
    ]);

    const prompts: string[] = [];
    const llm = fakeFetch((_url, init) => {
      const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] };
      const user = body.messages[1]!.content;
      prompts.push(user);
      // Candidates are sorted by lowercase title:
      // 1: Duplicate Title Shelf (lot 4)
      // 2: Duplicate Title Shelf (lot 5)
      // 3: Pinned Attr Cordless Drill (lot 3 - missing pinned attr 'motor type')
      // 4: Threshold Matte Black Table Lamp (lot 1 - prose description)
      // (lot 2 is skipped because it has 5 auto-extracted attrs and no missing pinned attrs)
      return llmJson({
        items: [
          { index: 1, attrs: [{ name: 'Color', value: 'Walnut' }] },
          { index: 2, attrs: [{ name: 'Color', value: 'White Oak' }] },
          {
            index: 3,
            attrs: [
              { name: 'Motor Type', value: 'Brushless' },
              { name: 'Color', value: 'Yellow' }, // duplicate of auto-extracted attr, should be skipped
            ],
          },
          {
            index: 4,
            attrs: [
              { name: 'Color', value: 'Matte Black' },
              { name: 'Material', value: 'Metal' },
            ],
          },
        ],
      });
    });

    const extractor = new AttrExtractor(store, 'key', undefined, undefined, llm);
    await extractor.extractAll({ flush: true });

    expect(prompts).toHaveLength(1);
    expect(prompts[0]).not.toContain('Rich Spec Ceiling Fan');
    expect(prompts[0]).toContain('Wanted facets: motor type');

    const lots = await store.allLots();
    expect(lots.get(1)?.manualAttrs).toEqual({ Color: ['Matte Black'], Material: ['Metal'] });
    expect(lots.get(2)?.manualAttrs).toBeUndefined();
    expect(lots.get(3)?.manualAttrs).toEqual({ 'Motor Type': ['Brushless'] });
    // Conflicting duplicate titles got separate lot_id manual_attrs instead of colliding on title.
    expect(lots.get(4)?.manualAttrs).toEqual({ Color: ['Walnut'] });
    expect(lots.get(5)?.manualAttrs).toEqual({ Color: ['White Oak'] });

    // Running again should not re-call the LLM for already-processed items.
    await extractor.extractAll({ flush: true });
    expect(prompts).toHaveLength(1);
  });
});

describe('smart home tagger', () => {
  test('isSmartHomeCandidate matches keywords and skips plain items', () => {
    expect(
      isSmartHomeCandidate({
        title: 'Govee RGBIC Wi-Fi Smart Floor Lamp',
        description: '',
        itemType: 'floor lamp',
      }),
    ).toBe(true);
    expect(
      isSmartHomeCandidate({
        title: '20V Cordless Circular Saw',
        description: '7-1/4 inch carbide blade with electric brake.',
        itemType: 'circular saw',
      }),
    ).toBe(false);
  });

  test('parseSmartHomeReply validates rubric and rejects Local Control = Yes with no methods', () => {
    const parsed = parseSmartHomeReply(
      JSON.stringify({
        items: [
          {
            index: 1,
            isSmartHome: true,
            ecosystem: 'Govee',
            matter: 'Yes',
            localControl: 'Yes',
            localControlMethods: ['Matter', 'Bluetooth'],
          },
          {
            index: 2,
            isSmartHome: false,
          },
          {
            index: 3,
            isSmartHome: true,
            ecosystem: 'Tuya',
            matter: 'No',
            localControl: 'Yes',
            localControlMethods: [], // invalid: must be rejected
          },
        ],
      }),
      3,
    );
    expect(parsed.get(1)).toEqual({
      isSmartHome: true,
      ecosystem: 'Govee',
      matter: 'Yes',
      localControl: 'Yes',
      localControlMethods: ['Matter', 'Bluetooth'],
    });
    expect(parsed.get(2)?.isSmartHome).toBe(false);
    expect(parsed.has(3)).toBe(false);
  });

  test('tags confirmed smart devices, keeps Matter=Unknown lot-specific, and skips false positives', async () => {
    const store = await db.openStore();
    await store.replaceAll([
      rawLot({ id: 1, title: 'Govee Smart Wi-Fi Strip Light' }),
      rawLot({ id: 2, title: 'Kwikset SmartKey Mechanical Deadbolt' }),
      rawLot({ id: 3, title: 'Hubspace Smart Ceiling Fan' }),
    ]);
    await store.saveLotDetail({
      id: 1,
      brand: 'Govee',
      model: 'H618A',
      description:
        'App-controlled Wi-Fi and Bluetooth LED strip light works with Alexa and Google Assistant via the Govee Home app.',
    });
    await store.saveLotDetail({
      id: 2,
      brand: 'Kwikset',
      model: '980',
      description:
        'Single cylinder mechanical deadbolt featuring SmartKey Security re-key technology. Connectivity: Not Connected.',
    });
    await store.saveLotDetail({
      id: 3,
      brand: 'Hampton Bay',
      model: 'HS-520',
      description:
        'Powered by Hubspace app for Wi-Fi voice control with Alexa and Google Home. Includes remote.',
    });

    const llm = fakeFetch(() =>
      // Sorted by lowercase title:
      // 1: Govee Smart Wi-Fi Strip Light
      // 2: Hubspace Smart Ceiling Fan
      // 3: Kwikset SmartKey Mechanical Deadbolt
      llmJson({
        items: [
          {
            index: 1,
            isSmartHome: true,
            ecosystem: 'Govee',
            matter: 'Unknown',
            localControl: 'Yes',
            localControlMethods: ['Bluetooth', 'LAN'],
          },
          {
            index: 2,
            isSmartHome: true,
            ecosystem: 'Hubspace',
            matter: 'No',
            localControl: 'No',
            localControlMethods: [],
          },
          {
            index: 3,
            isSmartHome: false,
          },
        ],
      }),
    );

    const tagger = new SmartHomeTagger(store, 'key', undefined, undefined, llm);
    await tagger.tagAll({ flush: true });

    const lots = await store.allLots();
    expect(lots.get(1)?.manualAttrs).toEqual({
      'Local Control': ['Yes'],
      'Local Control Method': ['Bluetooth', 'LAN'],
      Matter: ['Unknown'],
      'Smart Home Ecosystem': ['Govee'],
      'Smart Home Enabled': ['Yes'],
    });
    expect(lots.get(2)?.manualAttrs).toBeUndefined();
    expect(lots.get(3)?.manualAttrs).toEqual({
      'Local Control': ['No'],
      Matter: ['No'],
      'Smart Home Ecosystem': ['Hubspace'],
      'Smart Home Enabled': ['Yes'],
    });

    // Verify Matter = Unknown was keyed by lot_id, not (brand, model), so a future lot with the
    // same brand+model inherits the known attrs but NOT Matter = Unknown.
    await store.replaceAll([
      rawLot({ id: 1, title: 'Govee Smart Wi-Fi Strip Light' }),
      rawLot({ id: 4, title: 'Govee Smart Wi-Fi Strip Light (Relist)' }),
    ]);
    await store.saveLotDetail({
      id: 4,
      brand: 'Govee',
      model: 'H618A',
      description: 'App-controlled Wi-Fi LED strip light.',
    });
    const relist = (await store.allLots()).get(4);
    expect(relist?.manualAttrs?.['Smart Home Enabled']).toEqual(['Yes']);
    expect(relist?.manualAttrs?.['Matter']).toBeUndefined();
  });
});
