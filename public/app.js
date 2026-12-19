const state = {
  view: 'all', // all | favorites | whatsapp | web
  tag: '',
  q: '',
  sort: 'newest',
  phrases: [],
  tags: [],
  config: null,
  stats: null,
  currentRandom: null,
  dashboardPassword: localStorage.getItem('fraseszap_pass') || '',
};

// ================= HELPERS =================
function $(id) {
  return document.getElementById(id);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatWhatsAppMarkdown(text) {
  let html = escapeHtml(text);
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  html = html.replace(/\*([^*]+)\*/g, '<strong>$1</strong>');
  html = html.replace(/_([^_]+)_/g, '<em>$1</em>');
  return html.replace(/\n/g, '<br>');
}

function formatDate(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(d);
  } catch {
    return iso;
  }
}

function showToast(message) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  $('toastContainer').appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

async function copyText(text, successMsg = 'Copiado para a área de transferência!') {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    showToast(successMsg);
  }
}

async function apiFetch(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (state.dashboardPassword) {
    headers['X-Dashboard-Password'] = state.dashboardPassword;
  }
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    $('authOverlay').classList.remove('hidden');
    throw new Error(data.error || 'Não autorizado');
  }
  if (!res.ok) {
    throw new Error(data.error || `Erro HTTP ${res.status}`);
  }
  return data;
}

// ================= THEME =================
function initTheme() {
  const saved = localStorage.getItem('fraseszap_theme') || 'light';
  document.documentElement.setAttribute('data-theme', saved);
  $('themeToggleBtn').textContent = saved === 'dark' ? '☀️' : '🌙';
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme') || 'light';
  const next = current === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('fraseszap_theme', next);
  $('themeToggleBtn').textContent = next === 'dark' ? '☀️' : '🌙';
}

// ================= DATA LOADING =================
async function loadAll() {
  try {
    const [statusRes, tagsRes] = await Promise.all([
      apiFetch('/api/status'),
      apiFetch('/api/tags'),
    ]);
    state.config = statusRes.config;
    state.stats = statusRes.stats;
    state.tags = tagsRes.tags || [];

    renderStatusAndStats();
    renderTags();
    await loadPhrases();
  } catch (err) {
    console.error(err);
  }
}

async function loadPhrases() {
  const params = new URLSearchParams();
  if (state.q.trim()) params.set('q', state.q.trim());
  if (state.tag) params.set('tag', state.tag);
  if (state.view === 'favorites') params.set('favorite', '1');
  if (state.view === 'web') params.set('source', 'web');
  if (state.sort) params.set('sort', state.sort);

  const res = await apiFetch(`/api/phrases?${params.toString()}`);
  let list = res.phrases || [];
  if (state.view === 'whatsapp') {
    list = list.filter((p) => p.source === 'whatsapp' || p.source === 'simulator');
  }
  state.phrases = list;
  renderPhrases();
  renderActiveFilters();
}

// ================= RENDERING =================
function renderStatusAndStats() {
  const s = state.stats || { total: 0, today: 0, favorites: 0, tags: 0, whatsapp: 0, web: 0 };
  $('statTotal').textContent = s.total;
  $('statToday').textContent = s.today;
  $('statFav').textContent = s.favorites;
  $('statTags').textContent = s.tags;

  $('navCountAll').textContent = s.total;
  $('navCountFav').textContent = s.favorites;
  $('navCountWa').textContent = s.whatsapp;
  $('navCountWeb').textContent = s.web;
  $('tagsTotalBadge').textContent = s.tags;

  const cfg = state.config;
  if (!cfg) return;

  const dot = $('apiStatusDot');
  const title = $('apiStatusTitle');
  const desc = $('apiStatusDesc');

  if (cfg.whatsappConfigured) {
    dot.classList.add('connected');
    title.textContent = 'API Oficial Conectada';
    desc.textContent = 'Webhook pronto para receber e responder frases pelo WhatsApp.';
  } else {
    dot.classList.remove('connected');
    title.textContent = 'Modo Local (Offline)';
    desc.textContent = 'Use o simulador agora ou configure o .env com a API da Meta.';
  }

  // Atualiza modal de configuração
  const webhookUrl = `${window.location.origin}${cfg.webhookPath}`;
  $('webhookUrlDisplay').textContent = webhookUrl;
  $('verifyTokenDisplay').textContent = cfg.verifyToken;

  const checks = [
    { ok: true, label: `Verify Token (${cfg.verifyToken})` },
    { ok: cfg.hasToken, label: 'WHATSAPP_TOKEN (Token Meta)' },
    { ok: cfg.hasPhoneNumberId, label: 'WHATSAPP_PHONE_NUMBER_ID' },
    { ok: cfg.hasAppSecret, label: 'WHATSAPP_APP_SECRET (Opcional)' },
  ];

  $('envChecklist').innerHTML = checks
    .map(
      (c) => `
      <div class="check-item">
        <span>${c.ok ? '✅' : '⚪'}</span>
        <span>${escapeHtml(c.label)}</span>
      </div>`
    )
    .join('');
}

