// Pure matching logic, shared by the content script, the popup and rules.test.js.
// Top-level `var`/`function` on purpose: classic scripts share them as globals.

var FIELDS = {
  any: 'Any profile field',
  name: 'Name',
  bio: 'Bio',
  location: 'Location',
  site: 'Website',
  text: 'Post text',
};
var PROFILE_FIELDS = ['name', 'bio', 'location', 'site'];
var FLAG_FIELDS = ['name', 'bio', 'location'];

// ---- Countries -------------------------------------------------------------
// Built on first use: Intl is slow enough to notice, and most pages never need this.

// Accounts can show a region instead of a country. X publishes no list, so the popup
// also offers any other value the extension has actually seen.
var REGIONS = [
  'Africa', 'Australasia', 'East Asia & Pacific', 'Eastern Europe (Non-EU)', 'Europe',
  'North America', 'South America', 'South Asia', 'Southeast Asia', 'West Asia',
];

// Codes Intl knows about that are not countries/territories.
var NOT_COUNTRIES = new Set('AC CP CQ DG EA EU EZ IC QO TA UN XA XB ZZ'.split(' '));

// Spellings that differ from the browser's own (CLDR) English names.
var ALIASES = {
  US: ['United States of America', 'USA'], GB: ['UK', 'Great Britain'], KR: ['Korea', 'Republic of Korea', 'Korea, Republic of'],
  KP: ["Democratic People's Republic of Korea"], RU: ['Russian Federation'], TR: ['Turkey'], VN: ['Viet Nam'],
  CZ: ['Czech Republic'], HK: ['Hong Kong'], MO: ['Macao', 'Macau'], MM: ['Myanmar', 'Burma'],
  PS: ['Palestine', 'State of Palestine'], CI: ['Ivory Coast'], CV: ['Cabo Verde'], SZ: ['Swaziland'], MK: ['Macedonia'],
  CD: ['Democratic Republic of the Congo', 'DR Congo'], CG: ['Congo', 'Republic of the Congo'],
  IR: ['Islamic Republic of Iran', 'Iran, Islamic Republic of'], SY: ['Syrian Arab Republic'],
  LA: ["Lao People's Democratic Republic"], MD: ['Republic of Moldova', 'Moldova, Republic of'],
  TZ: ['United Republic of Tanzania', 'Tanzania, United Republic of'], BN: ['Brunei Darussalam'],
  TL: ['East Timor'], NL: ['The Netherlands'], GM: ['The Gambia'], BS: ['The Bahamas'],
  TW: ['Taiwan, Province of China'], VA: ['Holy See'],
};

var displayNames = {}; // locale -> Intl.DisplayNames
function countryName(code, locale = 'en') {
  displayNames[locale] ??= new Intl.DisplayNames(locale, { type: 'region', fallback: 'none' });
  return displayNames[locale].of(code);
}

var countryCodesCache;
function countryCodes() {
  const AZ = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
  return countryCodesCache ??= AZ.flatMap((a) => AZ.map((b) => a + b)).filter((code) =>
    !NOT_COUNTRIES.has(code)
    && countryName(code)
    && new Intl.Locale('und-' + code).region === code); // drops retired codes (SU, BU, UK...)
}

function countryKey(s) {
  return normalize(s).replace(/&/g, 'and').replace(/’/g, "'").replace(/\./g, '').trim();
}

var codeByName;
// "Brazil" -> "BR". Regions and unknown values come back as their own normalised name.
function resolvePlace(name) {
  if (!codeByName) {
    codeByName = new Map();
    const local = globalThis.navigator?.language || 'en';
    for (const code of countryCodes()) {
      for (const known of [countryName(code), countryName(code, local), ...(ALIASES[code] || [])]) {
        if (known) codeByName.set(countryKey(known), code);
      }
    }
  }
  const key = countryKey(name);
  return codeByName.get(key) || key;
}

function flagEmoji(code) {
  return String.fromCodePoint(...[...code].map((c) => 0x1f1a5 + c.charCodeAt(0)));
}

// ---- Text matching ---------------------------------------------------------

// NFKD also folds "𝓯𝓪𝓷𝓬𝔂" letters to plain ones. Drops accents, emoji variation selectors and zero-width spaces.
function normalize(s) {
  s = String(s ?? '');
  if (!/[^\x00-\x7f]/.test(s)) return s.toLowerCase();
  return s.normalize('NFKD').replace(/[\u0300-\u036f\ufe0f\u200b]/g, '').toLowerCase();
}

