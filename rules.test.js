// Run with: node rules.test.js
const assert = require('node:assert');
require('node:vm').runInThisContext(require('node:fs').readFileSync(__dirname + '/rules.js', 'utf8'));

const reasons = (settings, post) => findReasons(compileRules(settings), post);
const hits = (term, text) => reasons({ terms: { bio: term } }, { bio: text }).length > 0;

// words
assert(hits('crypto', 'I love CRYPTO!'));
assert(!hits('art', 'party time'), 'whole words only');
assert(hits('política', 'Politica e futebol'), 'accents ignored');
assert(hits('maga', '𝓜𝓐𝓖𝓐'), 'fancy letters');
assert(hits('c++ (dev)', 'a C++ (dev) here'), 'regex characters are literal');
assert(hits('政治', '日本政治'), 'no word boundaries in CJK');
assert(!hits('\n  \n', 'anything'), 'blank lines match nothing');
assert(hits('foo\r\nbar', 'bar'), 'one term per line');

// flags and emoji
assert(hits('🇧🇷', 'oi 🇺🇸🇧🇷'));
assert(!hits('🇧🇷', '🇬🇧🇷🇴'), 'GB+RO is not BR');
assert(hits('🏳️‍🌈', 'x 🏳️‍🌈') && !hits('🌈', '🏳️‍🌈') && !hits('🏴', '🏴󠁧󠁢󠁥󠁮󠁧󠁿'));
assert.deepStrictEqual(reasons({ flags: ['BR'] }, { name: 'Ana 🇧🇷', location: '🇧🇷' }), ['🇧🇷 in name, location']);
assert.deepStrictEqual(reasons({ flags: ['BR'] }, { name: '🇬🇧🇷🇴' }), []);
assert.deepStrictEqual(reasons({ anyFlag: true }, { name: '🇬🇧🇷🇴', bio: 'no flag 🏳️‍🌈 🏴‍☠️', location: '🇬🇧' }), ['🇬🇧 in name, location', '🇷🇴 in name']);
assert.deepStrictEqual(reasons({ anyFlag: true }, { bio: '🏴󠁧󠁢󠁥󠁮󠁧󠁿' }), ['🏴󠁧󠁢󠁥󠁮󠁧󠁿 in bio']);
assert.deepStrictEqual(reasons({ anyFlag: true }, { text: '🇧🇷', site: '🇧🇷' }), [], 'flags are not looked for in posts');

// fields
assert.deepStrictEqual(reasons({ terms: { any: 'sp' } }, { text: 'sp', location: 'SP, Brasil' }), ['“sp” in location']);
assert.deepStrictEqual(reasons({ terms: { text: 'spoiler' } }, { text: 'Spoiler!', bio: 'spoiler' }), ['“spoiler” in post text']);
assert(reasons({ terms: { site: 'example.com' } }, { site: 'https://www.example.com/me' }).length);
assert.deepStrictEqual(reasons({ enabled: false, terms: { any: 'a' } }, { bio: 'a' }), []);

// account based in
assert.strictEqual(resolvePlace('Brazil'), 'BR');
for (const [name, code] of Object.entries({ Turkey: 'TR', 'Türkiye': 'TR', Korea: 'KR', 'South Korea': 'KR', 'Hong Kong': 'HK', "Cote d'Ivoire": 'CI', 'Bosnia and Herzegovina': 'BA', 'United Kingdom': 'GB' })) {
  assert.strictEqual(resolvePlace(name), code, name);
}
assert.deepStrictEqual(reasons({ countries: ['IN'] }, { basedIn: 'India' }), ['account based in India']);
assert(reasons({ countries: [resolvePlace('South Asia')] }, { basedIn: 'South Asia' }).length);
assert.deepStrictEqual(reasons({ countries: ['IN'] }, { basedIn: '' }), []);
assert(countryCodes().length > 240 && countryCodes().length < 255, `${countryCodes().length} countries`);
assert(!countryCodes().includes('UK') && !countryCodes().includes('SU'));

// exceptions, and doing nothing at all when there is nothing to look for
assert.deepStrictEqual([...compileRules({ allow: '@Alice, bob\n@CAROL' }).allow], ['alice', 'bob', 'carol']);
assert(compileRules().skipFollowing && !compileRules({ skipFollowing: false }).skipFollowing);
assert(!compileRules().active && !compileRules({ enabled: false, anyFlag: true }).active);
assert(compileRules({ anyFlag: true }).active && compileRules({ countries: ['IN'] }).active);

// lookups are only needed for data the page doesn't show
assert(!compileRules({ terms: { name: 'a', text: 'b' }, countries: ['IN'] }).needsProfile);
assert(compileRules({ flags: ['BR'] }).needsProfile && compileRules({ terms: { any: 'a' } }).needsProfile);

console.log('ok');
