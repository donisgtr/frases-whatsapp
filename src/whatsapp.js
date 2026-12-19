import crypto from 'node:crypto';
import { getConfig } from './env.js';
import {
  addWebhookLog,
  createPhrase,
  deletePhrase,
  getPhraseById,
  getRandomPhrase,
  listPhrases,
  listTags,
  updatePhrase,
} from './db.js';
import { parseCommand, parsePhraseInput } from './parser.js';

/**
 * Valida a assinatura HMAC-SHA256 enviada pela Meta no header X-Hub-Signature-256.
 */
export function verifyMetaSignature(rawBodyBuffer, signatureHeader) {
  const { whatsappAppSecret } = getConfig();
  if (!whatsappAppSecret) return true;
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) return false;

  const expected =
    'sha256=' +
    crypto.createHmac('sha256', whatsappAppSecret).update(rawBodyBuffer).digest('hex');

  const expectedBuf = Buffer.from(expected, 'utf8');
  const receivedBuf = Buffer.from(signatureHeader, 'utf8');
  if (expectedBuf.length !== receivedBuf.length) return false;

  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

/**
 * Envia mensagem de texto de volta usando a API Oficial do WhatsApp (Meta Cloud API).
 */
export async function sendWhatsAppText(to, bodyText) {
  const cfg = getConfig();
  if (!cfg.whatsappToken || !cfg.whatsappPhoneNumberId) {
    return { sent: false, reason: 'not_configured' };
  }

  const endpoint = `https://graph.facebook.com/${cfg.whatsappApiVersion}/${cfg.whatsappPhoneNumberId}/messages`;
  const payload = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: String(to).replace(/\D/g, ''),
    type: 'text',
    text: {
      preview_url: false,
      body: String(bodyText).slice(0, 4096),
    },
  };

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.whatsappToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      addWebhookLog({
        direction: 'error',
        summary: `Erro ao enviar resposta WhatsApp (${response.status})`,
        payload: data,
      });
      return { sent: false, status: response.status, error: data };
    }

    addWebhookLog({
      direction: 'out',
      summary: `Resposta enviada para ${to}`,
      payload: { to, body: bodyText, metaResponse: data },
    });
    return { sent: true, data };
  } catch (err) {
    addWebhookLog({
      direction: 'error',
      summary: `Falha de rede na API da Meta: ${err.message}`,
      payload: { to, error: err.message },
    });
    return { sent: false, error: err.message };
  }
}

/**
 * Marca uma mensagem recebida como lida no WhatsApp (melhor experiência para o usuário).
 */
export async function markMessageAsRead(messageId) {
  const cfg = getConfig();
  if (!cfg.whatsappToken || !cfg.whatsappPhoneNumberId || !messageId) return;

  const endpoint = `https://graph.facebook.com/${cfg.whatsappApiVersion}/${cfg.whatsappPhoneNumberId}/messages`;
  try {
    await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.whatsappToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        status: 'read',
        message_id: messageId,
      }),
    });
  } catch {
    // Não bloqueia o fluxo se falhar o recibo de leitura
  }
}

function formatPhraseForWhatsApp(p) {
  const authorPart = p.author ? `\n— _${p.author}_` : '';
  const tagsPart = p.tags.length ? `\n${p.tags.map((t) => `#${t}`).join(' ')}` : '';
  const favIcon = p.isFavorite ? ' ⭐' : '';
  return `*#${p.id}*${favIcon}\n“${p.text}”${authorPart}${tagsPart}`;
}

/**
 * Processa o texto de uma mensagem recebida (comando ou nova frase).
 */