function renderTags() {
  const container = $('sidebarTags');
  if (!state.tags.length) {
    container.innerHTML =
      '<p class="empty-tags">Envie uma frase com <code>#tag</code> para organizar automaticamente.</p>';
    return;
  }

  container.innerHTML = state.tags
    .map(
      (t) => `
      <button class="tag-chip ${state.tag === t.name ? 'active' : ''}" data-tag="${escapeHtml(t.name)}">
        #${escapeHtml(t.name)} <span>${t.count}</span>
      </button>`
    )
    .join('');

  container.querySelectorAll('.tag-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const clicked = btn.dataset.tag;
      state.tag = state.tag === clicked ? '' : clicked;
      renderTags();
      loadPhrases();
      closeMobileSidebar();
    });
  });
}

function renderActiveFilters() {
  const parts = [];
  if (state.view === 'favorites') parts.push('Coleção: Favoritas');
  if (state.view === 'whatsapp') parts.push('Coleção: Via WhatsApp');
  if (state.view === 'web') parts.push('Coleção: Criadas na Web');
  if (state.tag) parts.push(`Tag: #${state.tag}`);
  if (state.q.trim()) parts.push(`Busca: "${state.q.trim()}"`);

  if (!parts.length) {
    $('activeFiltersBar').classList.add('hidden');
  } else {
    $('activeFiltersText').textContent = `Filtrando por: ${parts.join(' • ')}`;
    $('activeFiltersBar').classList.remove('hidden');
  }
}

function sourceBadge(source) {
  if (source === 'whatsapp') return '<span class="source-pill whatsapp">WhatsApp</span>';
  if (source === 'simulator') return '<span class="source-pill simulator">Simulador WA</span>';
  return '<span class="source-pill web">Web</span>';
}

function renderPhrases() {
  const grid = $('phrasesGrid');
  const empty = $('emptyState');

  if (!state.phrases.length) {
    grid.innerHTML = '';
    empty.classList.remove('hidden');

    const hasFilter = state.q.trim() || state.tag || state.view !== 'all';
    if (hasFilter) {
      $('emptyStateTitle').textContent = 'Nenhuma frase encontrada';
      $('emptyStateDesc').textContent = 'Tente ajustar sua busca ou limpar os filtros ativos.';
    } else {
      $('emptyStateTitle').textContent = 'Seu cofre de frases está pronto';
      $('emptyStateDesc').innerHTML =
        'Envie qualquer frase pelo WhatsApp (com <code>#tags</code> e <code>— Autor</code>) ou teste agora mesmo no simulador integrado.';
    }
    return;
  }

  empty.classList.add('hidden');
  grid.innerHTML = state.phrases
    .map(
      (p) => `
      <article class="phrase-card" data-id="${p.id}">
        <div class="phrase-top">
          <div class="phrase-meta-left">
            <span class="phrase-id">#${p.id}</span>
            ${sourceBadge(p.source)}
          </div>
          <button
            class="fav-btn ${p.isFavorite ? 'active' : ''}"
            data-action="fav"
            data-id="${p.id}"
            title="${p.isFavorite ? 'Remover dos favoritos' : 'Favoritar frase'}"
          >${p.isFavorite ? '★' : '☆'}</button>
        </div>

        <blockquote class="phrase-quote">“${escapeHtml(p.text)}”</blockquote>

        ${p.author ? `<div class="phrase-author">— ${escapeHtml(p.author)}</div>` : ''}

        ${
          p.tags.length
            ? `<div class="phrase-tags">
                ${p.tags
                  .map(
                    (t) =>
                      `<button class="phrase-tag" data-action="tag" data-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`
                  )
                  .join('')}
              </div>`
            : ''
        }

        <div class="phrase-footer">
          <span class="phrase-date">${formatDate(p.createdAt)}</span>
          <div class="phrase-actions">
            <button class="card-action-btn" data-action="copy" data-id="${p.id}">Copiar</button>
            <button class="card-action-btn" data-action="edit" data-id="${p.id}">Editar</button>
            <button class="card-action-btn danger" data-action="delete" data-id="${p.id}">Excluir</button>
          </div>
        </div>
      </article>`
    )
    .join('');
}

