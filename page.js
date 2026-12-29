// Runs in the page's own JS world, where X's React and network objects are reachable. Talks to
// content.js through synchronous DOM events with JSON details.
//
// X currently has two web apps:
//  - new: Relay + server rendering. Timelines carry only the author's name, so profiles are looked
//    up one by one through X's own network layer, which adds its usual headers itself.
//  - classic: timelines carry the author's full profile, so it is read from X's own responses.
//    Only the country has to be looked up, reusing the headers of X's last API request.
// Blocking an account works the same way in both, with those same headers.
(() => {
  const relayVar = (name) => `__relay_internal__pv__xclientsfeatures${name}relayprovider`;

  // Query ids change with X's releases. Old ones keep working for a while, and observe() picks up
  // the new one whenever X itself makes that request. These are the ids as of 2026-12-26.
  // `reserve` is how many requests per rate-limit window are left for the user's own browsing.
  const OPS = {
    profile: { // 150 requests per window
      name: 'UserByScreenName',
      ids: { relay: 'gFItwaarqCVk6mXBeVywRA' },
      variables: { withIdentity: true, [relayVar('appviewercansendmoney')]: false, [relayVar('appviewerisloggedin')]: true },
      reserve: 40,
      pick: readProfile,
    },
    about: { // 50 requests per window
      name: 'AboutAccountQuery',
      ids: { relay: 'DKYmDejxjofl1MTJnJgFfQ', classic: 'XRqGa7EeokUU5kppkh13EA' },
      variables: { [relayVar('appviewerisloggedin')]: true },
      reserve: 5,
      pick: (user) => ({ basedIn: user.about_profile?.account_based_in ?? '' }),
    },
  };
  const OP_BY_NAME = Object.fromEntries(Object.values(OPS).map((op) => [op.name, op]));
  const GRAPHQL = /^(.*\/graphql)\/([\w-]+)\/(\w+)/;

  const emit = (type, detail) => document.dispatchEvent(new CustomEvent('pest:' + type, { detail: JSON.stringify(detail) }));

  // Handles both apps' shapes of a user.
  function readProfile(user) {
    const { legacy = {}, profile_bio: bio } = user;
    const entities = bio?.entities ?? legacy.entities;
    const links = [...(entities?.url?.urls ?? []), ...(entities?.description?.urls ?? [])];
    return {
      id: user.rest_id ?? '',
      bio: bio?.description ?? legacy.description ?? '',
      location: user.location?.location ?? legacy.location ?? '',
      site: links.map((u) => u.expanded_url ?? u.display_url ?? '').join(' '),
      following: user.relationship_perspectives?.following ?? legacy.following ?? false,
    };
  }

  // ---- Watching X's own requests -------------------------------------------

  const STORAGE_KEY = 'pest-control-query-ids';
  let learned = {}; // "<app>:<query name>" -> id
  try { learned = JSON.parse(localStorage.getItem(STORAGE_KEY)) ?? {}; } catch {}
  function learn(key, id) {
    if (learned[key] === id) return;
    learned[key] = id; // undefined = forget it and go back to the built-in id
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(learned)); } catch {}
  }

  const limits = {}; // query name -> { remaining, reset (ms) }
  function observe(app, id, name, ok, header) {
    if (!Object.hasOwn(OP_BY_NAME, name)) return;
    if (ok) learn(`${app}:${name}`, id);
    const remaining = header('x-rate-limit-remaining');
    const reset = header('x-rate-limit-reset');
    if (remaining && reset) limits[name] = { remaining: +remaining, reset: reset * 1000 };
  }

  let api = null; // { base, headers } of X's last successful GraphQL request; never leaves the page

  // The new app uses fetch.
  const realFetch = window.fetch;
  window.fetch = function (input, init) {
    const promise = realFetch.apply(this, arguments);
    const [, base, id, name] = GRAPHQL.exec(input?.url ?? input) ?? [];
    if (name) {
      promise.then((res) => {
        if (res.ok) api = { base, headers: Object.fromEntries(new Headers(init?.headers ?? input.headers)) };
        observe('relay', id, name, res.ok, (h) => res.headers.get(h));
      }).catch(() => {});
    }
    return promise;
  };

  // The classic app uses XMLHttpRequest. Our load listener is added in open(), before X's own,
  // so profiles reach the content script before X renders the posts.
  const requests = new WeakMap(); // GraphQL xhr -> { base, id, name, headers }
  const { open, setRequestHeader } = XMLHttpRequest.prototype;

  XMLHttpRequest.prototype.open = function (method, url) {
    const [, base, id, name] = GRAPHQL.exec(url) ?? [];
    if (!name) requests.delete(this);
    else {
      if (!requests.has(this)) this.addEventListener('load', onClassicResponse);
      requests.set(this, { base, id, name, headers: {} });
    }
    return open.apply(this, arguments);
  };
  XMLHttpRequest.prototype.setRequestHeader = function (header, value) {
    const request = requests.get(this);
    if (request) request.headers[header] = value;
    return setRequestHeader.apply(this, arguments);
  };

  function onClassicResponse() {
    const request = requests.get(this);
    if (!request) return;
    try {
      const ok = this.status === 200;
      if (ok) api = request;
      observe('classic', request.id, request.name, ok, (h) => this.getResponseHeader(h));
      const isText = this.responseType === '' || this.responseType === 'text';
      if (isText && !this.responseText.includes('"screen_name"')) return;
      const users = findUsers(isText ? JSON.parse(this.responseText) : this.response);
      if (Object.keys(users).length) emit('profiles', users);
    } catch {}
  }

  // handle -> profile, for every complete user object anywhere in a response.
  function findUsers(root) {
    const users = {};
    const stack = [root];
    while (stack.length) {
      const node = stack.pop();
      if (node.__typename === 'User') {
        const handle = node.core?.screen_name ?? node.legacy?.screen_name;
        const bio = node.legacy?.description ?? node.profile_bio?.description;
        if (handle && typeof bio === 'string') users[handle.toLowerCase()] = readProfile(node);
      }
      for (const key in node) {
        const child = node[key];
        if (child !== null && typeof child === 'object') stack.push(child);
      }
    }
    return users;
  }

  // ---- React ---------------------------------------------------------------

  let fiberKey;
  function fiberOf(el) {
    if (!fiberKey || !el[fiberKey]) fiberKey = Object.keys(el).find((key) => key.startsWith('__reactFiber$')) ?? fiberKey;
    return el[fiberKey];
  }

  let relay; // the new app's Relay environment; null in the classic app
  function findRelay(fiber) {
    for (; fiber; fiber = fiber.return) {
      const props = fiber.memoizedProps;
      for (const candidate of [props?.value, props?.value?.environment, props?.environment]) {
        if (typeof candidate?.getNetwork === 'function') return candidate;
      }
    }
    return null;
  }

  // Asked by the content script, on the post itself, before it first touches a post. Editing
  // server-rendered HTML that React hasn't taken over yet would make React render it all again.
  // Cancelling the event means "go ahead".
  window.addEventListener('pest:hydrated', (event) => {
    event.stopImmediatePropagation();
    const fiber = fiberOf(event.target);
    if (!fiber) return;
    event.preventDefault();
    if (relay === undefined) {
      relay = findRelay(fiber);
      setTimeout(findMe);
    }
  }, true);

  // The signed-in user's handle, so their own posts are left alone.
  function findMe(attempt = 0) {
    const id = /(?:^|; )twid=u%3D(\d+)/.exec(document.cookie)?.[1];
    if (!id) return;
    let handle;
    if (relay) {
      const records = relay.getStore().getSource();
      handle = records.get(records.get(btoa('User:' + id))?.core?.__ref)?.screen_name;
    } else {
      handle = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]')?.getAttribute('href')?.slice(1);
    }
    if (handle) emit('me', handle.toLowerCase());
    else if (attempt < 10) setTimeout(findMe, 1000, attempt + 1);
  }

  // ---- Lookups -------------------------------------------------------------

  function viaRelay(op, id, variables) {
    return new Promise((next, error) => relay.getNetwork().execute(
      { id, cacheID: id, metadata: {}, name: op.name, operationKind: 'query', text: null },
      { ...op.variables, ...variables },
      { force: true },
    ).subscribe({ next, error }));
  }

  async function viaClassic(op, id, variables) {
    const url = `${api.base}/${id}/${op.name}?variables=${encodeURIComponent(JSON.stringify(variables))}`;
    const res = await realFetch(url, { credentials: 'include', headers: api.headers });
    observe('classic', id, op.name, res.ok, (h) => res.headers.get(h));
    if (!res.ok) throw Object.assign(new Error('HTTP ' + res.status), { status: res.status });
    return res.json();
  }

  // Resolves to { data } (cache it), { failed: true } (skip this account for now), or neither
  // (nothing was learned, ask again). `retryAt` pauses this kind of lookup.
  async function lookup(op, handle) {
    const app = relay ? 'relay' : 'classic';
    if (!op.ids[app]) return { failed: true };
    if (!relay && !api) return { retryAt: Date.now() + 3000 };
    const limit = limits[op.name];
    if (limit && limit.remaining <= op.reserve && Date.now() < limit.reset) return { retryAt: limit.reset };
    const key = `${app}:${op.name}`;
    try {
      const id = learned[key] ?? op.ids[app];
      const { data } = await (relay ? viaRelay : viaClassic)(op, id, { screenName: handle });
      if (!data) throw new Error('empty response');
      // A suspended or deleted account has no user: remember it as blank.
      return { data: op.pick(data.user_result_by_screen_name?.result ?? {}) };
    } catch (error) {
      if (error?.status === 429) return { retryAt: Math.max(limits[op.name]?.reset ?? 0, Date.now() + 60_000) };
      console.warn(`[Pest Control] ${op.name} failed for @${handle}:`, error);
      learn(key, undefined);
      return { failed: true, retryAt: Date.now() + 30_000 };
    }
  }

  document.addEventListener('pest:lookup', async (event) => {
    const { kind, handle } = JSON.parse(event.detail);
    if (Object.hasOwn(OPS, kind)) emit('result', { kind, handle, ...await lookup(OPS[kind], handle) });
  });

  // ---- Blocking ------------------------------------------------------------

  // The same request X's own Block menu makes.
  async function setBlocked(id, blocked) {
    const { 'x-client-transaction-id': _, ...headers } = api.headers; // belongs to the request it was copied from
    const res = await realFetch(`${api.base.replace(/graphql$/, '')}1.1/blocks/${blocked ? 'create' : 'destroy'}.json`, {
      method: 'POST',
      credentials: 'include',
      headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ user_id: id }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
  }

  document.addEventListener('pest:block', async (event) => {
    const { handle, id, blocked } = JSON.parse(event.detail);
    let ok = false;
    try {
      // Looking the account up also gets us the headers, if X hasn't made a request yet.
      const userId = api && id ? id : (await lookup(OPS.profile, handle)).data?.id;
      if (!userId) throw new Error('unknown account');
      await setBlocked(userId, blocked);
      ok = true;
    } catch (error) {
      console.warn(`[Pest Control] couldn't ${blocked ? 'block' : 'unblock'} @${handle}:`, error);
    }
    emit('blocked', { handle, blocked, ok });
  });
})();
