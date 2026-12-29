const $ = (id) => document.getElementById(id);

const element = (tag, props, ...children) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children);
  return el;
};

chrome.storage.local.get(['settings', 'regions']).then(({ settings: saved, regions = [] }) => {
  const settings = { enabled: true, skipFollowing: true, anyFlag: false, allow: '', terms: {}, flags: [], countries: [], ...saved };
  const save = () => chrome.storage.local.set({ settings });

  for (const id of ['enabled', 'skipFollowing']) {
    $(id).checked = settings[id];
    $(id).addEventListener('change', () => {
      settings[id] = $(id).checked;
      save();
    });
  }

  const chip = (text, removeLabel, remove) => {
    const button = element('button', { type: 'button', textContent: '✕' });
    button.setAttribute('aria-label', removeLabel);
    button.addEventListener('click', remove);
    return element('li', {}, element('span', { textContent: text }), button);
  };

  // ---- Words and emoji: stored as one term per line for each field

  const termsOf = (field) => (settings.terms[field] ?? '').split('\n').map((term) => term.trim()).filter(Boolean);

  function setTerms(field, terms) {
    settings.terms[field] = terms.join('\n');
    save();
    showTerms();
    $('term').focus();
  }

  function showTerms() {
    $('terms').replaceChildren(...[...$('field').options].flatMap(({ value: field }) => {
      const terms = termsOf(field);
      if (!terms.length) return [];
      const title = field === 'any' ? 'Any field' : FIELDS[field];
      const chips = terms.map((term) => chip(term, `Remove ${term} from ${title}`, () => setTerms(field, terms.filter((t) => t !== term))));
      return [element('dt', { textContent: title }), element('dd', {}, element('ul', { className: 'chips' }, ...chips))];
    }));
  }

  function addTerms(added) {
    const field = $('field').value;
    const terms = termsOf(field);
    for (const term of added.map((t) => t.trim())) {
      if (normalize(term).trim() && !terms.some((t) => normalize(t) === normalize(term))) terms.push(term);
    }
    setTerms(field, terms);
  }

  $('term-form').addEventListener('submit', (event) => {
    event.preventDefault();
    addTerms([$('term').value]);
    $('term').value = '';
  });
  // A pasted list becomes one term per line.
  $('term').addEventListener('paste', (event) => {
    const lines = event.clipboardData.getData('text').trim().split(/\r?\n/);
    if (lines.length < 2) return;
    event.preventDefault();
    addTerms(lines);
  });
  showTerms();

  // ---- Accounts to never hide

  function setAllowed(handles) {
    settings.allow = [...handles].map((handle) => '@' + handle).join(' ');
    save();
    showAllowed();
    $('handle').focus();
  }

  function showAllowed() {
    const handles = [...parseHandles(settings.allow)];
    $('allow').replaceChildren(...handles.map((handle) => (
      chip('@' + handle, `Remove @${handle} from Never hide`, () => setAllowed(handles.filter((h) => h !== handle)))
    )));
  }

  $('allow-form').addEventListener('submit', (event) => {
    event.preventDefault();
    setAllowed(parseHandles(`${settings.allow} ${$('handle').value}`));
    $('handle').value = '';
  });
  showAllowed();

  // ---- Countries and regions

  const places = countryCodes().map((code) => {
    const name = countryName(code, navigator.language);
    const flag = flagEmoji(code);
    return { key: code, name, flag, search: normalize([name, countryName(code), code, flag, ...(ALIASES[code] ?? [])].join(' ')) };
  });
  for (const name of new Set([...REGIONS, ...regions])) places.push({ key: resolvePlace(name), name, search: normalize(name) });

  const selected = new Set([...settings.flags, ...settings.countries]);
  const { compare } = new Intl.Collator(navigator.language);
  places.sort((a, b) => selected.has(b.key) - selected.has(a.key) || compare(a.name, b.name));
  places.unshift({ key: '', name: 'Any country', anyFlag: true, search: 'any country' });

  const pill = (list, text, { key, name }) => {
    const input = element('input', { type: 'checkbox', checked: list === 'anyFlag' ? settings.anyFlag : settings[list].includes(key) });
    input.dataset.list = list;
    input.setAttribute('aria-label', `${name}: ${text}`);
    return element('label', { className: 'pill' }, input, text);
  };
  const rows = places.map((place) => {
    const icon = element('span', { className: 'flag', textContent: place.flag ?? (place.anyFlag ? '🏳️' : '🌐') });
    icon.setAttribute('aria-hidden', 'true');
    const row = element('li', {}, element('span', { className: 'place' }, icon, place.name));
    row.dataset.key = place.key;
    if (place.anyFlag) row.append(pill('anyFlag', 'Flag', place));
    if (place.flag) row.append(pill('flags', 'Flag', place));
    if (!place.anyFlag) row.append(pill('countries', 'Based in', place));
    return row;
  });
  $('places').append(...rows);

  $('places').addEventListener('change', ({ target }) => {
    const { list } = target.dataset;
    const { key } = target.closest('li').dataset;
    if (list === 'anyFlag') settings.anyFlag = target.checked;
    else settings[list] = target.checked ? [...settings[list], key] : settings[list].filter((k) => k !== key);
    save();
  });

  $('search').addEventListener('input', () => {
    const query = normalize($('search').value).trim();
    rows.forEach((row, i) => { row.hidden = !places[i].search.includes(query); });
    const none = rows.every((row) => row.hidden);
    $('places').hidden = none;
    $('no-places').hidden = !none;
  });
});