export function handleIncomingText({
  text,
  from = '',
  senderName = '',
  waMessageId = null,
  source = 'whatsapp',
}) {
  const command = parseCommand(text);

  if (command) {
    switch (command.name) {
      case 'help': {
        const reply = [
          '📚 *FrasesZap — Comandos disponíveis*',
          '',
          '✍️ *Salvar frase:* envie qualquer texto!',
          '• Use `#tag` para organizar (ex: `#livro #foco`)',
          '• Use `— Autor` no final para atribuir autor',
          '',
          '🔎 `/buscar <termo>` — procura nas suas frases',
          '🎲 `/aleatoria` ou `/aleatoria #tag` — sorteia uma frase',
          '🏷️ `/tags` — lista todas as suas tags',
          '🕒 `/ultimas` — mostra as 5 últimas frases',
          '⭐ `/favoritas` — mostra suas frases favoritas',
          '⭐ `/favoritar <id>` — marca/desmarca favorita',
          '🗑️ `/apagar <id>` — exclui uma frase pelo número',
        ].join('\n');
        return { action: 'command:help', reply };
      }

      case 'search': {
        if (!command.arg) {
          return {
            action: 'command:search',
            reply: '🔎 Use: `/buscar palavra` ou `/buscar #tag`',
          };
        }
        const isTagQuery = command.arg.startsWith('#');
        const matches = isTagQuery
          ? listPhrases({ tag: command.arg.slice(1), limit: 5 })
          : listPhrases({ q: command.arg, limit: 5 });

        if (!matches.length) {
          return {
            action: 'command:search',
            reply: `😕 Nenhuma frase encontrada para *"${command.arg}"*.`,
          };
        }
        const list = matches.map(formatPhraseForWhatsApp).join('\n\n');
        return {
          action: 'command:search',
          reply: `🔎 *Resultados para "${command.arg}"* (${matches.length}):\n\n${list}`,
          phrases: matches,
        };
      }

      case 'random': {
        const chosen = getRandomPhrase({ tag: command.arg });
        if (!chosen) {
          return {
            action: 'command:random',
            reply: command.arg
              ? `🎲 Nenhuma frase encontrada com a tag *#${command.arg}*.`
              : '🎲 Você ainda não salvou nenhuma frase! Envie qualquer texto para começar.',
          };
        }
        return {
          action: 'command:random',
          reply: `🎲 *Frase sorteada:*\n\n${formatPhraseForWhatsApp(chosen)}`,
          phrase: chosen,
        };
      }

      case 'tags': {
        const tags = listTags();
        if (!tags.length) {
          return {
            action: 'command:tags',
            reply: '🏷️ Nenhuma tag criada ainda. Envie uma frase com `#exemplo` para começar!',
          };
        }
        const lines = tags.slice(0, 25).map((t) => `• *#${t.name}* (${t.count})`);
        return {
          action: 'command:tags',
          reply: `🏷️ *Suas tags (${tags.length}):*\n\n${lines.join('\n')}`,
        };
      }

      case 'recent': {
        const limit = Math.min(Math.max(Number(command.arg) || 5, 1), 10);
        const recent = listPhrases({ limit, sort: 'newest' });
        if (!recent.length) {
          return {
            action: 'command:recent',
            reply: '🕒 Seu cofre está vazio. Envie qualquer texto para salvar sua primeira frase!',
          };
        }
        return {
          action: 'command:recent',
          reply: `🕒 *Últimas ${recent.length} frases:*\n\n${recent
            .map(formatPhraseForWhatsApp)
            .join('\n\n')}`,
          phrases: recent,
        };
      }

      case 'favorites': {
        const favs = listPhrases({ favorite: true, limit: 8 });
        if (!favs.length) {
          return {
            action: 'command:favorites',
            reply: '⭐ Você ainda não marcou nenhuma frase como favorita. Use `/favoritar <id>` ou marque no painel web!',
          };
        }
        return {
          action: 'command:favorites',
          reply: `⭐ *Suas favoritas (${favs.length}):*\n\n${favs
            .map(formatPhraseForWhatsApp)
            .join('\n\n')}`,
          phrases: favs,
        };
      }

      case 'toggle_favorite': {
        const id = Number(String(command.arg || '').replace(/^#/, ''));
        if (!Number.isInteger(id) || id <= 0) {
          return {
            action: 'command:toggle_favorite',
            reply: '⭐ Informe o número da frase. Exemplo: `/favoritar 3`',
          };
        }
        const existing = getPhraseById(id);
        if (!existing) {
          return {
            action: 'command:toggle_favorite',
            reply: `😕 Frase *#${id}* não encontrada.`,
          };
        }
        const updated = updatePhrase(id, { isFavorite: !existing.isFavorite });
        return {
          action: 'command:toggle_favorite',
          reply: updated.isFavorite
            ? `⭐ Frase *#${id}* adicionada às favoritas!`
            : `☆ Frase *#${id}* removida das favoritas.`,
          phrase: updated,
        };
      }

      case 'delete': {
        const id = Number(String(command.arg || '').replace(/^#/, ''));
        if (!Number.isInteger(id) || id <= 0) {
          return {
            action: 'command:delete',
            reply: '🗑️ Informe o número da frase para apagar. Exemplo: `/apagar 5`',
          };
        }
        const deleted = deletePhrase(id);
        if (!deleted) {
          return {
            action: 'command:delete',
            reply: `😕 Frase *#${id}* não encontrada.`,
          };
        }
        return {
          action: 'command:delete',
          reply: `🗑️ Frase *#${id}* apagada com sucesso.`,
          deletedId: id,
        };
      }

      default:
        return {
          action: 'command:unknown',
          reply: `❓ Comando *${command.rawCommand}* não reconhecido. Envie \`/ajuda\` para ver todos os comandos.`,
        };
    }
  }

  // Caso não seja comando: salva a frase!
  const parsed = parsePhraseInput(text);
  const { phrase, duplicate } = createPhrase({
    text: parsed.text,
    rawText: parsed.rawText,
    author: parsed.author,
    tags: parsed.tags,
    source,
    senderPhone: from,
    senderName,
    waMessageId,
  });

  if (duplicate) {
    return {
      action: 'duplicate',
      reply: null,
      phrase,
    };
  }

  const extras = [];
  if (phrase.author) extras.push(`✍️ Autor: _${phrase.author}_`);
  if (phrase.tags.length) extras.push(`🏷️ Tags: ${phrase.tags.map((t) => `#${t}`).join(' ')}`);

  const reply = [
    `✅ *Frase #${phrase.id} salva!*`,
    `“${phrase.text}”`,
    ...(extras.length ? ['', ...extras] : []),
  ].join('\n');

  return {
    action: 'saved',
    reply,
    phrase,
  };
}

/**
 * Extrai o texto utilizável de um objeto `message` da API Oficial da Meta.
 */
function extractMessageText(msg) {
  if (!msg || typeof msg !== 'object') return null;
  if (msg.type === 'text' && msg.text?.body) return msg.text.body;
  if (msg.type === 'image' && msg.image?.caption) return msg.image.caption;
  if (msg.type === 'video' && msg.video?.caption) return msg.video.caption;
  if (msg.type === 'document' && msg.document?.caption) return msg.document.caption;
  if (msg.type === 'button' && msg.button?.text) return msg.button.text;
  if (msg.type === 'interactive') {
    return (
      msg.interactive?.button_reply?.title ||
      msg.interactive?.list_reply?.title ||
      null
    );
  }
  return null;
}

/**
 * Processa um payload completo de Webhook da API Oficial do WhatsApp (Meta Cloud API).
 */
export async function processWebhookPayload(payload, { isSimulator = false } = {}) {
  const cfg = getConfig();
  const results = [];

  if (!payload || !Array.isArray(payload.entry)) {
    return results;
  }

  for (const entry of payload.entry) {
    const changes = Array.isArray(entry.changes) ? entry.changes : [];
    for (const change of changes) {
      const value = change?.value;
      if (!value) continue;

      const messages = Array.isArray(value.messages) ? value.messages : [];
      if (!messages.length) continue;

      const contacts = Array.isArray(value.contacts) ? value.contacts : [];
      const contactByWaId = new Map(
        contacts.map((c) => [String(c.wa_id || '').replace(/\D/g, ''), c.profile?.name || ''])
      );

      for (const msg of messages) {
        const fromDigits = String(msg.from || '').replace(/\D/g, '');
        const senderName = contactByWaId.get(fromDigits) || '';
        const waMessageId = msg.id || null;

        // Verifica lista de números autorizados (se configurada)
        if (
          !isSimulator &&
          cfg.allowedPhoneNumbers.length > 0 &&
          !cfg.allowedPhoneNumbers.includes(fromDigits)
        ) {
          addWebhookLog({
            direction: 'in',
            summary: `Mensagem ignorada de número não autorizado (${fromDigits})`,
            payload: msg,
          });
          results.push({ action: 'unauthorized', from: fromDigits, reply: null });
          continue;
        }

        const text = extractMessageText(msg);
        if (!text || !text.trim()) {
          const unsupportedReply =
            '📝 Por enquanto eu salvo *mensagens de texto* (ou legendas de imagem/documento). Envie sua frase em texto!';
          if (!isSimulator) {
            await sendWhatsAppText(fromDigits, unsupportedReply);
          }
          results.push({
            action: 'unsupported_type',
            type: msg.type,
            reply: unsupportedReply,
          });
          continue;
        }

        addWebhookLog({
          direction: 'in',
          summary: `${isSimulator ? '[Simulador] ' : ''}Mensagem de ${senderName || fromDigits || 'usuário'}: "${text.slice(0, 60)}"`,
          payload: msg,
        });

        const outcome = handleIncomingText({
          text,
          from: fromDigits,
          senderName,
          waMessageId,
          source: isSimulator ? 'simulator' : 'whatsapp',
        });

        if (!isSimulator && outcome.reply) {
          await markMessageAsRead(waMessageId);
          await sendWhatsAppText(fromDigits, outcome.reply);
        }

        results.push(outcome);
      }
    }
  }

  return results;
}

/**
 * Monta um payload idêntico ao da Meta Cloud API para o simulador integrado.
 */
export function buildSimulatedMetaPayload({ text, phone = '5511999998888', name = 'Você' }) {
  const id = `wamid.sim_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'SIMULATED_WABA_ID',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '5511900000000',
                phone_number_id: 'SIMULATED_PHONE_ID',
              },
              contacts: [
                {
                  profile: { name },
                  wa_id: String(phone).replace(/\D/g, ''),
                },
              ],
              messages: [
                {
                  from: String(phone).replace(/\D/g, ''),
                  id,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: 'text',
                  text: { body: text },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}
