'use strict';
document.addEventListener('DOMContentLoaded', () => {
  const C = window.PassOnceCrypto, $ = (id) => document.getElementById(id);
  const form = $('create-form'), secretEl = $('secret'), passEl = $('passphrase'), ttlEl = $('ttl'),
        btn = $('create-btn'), errEl = $('create-error'), formCard = $('form-card'), resultCard = $('result-card'),
        linkEl = $('result-link'), expiryEl = $('result-expiry'), copyBtn = $('copy-btn'), newBtn = $('new-btn');
  const showError = (m) => { errEl.textContent = m; errEl.hidden = false; };

  form.addEventListener('submit', async (e) => {
    e.preventDefault(); errEl.hidden = true;
    if (!secretEl.value.trim()) { showError('Bitte ein Geheimnis eingeben.'); return; }
    btn.disabled = true; btn.textContent = 'Wird verschlüsselt …';
    try {
      const { K, payload } = await C.encryptSecret(secretEl.value, passEl.value || '');
      const res = await fetch('/api/secrets', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...payload, ttl: Number(ttlEl.value) }) });
      if (!res.ok) {
        if (res.status === 413) throw new Error('Das Geheimnis ist zu groß.');
        if (res.status === 429) throw new Error('Zu viele Anfragen. Bitte kurz warten.');
        throw new Error('Erstellen fehlgeschlagen. Bitte erneut versuchen.');
      }
      const { id, expires_at } = await res.json();
      linkEl.value = `${location.origin}/s/#${id}.${C.bytesToB64url(K)}`;
      expiryEl.textContent = new Date(expires_at * 1000).toLocaleString('de-DE');
      secretEl.value = ''; passEl.value = ''; formCard.hidden = true; resultCard.hidden = false;
    } catch (err) { showError(err.message || 'Fehler.'); }
    finally { btn.disabled = false; btn.textContent = 'Sicheren Link erstellen'; }
  });

  copyBtn.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(linkEl.value); copyBtn.textContent = '✓ Kopiert'; setTimeout(() => { copyBtn.textContent = 'Kopieren'; }, 2000); }
    catch (_) { linkEl.focus(); linkEl.select(); }
  });
  newBtn.addEventListener('click', () => { resultCard.hidden = true; formCard.hidden = false; });
});
