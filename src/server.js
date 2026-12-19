import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getConfig, getPublicStatus, ROOT_DIR } from './env.js';
import {
  addWebhookLog,
  createPhrase,
  deletePhrase,
  getPhraseById,
  getRandomPhrase,
  getStats,
  initDatabase,
  listPhrases,
  listTags,
  listWebhookLogs,
  updatePhrase,
} from './db.js';
import { parsePhraseInput } from './parser.js';
import {
  buildSimulatedMetaPayload,
  processWebhookPayload,
  sendWhatsAppText,
  verifyMetaSignature,
} from './whatsapp.js';

const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': contentType });
  res.end(text);
}

function readRawBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Payload muito grande'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const buf = await readRawBody(req);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw new Error('JSON inválido no corpo da requisição');
  }
}

function isAuthorizedDashboard(req, urlObj) {
  const { dashboardPassword } = getConfig();
  if (!dashboardPassword) return true;
  const headerPass = req.headers['x-dashboard-password'] || '';
  const queryPass = urlObj.searchParams.get('password') || '';
  return headerPass === dashboardPassword || queryPass === dashboardPassword;
}

function formatExport(phrases, format) {
  const fmt = (format || 'txt').toLowerCase();

  if (fmt === 'json') {
    return {
      contentType: 'application/json; charset=utf-8',
      filename: 'frases-whatsapp.json',
      content: JSON.stringify(phrases, null, 2),
    };
  }

  if (fmt === 'csv') {
    const escapeCsv = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;
    const header = ['ID', 'Frase', 'Autor', 'Tags', 'Favorita', 'Origem', 'Criada em'].join(',');
    const lines = phrases.map((p) =>
      [
        p.id,
        escapeCsv(p.text),
        escapeCsv(p.author),
        escapeCsv(p.tags.map((t) => `#${t}`).join(' ')),
        p.isFavorite ? 'Sim' : 'Não',
        p.source,
        p.createdAt,
      ].join(',')
    );
    // BOM UTF-8 para abrir com acentos perfeitos no Excel do Windows
    return {
      contentType: 'text/csv; charset=utf-8',
      filename: 'frases-whatsapp.csv',
      content: '\uFEFF' + [header, ...lines].join('\r\n'),
    };
  }

  if (fmt === 'md') {
    const blocks = phrases.map((p) => {
      const author = p.author ? `\n> — *${p.author}*` : '';
      const tags = p.tags.length ? `\n\n${p.tags.map((t) => `\`#${t}\``).join(' ')}` : '';
      const star = p.isFavorite ? ' ⭐' : '';
      return `### #${p.id}${star}\n\n> ${p.text.replace(/\n/g, '\n> ')}${author}${tags}`;
    });
    return {
      contentType: 'text/markdown; charset=utf-8',
      filename: 'frases-whatsapp.md',
      content: `# Minhas Frases (FrasesZap)\n\nTotal: ${phrases.length}\n\n---\n\n${blocks.join('\n\n---\n\n')}\n`,
    };
  }

  const lines = phrases.map((p) => {
    const author = p.author ? ` — ${p.author}` : '';
    const tags = p.tags.length ? ` [${p.tags.map((t) => `#${t}`).join(' ')}]` : '';
    const star = p.isFavorite ? ' ★' : '';
    return `#${p.id}${star}: "${p.text}"${author}${tags}`;
  });

  return {
    contentType: 'text/plain; charset=utf-8',
    filename: 'frases-whatsapp.txt',
    content: lines.join('\n\n') + '\n',
  };
}

function serveStaticFile(req, res, pathname) {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const resolved = path.resolve(PUBLIC_DIR, `.${safePath}`);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    return sendText(res, 403, 'Acesso negado');
  }

  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    return sendText(res, 404, 'Arquivo não encontrado');
  }

  const ext = path.extname(resolved).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': mime });
  fs.createReadStream(resolved).pipe(res);
}

