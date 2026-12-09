const $ = id => document.getElementById(id);
let snapshot, countdown;
const icons = { youtube: '▶', instagram: '◎', threads: '@', tiktok: '♪' };
function notice(text) { $('notice').textContent = text; $('notice').hidden = false; clearTimeout(notice.timer); notice.timer = setTimeout(() => $('notice').hidden = true, 8000); }
async function api(path, options = {}) {
 const res = await fetch(path, { ...options, headers: { 'Content-Type': 'application/json', ...options.headers } });
 const data = await res.json();
 if (!res.ok) { const e = new Error(data.error || 'Request failed'); e.retryAfter = data.retryAfter; throw e; }
 return data;
}
function element(tag, cls, text) { const el = document.createElement(tag); if (cls) el.className = cls; if (text !== undefined) el.textContent = text; return el; }
function action(text, fn, cls = 'connect-button') {
 const button = element('button', cls, text); button.type = 'button';
 button.onclick = async () => { button.disabled = true; try { await fn(); } catch (e) { notice(e.message); } finally { button.disabled = false; } }; return button;
}
async function show() {
 const { authenticated } = await api('/api/session');
 $('login').hidden = authenticated; $('dashboard').hidden = !authenticated;
 if (authenticated) await refresh();
}
async function refresh() {
 snapshot = await api('/api/dashboard');
 $('connected-count').replaceChildren(document.createTextNode(`${snapshot.accounts.filter(a => a.connected).length} `), element('small', '', '/ 4'));
 const deliveries = snapshot.jobs.flatMap(j => Object.values(j.destinations));
 $('queued-count').textContent = deliveries.filter(p => ['queued', 'processing', 'sending'].includes(p.status)).length;
 $('done-count').textContent = deliveries.filter(p => p.status === 'done').length;
 $('accounts').replaceChildren();
 // Preserve compose selections during refresh.
 const selected = [...$('destinations').querySelectorAll('input:checked')].map(e => e.value);
 $('destinations').replaceChildren();
 for (const a of snapshot.accounts) {
   const card = element('article', 'account'), head = element('div', 'account-head');
   head.append(element('span', 'account-icon', icons[a.id]), element('span', `status ${a.connected ? 'connected' : ''}`, a.connected ? 'Connected' : 'Not connected'));
   card.append(head, element('h3', '', a.name), element('p', '', a.configured ? (a.connected ? 'Ready for your next short' : 'Authorize your account') : 'Developer app setup needed'));
   card.append(action(a.connected ? 'Disconnect ↗' : 'Connect account ＋', async () => {
     if (a.connected) {
       if (!confirm(`Disconnect ${a.name}? This removes stored credentials. Revoke the app in platform settings to revoke permission too.`)) return;
       await api(`/api/accounts/${a.id}`, { method: 'DELETE' }); await refresh();
     } else {
       const { url } = await api(`/api/accounts/${a.id}/connect`, { method: 'POST' }); location.assign(url);
     }
   }));
   $('accounts').append(card);
   const label = element('label'), input = element('input'); input.type = 'checkbox'; input.value = a.id; input.disabled = !a.connected; input.checked = selected.includes(a.id) && a.connected;
   label.append(input, document.createTextNode(a.name)); $('destinations').append(label);
 }
 $('media-hosts').textContent = snapshot.mediaHosts.length ? `Allowed media hosts: ${snapshot.mediaHosts.join(', ')}` : 'No media host configured. Add your storage hostname to MEDIA_HOSTS.';
 $('jobs').replaceChildren();
 if (!snapshot.jobs.length) {
   const empty = element('div', 'empty'); empty.append(element('span', 'empty-icon', '↗'), element('b', '', 'Your next story starts here'), element('p', '', 'Create your first sync and follow its journey to each platform.')); $('jobs').append(empty);
 }
 for (const job of snapshot.jobs) {
   const card = element('article', 'job'); card.append(element('h3', '', job.title), element('p', '', new Date(job.createdAt).toLocaleString()));
   for (const [id, p] of Object.entries(job.destinations)) {
     card.append(element('span', `job-status ${p.status === 'error' ? 'error' : ''}`, `${icons[id]} ${id} · ${p.status}`));
     if (p.error) card.append(element('p', 'error', p.error));
     if (p.status === 'sending') card.append(element('p', '', 'Delivery in progress or interrupted. If this persists, check the platform before taking further action.'));
   }
   if (Object.values(job.destinations).some(p => ['queued', 'processing'].includes(p.status))) card.append(action('Process / check status ↗', async () => { await api(`/api/jobs/${job.id}/run`, { method: 'POST' }); await refresh(); }, 'text-button'));
   if (Object.values(job.destinations).every(p => ['done', 'error'].includes(p.status))) card.append(action('Remove from history', async () => { await api(`/api/jobs/${job.id}`, { method: 'DELETE' }); await refresh(); }, 'text-button'));
   $('jobs').append(card);
 }
}
$('login-form').onsubmit = async e => {
 e.preventDefault(); const button = e.target.querySelector('button'); button.disabled = true;
 try { await api('/api/login', { method: 'POST', body: JSON.stringify({ password: $('password').value }) }); $('password').value = ''; await show(); }
 catch (e) {
   notice(e.message);
   if (e.retryAfter) { clearInterval(countdown); const end = Date.now() + e.retryAfter * 1000; countdown = setInterval(() => { const remaining = Math.ceil((end - Date.now()) / 1000); button.textContent = `Try again in ${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`; if (remaining <= 0) { clearInterval(countdown); countdown = undefined; button.textContent = 'Enter workspace ↗'; button.disabled = false; } }, 1000); return; }
 } finally { if (!countdown) button.disabled = false; }
};
$('logout').onclick = async () => { try { await api('/api/logout', { method: 'POST' }); location.reload(); } catch (e) { notice(e.message); } };
$('refresh').onclick = () => refresh().catch(e => notice(e.message));
function caption() { return [$('title').value.trim(), $('description').value.trim(), $('hashtags').value.trim()].filter(Boolean).join('\n\n'); }
for (const id of ['title', 'description', 'hashtags']) $(id).addEventListener('input', () => $('caption-count').textContent = `${caption().length} / 500`);
$('compose-form').onsubmit = async e => {
 e.preventDefault(); const button = e.target.querySelector('button[type=submit]'); button.disabled = true;
 try {
   await api('/api/jobs', { method: 'POST', body: JSON.stringify({ title: $('title').value, description: $('description').value, hashtags: $('hashtags').value, videoUrl: $('video-url').value, platforms: [...$('destinations').querySelectorAll('input:checked')].map(e => e.value), consent: $('consent').checked }) });
   e.target.reset(); $('caption-count').textContent = '0 / 500'; await refresh(); notice('Added to your publishing queue.');
 } catch (e) { notice(e.message); } finally { button.disabled = false; }
};
show().then(() => { if (new URLSearchParams(location.search).get('connection') === 'failed') notice('Authorization failed. Check your app configuration and try again.'); }).catch(e => notice(e.message));

$('upload').onclick = async () => {
 const button = $('upload'), file = $('video-file').files[0];
 if (!file || file.size > 100 * 1024 * 1024) return notice('Select an MP4 video up to 100 MB.');
 button.disabled = true; button.textContent = 'Uploading…';
 try {
   const form = new FormData(); form.append('video', file);
   const response = await fetch('/api/media', { method: 'POST', body: form });
   const result = await response.json();
   if (!response.ok) throw new Error(result.error || 'Upload failed');
   $('video-url').value = result.url; notice('Uploaded. Your video link is ready for this sync.');
 } catch (e) { notice(e.message); } finally { button.disabled = false; button.textContent = 'Upload ↗'; }
};
