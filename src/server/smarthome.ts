// Background LLM tagger that identifies smart home devices among open lots and adds missing
// `Smart Home Enabled`, `Smart Home Ecosystem`, `Matter`, `Local Control`, and
// `Local Control Method` rows into `manual_attrs`.
import type { Attrs } from '../shared/attrs';
import { brandModelKey } from '../shared/identity';
import { byCode } from '../shared/sortKey';
import { ms } from '../shared/time';
import { isRecord, prop } from './json';
import { DEFAULT_MODEL, DEFAULT_URL, LlmClient, LlmError, parseJsonReply } from './llm';
import { log, Waker } from './log';
import type { ManualAttrInput, Store } from './store';

export const SMART_HOME_BATCH = 15;
export const SMART_HOME_BATCH_WINDOW = Duration.from({ minutes: 15 });
const MIN_DESC_LEN = 30;
const MAX_DESC_CHARS = 1500;
const RETRY = Duration.from({ minutes: 15 });

const SMART_HOME_ATTR_NAMES = [
  'Smart Home Enabled',
  'Smart Home Ecosystem',
  'Matter',
  'Local Control',
  'Local Control Method',
] as const;

const TITLE_RE =
  /(smart|wi-?fi|zigbee|z-?wave|\bmatter\b|homekit|alexa|google home|google assistant|hubspace|tuya|govee|philips hue|\bwiz\b|lifx|kasa|tapo|tp-?link|caseta|ecobee|\bnest\b|\bring\b|arlo|wyze|eufy|blink|nanoleaf|aqara|switchbot|meross|shelly|cync|sengled|ttlock|myq|b-?hyve|rachio|vesync|thinq|smarthq|simplisafe|reolink|wemo|sensi\b|twinkly|yolink|roborock|roomba|irobot|echo dot|echo show|echo pop|homepod|thermostat|doorbell|security camera|robot vacuum|petlibro|ultraloq|august|schlage|kwikset|yale|chamberlain|liftmaster|sonos|levoit|dreo|midea|pura|dreame|lutron|leviton|feit)/i;

const DESC_RE =
  /(smart home|wi-?fi|zigbee|z-?wave|\bmatter\b|homekit|works with alexa|google assistant|google home|hubspace|tuya|smart life|govee|philips hue|wiz app|lifx|kasa|tapo|caseta|ecobee|myq|vesync|thinq|smarthq|ttlock|app-?control|voice control|bluetooth.*app|smartphone app|mobile app|Smart Home Enabled|Smart Home Protocol|Surplife|eWeLink|IFTTT|SmartThings|app control|control via app|via the app)/i;

const TYPE_RE = /(smart|thermostat|doorbell|robot vacuum|security camera|electronic deadbolt)/i;

const VALID_MATTER = new Map<string, MatterValue>([
  ['yes', 'Yes'],
  ['no', 'No'],
  ['via hue bridge', 'Via Hue Bridge'],
  ['controller only', 'Controller only'],
  ['unknown', 'Unknown'],
]);

const DEFAULT_ECOSYSTEMS = [
  'Tuya',
  'Govee',
  'Hubspace',
  'Google Home',
  'WiZ',
  'Philips Hue',
  'TTLock',
  'SmartHQ',
  'TP-Link Kasa',
  'VeSync',
  'Ring',
  'Resideo',
  'ecobee',
  'LG ThinQ',
  'Midea SmartHome',
  'SharkClean',
  'iRobot',
  'Yale Access',
  'Schlage Home',
  'Pura',
  'GE Cync',
  'LIFX',
  'Aqara',
  'Lutron Caseta',
  'My Leviton',
  'myQ',
  'Kwikset',
  'Ultraloq',
  'Twinkly',
  'Bond',
];

const DEFAULT_METHODS = [
  'Matter',
  'Bluetooth',
  'HomeKit',
  'Zigbee',
  'Z-Wave',
  'RTSP',
  'ONVIF',
  'Hue Bridge',
  'WiZ LAN',
  'Kasa LAN',
  'LIFX LAN',
  'Midea AC LAN',
  'Twinkly LAN',
  'Bond Local API',
  'via Tuya Local',
  'via Tuya BLE',
  'via TTLock BLE',
  'via Caseta Bridge',
  'via Dreame-local',
  'via Dyson Local MQTT',
  'via Roborock LAN',
  'via Surplife / Flux LED',
];

