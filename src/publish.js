import { request } from './providers.js';
const json = (token, body) => ({ method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
export async function publish(id, token, job, progress) {
 const caption = job.caption;
 if (id === 'youtube') {
   // Only allowlisted, operator-controlled media origins reach this path. Redirects are forbidden.
   const media = await fetch(job.videoUrl, { redirect: 'error', signal: AbortSignal.timeout(120000) });
   if (!media.ok || !media.headers.get('content-type')?.startsWith('video/')) throw new Error('Media must be a downloadable video');
   const length = Number(media.headers.get('content-length'));
   if (!Number.isSafeInteger(length) || length < 1 || length > 100 * 1024 * 1024) {
     await media.body.cancel(); throw new Error('Video needs a known length, at most 100 MB');
   }
   async function* stream() {
     let size = 0;
     for await (const chunk of media.body) { size += chunk.length; if (size > length) throw new Error('Video length changed'); yield chunk; }
     if (size !== length) throw new Error('Video was truncated');
   }
   const start = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
     ...json(token.access_token, { snippet: { title: job.title, description: caption }, status: { privacyStatus: 'private', selfDeclaredMadeForKids: false } }), signal: AbortSignal.timeout(25000)
   });
   const location = start.headers.get('location');
   if (!start.ok || !location || new URL(location).hostname !== 'www.googleapis.com' || new URL(location).protocol !== 'https:') throw new Error('YouTube upload could not start');
   const result = await request(location, { method: 'PUT', headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(length) }, body: stream(), duplex: 'half', signal: AbortSignal.timeout(120000) });
   return { status: 'done', remoteId: result.id };
 }
 if (id === 'tiktok') {
   if (!progress.remoteId) {
     const info = await request('https://open.tiktokapis.com/v2/post/publish/creator_info/query/', json(token.access_token, {}));
     if (!info.data?.privacy_level_options?.includes('SELF_ONLY')) throw new Error('Private TikTok publishing is unavailable for this account');
     const result = await request('https://open.tiktokapis.com/v2/post/publish/video/init/', json(token.access_token, {
       post_info: { title: caption, privacy_level: 'SELF_ONLY', disable_duet: true, disable_comment: true, disable_stitch: true },
       source_info: { source: 'PULL_FROM_URL', video_url: job.videoUrl }
     }));
     return { status: 'processing', remoteId: result.data.publish_id };
   }
   const result = await request('https://open.tiktokapis.com/v2/post/publish/status/fetch/', json(token.access_token, { publish_id: progress.remoteId }));
   if (result.data.status === 'FAILED') throw new Error('TikTok processing failed');
   return { ...progress, status: result.data.status === 'PUBLISH_COMPLETE' ? 'done' : 'processing' };
 }
 const base = id === 'instagram' ? 'https://graph.instagram.com/v22.0' : 'https://graph.threads.net/v1.0';
 const account = token.account_id;
 if (!account) throw new Error('Reconnect to resolve account ID');
 const post = (path, params) => request(`${base}/${path}`, { method: 'POST', headers: { Authorization: `Bearer ${token.access_token}` }, body: new URLSearchParams(params) });
 if (!progress.remoteId) {
   const result = await post(`${account}/${id === 'instagram' ? 'media' : 'threads'}`, id === 'instagram'
     ? { media_type: 'REELS', video_url: job.videoUrl, caption }
     : { media_type: 'VIDEO', video_url: job.videoUrl, text: caption });
   return { status: 'processing', remoteId: result.id };
 }
 const result = await request(`${base}/${progress.remoteId}?fields=${id === 'instagram' ? 'status_code' : 'status'}`, { headers: { Authorization: `Bearer ${token.access_token}` } });
 const status = result.status_code || result.status;
 if (['ERROR', 'EXPIRED'].includes(status)) throw new Error('Platform media processing failed');
 if (status !== 'FINISHED') return progress;
 const published = await post(`${account}/${id === 'instagram' ? 'media_publish' : 'threads_publish'}`, { creation_id: progress.remoteId });
 return { status: 'done', remoteId: published.id };
}
