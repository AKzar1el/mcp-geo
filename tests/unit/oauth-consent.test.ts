import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  hasExplicitClientApproval,
  hasUnambiguousOAuthRequest,
  missingConnectSecretResponse,
  oauthAuthorizationErrorResponse,
  oauthRedirectAuthority,
  oauthCompletionResponse,
  readConnectSecret,
} from '../../src/core/oauth-consent.js';

test('hosted OAuth refuses missing and blank connection secrets without echoing input', async () => {
  for (const secret of [undefined, null, '', '   ', '\t\n']) {
    const response = missingConnectSecretResponse(secret);
    assert.ok(response);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.match(await response.text(), /configure[s]? CONNECT_SECRET/);
  }
});

test('configured connection secret leaves the existing form-based approval gate enabled', () => {
  assert.equal(missingConnectSecretResponse('configured-value'), null);
  assert.equal(missingConnectSecretResponse(' configured-value '), null);
});

test('hosted OAuth invalid-request and unsupported-method responses use the private error response helper', () => {
  const source = readFileSync('src/index.ts', 'utf8');
  const handler = source.split('async function handleAuthorize(')[1]?.split('function configuredOAuthResource(')[0];
  assert.ok(handler);
  assert.match(handler, /const invalidRequest = \(\) =>\s*oauthAuthorizationErrorResponse\(/);
  assert.match(handler, /return oauthAuthorizationErrorResponse\('Method Not Allowed', 405\)/);
});

test('OAuth parse failures log only a fixed diagnostic and return a private error', () => {
  const source = readFileSync('src/index.ts', 'utf8');
  const handler = source.split('async function handleAuthorize(')[1]?.split('function configuredOAuthResource(')[0];
  assert.ok(handler);
  const parsing = handler.split('await env.OAUTH_PROVIDER.parseAuthRequest(')[1]?.split('env.OAUTH_PROVIDER.completeAuthorization(')[0];
  assert.ok(parsing);
  // SDK exceptions can interpolate client-controlled OAuth parameters.
  assert.match(parsing, /\}\s*catch\s*\{\s*(?:\/\/[^\n]*\n\s*)*console\.warn\('Invalid \/authorize request'\);\s*return invalidRequest\(\);\s*\}/);
});

