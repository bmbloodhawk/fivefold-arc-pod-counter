import assert from 'node:assert/strict';
import test from 'node:test';
import { createPodFeedRequest } from './pod-group-request.mjs';
const postId = 'post_' + 'a'.repeat(64), commentId = 'comment_' + 'b'.repeat(64);
const entry = (kind, id, body, extra = {}) => ({ id, kind, isMine: true, createdAt: 1000, updatedAt: 1000, revision: 1,
  content: { text: body }, author: { label: 'Alice' }, actions: { edit: true, cancel: false, remove: true }, ...extra });
const envelope = data => ({ targetAccountId: 'acct_viewer', data: { podId: 'pod_feed', ...data } });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
function fixture() {
  const lease = { status: 'authorized', uid: 'alice', targetAccountId: 'acct_viewer', sessionKey: {}, hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 }, sent = []; let current = true;
  const post = entry('post', postId, 'A post'), comment = entry('comment', commentId, 'A comment', { parentId: postId });
  let fetcher = async (path, init) => {
    const body = JSON.parse(init.body), isComment = path.includes('/comments');
    if (path.endsWith('/open') || path.endsWith('/history')) return new Response(JSON.stringify(envelope(isComment ? { parentId: postId, parentRemoved: false, entries: [comment], nextCursor: null } : { entries: [post], nextCursor: null })), { status: 200 });
    if (init.method === 'DELETE') return new Response(JSON.stringify(envelope({ id: isComment ? commentId : postId, removed: true, ...(isComment ? { parentId: postId } : {}) })), { status: 200 });
    const row = structuredClone(isComment ? comment : post); row.content = body.content; if (body.expectedRevision) row.revision = body.expectedRevision + 1;
    return new Response(JSON.stringify(envelope({ entry: row, ...(isComment ? { parentId: postId } : {}) })), { status: init.method === 'PATCH' ? 200 : 201 });
  };
  const factory = createPodFeedRequest({ getAccountAccess: () => lease, isAccountAccessCurrent: value => current && value === lease, getAccountToken: async () => 'fixture-token',
    fetchImpl: (path, init) => { sent.push({ path, ...init }); return fetcher(path, init); } });
  return { factory, sent, post, comment, realFetch: fetcher, setFetch: value => { fetcher = value; }, setCurrent: value => { current = value; } };
}

