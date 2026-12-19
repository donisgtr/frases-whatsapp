/**
 * Parser inteligente de frases, #tags, autor e comandos de WhatsApp.
 */

const HASHTAG_REGEX = /(^|\s)#([\p{L}\p{N}_-]{1,40})/gu;

/**
 * Detecta se a mensagem é um comando do bot (/buscar, /aleatoria, /tags, etc.)
 */
export function parseCommand(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed.startsWith('/')) return null;

  const [cmdRaw, ...restParts] = trimmed.split(/\s+/);
  const cmd = cmdRaw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  const arg = restParts.join(' ').trim();

  switch (cmd) {
    case '/buscar':
    case '/busca':
    case '/b':
    case '/procurar':
      return { name: 'search', arg };

    case '/aleatoria':
    case '/random':
    case '/sortear':
    case '/r':
      return { name: 'random', arg: arg.replace(/^#+/, '').trim() };

    case '/tags':
    case '/categorias':
      return { name: 'tags', arg };

    case '/ultimas':
    case '/recentes':
    case '/u':
      return { name: 'recent', arg };

    case '/favoritas':
    case '/fav':
      return { name: 'favorites', arg };

    case '/favoritar':
      return { name: 'toggle_favorite', arg };

    case '/apagar':
    case '/deletar':
    case '/excluir':
    case '/remover':
      return { name: 'delete', arg };

    case '/ajuda':
    case '/help':
    case '/comandos':
    case '/start':
      return { name: 'help', arg };

    default:
      return { name: 'unknown', rawCommand: cmdRaw, arg };
  }
}

/**
 * Extrai #tags e autor opcional ("Frase" — Autor #tag1 #tag2) mantendo o texto limpo.
 */
export function parsePhraseInput(rawInput, explicitAuthor = '', explicitTags = []) {
  const raw = String(rawInput || '').trim();
  const extractedTags = new Set(
    (Array.isArray(explicitTags) ? explicitTags : [])
      .map((t) => String(t).trim().replace(/^#+/, '').toLowerCase())
      .filter(Boolean)
  );

  // Extrai todas as #tags da mensagem
  let cleaned = raw.replace(HASHTAG_REGEX, (match, prefix, tag) => {
    extractedTags.add(tag.toLowerCase());
    return prefix === '\n' ? '\n' : '';
  });

  // Normaliza espaços múltiplos preservando quebras de linha
  cleaned = cleaned
    .split('\n')
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').trim())
    .filter((line, idx, arr) => line !== '' || (idx > 0 && idx < arr.length - 1))
    .join('\n')
    .trim();

  // Extração opcional de autor: "Frase — Autor" ou "Frase -- Autor"
  let author = String(explicitAuthor || '').trim();
  if (!author) {
    const authorMatch = cleaned.match(/^(.*?)\s*(?:—|–|--)\s*([^\n—–]{2,60})$/s);
    if (authorMatch && authorMatch[1].trim().length >= 4) {
      cleaned = authorMatch[1].trim();
      author = authorMatch[2].trim();
    }
  }

  // Remove aspas externas apenas se a frase inteira estiver envolta nelas
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith('“') && cleaned.endsWith('”'))
  ) {
    const inner = cleaned.slice(1, -1).trim();
    if (inner.length > 0) cleaned = inner;
  }

  // Se o usuário enviou somente tags, preserva o texto original para não perder nada
  if (!cleaned && raw) {
    cleaned = raw;
  }

  return {
    text: cleaned,
    rawText: raw,
    author,
    tags: [...extractedTags],
  };
}
