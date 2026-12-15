const labels = {
  1: 'Generic / unbranded',
  2: 'Limited recognition',
  3: 'Familiar value brand',
  4: 'Established brand',
  5: 'Standout reputation',
} as const;

type Score = keyof typeof labels;
const scores = new Map<string, Score>();
const key = (brand: string) => brand.trim().toLowerCase().replaceAll(/\s+/g, ' ');

function rate(score: Score, names: string) {
  for (const name of names.split('|')) {
    scores.set(key(name), score);
  }
}

rate(5, 'Apple|Bosch|Bose|DeWalt|Dyson|Festool|Hilti|KitchenAid|Knipex|Kohler|Lego|Makita');
rate(5, 'Milwaukee|Moen|Patagonia|Schlage|Sony|Stihl|Weber|Wiha|Yeti');

rate(4, '3M|ABB|Adidas|American Standard|Andersen|Anker|Armstrong Ceilings|Asics|Asus|Bali');
rate(4, 'Barbie|Beats|Beautyrest|Behr|Behr Premium|Bemis|Bernzomatic|Bessey|Bialetti|Bic');
rate(4, 'Bissell|Blackstone|Bodum|Bona|Brita|Broan|Broan-NuTone|Brooks|Callaway|Canon');
rate(4, 'Chamberlain|Channellock|Coppertone|Craftsman|Crescent|Cuisinart|Daltile|Delta|Diablo');
rate(4, 'Dremel|Easton|Eaton|Echo|Elkay|FastenMaster|Fisher-Price|Garmin|GE|GearWrench|Genie');
rate(4, 'Gerber|Google|Gorilla Ladders|Great Stuff|Grip-Rite|GRK Fasteners|Halo|Hasbro|Hoka');
rate(4, 'Honeywell|Honeywell Home|HP|Igloo|InSinkErator|JBL|Jeld-Wen|Jordan|Kidde|Klein Tools');
rate(4, 'Kreg|Kwikset|La Roche-Posay|La-Z-Boy|Lasko|Leviton|LG|Lifetime|LIFX|Logitech');
rate(4, 'Louisville Ladder|Lutron|Mattel|McFarlane Toys|Metalux|Microsoft|Mr. Heater|NDS');
rate(4, 'Netgear|Neutrogena|New Balance|Nike|Ninja|Nintendo|Nokia|NuTone|Oakley|Oatey');
rate(4, 'Ooni|Oregon|OtterBox|Owala|Owens Corning|OXO|Pampers|Panasonic|Paslode|PetSafe');
rate(4, 'Pfister|Philips|Philips Hue|PlayMonster|Puma|Radio Flyer|Rawlings|Rheem|Ridgid');
rate(4, 'Ring|Rowenta|Ryobi|Safavieh|Samsung|ScotchBlue|Scrub Daddy|Sealy|Serta|Shark');
rate(4, 'SharkBite|Shock Doctor|Shop-Vac|Shokz|Siemens|Simpson Strong-Tie|SKLZ|SodaStream');
rate(4, 'Sonos|Speedo|Square D|Stanley|Step2|Streamlight|Suncast|Swiffer|Sylvania|Tapcon');
rate(4, 'The North Face|Tide|TimberTech|Toshiba|Traeger|Tramontina|Trex|Trimaco|Troy-Bilt');
rate(
  4,
  'Under Armour|Wagner|WeatherTech|Weller|Werner|Whirlpool|Wilson|Wiss|Wooster|Wrangler|Zep|Zircon',
);

rate(3, 'AKDY|All in Motion|Amazon|Amazon Basics|Anvil|Architectural Mailboxes|Aroma|Avia');
rate(
  3,
  'Bedsure|Bella|Better Homes & Gardens|Black+Decker|Black & Decker|Bright Starts|Brightroom',
);
rate(3, 'Casaluna|Chefman|Commercial Electric|Con-Tact|Danco|Defiant|Dreo|DSG|Equate|Everbilt');
rate(3, 'Feit Electric|Figmint|Gemmy|Gigglescape|Glacier Bay|Govee|GoveeLife|Hamilton Beach');
rate(3, 'Hampton Bay|HDX|Holiday Time|Home Accents Holiday|Home Decorators Collection|HoMedics');
rate(3, "Huffy|Husky|Hyper Tough|Intex|LifeProof|Mainstays|Member’s Mark|Member's Mark|Momcozy");
rate(3, "Onn|Onn.|Our Generation|Ozark Trail|Parachute for Target|Parent's Choice|Pen+Gear");
rate(3, 'Pillowfort|Powercare|Razor|Room Essentials|Schwinn|Sharper Image|Soundcore|StyleWell');
rate(3, 'Sun Squad|TCL|The Home Depot|Threshold|Threshold designed w/Studio McGee|Tineco');
rate(3, 'TrafficMaster|VEVOR|Vigoro|Vissani|Vizio|Walgreens|Wyze');

rate(2, 'Art3d|Bestten|Fixwal|Homcom|Huanuo|Lahome|Maxpeedingrods|Miulee|Nicetown|Olanly');
rate(2, 'Perlesmith|Simple Trending|Spaceaid|UBeesize|Upsimples|USX Mount');
rate(1, 'Generic|Unbranded|Private Brand Unbranded|No Brand');

export function brandRating(brand: string) {
  const score = scores.get(key(brand));
  return score ? { score, label: labels[score] } : { score: null, label: 'Not rated' };
}
