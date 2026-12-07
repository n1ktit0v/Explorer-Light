import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const logoPath = '/42-coin-logo.png?v=42png1';
const pages = ['public/index.html', 'public/info.html'];

for (const page of pages) {
  test(`${page} references the served 42-coin logo asset`, async () => {
    const html = await readFile(new URL(`../${page}`, import.meta.url), 'utf8');
    const matches = html.split(logoPath).length - 1;
    assert.ok(matches >= 4, `${page} should reference logo for favicon, touch icon, header, and footer`);
  });
}

test('server whitelists the 42-coin logo PNG', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(server.includes("['/42-coin-logo.png', ['42-coin-logo.png', 'image/png']]"));
});

test('42-coin logo file is a PNG', async () => {
  const logo = await readFile(new URL('../public/42-coin-logo.png', import.meta.url));
  assert.equal(logo.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(logo.subarray(-12).toString('hex'), '0000000049454e44ae426082');
});
