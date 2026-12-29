const $ = (id) => document.getElementById(id);

chrome.storage.local.get(['settings', 'regions']).then(({ settings: saved, regions = [] }) => {
  const settings = { enabled: true, skipFollowing: true, anyFlag: false, allow: '', terms: {}, flags: [], countries: [], ...saved };
  const save = () => chrome.storage.local.set({ settings });

  // ---- Checkboxes and text boxes

  for (const id of ['enabled', 'skipFollowing', 'anyFlag']) {
    $(id).checked = settings[id];
    $(id).addEventListener('change', () => {
      settings[id] = $(id).checked;
      save();
    });
  }

  $('allow').value = settings.allow;
  $('allow').addEventListener('input', () => {
    settings.allow = $('allow').value;
    save();
  });

  for (const [field, title] of Object.entries(FIELDS)) {
    const label = document.createElement('label');
    label.className = 'term';
    const caption = document.createElement('span');
    caption.textContent = field === 'any' ? 'Any profile' : title;
    const input = document.createElement('textarea');
    input.rows = 1;
    input.value = settings.terms[field] ?? '';
    input.addEventListener('input', () => {
      settings.terms[field] = input.value;
      save();
    });
    label.append(caption, input);
    $('terms').append(label);
  }

  // ---- Countries and regions

  const places = countryCodes().map((code) => {
    const name = countryName(code, navigator.language);
    return { key: code, name, search: normalize([name, countryName(code), code, ...(ALIASES[code] ?? [])].join(' ')), isCountry: true };
  });
  for (const name of new Set([...REGIONS, ...regions])) {
    places.push({ key: resolvePlace(name), name, search: normalize(name), isCountry: false });
  }
  const selected = new Set([...settings.flags, ...settings.countries]);
  const { compare } = new Intl.Collator(navigator.language);
  places.sort((a, b) => selected.has(b.key) - selected.has(a.key) || compare(a.name, b.name));

  const checkbox = (list, { key, name }, title) => {
    const cell = document.createElement('td');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = settings[list].includes(key);
    box.dataset.list = list;
    box.setAttribute('aria-label', `${name}: ${title}`);
    cell.append(box);
    return cell;
  };
  const rows = places.map((place) => {
    const row = document.createElement('tr');
    row.dataset.key = place.key;
    const heading = document.createElement('th');
    heading.scope = 'row';
    heading.textContent = place.isCountry ? `${flagEmoji(place.key)} ${place.name}` : place.name;
    row.append(heading, place.isCountry ? checkbox('flags', place, 'flag') : document.createElement('td'), checkbox('countries', place, 'account based in'));
    return row;
  });
  $('places').append(...rows);

  $('places').addEventListener('change', ({ target }) => {
    const { list } = target.dataset;
    const { key } = target.closest('tr').dataset;
    settings[list] = settings[list].filter((k) => k !== key);
    if (target.checked) settings[list].push(key);
    save();
  });

  $('search').addEventListener('input', () => {
    const query = normalize($('search').value).trim();
    rows.forEach((row, i) => { row.hidden = !places[i].search.includes(query); });
  });
});