const PROMPT = `You classify candidate liquidation-auction lots as smart home devices and tag their smart home attributes.

False positives (return isSmartHome: false):
- IR/RF-remote-only fans, lights, or heaters without app/network control
- Non-connected keypad deadbolts ("Connectivity: Not Connected"), "SmartKey" mechanical locks
- "Save-Smart" / "Smart Inverter" / "Smart Sensor" appliances without app or network control
- "Intelligent driver" dumb light fixtures
- Laptops, phones, tablets, headphones, wearables, CarPlay adapters, and dumb parts/accessories/filters

Rubric for confirmed smart home devices (isSmartHome: true):
1. ecosystem: Canonical smart-home ecosystem/app name (reuse one from "Known ecosystems" when it matches), or null if the app/ecosystem is unnamed.
2. matter: Strictly one of "Yes", "No", "Via Hue Bridge", "Controller only", or "Unknown". Use "Unknown" if Matter support is uncertain from the description and model.
3. localControl: Strictly "Yes" or "No".
   - Count native local protocols AND practical local workarounds (e.g. Tuya Local, Tuya BLE, TTLock BLE, Dyson Local MQTT, Roborock LAN, Midea AC LAN, Dreame-local, Surplife / Flux LED, Caseta Bridge) as "Yes".
   - Cloud-only ecosystems with no practical local integration (e.g. Hubspace, SmartHQ, Ring, SharkClean, VeSync, LG ThinQ, Pura, Havaworks, Birdfy, Rheem EcoNet, Traeger WiFIRE) are "No".
4. localControlMethods: Array of method strings (reuse "Known local control methods" when matching).
   - MUST be non-empty when localControl is "Yes"; put each method as its own array element (never join with "/").
   - MUST be [] when localControl is "No".

Reply ONLY with valid JSON:
{"items":[{"index":1,"isSmartHome":true,"ecosystem":"Tuya","matter":"No","localControl":"Yes","localControlMethods":["via Tuya Local"]}]}`;

export type MatterValue = 'Yes' | 'No' | 'Via Hue Bridge' | 'Controller only' | 'Unknown';

export interface SmartHomeDecision {
  isSmartHome: boolean;
  ecosystem: string | null;
  matter: MatterValue;
  localControl: 'Yes' | 'No';
  localControlMethods: string[];
}

function existingAttrValues(attrs: Attrs | undefined, name: string): string[] {
  if (!attrs) {
    return [];
  }
  const target = name.toLowerCase();
  for (const [k, vals] of Object.entries(attrs)) {
    if (k.trim().toLowerCase() === target) {
      return vals;
    }
  }
  return [];
}

/** Whether a lot matches the smart-home keyword pre-filter or already has a smart-home attr. */
export function isSmartHomeCandidate(
  lot: Pick<Lot, 'title' | 'description' | 'itemType' | 'manualAttrs'>,
): boolean {
  for (const name of SMART_HOME_ATTR_NAMES) {
    if (existingAttrValues(lot.manualAttrs, name).length) {
      return true;
    }
  }
  return (
    TITLE_RE.test(lot.title) ||
    DESC_RE.test(lot.description ?? '') ||
    TYPE_RE.test(lot.itemType ?? '')
  );
}

/** Whether a lot already has complete smart-home tagging. */
function isCompleteSmartHome(attrs: Attrs | undefined): boolean {
  const enabled = existingAttrValues(attrs, 'Smart Home Enabled');
  const matter = existingAttrValues(attrs, 'Matter');
  const local = existingAttrValues(attrs, 'Local Control');
  if (!enabled.length || !matter.length || !local.length) {
    return false;
  }
  const hasYes = local.some(v => v.trim().toLowerCase() === 'yes');
  if (hasYes && !existingAttrValues(attrs, 'Local Control Method').length) {
    return false;
  }
  return true;
}

