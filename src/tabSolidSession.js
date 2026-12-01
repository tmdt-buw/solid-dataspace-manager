import { EventEmitter } from 'events';
import { IndexedDbDPoPStore, UserManager, WebStorageStateStore } from 'oidc-client-ts';
import { getWebidFromTokenPayload } from '@inrupt/solid-client-authn-core';
import { safeReturnTarget } from './sessionRecovery';

// This issuer issues a refresh token after explicit acceptance of its terms.
// Other issuers and already-started SDK callbacks keep their existing login flow.
const ISSUER = 'https://solid-community-server.tmdt.info';
const PREFIX = 'solid-dataspace-manager:oidc:';
const CLIENT = PREFIX + 'client';
const LOGGED_OUT = PREFIX + 'signed-out';
const isExpiredGrant = error => ['invalid_grant', 'invalid_client', 'login_required'].includes(error?.error);

function isProvider(value) {
  try { return new URL(value).href === ISSUER + '/'; } catch { return false; }
}

async function registerClient(redirectUri) {
  const discovery = await fetch(ISSUER + '/.well-known/openid-configuration');
  if (!discovery.ok) throw new Error('Solid provider discovery failed');
  const metadata = await discovery.json();
  if (!isProvider(metadata.issuer) || new URL(metadata.registration_endpoint).origin !== ISSUER) {
    throw new Error('Unexpected Solid provider metadata');
  }
  const response = await fetch(metadata.registration_endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ client_name: 'Solid Dataspace', application_type: 'web',
      redirect_uris: [redirectUri], response_types: ['code'],
      grant_types: ['authorization_code', 'refresh_token'], token_endpoint_auth_method: 'none' })
  });
  if (!response.ok) throw new Error('Solid client registration failed');
  const { client_id: id } = await response.json();
  if (typeof id !== 'string' || !id) throw new Error('Missing Solid client identifier');
  return id;
}

function tabClient(id, storage, redirect, redirectUri) {
  const stateStore = new WebStorageStateStore({ prefix: PREFIX + 'state:', store: storage });
  const userStore = new WebStorageStateStore({ prefix: PREFIX + 'grant:', store: storage });
  const navigator = redirect && { prepare: async () => ({
    navigate: async ({ url }) => { await redirect(url); },
    close() {}
  }) };
  return new UserManager({
    authority: ISSUER, client_id: id, redirect_uri: redirectUri, response_type: 'code',
    scope: 'openid webid offline_access', userStore, stateStore,
    dpop: { store: new IndexedDbDPoPStore() }, automaticSilentRenew: false,
    monitorSession: false, loadUserInfo: false, requestTimeoutInSeconds: 12
  }, navigator || undefined);
}

