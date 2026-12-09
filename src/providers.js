import { createHash } from 'node:crypto';
export const providers = {
 youtube: { name: 'YouTube', auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', scope: 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly' },
 instagram: { name: 'Instagram', auth: 'https://www.instagram.com/oauth/authorize', token: 'https://api.instagram.com/oauth/access_token', scope: 'instagram_business_basic,instagram_business_content_publish' },
 threads: { name: 'Threads', auth: 'https://threads.net/oauth/authorize', token: 'https://graph.threads.net/oauth/access_token', scope: 'threads_basic,threads_content_publish' },
 tiktok: { name: 'TikTok', auth: 'https://www.tiktok.com/v2/auth/authorize/', token: 'https://open.tiktokapis.com/v2/oauth/token/', scope: 'user.info.basic,video.publish' }
};
export function credentials(env, id) { return { clientId: env[`${id.toUpperCase()}_CLIENT_ID`], clientSecret: env[`${id.toUpperCase()}_CLIENT_SECRET`] }; }
export function authUrl(env, id, state, verifier) {
 const p = providers[id], c = credentials(env, id), url = new URL(p.auth);
 const params = { response_type: 'code', redirect_uri: `${env.APP_URL}/oauth/${id}/callback`, scope: p.scope, state };
 params[id === 'tiktok' ? 'client_key' : 'client_id'] = c.clientId;
 if (id === 'youtube') Object.assign(params, { access_type: 'offline', prompt: 'consent', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
 url.search = new URLSearchParams(params); return url.href;
}
export async function request(url, options = {}) {
 const response = await fetch(url, { ...options, signal: options.signal || AbortSignal.timeout(25000) });
 const data = await response.json();
 if (!response.ok || (data.error && (typeof data.error === 'string' || data.error.code !== 'ok'))) throw new Error('Platform rejected the request. Check permissions, media requirements, and account eligibility.');
 return data;
}
export async function exchange(env, id, code, verifier) {
 const c = credentials(env, id);
 const params = { client_secret: c.clientSecret, grant_type: 'authorization_code', code, redirect_uri: `${env.APP_URL}/oauth/${id}/callback` };
 params[id === 'tiktok' ? 'client_key' : 'client_id'] = c.clientId;
 if (id === 'youtube') params.code_verifier = verifier;
 let token = await request(providers[id].token, { method: 'POST', body: new URLSearchParams(params) });
 if (id === 'instagram' || id === 'threads') {
   const base = id === 'instagram' ? 'https://graph.instagram.com' : 'https://graph.threads.net';
   const grant = id === 'instagram' ? 'ig_exchange_token' : 'th_exchange_token';
   // Platform requires tokens in these server-to-server query parameters; never log the URL.
   token = { ...token, ...await request(`${base}/access_token?${new URLSearchParams({ grant_type: grant, client_secret: c.clientSecret, access_token: token.access_token })}`) };
   const me = await request(`${base}/me?fields=id,username`, { headers: { Authorization: `Bearer ${token.access_token}` } });
   token.account_id = me.id;
 }
 if (!token.access_token) throw new Error('No access token returned');
 return { ...token, expires_at: Date.now() + (token.expires_in || 3600) * 1000 };
}
export async function accessToken(env, id, token) {
 if (token.expires_at > Date.now() + 120000) return token;
 if (!token.refresh_token || !['youtube', 'tiktok'].includes(id)) throw new Error('Authorization expired. Reconnect this account.');
 const c = credentials(env, id), params = { grant_type: 'refresh_token', refresh_token: token.refresh_token, client_secret: c.clientSecret };
 params[id === 'tiktok' ? 'client_key' : 'client_id'] = c.clientId;
 const fresh = await request(providers[id].token, { method: 'POST', body: new URLSearchParams(params) });
 return { ...token, ...fresh, expires_at: Date.now() + fresh.expires_in * 1000 };
}
