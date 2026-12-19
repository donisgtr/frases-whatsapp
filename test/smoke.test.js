import test from 'node:test';
import assert from 'node:assert/strict';
import { initDatabase } from '../src/db.js';
import { parseCommand, parsePhraseInput } from '../src/parser.js';
import { buildSimulatedMetaPayload } from '../src/whatsapp.js';
import { createAppServer } from '../src/server.js';

initDatabase(':memory:');

const server = createAppServer();
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const BASE = `http://127.0.0.1:${port}`;

test.after(() => {
  server.close();
});

test('parsePhraseInput extrai #tags com acento e autor', () => {
  const parsed = parsePhraseInput(
    '“A persistência é o caminho do êxito.” — Charles Chaplin #motivação #sucesso'
  );
  assert.equal(parsed.text, 'A persistência é o caminho do êxito.');
  assert.equal(parsed.author, 'Charles Chaplin');
  assert.deepEqual(parsed.tags.sort(), ['motivação', 'sucesso']);
});

test('parseCommand reconhece comandos do WhatsApp', () => {
  assert.deepEqual(parseCommand('/buscar foco'), { name: 'search', arg: 'foco' });
  assert.deepEqual(parseCommand('/aleatória #livro'), { name: 'random', arg: 'livro' });
  assert.deepEqual(parseCommand('/tags'), { name: 'tags', arg: '' });
  assert.deepEqual(parseCommand('Apenas uma frase normal'), null);
});

test('GET /webhook verifica corretamente o verify_token da Meta', async () => {
  const okRes = await fetch(
    `${BASE}/webhook?hub.mode=subscribe&hub.verify_token=fraseszap_verify_2026&hub.challenge=CHALLENGE_123`
  );
  assert.equal(okRes.status, 200);
  assert.equal(await okRes.text(), 'CHALLENGE_123');

  const badRes = await fetch(
    `${BASE}/webhook?hub.mode=subscribe&hub.verify_token=errado&hub.challenge=CHALLENGE_123`
  );
  assert.equal(badRes.status, 403);
});

test('POST /webhook salva frase enviada no formato oficial da Meta e evita duplicatas', async () => {
  const payload = buildSimulatedMetaPayload({
    text: 'Conhece-te a ti mesmo — Sócrates #filosofia #sabedoria',
    phone: '5511999998888',
    name: 'Tester',
  });

  const res1 = await fetch(`${BASE}/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  assert.equal(res1.status, 200);

  // Reenvio duplicado com mesmo wamid não deve criar segunda frase
  const res2 = await fetch(`${BASE}/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  assert.equal(res2.status, 200);

  const listRes = await fetch(`${BASE}/api/phrases`).then((r) => r.json());
  assert.equal(listRes.phrases.length, 1);
  assert.equal(listRes.phrases[0].text, 'Conhece-te a ti mesmo');
  assert.equal(listRes.phrases[0].author, 'Sócrates');
  assert.deepEqual(listRes.phrases[0].tags.sort(), ['filosofia', 'sabedoria']);
});

test('POST /api/simulate executa comandos /buscar, /aleatoria, /tags e /favoritar', async () => {
  const simSearch = await fetch(`${BASE}/api/simulate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '/buscar Sócrates' }),
  }).then((r) => r.json());
  assert.equal(simSearch.outcome.action, 'command:search');
  assert.match(simSearch.outcome.reply, /Conhece-te a ti mesmo/);

  const simRandom = await fetch(`${BASE}/api/simulate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '/aleatoria #filosofia' }),
  }).then((r) => r.json());
  assert.equal(simRandom.outcome.action, 'command:random');
  assert.match(simRandom.outcome.reply, /Sócrates/);

  const simFav = await fetch(`${BASE}/api/simulate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '/favoritar 1' }),
  }).then((r) => r.json());
  assert.equal(simFav.outcome.phrase.isFavorite, true);

  const simTags = await fetch(`${BASE}/api/simulate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '/tags' }),
  }).then((r) => r.json());
  assert.match(simTags.outcome.reply, /#filosofia/);
});

test('GET /api/export exporta em JSON, CSV, MD e TXT', async () => {
  for (const format of ['json', 'csv', 'md', 'txt']) {
    const res = await fetch(`${BASE}/api/export?format=${format}`);
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.match(body, /Conhece-te a ti mesmo/);
  }
});