test('feed request binds post and comment routes to the captured target and exact parent', async () => {
  const f = fixture(), handle = f.factory.open('pod_feed'); await handle.opened;
  await handle.history(); await handle.create({ createRequestId: 'feed_create_01', content: { text: 'A post' } });
  await handle.edit(postId, { requestId: 'feed_edit_01', expectedRevision: 1, content: { text: 'Corrected post' } });
  await handle.comments(postId); await handle.createComment(postId, { createRequestId: 'feed_comment_01', content: { text: 'A comment' } });
  await handle.editComment(postId, commentId, { requestId: 'feed_comment_edit', expectedRevision: 1, content: { text: 'Corrected comment' } });
  await handle.removeComment(postId, commentId); await handle.remove(postId);
  for (const sent of f.sent) { assert.ok(sent.path.startsWith('/api/competitions/pods/pod_feed/feed/')); assert.equal(sent.credentials, 'omit'); assert.equal(sent.cache, 'no-store');
    const body = JSON.parse(sent.body); assert.equal(body.targetAccountId, sent.path.endsWith('/open') ? undefined : 'acct_viewer'); assert.equal(Object.hasOwn(body, 'parentId'), false); }
  assert.ok(f.sent.some(sent => sent.path.endsWith(`/posts/${postId}/comments/${commentId}`) && sent.method === 'PATCH'));
});
const safeCode=code=>error=>error?.code===code&&!String(error.message).includes('PRIVATE');
const cursor=(prefix,value)=>prefix+Buffer.from(JSON.stringify(value)).toString('base64url');
test('feed cursors bind physical direction Pod parent and row kind before dispatch',async()=>{
  const f=fixture(),h=f.factory.open('pod_feed');await h.opened;
  const pf=cursor('pf1.',{podId:'pod_feed',direction:'desc',key:'i_0000000000001000_'+postId}),pc=cursor('pc1.',{podId:'pod_feed',parentId:postId,direction:'asc',key:'i_0000000000001000_'+commentId});
  await h.history({limit:5,cursor:pf});await h.comments(postId,{limit:5,cursor:pc});const before=f.sent.length;
  for(const call of [()=>h.history({cursor:pc}),()=>h.comments('post_'+'c'.repeat(64),{cursor:pc}),()=>h.history({direction:'asc'}),()=>h.history({limit:21})])await assert.rejects(Promise.resolve().then(call),safeCode('POD_GROUP_INPUT'));
  assert.equal(f.sent.length,before);assert.equal(h.cancel,undefined);
});
test('feed accepts only a content-free removed parent stub and validates closed-parent comment metadata',async()=>{
  const f=fixture(),h=f.factory.open('pod_feed');await h.opened;
  f.setFetch(async()=>new Response(JSON.stringify(envelope({entries:[{id:postId,kind:'post',removed:true}],nextCursor:null})),{status:200}));
  assert.deepEqual((await h.history()).data.entries,[{id:postId,kind:'post',removed:true}]);
  f.setFetch(async()=>new Response(JSON.stringify(envelope({parentId:postId,parentRemoved:true,entries:[f.comment],nextCursor:null})),{status:200}));
  assert.equal((await h.comments(postId)).data.parentRemoved,true);
  f.setFetch(async()=>new Response(JSON.stringify(envelope({entries:[{id:postId,kind:'post',removed:true,author:{label:'PRIVATE'}}],nextCursor:null})),{status:200}));
  await assert.rejects(h.history(),safeCode('POD_GROUP_UNAVAILABLE'));
});
test('comment receipts cannot retarget the parent and an exact retry retains the original route body',async()=>{
  const f=fixture(),h=f.factory.open('pod_feed');await h.opened;
  f.setFetch(async(path,init)=>{const response=await f.realFetch(path,init),value=JSON.parse(await response.text());value.data.entry.parentId='post_'+'c'.repeat(64);return new Response(JSON.stringify(value),{status:201});});
  const before=f.sent.length;await assert.rejects(h.createComment(postId,{createRequestId:'comment_bound_01',content:{text:'A comment'}}),safeCode('POD_GROUP_UNKNOWN'));
  f.setFetch(f.realFetch);const result=await h.retry();assert.equal(result.data.parentId,postId);assert.equal(f.sent[before+1].path,f.sent[before].path);assert.equal(f.sent[before+1].body,f.sent[before].body);
});
test('uncertain comment retries stay on one parent across rate denial and cannot start another mutation',async()=>{
  const f=fixture(),h=f.factory.open('pod_feed');await h.opened;f.setFetch(async(path,init)=>{await f.realFetch(path,init);throw new Error('PRIVATE_LOST');});
  const before=f.sent.length;await assert.rejects(h.createComment(postId,{createRequestId:'comment_retry_01',content:{text:'A comment'}}),safeCode('POD_GROUP_UNKNOWN'));
  await assert.rejects(h.createComment('post_'+'c'.repeat(64),{createRequestId:'comment_other_01',content:{text:'Another'}}),safeCode('POD_GROUP_BUSY'));
  f.setFetch(async()=>new Response(JSON.stringify({error:{code:'GROUP_HTTP_RATE_LIMIT',message:'Please retry later.'}}),{status:429}));await assert.rejects(h.retry(),safeCode('GROUP_HTTP_RATE_LIMIT'));
  f.setFetch(f.realFetch);await h.retry();assert.equal(f.sent.length,before+3);assert.ok(f.sent.slice(before).every(sent=>sent.body===f.sent[before].body&&sent.path===f.sent[before].path));
});
test('held comment page failure after retirement cannot return data or revive the scope',async()=>{
  const f=fixture(),h=f.factory.open('pod_feed');await h.opened;const entered=deferred(),gate=deferred();f.setFetch(async()=>{entered.resolve();await gate.promise;throw new Error('PRIVATE_SOURCE');});
  const running=h.comments(postId),rejected=assert.rejects(running,safeCode('POD_GROUP_STALE'));await entered.promise;f.setCurrent(false);gate.resolve();await rejected;assert.equal(h.isCurrent(),false);
});
test('fresh reply cutoff is a tagged source outcome rather than authority over other posts',async()=>{
  const f=fixture(),h=f.factory.open('pod_feed');await h.opened;f.setFetch(async()=>new Response(JSON.stringify({error:{code:'GROUP_CONTENT_ERASED',message:'Unavailable.'}}),{status:409}));
  await assert.rejects(h.createComment(postId,{createRequestId:'comment_cutoff_01',content:{text:'A comment'}}),safeCode('GROUP_CONTENT_ERASED'));assert.equal(h.isCurrent(),true);f.setFetch(f.realFetch);await h.history();
});
test('Feed refuses a repeated or backward physical continuation and permits retry from the same boundary', async () => {
  const f = fixture(), h = f.factory.open('pod_feed'); await h.opened;
  const key = time => cursor('pf1.', { podId: 'pod_feed', direction: 'desc', key: 'i_' + String(time).padStart(16, '0') + '_' + postId });
  for (const nextCursor of [key(500), key(501)]) {
    f.setFetch(async () => Response.json(envelope({ entries: [], nextCursor })));
    await assert.rejects(h.history({ cursor: key(500) }), safeCode('POD_GROUP_UNAVAILABLE'));
  }
  f.setFetch(async () => Response.json(envelope({ entries: [], nextCursor: key(499) })));
  assert.equal((await h.history({ cursor: key(500) })).data.nextCursor, key(499)); h.close();
});
