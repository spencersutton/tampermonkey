---
name: smart-home-attrs
description: Scan live open lots for smart home devices and add missing `Smart Home Enabled`, `Smart Home Ecosystem`, `Matter`, `Local Control`, and `Local Control Method` attributes into `manual_attrs`. Use when the user asks to find smart devices in live lots or populate smart home / Matter / local control attributes.
---

# Tag smart home devices in `manual_attrs`

Scan open lots in the live `tlx` database for smart home devices and insert
missing smart-home attributes into `manual_attrs` so they appear as catalog
facets and on lot cards/popups.

## 1. Connect and check current rubric values

The live `tlx` database runs on `opc@158.101.111.186` (run `psql` directly over
SSH so a local Postgres instance cannot shadow a forwarded port). Inspect the
current canonical values first so new rows match existing facets:

```bash
ssh -o BatchMode=yes opc@158.101.111.186 "psql tlx -c \"
  SELECT name, value, count(*)
  FROM manual_attrs
  WHERE name IN (
    'Smart Home Enabled',
    'Smart Home Ecosystem',
    'Matter',
    'Local Control',
    'Local Control Method'
  )
  GROUP BY name, value
  ORDER BY name, count(*) DESC, value;
\""
```

## 2. Export candidate open lots and existing `manual_attrs`

Query `all_lots_view` (`WHERE is_open`) for lots that either already have a
smart-home `manual_attrs` row (e.g. partial tags) or match smart-home keywords
in `title`, `description`, or `item_type`:

```bash
ssh -o BatchMode=yes opc@158.101.111.186 "psql tlx -X -At -F $'\t' -c \"
  WITH candidates AS (
    SELECT v.id, v.lot_number, COALESCE(v.brand,'') AS brand, COALESCE(v.model,'') AS model,
           COALESCE(v.item_type,'') AS item_type, COALESCE(v.category,'') AS category,
           v.title, COALESCE(replace(replace(v.description, E'\n', ' ⏎ '), E'\t', ' '), '') AS description
    FROM all_lots_view v
    WHERE v.is_open
      AND (
        EXISTS (
          SELECT 1 FROM manual_attrs m
          WHERE (m.lot_id = v.id
              OR (m.title IS NOT NULL AND m.title = v.title)
              OR (m.brand IS NOT NULL AND m.model IS NOT NULL
                  AND lower(regexp_replace(btrim(m.brand), '\s+', ' ', 'g')) = lower(regexp_replace(btrim(COALESCE(v.brand,'')), '\s+', ' ', 'g'))
                  AND lower(regexp_replace(btrim(m.model), '\s+', ' ', 'g')) = lower(regexp_replace(btrim(COALESCE(v.model,'')), '\s+', ' ', 'g'))))
            AND m.name IN ('Smart Home Ecosystem', 'Smart Home Enabled', 'Matter', 'Local Control', 'Local Control Method')
        )
        OR v.title ~* '(smart|wi-?fi|zigbee|z-?wave|\bmatter\b|homekit|alexa|google home|google assistant|hubspace|tuya|govee|philips hue|\bwiz\b|lifx|kasa|tapo|tp-?link|caseta|ecobee|\bnest\b|\bring\b|arlo|wyze|eufy|blink|nanoleaf|aqara|switchbot|meross|shelly|cync|sengled|ttlock|myq|b-?hyve|rachio|vesync|thinq|smarthq|simplisafe|reolink|wemo|sensi\b|twinkly|yolink|roborock|roomba|irobot|echo dot|echo show|echo pop|homepod|thermostat|doorbell|security camera|robot vacuum|petlibro|ultraloq|august|schlage|kwikset|yale|chamberlain|liftmaster|sonos|levoit|dreo|midea|pura|dreame|lutron|leviton|feit)'
        OR COALESCE(v.description,'') ~* '(smart home|wi-?fi|zigbee|z-?wave|\bmatter\b|homekit|works with alexa|google assistant|google home|hubspace|tuya|smart life|govee|philips hue|wiz app|lifx|kasa|tapo|caseta|ecobee|myq|vesync|thinq|smarthq|ttlock|app-?control|voice control|bluetooth.*app|smartphone app|mobile app|Smart Home Enabled|Smart Home Protocol|Surplife|eWeLink|IFTTT|SmartThings|app control|control via app|via the app)'
        OR COALESCE(v.item_type,'') ~* '(smart|thermostat|doorbell|robot vacuum|security camera|electronic deadbolt)'
      )
  )
  SELECT c.id, c.lot_number, c.brand, c.model, c.item_type, c.category, c.title, c.description,
         COALESCE((
           SELECT string_agg(m.name || '=' || m.value, ' ; ' ORDER BY m.name, m.value)
           FROM manual_attrs m
           WHERE (m.lot_id = c.id
               OR (m.title IS NOT NULL AND m.title = c.title)
               OR (m.brand IS NOT NULL AND m.model IS NOT NULL
                   AND lower(regexp_replace(btrim(m.brand), '\s+', ' ', 'g')) = lower(regexp_replace(btrim(c.brand), '\s+', ' ', 'g'))
                   AND lower(regexp_replace(btrim(m.model), '\s+', ' ', 'g')) = lower(regexp_replace(btrim(c.model), '\s+', ' ', 'g'))))
             AND m.name IN ('Smart Home Ecosystem', 'Smart Home Enabled', 'Matter', 'Local Control', 'Local Control Method')
         ), '') AS existing_manual
  FROM candidates c
  ORDER BY c.brand, c.model, c.title, c.id;
\"" > /tmp/smart_live_candidates.tsv
```