test('OAuth error responses preserve status, plain text, and the 405 Allow header', async () => {
  for (const status of [400, 405, 503] as const) {
    const response = oauthAuthorizationErrorResponse('example error', status);
    assert.equal(response.status, status);
    assert.equal(response.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(response.headers.get('allow'), status === 405 ? 'GET, POST' : null);
    assert.equal(await response.text(), 'example error');
  }
});

test('OAuth client authorization requires one explicit positive approval, not merely a secret', () => {
  assert.equal(hasExplicitClientApproval(null), false);
  const form = new FormData();
  assert.equal(hasExplicitClientApproval(form), false);
  form.set('approve_client', 'no');
  assert.equal(hasExplicitClientApproval(form), false);
  form.set('approve_client', 'yes');
  assert.equal(hasExplicitClientApproval(form), true);
  form.append('approve_client', 'yes');
  assert.equal(hasExplicitClientApproval(form), false);
});

test('OAuth consent accepts exactly one textual connection secret without normalizing it', () => {
  assert.equal(readConnectSecret(null), null);
  const form = new FormData();
  assert.equal(readConnectSecret(form), null);
  form.set('connect_secret', ' example secret ');
  assert.equal(readConnectSecret(form), ' example secret ');
  for (const duplicate of [' example secret ', 'different', '']) {
    form.append('connect_secret', duplicate);
    assert.equal(readConnectSecret(form), null);
    form.delete('connect_secret');
    form.set('connect_secret', ' example secret ');
  }
  form.append('connect_secret', new Blob(['example']), 'secret.txt');
  assert.equal(readConnectSecret(form), null);
  form.delete('connect_secret');
  form.set('connect_secret', new Blob(['example']), 'secret.txt');
  assert.equal(readConnectSecret(form), null);
});

test('OAuth consent rejects duplicate singleton parameters, including identical values', () => {
  const valid = 'client_id=client&redirect_uri=https%3A%2F%2Fclient.example%2Fcb&response_type=code&scope=read&state=s&code_challenge=c&code_challenge_method=S256';
  assert.equal(hasUnambiguousOAuthRequest(new URLSearchParams(valid)), true);
  for (const [key, value] of new URLSearchParams(valid)) {
    for (const duplicate of [value, 'other', '']) {
      const params = new URLSearchParams(valid);
      params.append(key, duplicate);
      assert.equal(hasUnambiguousOAuthRequest(params), false, key);
    }
  }
  assert.equal(hasUnambiguousOAuthRequest(new URLSearchParams('state=s')), false);
  assert.equal(hasUnambiguousOAuthRequest(new URLSearchParams('client_id=')), false);
  assert.equal(hasUnambiguousOAuthRequest(new URLSearchParams(`${valid}&resource=https%3A%2F%2Fa.example&resource=https%3A%2F%2Fb.example`)), true);
  assert.equal(hasUnambiguousOAuthRequest(new URLSearchParams(`${valid}&%63lient_id=other`)), false);
});

test('OAuth consent rejects ambiguous requests before either the GET form or POST grant', () => {
  const source = readFileSync('src/index.ts', 'utf8');
  const handler = source.split('async function handleAuthorize(')[1]?.split('function configuredOAuthResource(')[0];
  assert.ok(handler);
  const guard = handler.indexOf('if (!hasUnambiguousOAuthRequest(url.searchParams))');
  assert.ok(guard >= 0);
  assert.match(handler.slice(guard), /^if \(!hasUnambiguousOAuthRequest\(url.searchParams\)\) \{\s*return invalidRequest\(\);/);
  assert.ok(handler.indexOf('return renderConnectForm(url.search)') > guard);
  assert.ok(handler.indexOf('env.OAUTH_PROVIDER.completeAuthorization(') > guard);
});

test('the hosted /authorize path fails closed before issuing any OAuth grant', () => {
  const source = readFileSync('src/index.ts', 'utf8');
  const handler = source.split('async function handleAuthorize(')[1]?.split('function configuredOAuthResource(')[0];
  assert.ok(handler);
  const guard = handler.indexOf('missingConnectSecretResponse(env.CONNECT_SECRET)');
  const credential = handler.indexOf('readConnectSecret(form)');
  const approval = handler.indexOf('hasExplicitClientApproval(form)');
  const grant = handler.indexOf('env.OAUTH_PROVIDER.completeAuthorization(');
  assert.ok(guard >= 0 && credential > guard && approval > credential && grant > approval);
  assert.match(handler, /const provided = readConnectSecret\(form\);\s*if \(\s*typeof provided !== 'string' \|\|\s*!safeEquals\(provided, env\.CONNECT_SECRET\)/);
  assert.match(handler, /if \(missingSecret\) return missingSecret/);
  const sourceForm = source.split('function renderConnectForm(')[1]?.split('async function handleAuthorize(')[0];
  assert.ok(sourceForm);
  assert.match(sourceForm, /name="approve_client" value="yes" required/);
  assert.match(sourceForm, /const clientId = escapeHtml\(params\.get\('client_id'\) \?\? ''\)/);
  assert.match(sourceForm, /const requestedScope = escapeHtml\(params\.get\('scope'\) \?\? ''\)/);
  assert.doesNotMatch(sourceForm, /\.slice\(0, 240\)/);
  assert.match(sourceForm, /'cache-control': 'no-store'/);
  assert.match(sourceForm, /'referrer-policy': 'no-referrer'/);
});

test('OAuth approval shows a complete, escaped redirect plus its parsed authority', () => {
  const source = readFileSync('src/index.ts', 'utf8');
  const sourceForm = source.split('function renderConnectForm(')[1]?.split('async function handleAuthorize(')[0];
  assert.ok(sourceForm);
  assert.match(sourceForm, /const redirectTarget = escapeHtml\(redirectUri\)/);
  assert.doesNotMatch(sourceForm, /redirectUri\.slice\(|redirectTarget\.slice\(/);
  assert.match(sourceForm, /oauthRedirectAuthority\(redirectUri\)/);
  assert.match(sourceForm, /Redirect destination \(unverified\): <code>\$\{redirectTarget\}<\/code>/);
  assert.match(sourceForm, /Parsed redirect authority \(unverified\): <code>\$\{escapeHtml\(redirectAuthority\)\}<\/code>/);
  assert.doesNotMatch(sourceForm, /href="\$\{redirectTarget\}"/);
});

test('redirect authority reveals the actual recipient behind long paths, userinfo and IDNs', () => {
  const deceptive = `https://trusted.example@receiver.evil.example/${'x'.repeat(350)}`;
  assert.equal(oauthRedirectAuthority(deceptive), 'https://receiver.evil.example');
  assert.equal(oauthRedirectAuthority('https://example.org:8443/callback'), 'https://example.org:8443');
  assert.equal(oauthRedirectAuthority('https://b\u00fccher.example/cb'), 'https://xn--bcher-kva.example');
  assert.equal(oauthRedirectAuthority('native-app:/callback'), null);
  assert.equal(oauthRedirectAuthority('not a URL'), null);
});

test('OAuth completion returns a fresh no-store document for an approved HTTP callback', async () => {
  for (const target of [
    'http://127.0.0.1:6276/oauth/callback?code=example-code&state=example-state',
    'https://client.example/callback?code=example-code&state=%22%3Cscript%3E',
  ]) {
    const response = oauthCompletionResponse(target);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('location'), null);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(response.headers.get('content-security-policy'), "default-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'");
    const body = await response.text();
    const escaped = new URL(target).href.replace(/&/g, '&amp;');
    assert.ok(body.includes(`<meta http-equiv="refresh" content="0;url=${escaped}">`));
    assert.ok(body.includes(`<a href="${escaped}" rel="noreferrer">`));
    assert.doesNotMatch(body, /<form|<script|connect_secret/);
  }
});

test('native application completion preserves redirect semantics with private response headers', async () => {
  for (const target of [
    'native-app:/callback?code=example-code&state=example-state',
    'com.example.client://oauth/callback?code=a%2Bb&state=%22%3C',
    'native-app:/callback path?code=example-code&state=example-state',
  ]) {
    const response = oauthCompletionResponse(target);
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), Response.redirect(target, 302).headers.get('location'));
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(await response.text(), '');
  }
});

test('hosted consent keeps the same-origin form CSP and completes only after OAuth validation', () => {
  const source = readFileSync('src/index.ts', 'utf8');
  const handler = source.split('async function handleAuthorize(')[1]?.split('function configuredOAuthResource(')[0];
  assert.ok(handler);
  const grant = handler.indexOf('env.OAUTH_PROVIDER.completeAuthorization(');
  const completion = handler.indexOf('oauthCompletionResponse(redirectTo)');
  assert.ok(grant >= 0 && completion > grant);
  assert.match(source, /form-action 'self'; base-uri 'none'/);
});