// ================= CARD ACTIONS =================
$('phrasesGrid').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;

  if (action === 'tag') {
    state.tag = btn.dataset.tag;
    renderTags();
    loadPhrases();
    return;
  }

  const id = Number(btn.dataset.id);
  const phrase = state.phrases.find((p) => p.id === id);
  if (!phrase) return;

  if (action === 'copy') {
    const formatted = phrase.author ? `“${phrase.text}” — ${phrase.author}` : phrase.text;
    copyText(formatted, 'Frase copiada!');
  } else if (action === 'fav') {
    try {
      await apiFetch(`/api/phrases/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isFavorite: !phrase.isFavorite }),
      });
      await loadAll();
    } catch (err) {
      showToast(err.message);
    }
  } else if (action === 'edit') {
    openPhraseModal(phrase);
  } else if (action === 'delete') {
    if (!confirm(`Apagar a frase #${id}?`)) return;
    try {
      await apiFetch(`/api/phrases/${id}`, { method: 'DELETE' });
      showToast(`Frase #${id} removida.`);
      await loadAll();
    } catch (err) {
      showToast(err.message);
    }
  }
});

// ================= CREATE / EDIT MODAL =================
function openPhraseModal(phrase = null) {
  $('phraseModalTitle').textContent = phrase ? `Editar Frase #${phrase.id}` : 'Nova Frase';
  $('phraseIdInput').value = phrase ? phrase.id : '';
  $('phraseTextInput').value = phrase ? phrase.text : '';
  $('phraseAuthorInput').value = phrase ? phrase.author : '';
  $('phraseTagsInput').value = phrase ? phrase.tags.join(', ') : '';
  $('phraseFavInput').checked = phrase ? Boolean(phrase.isFavorite) : false;
  $('phraseModal').classList.remove('hidden');
  setTimeout(() => $('phraseTextInput').focus(), 40);
}