Group by target key (`(brand, model)` when both are non-empty, otherwise `title`)
and skip targets that already have `Smart Home Enabled`, `Matter`,
`Local Control`, and (when `Local Control = Yes`) `Local Control Method`.

## 3. Filter false positives and read full descriptions

Read the full description for every remaining smart-device candidate before
tagging:
- **Exclude non-smart items** that only matched keywords: IR/RF-remote-only fans
  or heaters, non-connected keypad deadbolts (`Connectivity: Not Connected`),
  "SmartKey" mechanical locks, "Save-Smart" / "Smart Inverter" / "Smart Sensor"
  appliances without app/network control, "intelligent driver" dumb light
  fixtures, laptops/phones/tablets/headphones/wearables/carplay adapters, and
  accessories/parts/filters.
- **Skip lots with empty or minimal descriptions** and list them in the final
  report rather than guessing.

## 4. Apply the attribute rubric

For each confirmed smart home device, add only the missing attributes:

1. **`Smart Home Enabled`**: always `Yes`.
2. **`Smart Home Ecosystem`**: reuse existing canonical ecosystem/app names from
   `manual_attrs` (`Tuya`, `Govee`, `Hubspace`, `Google Home`, `WiZ`,
   `Philips Hue`, `TTLock`, `SmartHQ`, `TP-Link Kasa`, `VeSync`, `Ring`,
   `Resideo`, `ecobee`, `LG ThinQ`, `Midea SmartHome`, `SharkClean`, `iRobot`,
   `Yale Access`, `Schlage Home`, `Pura`, `GE Cync`, `LIFX`, `Aqara`,
   `Lutron Caseta`, `My Leviton`, `myQ`, `Kwikset`, `Ultraloq`, `Twinkly`,
   `Bond`, `Havaworks`, `ChromaComfort`, etc.). Omit if the app is unnamed.
3. **`Matter`**: `Yes`, `No`, `Via Hue Bridge`, `Controller only`, or `Unknown`.
   - Confirm from the description, existing `manual_attrs` for the same model,
     manufacturer specs, or the CSA DCL
     (`on.dcl.csa-iot.org/dcl/model/models`).
   - Keep uncertain results (`Matter = Unknown`) keyed by `lot_id` rather than
     `(brand, model)` so they do not propagate to future lots.