export function createTabSolidSession(
  native, storage, browser = typeof window === 'undefined' ? undefined : window
) {
  if (!storage || !browser) return native;
  const events = new EventEmitter();
  let client, user, renewal;
  let info;
  ['login', 'logout', 'sessionRestore', 'sessionExpired', 'sessionExtended'].forEach(event => {
    native.events.on(event, (...args) => { if (!client) events.emit(event, ...args); });
  });
  const redirectUri = browser.location.origin + '/';

  async function clear() {
    const old = client;
    client = undefined;
    user = undefined;
    info = undefined;
    storage.removeItem(CLIENT);
    // A refresh that is already in flight may write a rotated token. Remove it last.
    try { await renewal; } catch { /* Local logout still completes. */ }
    if (old) await old.removeUser();
  }

  async function accept(manager, next) {
    if (!next?.id_token || next.token_type?.toLowerCase() !== 'dpop') {
      throw new Error('Missing proof-bound Solid authorization');
    }
    const metadata = await manager.metadataService.getMetadata();
    if (!isProvider(metadata.issuer)) throw new Error('Unexpected Solid issuer');
    const { webId } = await getWebidFromTokenPayload(
      next.id_token, metadata.jwks_uri, metadata.issuer, manager.settings.client_id
    );
    if (client !== manager) throw new Error('Solid session changed');
    if (info?.webId && info.webId !== webId) throw new Error('Solid identity changed');
    user = next;
    info = { isLoggedIn: true, sessionId: native.info.sessionId, clientAppId: manager.settings.client_id,
      webId, expirationDate: next.refresh_token ? undefined : next.expires_at * 1000 };
  }

  function refresh() {
    if (renewal) return renewal;
    const manager = client, previous = user;
    renewal = (async () => {
      try {
        if (!previous?.refresh_token) throw Object.assign(new Error('Solid session expired'), { error: 'login_required' });
        await accept(manager, await manager.signinSilent());
      } catch (error) {
        if (client === manager && isExpiredGrant(error)) {
          events.emit('sessionExpired', info?.webId || previous?.profile?.webid);
          info = undefined;
          user = undefined;
          await manager.removeUser();
        }
        throw error;
      }
    })().finally(() => { renewal = undefined; });
    return renewal;
  }

  return {
    events,
    get info() { return client ? info || { sessionId: native.info.sessionId, isLoggedIn: false } : native.info; },
    async login(options) {
      await clear();
      storage.removeItem(LOGGED_OUT);
      if (!isProvider(options.oidcIssuer)) return native.login(options);
      const id = await registerClient(redirectUri);
      client = tabClient(id, storage, options.handleRedirect, redirectUri);
      storage.setItem(CLIENT, id);
      await client.signinRedirect({ prompt: 'consent', nonce: browser.crypto.randomUUID(),
        state: { returnTo: safeReturnTarget(browser.location.href, browser.location.origin) } });
    },
    async handleIncomingRedirect(options) {
      const id = storage.getItem(CLIENT);
      if (!id) {
        if (!storage.getItem(LOGGED_OUT)) return native.handleIncomingRedirect(options);
        return;
      }
      client = tabClient(id, storage, undefined, redirectUri);
      const url = new URL(browser.location.href);
      const state = url.searchParams.get('state');
      if (state && (url.searchParams.has('code') || url.searchParams.has('error')) &&
          await client.settings.stateStore.get(state)) {
        let target = safeReturnTarget(url.href, url.origin);
        try {
          const next = await client.signinRedirectCallback(url.href);
          target = safeReturnTarget(next.state?.returnTo || '/', url.origin);
          await accept(client, next);
          events.emit('login');
        } catch (error) {
          if (!error?.error) throw error;
          await clear();
          storage.setItem(LOGGED_OUT, '1');
        } finally {
          browser.history.replaceState(browser.history.state, '', target);
        }
        return;
      }
      user = await client.getUser();
      if (!user) return;
      try {
        // Continue the grant without navigating to the authorization/consent pages.
        if (user.refresh_token || user.expired) await refresh();
        else await accept(client, user);
        if (info?.isLoggedIn) events.emit('sessionRestore', browser.location.href);
      } catch (error) {
        if (!isExpiredGrant(error)) throw error;
      }
    },
    async fetch(input, init) {
      if (!client) return native.fetch(input, init);
      if (!user || !info?.isLoggedIn) throw new Error('Solid sign-in required');
      const manager = client;
      if (user.expired || (user.refresh_token && user.expires_in < 30)) await refresh();
      const current = user;
      const request = new Request(input, init);
      async function send(target) {
        const url = new URL(target);
        url.search = ''; url.hash = '';
        const proof = await manager.dpopProof(url.href, current, request.method);
        if (!proof || client !== manager || !info?.isLoggedIn) throw new Error('Solid proof unavailable');
        const headers = new Headers(request.headers);
        headers.set('Authorization', 'DPoP ' + current.access_token);
        headers.set('DPoP', proof);
        return target === request.url ? fetch(request, { headers }) :
          fetch(target, { method: request.method, headers, signal: request.signal, credentials: request.credentials });
      }
      const response = await send(request.url);
      // Pod servers sometimes canonicalize container URLs. Only repeat same-origin reads.
      if (response.redirected && [401,403].includes(response.status) && ['GET','HEAD'].includes(request.method) &&
          new URL(response.url).origin === new URL(request.url).origin) return send(response.url);
      return response;
    },
    async logout(options) {
      storage.setItem(LOGGED_OUT, '1');
      if (!client) return native.logout(options);
      await clear();
      events.emit('logout');
    }
  };
}