export function createAppServer() {
  return http.createServer(async (req, res) => {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;
    const method = req.method || 'GET';

    try {
      // ============================================================
      // 1. HEALTH CHECK (útil para Render / Railway / Docker)
      // ============================================================
      if (method === 'GET' && pathname === '/health') {
        return sendJson(res, 200, { ok: true, timestamp: new Date().toISOString() });
      }

      // ============================================================
      // 2. WEBHOOK OFICIAL DO WHATSAPP (Meta Cloud API)
      // ============================================================
      if (pathname === '/webhook') {
        if (method === 'GET') {
          const mode = urlObj.searchParams.get('hub.mode');
          const token = urlObj.searchParams.get('hub.verify_token');
          const challenge = urlObj.searchParams.get('hub.challenge');
          const cfg = getConfig();

          if (mode === 'subscribe' && token === cfg.whatsappVerifyToken) {
            addWebhookLog({
              direction: 'verify',
              summary: 'Webhook verificado com sucesso pela Meta!',
              payload: { mode, challenge },
            });
            return sendText(res, 200, challenge || 'OK');
          }

          addWebhookLog({
            direction: 'error',
            summary: 'Tentativa de verificação de webhook recusada (verify_token inválido)',
            payload: { mode, receivedToken: token ? '***' : '(vazio)' },
          });
          return sendText(res, 403, 'Forbidden');
        }

        if (method === 'POST') {
          const rawBody = await readRawBody(req);
          const signature = req.headers['x-hub-signature-256'];

          if (!verifyMetaSignature(rawBody, signature)) {
            addWebhookLog({
              direction: 'error',
              summary: 'Assinatura X-Hub-Signature-256 inválida',
              payload: { signature: signature || '(ausente)' },
            });
            return sendJson(res, 403, { error: 'Assinatura inválida' });
          }

          let payload = {};
          try {
            payload = JSON.parse(rawBody.toString('utf8') || '{}');
          } catch {
            return sendJson(res, 400, { error: 'JSON inválido' });
          }

          // Processa o payload e responde 200 rapidamente para a Meta
          await processWebhookPayload(payload, { isSimulator: false });
          return sendJson(res, 200, { status: 'received' });
        }

        return sendText(res, 405, 'Method Not Allowed');
      }

      // ============================================================
      // 3. ROTAS DA API DO PAINEL WEB (/api/*)
      // ============================================================
      if (pathname.startsWith('/api/')) {
        // Endpoint público para checar se o painel exige senha
        if (method === 'GET' && pathname === '/api/auth/check') {
          const { dashboardPassword } = getConfig();
          return sendJson(res, 200, {
            passwordRequired: Boolean(dashboardPassword),
            authorized: isAuthorizedDashboard(req, urlObj),
          });
        }

        if (!isAuthorizedDashboard(req, urlObj)) {
          return sendJson(res, 401, { error: 'Senha do painel obrigatória ou incorreta.' });
        }

        // GET /api/status
        if (method === 'GET' && pathname === '/api/status') {
          return sendJson(res, 200, {
            config: getPublicStatus(),
            stats: getStats(),
          });
        }

        // GET /api/phrases
        if (method === 'GET' && pathname === '/api/phrases') {
          const phrases = listPhrases({
            q: urlObj.searchParams.get('q') || '',
            tag: urlObj.searchParams.get('tag') || '',
            favorite: urlObj.searchParams.get('favorite') === '1',
            source: urlObj.searchParams.get('source') || '',
            sort: urlObj.searchParams.get('sort') || 'newest',
            limit: Number(urlObj.searchParams.get('limit') || 300),
          });
          return sendJson(res, 200, { phrases });
        }

        // GET /api/phrases/random
        if (method === 'GET' && pathname === '/api/phrases/random') {
          const tag = urlObj.searchParams.get('tag') || '';
          const phrase = getRandomPhrase({ tag });
          return sendJson(res, 200, { phrase });
        }

        // POST /api/phrases
        if (method === 'POST' && pathname === '/api/phrases') {
          const body = await readJsonBody(req);
          const parsed = parsePhraseInput(body.text, body.author, body.tags);
          const { phrase } = createPhrase({
            text: parsed.text,
            rawText: parsed.rawText,
            author: parsed.author,
            tags: parsed.tags,
            source: 'web',
            isFavorite: Boolean(body.isFavorite),
          });
          return sendJson(res, 201, { phrase });
        }

        // PATCH / DELETE / GET /api/phrases/:id
        const phraseMatch = pathname.match(/^\/api\/phrases\/(\d+)$/);
        if (phraseMatch) {
          const id = Number(phraseMatch[1]);

          if (method === 'GET') {
            const phrase = getPhraseById(id);
            if (!phrase) return sendJson(res, 404, { error: 'Frase não encontrada' });
            return sendJson(res, 200, { phrase });
          }

          if (method === 'PATCH') {
            const body = await readJsonBody(req);
            const patch = {};
            if (body.text !== undefined) {
              const parsed = parsePhraseInput(body.text, body.author, body.tags);
              patch.text = parsed.text;
              patch.author = body.author !== undefined ? body.author : parsed.author;
              if (body.tags !== undefined) {
                patch.tags = parsed.tags;
              }
            } else {
              if (body.author !== undefined) patch.author = body.author;
              if (body.tags !== undefined) patch.tags = body.tags;
            }
            if (body.isFavorite !== undefined) patch.isFavorite = Boolean(body.isFavorite);

            const updated = updatePhrase(id, patch);
            if (!updated) return sendJson(res, 404, { error: 'Frase não encontrada' });
            return sendJson(res, 200, { phrase: updated });
          }

          if (method === 'DELETE') {
            const deleted = deletePhrase(id);
            if (!deleted) return sendJson(res, 404, { error: 'Frase não encontrada' });
            return sendJson(res, 200, { deleted });
          }
        }

        // GET /api/tags
        if (method === 'GET' && pathname === '/api/tags') {
          return sendJson(res, 200, { tags: listTags() });
        }

        // GET /api/logs
        if (method === 'GET' && pathname === '/api/logs') {
          return sendJson(res, 200, { logs: listWebhookLogs(40) });
        }

        // POST /api/simulate — Simula uma mensagem real da API Oficial da Meta
        if (method === 'POST' && pathname === '/api/simulate') {
          const body = await readJsonBody(req);
          const text = String(body.text || '').trim();
          if (!text) {
            return sendJson(res, 400, { error: 'Digite uma mensagem ou comando para simular.' });
          }
          const webhookPayload = buildSimulatedMetaPayload({
            text,
            phone: body.phone || '5511999998888',
            name: body.name || 'Você',
          });
          const outcomes = await processWebhookPayload(webhookPayload, { isSimulator: true });
          const first = outcomes[0] || { action: 'none', reply: null };
          return sendJson(res, 200, {
            outcome: first,
            webhookPayload,
          });
        }

        // POST /api/whatsapp/test — Envia uma mensagem de teste real via Meta Cloud API
        if (method === 'POST' && pathname === '/api/whatsapp/test') {
          const body = await readJsonBody(req);
          const to = String(body.to || '').replace(/\D/g, '');
          if (!to) {
            return sendJson(res, 400, {
              error: 'Informe o número de destino com DDI e DDD (ex: 5511999998888).',
            });
          }
          const result = await sendWhatsAppText(
            to,
            '✅ Conexão com o *FrasesZap* testada com sucesso! Agora é só enviar qualquer frase por aqui para salvar.'
          );
          return sendJson(res, result.sent ? 200 : 400, result);
        }

        // GET /api/export?format=txt|md|csv|json
        if (method === 'GET' && pathname === '/api/export') {
          const format = urlObj.searchParams.get('format') || 'txt';
          const phrases = listPhrases({
            q: urlObj.searchParams.get('q') || '',
            tag: urlObj.searchParams.get('tag') || '',
            favorite: urlObj.searchParams.get('favorite') === '1',
            source: urlObj.searchParams.get('source') || '',
            limit: 1000,
          });
          const exported = formatExport(phrases, format);
          res.writeHead(200, {
            'Content-Type': exported.contentType,
            'Content-Disposition': `attachment; filename="${exported.filename}"`,
          });
          return res.end(exported.content);
        }

        return sendJson(res, 404, { error: 'Rota da API não encontrada' });
      }

      // ============================================================
      // 4. ARQUIVOS ESTÁTICOS DO PAINEL WEB
      // ============================================================
      if (method === 'GET') {
        return serveStaticFile(req, res, pathname);
      }

      return sendText(res, 405, 'Method Not Allowed');
    } catch (err) {
      console.error('[Erro]', err);
      return sendJson(res, 500, { error: err.message || 'Erro interno no servidor' });
    }
  });
}

// Inicia o servidor automaticamente quando executado diretamente
const isMainModule =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  const cfg = getConfig();
  initDatabase(cfg.dbPath);

  const server = createAppServer();
  server.listen(cfg.port, '0.0.0.0', () => {
    console.log('');
    console.log('======================================================');
    console.log(`  FrasesZap rodando em: http://localhost:${cfg.port}`);
    console.log(`  Webhook Meta Oficial: http://localhost:${cfg.port}/webhook`);
    console.log(`  Banco SQLite:         ${cfg.dbPath}`);
    console.log(
      `  API WhatsApp:         ${
        cfg.whatsappToken && cfg.whatsappPhoneNumberId
          ? 'Configurada (pronta para responder no WhatsApp)'
          : 'Modo local (configure .env para conectar na Meta)'
      }`
    );
    console.log('======================================================');
    console.log('');
  });
}