4. **`Local Control`**: strictly `Yes` or `No`.
   - Count native local protocols **and** easy local workarounds (e.g. Tuya Local,
     Tuya BLE, TTLock BLE, Dyson Local MQTT, Roborock LAN, Midea AC LAN,
     Dreame-local, Surplife / Flux LED, Caseta Bridge) as `Yes`.
   - Cloud-only ecosystems with no practical local integration (e.g. Hubspace,
     SmartHQ, Ring, SharkClean, VeSync, LG ThinQ, Pura, Havaworks, Birdfy,
     Rheem EcoNet, Traeger WiFIRE, etc.) are `No`.
5. **`Local Control Method`**: add **one row per method** whenever
   `Local Control = Yes` (never omit when `Yes`; never add when `No`; split
   multiple methods into separate rows instead of joining with `/`). Reuse
   existing values:
   - Native protocols: `Matter`, `Bluetooth`, `HomeKit`, `Zigbee`, `Z-Wave`,
     `RTSP`, `ONVIF`, `Hue Bridge`, `WiZ LAN`, `Kasa LAN`, `LIFX LAN`,
     `Midea AC LAN`, `Twinkly LAN`, `Bond Local API`, `Android TV / Cast`,
     `Direct Link parent unit`.
   - Easy local workarounds: `via Tuya Local`, `via Tuya BLE`,
     `via TTLock BLE`, `via Caseta Bridge`, `via Dreame-local`,
     `via Dyson Local MQTT`, `via Midea AC LAN`, `via Roborock LAN`,
     `via Surplife / Flux LED`.

## 5. Keying, atomic insert, and verification

Choose the target key matching `Store.addManualAttr`:
- **`(brand, model)`** when both are non-empty (using the resolved `brand` from
  `all_lots_view`). When `brand` or `model` is missing on a smart-device lot,
  first try to determine the real `brand` and `model` from the description
  (`Model #`, `SKU`, product code), sibling lots in `all_lots_view`, or
  manufacturer specs, update the lot(s) via `UPDATE all_lots_view SET ...`
  (which handles `brands` registration, `lot_details`, and `lots.seq`), and key
  the attributes by `(brand, model)`.
- **`title`** only when no verifiable model number exists and all open lots with
  that title are the same product.
- **`lot_id`** only for lot-specific or uncertain facts (such as
  `Matter = Unknown`).

Insert in a single SQL transaction via heredoc into
`ssh -o BatchMode=yes opc@158.101.111.186 "psql tlx -v ON_ERROR_STOP=1"` using
the matching partial unique index in `ON CONFLICT`:

- By `(brand, model)`:
  ```sql
  ON CONFLICT (
    lower(regexp_replace(btrim(brand), '\s+', ' ', 'g')),
    lower(regexp_replace(btrim(model), '\s+', ' ', 'g')),
    lower(btrim(name)),
    lower(btrim(value))
  ) WHERE brand IS NOT NULL AND model IS NOT NULL DO NOTHING
  ```
- By `title`:
  ```sql
  ON CONFLICT (title, lower(btrim(name)), lower(btrim(value)))
    WHERE title IS NOT NULL DO NOTHING
  ```
- By `lot_id`:
  ```sql
  ON CONFLICT (lot_id, lower(btrim(name)), lower(btrim(value)))
    WHERE lot_id IS NOT NULL DO NOTHING
  ```

Clean up any temporary files in `/tmp`, verify coverage on open lots (`0` open
smart lots missing `Matter`, `Local Control`, or `Local Control Method` when
`Local Control = Yes`), and report:
- Rows inserted and unique targets updated (by `(brand, model)`, `title`, `lot_id`).
- Total open smart-home lots covered.
- Any open smart-device lots skipped due to empty/minimal descriptions.