/** Parse JSON `{ items: [...] }` from a model reply, for 1-based indexes `1..n`. */
export function parseSmartHomeReply(reply: string, n: number): Map<number, SmartHomeDecision> {
  const out = new Map<number, SmartHomeDecision>();
  const parsed = parseJsonReply(reply);
  const list = prop(parsed, 'items');
  if (!Array.isArray(list)) {
    return out;
  }
  for (const entry of list) {
    if (!isRecord(entry)) {
      continue;
    }
    const index = Number(entry['index']);
    if (!Number.isInteger(index) || index < 1 || index > n) {
      continue;
    }
    const isSmartHome = entry['isSmartHome'];
    if (typeof isSmartHome !== 'boolean') {
      continue;
    }
    if (!isSmartHome) {
      out.set(index, {
        isSmartHome: false,
        ecosystem: null,
        matter: 'Unknown',
        localControl: 'No',
        localControlMethods: [],
      });
      continue;
    }
    const rawEco = typeof entry['ecosystem'] === 'string' ? entry['ecosystem'].trim() : '';
    const ecosystem = rawEco ? rawEco.slice(0, 60) : null;
    const rawMatter =
      typeof entry['matter'] === 'string' ? entry['matter'].trim().toLowerCase() : '';
    const matter = VALID_MATTER.get(rawMatter) ?? 'Unknown';
    const rawLocal =
      typeof entry['localControl'] === 'string' ? entry['localControl'].trim().toLowerCase() : '';
    if (rawLocal !== 'yes' && rawLocal !== 'no') {
      continue;
    }
    const localControl: 'Yes' | 'No' = rawLocal === 'yes' ? 'Yes' : 'No';
    const rawMethods = Array.isArray(entry['localControlMethods'])
      ? entry['localControlMethods']
      : [];
    const methods: string[] = [];
    const seen = new Set<string>();
    if (localControl === 'Yes') {
      for (const m of rawMethods) {
        if (typeof m !== 'string') {
          continue;
        }
        const clean = m.trim().replace(/\s+/g, ' ').slice(0, 60);
        if (!clean || seen.has(clean.toLowerCase())) {
          continue;
        }
        seen.add(clean.toLowerCase());
        methods.push(clean);
      }
      if (!methods.length) {
        continue; // never accept Local Control = Yes without at least one method
      }
    }
    out.set(index, {
      isSmartHome: true,
      ecosystem,
      matter,
      localControl,
      localControlMethods: methods,
    });
  }
  return out;
}

type SmartTarget = { brand: string; model: string } | { title: string } | { lotId: number };

interface Candidate {
  key: string;
  target: SmartTarget;
  lotIds: number[];
  title: string;
  brand: string | null;
  model: string | null;
  itemType: string | null;
  description: string;
  existing: Attrs;
}

const normDesc = (desc: Nullable<string>) => (desc ?? '').replace(/\s+/g, ' ').trim();

export class SmartHomeTagger {
  private readonly llm: LlmClient;
  private readonly waker = new Waker();
  private readonly processed = new Set<string>();
  private pendingSince: Instant | null = null;

  constructor(
    private readonly store: Pick<
      Store,
      'openLotsWithDetails' | 'smartHomeVocab' | 'addManualAttrs'
    >,
    key: string,
    url = DEFAULT_URL,
    private readonly model = DEFAULT_MODEL,
    fetchImpl: typeof fetch = fetch,
    private readonly batchWindow = SMART_HOME_BATCH_WINDOW,
  ) {
    this.llm = new LlmClient(key, url, model, fetchImpl);
  }

  wake(): void {
    this.waker.wake();
  }

  async runForever(signal?: AbortSignal): Promise<void> {
    for (;;) {
      if (signal?.aborted) {
        return;
      }
      let nextWait: Duration | null = null;
      try {
        nextWait = await this.tagAll();
      } catch (e) {
        log.error('smart home tagging crashed', e);
      }
      const wait = nextWait && ms(nextWait) < ms(RETRY) ? nextWait : RETRY;
      await this.waker.wait(wait, signal);
    }
  }