$('phraseForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = $('phraseIdInput').value;
  const text = $('phraseTextInput').value.trim();
  const author = $('phraseAuthorInput').value.trim();
  const tagsRaw = $('phraseTagsInput').value.trim();
  const tags = tagsRaw
    ? tagsRaw
        .split(/[,\s]+/)
        .map((t) => t.replace(/^#+/, '').trim())
        .filter(Boolean)
    : [];
  const isFavorite = $('phraseFavInput').checked;

  try {
    if (id) {
      await apiFetch(`/api/phrases/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ text, author, tags, isFavorite }),
      });
      showToast('Frase atualizada!');
    } else {
      await apiFetch('/api/phrases', {
        method: 'POST',
        body: JSON.stringify({ text, author, tags, isFavorite }),
      });
      showToast('Frase salva no cofre!');
    }
    $('phraseModal').classList.add('hidden');
    await loadAll();
  } catch (err) {
    showToast(err.message);
  }
});

// ================= RANDOM SPOTLIGHT =================
async function showRandomPhrase() {
  try {
    const params = state.tag ? `?tag=${encodeURIComponent(state.tag)}` : '';
    const res = await apiFetch(`/api/phrases/random${params}`);
    if (!res.phrase) {
      showToast('Nenhuma frase disponível para sortear ainda.');
      return;
    }
    state.currentRandom = res.phrase;
    const p = res.phrase;
    $('randomModalContent').innerHTML = `
      <blockquote class="spotlight-quote">“${escapeHtml(p.text)}”</blockquote>
      ${p.author ? `<div class="spotlight-author">— ${escapeHtml(p.author)}</div>` : ''}
      ${
        p.tags.length
          ? `<div class="phrase-tags" style="justify-content:center;">
              ${p.tags.map((t) => `<span class="phrase-tag">#${escapeHtml(t)}</span>`).join('')}
            </div>`
          : ''
      }
    `;
    $('randomModal').classList.remove('hidden');
  } catch (err) {
    showToast(err.message);
  }
}

$('randomBtn').addEventListener('click', showRandomPhrase);
$('rerollRandomBtn').addEventListener('click', showRandomPhrase);
$('copyRandomBtn').addEventListener('click', () => {
  const p = state.currentRandom;
  if (!p) return;
  copyText(p.author ? `“${p.text}” — ${p.author}` : p.text, 'Frase copiada!');
});

// ================= WHATSAPP SIMULATOR =================
function openSimulator() {
  $('simDrawer').classList.remove('hidden');
  setTimeout(() => $('simInput').focus(), 40);
}

function appendSimBubble(text, type = 'in') {
  const box = $('simMessages');
  const now = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const div = document.createElement('div');
  div.className = `wa-bubble ${type === 'out' ? 'wa-out' : 'wa-in'}`;
  div.innerHTML = `
    <div class="wa-text">${type === 'out' ? escapeHtml(text) : formatWhatsAppMarkdown(text)}</div>
    <div class="wa-time">${now}</div>
  `;
  box.appendChild(div);
  requestAnimationFrame(() => {
    box.scrollTop = box.scrollHeight;
  });
}

async function sendSimulatedMessage(text) {
  const clean = String(text || '').trim();
  if (!clean) return;
  appendSimBubble(clean, 'out');
  $('simInput').value = '';

  try {
    const res = await apiFetch('/api/simulate', {
      method: 'POST',
      body: JSON.stringify({ text: clean }),
    });
    const reply = res.outcome?.reply || '(Sem resposta automática)';
    appendSimBubble(reply, 'in');
    await loadAll();
  } catch (err) {
    appendSimBubble(`⚠️ Erro: ${err.message}`, 'in');
  }
}

$('simForm').addEventListener('submit', (e) => {
  e.preventDefault();
  sendSimulatedMessage($('simInput').value);
});

document.querySelectorAll('.sim-chips .chip').forEach((chip) => {
  chip.addEventListener('click', () => sendSimulatedMessage(chip.dataset.text));
});

$('openSimSidebarBtn').addEventListener('click', () => {
  openSimulator();
  closeMobileSidebar();
});
$('openSimTopBtn').addEventListener('click', openSimulator);
$('emptyOpenSimBtn').addEventListener('click', openSimulator);
$('closeSimBtn').addEventListener('click', () => $('simDrawer').classList.add('hidden'));

// ================= SETUP MODAL & WEBHOOK LOGS =================
async function loadWebhookLogs() {
  const container = $('webhookLogsList');
  container.innerHTML = '<p class="muted-sm">Carregando logs...</p>';
  try {
    const res = await apiFetch('/api/logs');
    const logs = res.logs || [];
    if (!logs.length) {
      container.innerHTML =
        '<p class="muted-sm">Nenhum evento de webhook registrado ainda. Teste pelo Simulador ou verifique o Webhook na Meta!</p>';
      return;
    }

    const icons = { in: '📥', out: '📤', verify: '✅', error: '❌' };
    container.innerHTML = logs
      .map(
        (log) => `
        <div class="log-item">
          <div class="log-head">
            <span>${icons[log.direction] || '📌'} ${escapeHtml(log.summary)}</span>
            <span class="muted-sm">${formatDate(log.createdAt)}</span>
          </div>
          ${log.payload ? `<pre>${escapeHtml(log.payload)}</pre>` : ''}
        </div>`
      )
      .join('');
  } catch (err) {
    container.innerHTML = `<p class="error-text">${escapeHtml(err.message)}</p>`;
  }
}

function openSetupModal() {
  $('setupModal').classList.remove('hidden');
  loadWebhookLogs();
  closeMobileSidebar();
}

$('openSetupBtn').addEventListener('click', openSetupModal);
$('emptySetupBtn').addEventListener('click', openSetupModal);
$('refreshLogsBtn').addEventListener('click', loadWebhookLogs);

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    const tab = btn.dataset.tab;
    $('tabGuide').classList.toggle('hidden', tab !== 'guide');
    $('tabLogs').classList.toggle('hidden', tab !== 'logs');
    if (tab === 'logs') loadWebhookLogs();
  });
});

$('copyWebhookUrlBtn').addEventListener('click', () =>
  copyText($('webhookUrlDisplay').textContent, 'URL do Webhook copiada!')
);
$('copyVerifyTokenBtn').addEventListener('click', () =>
  copyText($('verifyTokenDisplay').textContent, 'Verify Token copiado!')
);

$('testWhatsappForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const to = $('testPhoneInput').value.trim();
  const out = $('testWhatsappResult');
  out.textContent = 'Enviando via Meta Cloud API...';
  try {
    await apiFetch('/api/whatsapp/test', {
      method: 'POST',
      body: JSON.stringify({ to }),
    });
    out.textContent = '✅ Mensagem de teste enviada! Confira seu WhatsApp.';
  } catch (err) {
    out.textContent = `❌ ${err.message} (Verifique WHATSAPP_TOKEN e WHATSAPP_PHONE_NUMBER_ID no .env).`;
  }
});

