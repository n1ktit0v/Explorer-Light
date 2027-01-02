import assert from 'node:assert/strict';
import test from 'node:test';
import { isJsonNavigationApiProbe } from '../src/request-guard.js';

function headers(accept, site, mode, dest) {
  return {
    accept,
    'sec-fetch-site': site,
    'sec-fetch-mode': mode,
    'sec-fetch-dest': dest
  };
}

test('JSON navigation guard matches only the reported API probes', () => {
  const probe = headers('application/json', 'none', 'navigate', 'document');
  assert.equal(isJsonNavigationApiProbe(probe, '/api/v1/status'), true);
  assert.equal(isJsonNavigationApiProbe(probe, '/api/block/0000000016481ac1'), true);
  assert.equal(isJsonNavigationApiProbe(probe, '/api/tx/af839cad2cbf2883'), true);
  assert.equal(isJsonNavigationApiProbe(headers('APPLICATION/JSON', 'NONE', 'NAVIGATE', 'DOCUMENT'), '/api/v1/status'), true);
});

test('JSON navigation guard preserves browsers and ordinary API clients', () => {
  const json = headers('application/json', 'none', 'navigate', 'document');
  assert.equal(isJsonNavigationApiProbe(json, '/api/v1/status/extra'), false);
  assert.equal(isJsonNavigationApiProbe(json, '/api/getblockcount'), false);
  assert.equal(isJsonNavigationApiProbe(json, '/api/transactions'), false);
  assert.equal(isJsonNavigationApiProbe(headers('text/html,application/xhtml+xml', 'none', 'navigate', 'document'), '/api/v1/status'), false);
  assert.equal(isJsonNavigationApiProbe(headers('application/json', 'same-origin', 'cors', 'empty'), '/api/v1/status'), false);
  assert.equal(isJsonNavigationApiProbe(headers('application/json', 'none', 'cors', 'empty'), '/api/v1/status'), false);
  assert.equal(isJsonNavigationApiProbe(headers('application/json, text/plain, */*', 'none', 'navigate', 'document'), '/api/v1/status'), false);
  assert.equal(isJsonNavigationApiProbe({}, '/api/v1/status'), false);
});