  /**
   * Tag smart-home candidates among open lots. Full batches (`SMART_HOME_BATCH`) send immediately;
   * smaller remainders wait up to `batchWindow` unless `flush` is true.
   */
  async tagAll({ flush = false } = {}): Promise<Duration | null> {
    const lots = await this.store.openLotsWithDetails();

    const titleDescs = new Map<string, Set<string>>();
    for (const lot of lots) {
      if (brandModelKey(lot)) {
        continue;
      }
      const d = normDesc(lot.description);
      if (d) {
        titleDescs.getOrInsertComputed(lot.title, () => new Set()).add(d);
      }
    }

    const candidates = new Map<string, Candidate>();
    const activeKeys = new Set<string>();
    for (const lot of lots) {
      if (!isSmartHomeCandidate(lot)) {
        continue;
      }
      const desc = (lot.description ?? '').trim();
      if (desc.length < MIN_DESC_LEN) {
        continue;
      }
      if (isCompleteSmartHome(lot.manualAttrs)) {
        continue;
      }
      const bm = brandModelKey(lot);
      let key: string;
      let target: SmartTarget;
      if (bm) {
        key = `bm\n${bm}`;
        target = {
          brand: (lot.brand ?? '').trim().replace(/\s+/g, ' '),
          model: (lot.model ?? '').trim().replace(/\s+/g, ' '),
        };
      } else if ((titleDescs.get(lot.title)?.size ?? 0) <= 1) {
        key = `title\n${lot.title}`;
        target = { title: lot.title };
      } else {
        key = `lot\n${lot.id}`;
        target = { lotId: lot.id };
      }
      activeKeys.add(key);
      if (this.processed.has(key)) {
        continue;
      }
      const existingGroup = candidates.get(key);
      if (existingGroup) {
        existingGroup.lotIds.push(lot.id);
        continue;
      }
      const existing: Attrs = {};
      for (const name of SMART_HOME_ATTR_NAMES) {
        const vals = existingAttrValues(lot.manualAttrs, name);
        if (vals.length) {
          existing[name] = vals;
        }
      }
      candidates.set(key, {
        key,
        target,
        lotIds: [lot.id],
        title: lot.title,
        brand: lot.brand ?? null,
        model: lot.model ?? null,
        itemType: lot.itemType ?? null,
        description: desc,
        existing,
      });
    }

    for (const k of this.processed) {
      if (!activeKeys.has(k)) {
        this.processed.delete(k);
      }
    }

    const pending = [...candidates.values()].toSorted((a, b) =>
      byCode(a.title.toLowerCase(), b.title.toLowerCase()),
    );
    if (!pending.length) {
      this.pendingSince = null;
      return null;
    }

    const now = Temporal.Now.instant();
    const windowMs = ms(this.batchWindow);
    const toSend: { batch: Candidate[]; clearsPending: boolean }[] = [];
    let start = 0;
    for (; start + SMART_HOME_BATCH <= pending.length; start += SMART_HOME_BATCH) {
      toSend.push({ batch: pending.slice(start, start + SMART_HOME_BATCH), clearsPending: false });
    }
    const remainder = pending.slice(start);
    let nextWait: Duration | null = null;
    if (!remainder.length) {
      this.pendingSince = null;
    } else {
      const firstSeen = (this.pendingSince ??= now);
      const elapsedMs = now.epochMilliseconds - firstSeen.epochMilliseconds;
      if (flush || elapsedMs >= windowMs) {
        toSend.push({ batch: remainder, clearsPending: true });
      } else {
        nextWait = Duration.from({ milliseconds: Math.max(1, windowMs - elapsedMs) });
      }
    }

    const total = toSend.sumBy(e => e.batch.length);
    if (!total) {
      return nextWait;
    }
    log.info(`checking ${total} smart home candidates`);
    const vocab = await this.store.smartHomeVocab();
    let insertedTotal = 0;
    try {
      for (const { batch, clearsPending } of toSend) {
        const decisions = await this.ask(batch, vocab);
        const rows: ManualAttrInput[] = [];
        for (const [i, candidate] of batch.entries()) {
          const decision = decisions.get(i + 1);
          if (!decision) {
            continue;
          }
          this.processed.add(candidate.key);
          if (!decision.isSmartHome) {
            continue;
          }
          if (!candidate.existing['Smart Home Enabled']?.length) {
            rows.push({ ...candidate.target, name: 'Smart Home Enabled', value: 'Yes' });
          }
          if (decision.ecosystem && !candidate.existing['Smart Home Ecosystem']?.length) {
            rows.push({
              ...candidate.target,
              name: 'Smart Home Ecosystem',
              value: decision.ecosystem,
            });
          }
          if (!candidate.existing['Matter']?.length) {
            if (decision.matter === 'Unknown') {
              // Keep uncertain Matter results lot-specific so they don't propagate to future lots.
              for (const lotId of candidate.lotIds) {
                rows.push({ lotId, name: 'Matter', value: 'Unknown' });
              }
            } else {
              rows.push({ ...candidate.target, name: 'Matter', value: decision.matter });
            }
          }
          if (!candidate.existing['Local Control']?.length) {
            rows.push({
              ...candidate.target,
              name: 'Local Control',
              value: decision.localControl,
            });
          }
          if (
            decision.localControl === 'Yes' &&
            !candidate.existing['Local Control Method']?.length
          ) {
            for (const method of decision.localControlMethods) {
              rows.push({ ...candidate.target, name: 'Local Control Method', value: method });
            }
          }
        }
        if (rows.length) {
          insertedTotal += await this.store.addManualAttrs(rows);
        }
        if (clearsPending) {
          this.pendingSince = null;
        }
      }
    } catch (e) {
      if (!(e instanceof LlmError)) {
        throw e;
      }
      log.warn(`smart home tagging stopped after ${insertedTotal} rows added: ${e.message}`);
      return RETRY;
    }
    log.info(
      `smart home tagger inserted ${insertedTotal} attribute rows across ${total} candidates`,
    );
    return nextWait;
  }

