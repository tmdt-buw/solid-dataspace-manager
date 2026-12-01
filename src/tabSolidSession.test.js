import { EventEmitter } from 'events';
import { UserManager } from 'oidc-client-ts';
import { getWebidFromTokenPayload } from '@inrupt/solid-client-authn-core';
import { createTabSolidSession } from './tabSolidSession';

jest.mock('@inrupt/solid-client-authn-core', () => ({ getWebidFromTokenPayload: jest.fn() }));
jest.mock('oidc-client-ts', () => {
  const actual = jest.requireActual('oidc-client-ts');
  return { ...actual, UserManager: jest.fn() };
});
const issuer = 'https://solid-community-server.tmdt.info';
const webId = issuer + '/test/profile/card#me';
let native, manager, saved, session;

beforeEach(() => {
  window.sessionStorage.clear();
  window.history.replaceState({}, '', '/web/catalog');
  native = { info: { sessionId: 'test', isLoggedIn: false }, events: new EventEmitter(),
    login: jest.fn(), logout: jest.fn(), fetch: jest.fn(), handleIncomingRedirect: jest.fn() };
  saved = { profile: { webid: webId }, id_token: 'id', token_type: 'DPoP', access_token: 'access',
    refresh_token: 'refresh', expires_in: 1000 };
  manager = { metadataService: { getMetadata: async () => ({ issuer: issuer + '/', jwks_uri: issuer + '/.oidc/jwks' }) },
    getUser: jest.fn(async () => saved), signinSilent: jest.fn(async () => saved),
    signinRedirect: jest.fn(), removeUser: jest.fn() };
  UserManager.mockImplementation(settings => Object.assign(manager, { settings }));
  getWebidFromTokenPayload.mockResolvedValue({ webId });
  session = createTabSolidSession(native, window.sessionStorage);
});
function useExistingGrant() {
  window.sessionStorage.setItem('solid-dataspace-manager:oidc:client', 'test-client');
  return session.handleIncomingRedirect({ restorePreviousSession: true });
}

test('continues the existing grant and verifies the signed WebID on reload', async () => {
  await useExistingGrant();
  expect(session.info).toMatchObject({ isLoggedIn: true, webId });
  expect(manager.signinSilent).toHaveBeenCalledTimes(1);
  expect(manager.signinRedirect).not.toHaveBeenCalled();
  expect(native.handleIncomingRedirect).not.toHaveBeenCalled();
  expect(getWebidFromTokenPayload).toHaveBeenCalledWith('id', issuer + '/.oidc/jwks', issuer + '/', 'test-client');
  expect(await manager.settings.stateStore.getAllKeys()).toEqual([]);
});
test('an interrupted refresh keeps the grant for a retry', async () => {
  manager.signinSilent.mockRejectedValueOnce(new TypeError('Network unavailable'));
  const expire = jest.fn();
  session.events.on('sessionExpired', expire);
  await expect(useExistingGrant()).rejects.toThrow('Network unavailable');
  expect(expire).not.toHaveBeenCalled();
  expect(manager.removeUser).not.toHaveBeenCalled();
  await session.handleIncomingRedirect({});
  expect(session.info.webId).toBe(webId);
});
test('a rejected grant signals expiry without authenticating the stored WebID', async () => {
  manager.signinSilent.mockRejectedValue(Object.assign(new Error('expired'), {error:'invalid_grant'}));
  const expire = jest.fn();
  session.events.on('sessionExpired', expire);
  await useExistingGrant();
  expect(expire).toHaveBeenCalledWith(webId);
  expect(session.info.isLoggedIn).toBe(false);
  expect(manager.removeUser).toHaveBeenCalledTimes(1);
});
test('explicit logout survives another page load without starting silent authorization', async () => {
  await useExistingGrant();
  await session.logout({ logoutType: 'app' });
  const next = createTabSolidSession(native, window.sessionStorage);
  await next.handleIncomingRedirect({ restorePreviousSession: true });
  expect(next.info.isLoggedIn).toBe(false);
  expect(manager.removeUser).toHaveBeenCalledTimes(1);
  expect(native.handleIncomingRedirect).not.toHaveBeenCalled();
});
test('external providers and outstanding SDK callbacks keep their existing flow', async () => {
  await session.handleIncomingRedirect({ restorePreviousSession: true });
  expect(native.handleIncomingRedirect).toHaveBeenCalledWith({ restorePreviousSession: true });
  const options = { oidcIssuer: 'https://solidcommunity.net', redirectUrl: window.location.href };
  await session.login(options);
  expect(native.login).toHaveBeenCalledWith(options);
});
