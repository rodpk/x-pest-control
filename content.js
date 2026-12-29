// Hides posts. Everything here is driven by what changed: X mutates the page constantly, so only the
// posts touched by a mutation are read again, and a post is only matched again when its text, its
// author's profile or the rules are different. With nothing to hide, nothing is observed at all.
(() => {
  const CACHE_DAYS = { profile: 5, about: 30 };
  const CACHE_FIELDS = { profile: ['id', 'bio', 'location', 'site', 'following'], about: ['basedIn'] };
  const LOOKUP_GAP = 1000; // ms between two lookups of the same kind
  const LOOKUP_TIMEOUT = 20_000;

  // Posts are <article>s. Quoted posts can also be bare cards: in X's new app when a quote quotes
  // another post, in the classic app always.
  const POSTS = 'article, article [role="link"][data-href*="/status/"], article div[role="link"]:has([data-testid="User-Name"])';

  const FRAME = '[data-href*="/status/"]';

  let rules = compileRules();
  let me = null; // the signed-in user's handle
  let pageOwner = '';
  const accounts = new Map(); // handle -> { id, bio, location, site, following, basedIn }; replaced, never mutated
  const posts = new WeakMap(); // element -> what readPost() returned, plus { account, rules, reasons, bar }
  const revealed = new Set(); // ids of posts the user chose to show
  const blocks = new Map(); // handle -> { blocked, busy, failed }, for accounts blocked from a bar on this page

  const allPosts = () => document.querySelectorAll(POSTS);

  // ---- Reading posts -------------------------------------------------------

  // The classic app draws emoji as images.
  function readText(el) {
    if (!el.getElementsByTagName('img').length) return el.textContent;
    return Array.from(el.childNodes, (node) => (
      node.nodeName === 'IMG' ? node.alt : node.nodeType === Node.ELEMENT_NODE ? readText(node) : node.textContent
    )).join('');
  }

  function readPost(el) {
    // The new app puts posts in a frame that says where they link to; bare cards are that frame themselves.
    const frame = el.closest(FRAME);
    // The post is an <article> further in: this is the frame of a quote, or the "reposted by" around a repost.
    if (el.querySelector('article')?.closest(FRAME) === frame) return null;
    const hasQuote = el.querySelector(POSTS) !== null;

    // Only what belongs to this post, not to a post it quotes.
    const own = (selector) => {
      const found = [...el.querySelectorAll(selector)];
      return hasQuote ? found.filter((child) => child.closest(POSTS) === el) : found;
    };
    const texts = own('[lang]');
    const links = own('a[href^="/"]');
    const isOwnFrame = frame && !frame.contains(el.parentElement.closest('article'));
    const card = isOwnFrame ? /^\/(\w{1,15})\/status\/(\d+)/.exec(frame.dataset.href) : null;

    const isHandle = (text) => /^@\w{1,15}$/.test(text);
    const link = links.find((a) => isHandle(a.textContent) && !texts.some((text) => text.contains(a)));
    let handle, name;
    if (link) {
      handle = link.textContent.slice(1);
      name = links.find((a) => a !== link && a.getAttribute('href') === link.getAttribute('href') && a.textContent.trim());
    } else if (card) { // quotes in the new app
      handle = card[1];
      name = own('[dir="auto"]:not([lang])')[0];
    } else { // quotes in the classic app
      const block = own('[data-testid="User-Name"]')[0];
      handle = [...(block?.querySelectorAll('span') ?? [])].map((span) => span.textContent).find(isHandle)?.slice(1);
      name = block?.firstElementChild;
    }
    if (!handle) return null;

    const status = links.find((a) => a.getAttribute('href').startsWith(`/${handle}/status/`));
    return {
      // Classic quote cards don't say which post they show: key them by the post quoting them.
      id: status?.getAttribute('href').split('/')[3] ?? card?.[2]
        ?? `${posts.get(el.parentElement.closest(POSTS))?.id ?? ''}>${handle}`,
      handle: handle.toLowerCase(),
      at: '@' + handle,
      name: `${name ? readText(name) : ''} @${handle}`,
      text: texts.map(readText).join('\n'),
    };
  }

  // ---- Hiding posts --------------------------------------------------------

  function isExempt({ handle, account }) {
    // Opening someone's profile or post is deliberate, so their own posts stay visible there.
    return handle === me || handle === pageOwner || rules.allow.has(handle) || (rules.skipFollowing && account?.following === true);
  }

  function judge(el, post) {
    const account = accounts.get(post.handle);
    if (post.rules !== rules || post.account !== account) {
      post.rules = rules;
      post.account = account;
      post.reasons = findReasons(rules, { ...account, name: post.name, text: post.text });
    }
    render(el, post, blocks.get(post.handle)?.blocked ? ['block'] : isExempt(post) ? [] : post.reasons);
    if (missing(post)) nearScreen.observe(el);
    else forget(el);
  }

  function render(el, post, reasons) {
    if (!reasons.length) {
      if (!post.bar) return;
      post.bar.remove();
      post.bar = null;
      delete el.dataset.pest;
      return;
    }
    if (post.bar?.parentNode !== el) {
      post.bar = document.createElement('div');
      post.bar.className = 'pest-bar';
      const button = (action) => Object.assign(document.createElement('button'), { type: 'button', className: 'pest-' + action });
      post.bar.append(document.createElement('span'), button('block'), button('show'));
      el.prepend(post.bar);
    }
    const shown = revealed.has(post.id);
    const { blocked, busy, failed: blockFailed } = blocks.get(post.handle) ?? {};
    const [text, blockButton, showButton] = post.bar.children;
    text.textContent = blockFailed ? `Couldn't ${blocked ? 'unblock' : 'block'} ${post.at}. Try again in a minute.`
      : blocked ? `Blocked ${post.at}` : `Hidden by ${reasons.join(' · ')}`;
    blockButton.textContent = busy ? (blocked ? 'Unblocking…' : 'Blocking…') : blocked ? 'Unblock' : 'Block';
    blockButton.title = `${blocked ? 'Unblock' : 'Block'} ${post.at}`;
    post.bar.classList.toggle('pest-blocked', Boolean(blocked));
    showButton.textContent = shown ? 'Hide' : 'Show';
    el.dataset.pest = shown ? 'shown' : 'hidden';
  }

  // Posts are links themselves, and some catch clicks on the way down, so bars are handled at the
  // very top, before X sees the event.
  function onBarEvent(event) {
    const bar = event.target.closest?.('.pest-bar');
    if (!bar) return;
    event.stopImmediatePropagation();
    if (event.type !== 'click') return;
    event.preventDefault();
    const post = posts.get(bar.parentNode);
    const button = event.target.closest('button');
    if (!post || !button) return;
    if (button.className === 'pest-block') toggleBlock(post);
    else {
      if (!revealed.delete(post.id)) revealed.add(post.id);
      update([bar.parentNode]);
    }
  }
  for (const type of ['click', 'auxclick', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'keydown', 'keyup']) {
    window.addEventListener(type, onBarEvent, true);
  }

  // ---- Blocking ------------------------------------------------------------

  const postsBy = (handle) => [...allPosts()].filter((el) => posts.get(el)?.handle === handle);

  function toggleBlock({ handle, account }) {
    const { blocked = false, busy } = blocks.get(handle) ?? {};
    if (busy) return;
    blocks.set(handle, { blocked, busy: true });
    update(postsBy(handle));
    document.dispatchEvent(new CustomEvent('pest:block', { detail: JSON.stringify({ handle, id: account?.id, blocked: !blocked }) }));
  }

  // ---- Following the page --------------------------------------------------

  const notHydrated = new Set();

  function process(el) {
    const old = posts.get(el);
    // page.js answers synchronously by cancelling the event.
    if (!old && el.dispatchEvent(new CustomEvent('pest:hydrated', { cancelable: true }))) {
      if (!notHydrated.size) setTimeout(retryHydration, 100);
      notHydrated.add(el);
      return;
    }
    const post = readPost(el);
    if (!post) {
      if (old) render(el, old, []);
      posts.delete(el);
      forget(el);
      return;
    }
    const same = old && old.id === post.id && old.handle === post.handle && old.name === post.name && old.text === post.text;
    if (!same) posts.set(el, { ...post, bar: old?.bar });
    judge(el, posts.get(el));
  }

  function retryHydration() {
    const waiting = [...notHydrated].filter((el) => el.isConnected);
    notHydrated.clear();
    update(waiting, process);
  }

  // Applies `action` to posts without our own edits waking the observer up again.
  function update(elements, action = (el) => posts.has(el) && judge(el, posts.get(el))) {
    if (!rules.active) return;
    const pending = observer.takeRecords();
    for (const el of elements) action(el);
    observer.takeRecords();
    if (pending.length) onMutations(pending);
  }

  // Runs before the browser paints, so new posts are hidden without flashing first.
  function onMutations(records) {
    const owner = location.pathname.split('/', 2)[1].toLowerCase();
    if (owner !== pageOwner) {
      pageOwner = owner;
      update(allPosts());
    }
    const changed = new Set();
    let last;
    for (const { target, addedNodes } of records) {
      if (target !== last) {
        last = target;
        const post = (target.closest ? target : target.parentElement)?.closest(POSTS);
        if (post) changed.add(post);
      }
      for (const node of addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE || !node.firstElementChild) continue;
        if (node.matches(POSTS)) changed.add(node);
        for (const post of node.querySelectorAll(POSTS)) changed.add(post);
      }
    }
    if (changed.size) update(changed, process);
  }
  const observer = new MutationObserver(onMutations);

  function setRules(settings) {
    const wasActive = rules.active;
    rules = compileRules(settings);
    if (rules.active) {
      if (!wasActive) observer.observe(document, { childList: true, subtree: true, characterData: true });
      pageOwner = location.pathname.split('/', 2)[1].toLowerCase();
      update(allPosts(), wasActive ? undefined : process);
    } else if (wasActive) {
      observer.disconnect();
      nearScreen.disconnect();
      near.clear();
      for (const el of allPosts()) {
        if (posts.has(el)) render(el, posts.get(el), []);
      }
    }
  }

  // ---- Looking accounts up -------------------------------------------------
  // Lookups are scarce, so they are only made for posts on screen or about to be.

  const near = new Set();
  const nearScreen = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) near.add(target);
      else near.delete(target);
    }
    lookUp();
  }, { rootMargin: '50% 0% 100%' });

  function forget(el) {
    nearScreen.unobserve(el);
    near.delete(el);
  }

  const failed = new Set(); // "<kind>:<handle>" of lookups that failed; retried after a page reload
  const pausedUntil = { profile: Infinity, about: Infinity }; // until the cache is loaded
  const timers = {};

  function pause(kind, until) {
    pausedUntil[kind] = until;
    clearTimeout(timers[kind]);
    timers[kind] = setTimeout(lookUp, until - Date.now() + 10);
  }

  // Which lookup could still change what happens to this post, if any.
  function missing(post) {
    if (!rules.active || isExempt(post) || blocks.get(post.handle)?.blocked) return null;
    const { account, handle, reasons } = post;
    if (account?.following === undefined && !failed.has('profile:' + handle)) {
      // Country lookups are the scarcest: first rule out accounts the user follows.
      if (reasons.length ? rules.skipFollowing : rules.needsProfile || (rules.countries.size && rules.skipFollowing)) return 'profile';
    }
    if (!reasons.length && rules.countries.size && account?.basedIn === undefined && !failed.has('about:' + handle)) return 'about';
    return null;
  }

  function lookUp() {
    const now = Date.now();
    for (const el of near) {
      const post = posts.get(el);
      const kind = post && el.isConnected && missing(post);
      if (!kind) forget(el);
      else if (now >= pausedUntil[kind]) {
        pause(kind, now + LOOKUP_TIMEOUT);
        document.dispatchEvent(new CustomEvent('pest:lookup', { detail: JSON.stringify({ kind, handle: post.handle }) }));
      }
    }
  }

  function setAccounts(changes) { // handle -> some of an account's fields
    for (const handle in changes) accounts.set(handle, { ...accounts.get(handle), ...changes[handle] });
    update([...allPosts()].filter((el) => Object.hasOwn(changes, posts.get(el)?.handle ?? '')));
  }

  // Everything below comes from the page, so it is checked rather than trusted.
  const isValidHandle = (value) => /^\w{1,15}$/.test(value);
  const clean = (kind, data) => Object.fromEntries(CACHE_FIELDS[kind].map((field) => [
    field, field === 'following' ? data[field] === true : String(data[field] ?? '').slice(0, 2000),
  ]));
  const onPage = (type, listener) => document.addEventListener('pest:' + type, (event) => listener(JSON.parse(event.detail)));

  onPage('me', (handle) => {
    me = handle;
    update(allPosts());
  });

  onPage('profiles', (users) => {
    setAccounts(Object.fromEntries(Object.entries(users).filter(([handle]) => isValidHandle(handle)).map(([handle, data]) => [handle, clean('profile', data)])));
  });

  onPage('result', ({ kind, handle, data, failed: hasFailed, retryAt }) => {
    if (!Object.hasOwn(CACHE_FIELDS, kind) || !isValidHandle(handle)) return;
    pause(kind, Number(retryAt) || Date.now() + LOOKUP_GAP);
    if (hasFailed) {
      failed.add(`${kind}:${handle}`);
      update(postsBy(handle));
    } else if (data) {
      const fields = clean(kind, data);
      setAccounts({ [handle]: fields });
      chrome.storage.local.set({ [`${kind}:${handle}`]: { ...fields, t: Date.now() } });
      if (fields.basedIn) rememberRegion(fields.basedIn);
    }
  });

  onPage('blocked', ({ handle, blocked, ok }) => {
    if (!blocks.get(handle)?.busy) return;
    blocks.set(handle, { blocked: ok ? blocked : !blocked, failed: !ok });
    const affected = postsBy(handle);
    if (ok && blocked) for (const el of affected) revealed.delete(posts.get(el).id);
    update(affected);
  });

  // Lets the popup offer regions we didn't know about.
  async function rememberRegion(name) {
    if (/^[A-Z]{2}$/.test(resolvePlace(name)) || REGIONS.includes(name)) return;
    const { regions = [] } = await chrome.storage.local.get('regions');
    if (!regions.includes(name)) chrome.storage.local.set({ regions: [...regions, name] });
  }

  // ---- Storage -------------------------------------------------------------

  // "profile:<handle>" / "about:<handle>" -> [kind, handle], undefined for any other key
  const cacheKey = (key) => (/^(?:profile|about):/.test(key) ? key.split(':') : undefined);

  // Results looked up in other tabs, and settings changed in the popup.
  chrome.storage.onChanged.addListener((changes) => {
    const found = {};
    for (const key in changes) {
      const [kind, handle] = cacheKey(key) ?? [];
      const { newValue } = changes[key];
      if (kind && newValue) found[handle] = { ...found[handle], ...clean(kind, newValue) };
    }
    if (Object.keys(found).length) setAccounts(found);
    if (changes.settings) setRules(changes.settings.newValue);
  });

  chrome.storage.local.get(null).then((saved) => {
    const now = Date.now();
    const expired = [];
    for (const key in saved) {
      const [kind, handle] = cacheKey(key) ?? [];
      if (!kind) continue;
      const { t, ...fields } = saved[key];
      if (t > now - CACHE_DAYS[kind] * 86_400_000) accounts.set(handle, { ...fields, ...accounts.get(handle) });
      else expired.push(key);
    }
    if (expired.length) chrome.storage.local.remove(expired);
    setRules(saved.settings);
    pause('profile', now);
    pause('about', now);
  });
})();