  /** Ask the model to classify and tag one batch of smart home candidates. */
  async ask(
    batch: readonly Candidate[],
    vocab: { ecosystems: readonly string[]; methods: readonly string[] },
  ): Promise<Map<number, SmartHomeDecision>> {
    const ecosystems = [...new Set([...vocab.ecosystems, ...DEFAULT_ECOSYSTEMS])];
    const methods = [...new Set([...vocab.methods, ...DEFAULT_METHODS])];
    const blocks = batch.map((c, i) => {
      const meta = [
        c.brand ? `Brand: ${c.brand}` : '',
        c.model ? `Model: ${c.model}` : '',
        c.itemType ? `Type: ${c.itemType}` : '',
      ].filter(Boolean);
      const lines = [`[${i + 1}] ${c.title}${meta.length ? ` (${meta.join(' | ')})` : ''}`];
      const existingParts = Object.entries(c.existing).map(([k, vs]) => `${k}=${vs.join(', ')}`);
      if (existingParts.length) {
        lines.push(`Existing smart-home attrs: ${existingParts.join(' ; ')}`);
      }
      const desc = c.description.replace(/\s+/g, ' ').trim();
      const clipped =
        desc.length > MAX_DESC_CHARS ? `${desc.slice(0, MAX_DESC_CHARS - 1).trimEnd()}…` : desc;
      lines.push(`Description: ${clipped}`);
      return lines.join('\n');
    });

    const user = [
      `Known ecosystems: ${ecosystems.join(', ')}`,
      `Known local control methods: ${methods.join(', ')}`,
      '',
      blocks.join('\n\n'),
    ].join('\n');

    const { content, raw } = await this.llm.complete(
      [
        { role: 'system', content: PROMPT },
        { role: 'user', content: user },
      ],
      { maxTokens: 160 * batch.length + 512, json: true },
    );
    const parsed = parseSmartHomeReply(content, batch.length);
    if (!parsed.size && batch.length) {
      log.warn(
        `smart home tagging for ${batch.length} candidates with ${this.model} returned no items; content=${JSON.stringify(content)} response=${JSON.stringify(raw).slice(0, 1000)}`,
      );
    }
    return parsed;
  }
}