// Country flags are letter pairs, so 🇬🇧🇷🇴 contains the letters of 🇧🇷. Reading a run of letters
// two at a time from its start keeps the pairs apart. The second part covers 🏴󠁧󠁢󠁥󠁮󠁧󠁿 and the like.
var ANY_FLAG = /\p{RI}{2}|\p{RGI_Emoji_Tag_Sequence}/gv;

// Whole-word for alphabets that separate words with spaces; substring for the rest (CJK, Thai, Arabic...).
var WORD = '[\\p{Script=Latin}\\p{Script=Cyrillic}\\p{Script=Greek}\\p{N}_]';
var STARTS_WITH_WORD = new RegExp('^' + WORD, 'u');
var ENDS_WITH_WORD = new RegExp(WORD + '$', 'u');

// Regex source for one term, or '' for a blank line.
function termSource(term) {
  const t = normalize(term).trim();
  if (!t) return '';
  const before = /^\p{RI}/u.test(t) ? '(?<=(?<!\\p{RI})(?:\\p{RI}{2})*)' // see ANY_FLAG
    : STARTS_WITH_WORD.test(t) ? `(?<!${WORD})`
    : '(?<!\\u200d)';
  // Don't match 🏴 inside 🏴‍☠️ or 🏴󠁧󠁢󠁥󠁮󠁧󠁿.
  const after = ENDS_WITH_WORD.test(t) ? `(?!${WORD})` : '(?![\\u200d\\u{e0020}-\\u{e007f}])';
  return before + RegExp.escape(t) + after;
}

// ---- Rules -----------------------------------------------------------------

function parseHandles(text) {
  return new Set((text || '').toLowerCase().split(/[\s,]+/).map((h) => h.replace(/^@/, '')).filter(Boolean));
}

function compileRules(settings) {
  const { enabled = true, terms = {}, flags = [], anyFlag = false, countries = [], skipFollowing = true, allow = '' } = settings || {};

  const byField = {}; // field -> { terms: [{ label, pattern }], any: RegExp, flags: bool }
  const entry = (field) => (byField[field] ??= { terms: [], any: null, flags: false });
  const sources = {};
  for (const key of Object.keys(FIELDS)) {
    for (const line of (terms[key] || '').split('\n')) {
      const source = termSource(line);
      if (!source) continue;
      const term = { label: `“${line.trim()}”`, pattern: new RegExp(source, 'u') };
      for (const field of key === 'any' ? PROFILE_FIELDS : [key]) {
        entry(field).terms.push(term);
        (sources[field] ??= []).push(source);
      }
    }
  }
  // Nearly every post matches nothing: one combined regex rules that out in a single pass.
  for (const field in sources) byField[field].any = new RegExp(sources[field].join('|'), 'u');
  if (anyFlag || flags.length) for (const field of FLAG_FIELDS) entry(field).flags = true;

  return {
    active: enabled && (Object.keys(byField).length > 0 || countries.length > 0),
    byField,
    flags: anyFlag ? null : new Set(flags.map(flagEmoji)), // null = any flag
    countries: new Set(countries),
    skipFollowing,
    allow: parseHandles(allow),
    needsProfile: Boolean(byField.bio || byField.location || byField.site),
  };
}

// post: { name, text, bio, location, site, basedIn } (any may be missing)
function findReasons(rules, post) {
  if (!rules.active) return [];
  const found = new Map(); // label -> Set of field titles
  const add = (label, field) => {
    if (!found.has(label)) found.set(label, new Set());
    found.get(label).add(FIELDS[field].toLowerCase());
  };
  for (const field in rules.byField) {
    if (!post[field]) continue;
    const { terms, any, flags } = rules.byField[field];
    const text = normalize(post[field]);
    if (any?.test(text)) {
      for (const { label, pattern } of terms) if (pattern.test(text)) add(label, field);
    }
    if (flags) {
      for (const flag of text.match(ANY_FLAG) ?? []) {
        if (!rules.flags || rules.flags.has(flag)) add(flag, field);
      }
    }
  }
  const reasons = Array.from(found, ([label, fields]) => `${label} in ${[...fields].join(', ')}`);
  if (post.basedIn && rules.countries.size && rules.countries.has(resolvePlace(post.basedIn))) {
    reasons.push(`account based in ${post.basedIn}`);
  }
  return reasons;
}