// ================= NAVIGATION, SEARCH, EXPORT, MODALS =================
document.querySelectorAll('.nav-item').forEach((item) => {
  item.addEventListener('click', () => {
    document.querySelectorAll('.nav-item').forEach((i) => i.classList.remove('active'));
    item.classList.add('active');
    state.view = item.dataset.view;
    loadPhrases();
    closeMobileSidebar();
  });
});

let searchTimer = null;
$('searchInput').addEventListener('input', (e) => {
  state.q = e.target.value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(loadPhrases, 160);
});

$('sortSelect').addEventListener('change', (e) => {
  state.sort = e.target.value;
  loadPhrases();
});

$('clearFiltersBtn').addEventListener('click', () => {
  state.view = 'all';
  state.tag = '';
  state.q = '';
  $('searchInput').value = '';
  document.querySelectorAll('.nav-item').forEach((i) => {
    i.classList.toggle('active', i.dataset.view === 'all');
  });
  renderTags();
  loadPhrases();
});

$('newPhraseBtn').addEventListener('click', () => openPhraseModal());
$('emptyNewBtn').addEventListener('click', () => openPhraseModal());
$('themeToggleBtn').addEventListener('click', toggleTheme);

// Export dropdown
$('exportBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  $('exportMenu').classList.toggle('hidden');
});

document.addEventListener('click', () => $('exportMenu').classList.add('hidden'));

$('exportMenu').querySelectorAll('button').forEach((btn) => {
  btn.addEventListener('click', () => {
    const params = new URLSearchParams({ format: btn.dataset.format });
    if (state.q.trim()) params.set('q', state.q.trim());
    if (state.tag) params.set('tag', state.tag);
    if (state.view === 'favorites') params.set('favorite', '1');
    if (state.dashboardPassword) params.set('password', state.dashboardPassword);
    window.location.href = `/api/export?${params.toString()}`;
  });
});

// Close modals
document.querySelectorAll('.close-modal').forEach((btn) => {
  btn.addEventListener('click', () => $(btn.dataset.close).classList.add('hidden'));
});

document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop && backdrop.id !== 'authOverlay') {
      backdrop.classList.add('hidden');
    }
  });
});

// Mobile sidebar
function closeMobileSidebar() {
  $('sidebar').classList.remove('open');
}
$('openSidebarBtn').addEventListener('click', () => $('sidebar').classList.add('open'));
$('closeSidebarBtn').addEventListener('click', closeMobileSidebar);

// Dashboard Password Auth
$('authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pass = $('authPasswordInput').value;
  state.dashboardPassword = pass;
  try {
    const check = await fetch('/api/auth/check', {
      headers: { 'X-Dashboard-Password': pass },
    }).then((r) => r.json());
    if (check.authorized) {
      localStorage.setItem('fraseszap_pass', pass);
      $('authOverlay').classList.add('hidden');
      $('authError').classList.add('hidden');
      loadAll();
    } else {
      $('authError').textContent = 'Senha incorreta.';
      $('authError').classList.remove('hidden');
    }
  } catch {
    $('authError').textContent = 'Erro ao validar senha.';
    $('authError').classList.remove('hidden');
  }
});

// ================= BOOT =================
async function boot() {
  initTheme();
  try {
    const check = await fetch('/api/auth/check', {
      headers: state.dashboardPassword
        ? { 'X-Dashboard-Password': state.dashboardPassword }
        : {},
    }).then((r) => r.json());

    if (check.passwordRequired && !check.authorized) {
      $('authOverlay').classList.remove('hidden');
      return;
    }
    await loadAll();
  } catch (err) {
    showToast('Erro ao conectar ao servidor local.');
  }
}

boot();
