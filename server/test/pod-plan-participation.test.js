import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { PodGroupStore } from '../src/pod-group-store.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const scope = { podId: 'pod_private', ownerId: 'acct_host', createRequestId: 'create_private', kind: 'meetup' };
const body = (title = 'Friday', status = 'scheduled') => ({ title, startsAt: 1900000000000, timeZone: 'UTC', place: { kind: 'private-area', label: 'General area' }, status });
const participant = (memberId = 'member_recipient', ownerId = 'acct_recipient') => ({ kind: 'plan-participation', podId: scope.podId, memberId, ownerId });
const binding = value => ({ actorKey: 'author_' + hash(value.ownerId), referenceId: 'ref_' + hash({kind:value.kind,podId:value.podId,planId:value.planId,memberId:value.memberId,ownerId:value.ownerId}) });
class MemoryStore {
  values = new Map(); calls = [];
  async read(path) { this.calls.push(['read', path]); if (this.values.has(path)) return structuredClone(this.values.get(path));
    for (const [key, value] of this.values) if (path.startsWith(key.slice(0, -5) + '/')) {
      const fields = path.slice(key.length - 4, -5).split('/'); let found = value;
      for (const field of fields) found = found?.[field]; return structuredClone(found ?? null);
    } return null; }
  async update(path, change) { this.calls.push(['update', path]); const current = await this.read(path); change(structuredClone(current));
    const next = change(structuredClone(current)); this.values.set(path, structuredClone(next)); return structuredClone(next); }
  async page(path, {limit, cursor, direction}) { const prefix = path.slice(0, -5) + '/'; const rows = [...this.values].filter(([key]) => key.startsWith(prefix))
    .map(([key,value]) => ({key:key.slice(prefix.length,-5),value:structuredClone(value)})).sort((a,b)=>a.key.localeCompare(b.key)*(direction==='asc'?1:-1))
    .filter(row => !cursor || (direction==='asc'?row.key>cursor:row.key<cursor)); return {items:rows.slice(0,limit),nextCursor:rows.length>limit?rows[limit-1].key:null}; }
}
async function fixture(storage = new MemoryStore()) { const point = new PodGroupStore({store:storage,now:()=>1000}); const saved = await point.stage(scope,body()); await point.publish(scope,1);
  const found = await point.resolvePublished(scope.podId,saved.id); const own = {...participant(),planId:saved.id};
  const input = {podId:scope.podId,planId:saved.id,memberId:own.memberId,planRevision:1,hostEpoch:0,memberEpoch:0};
  return {storage,point,saved,found,own,input,token:binding(own),
    change(operation,expectedVersion=0,requestId='private_'+operation,extra={}) {return point.changePlanParticipant({...input,operation,expectedVersion,requestId,...extra},found.placement,binding({...own,...(extra.memberId?{memberId:extra.memberId}: {})}));}}; }
const failure = code => ({code:'GROUP_CONTENT_'+code});

test('participation requires explicit consent and keeps a monotone version across invite/decline/re-allow',async()=>{
  const f=await fixture(); assert.deepEqual(await f.point.readPlanParticipant(f.input,f.found.placement),{state:'none',version:0});
  await assert.rejects(f.change('invite'),failure('CONFLICT')); await assert.rejects(f.change('interested'),failure('CONFLICT'));
  assert.deepEqual(await f.change('allow'),{state:'available',version:1}); assert.deepEqual(await f.change('invite',1),{state:'invited',version:2});
  assert.deepEqual(await f.change('decline',2),{state:'declined',version:3}); await assert.rejects(f.change('invite',3,'invite_again'),failure('CONFLICT'));
  assert.deepEqual(await f.change('allow',3,'allow_again'),{state:'available',version:4}); await assert.rejects(f.change('interested',4),failure('CONFLICT'));
  await f.change('invite',4,'invite_after_allow'); assert.deepEqual(await f.change('interested',5),{state:'interested',version:6});
  assert.deepEqual(await f.change('withdraw',6),{state:'withdrawn',version:7}); await assert.rejects(f.change('invite',7,'invite_third'),failure('CONFLICT'));
});

test('private operations preserve the exact public meetup, edit retry evidence, digest and ordinary views',async()=>{
  const f=await fixture(), before=await f.point.readPublished(scope), owned=await f.point.readOwned(scope);
  const bodyPath=[...f.storage.values.keys()].find(path=>path.includes('/entries/')), raw=structuredClone(f.storage.values.get(bodyPath));
  await f.change('allow'); await f.change('invite',1); await f.change('interested',2);
  const after=f.storage.values.get(bodyPath); for(const key of ['revision','updatedAt','lastRequestId','requests','content','bodyDigest']) assert.deepEqual(after[key],raw[key]);
  assert.deepEqual(await f.point.readPublished(scope),before); assert.deepEqual((await f.point.history(scope.podId)).entries,[before]);
  const exported=await f.point.readOwned(scope); delete exported.entry.invitations; delete exported.invitationWitnesses; assert.deepEqual(exported,owned);
  assert.equal(JSON.stringify(await f.point.readPublished(scope)).includes('member_recipient'),false);
});

test('generation changes hide old interest, deny non-consent writes and retain version for fresh consent',async()=>{
  for(const generation of [{hostEpoch:1},{memberEpoch:1},{planRevision:2}]) {
    const f=await fixture(); await f.change('allow'); await f.change('invite',1); await f.change('interested',2);
    if(generation.planRevision) await f.point.revise(scope,{requestId:'edit_private',expectedRevision:1,content:body('Saturday')});
    assert.deepEqual(await f.point.readPlanParticipant({...f.input,...generation},f.found.placement),{state:'none',version:3});
    await assert.rejects(f.change('invite',3,'invite_new',generation),failure('CONFLICT'));
    assert.deepEqual(await f.change('allow',3,'allow_new',generation),{state:'available',version:4});
  }
});

test('required exact placement, bounded inputs and published scheduled revision fail before mutation',async()=>{
  const f=await fixture(), input={...f.input,operation:'allow',expectedVersion:0,requestId:'private_allow'};
  for(const witness of [undefined,null,{}, {...f.found.placement,id:'plan_'+'a'.repeat(64)}]) await assert.rejects(f.point.changePlanParticipant(input,witness,f.token),failure('INPUT'));
  for(const extra of [{hostEpoch:-1},{memberEpoch:NaN},{planRevision:0},{expectedVersion:-1},{operation:'accept'},{ownerId:'acct_foreign'}])
    await assert.rejects(f.point.changePlanParticipant({...input,...extra},f.found.placement,f.token),failure('INPUT'));
  const snapshot=structuredClone([...f.storage.values]); await assert.rejects(f.change('allow',0,'wrong_revision',{planRevision:2}),failure('CONFLICT'));
  assert.deepEqual([...f.storage.values],snapshot);
  await f.point.revise(scope,{requestId:'cancel_private',expectedRevision:1,content:body('Friday','cancelled')});
  await assert.rejects(f.change('allow',0,'after_cancel',{planRevision:2}),failure('CONFLICT'));
});

test('latest exact private retry survives lost ACK and fresh point instance; changed/older replay conflicts',async()=>{
  const f=await fixture(), update=f.storage.update.bind(f.storage); let lost=true;
  f.storage.update=async(path,change)=>{const result=await update(path,change);if(lost&&path.includes('/entries/')){lost=false;throw Error('PRIVATE_ACK');}return result;};
  await assert.rejects(f.change('allow'),failure('STORAGE'));
  const fresh=new PodGroupStore({store:f.storage}); const input={...f.input,operation:'allow',expectedVersion:0,requestId:'private_allow'};
  assert.deepEqual(await fresh.changePlanParticipant(input,f.found.placement,f.token),{state:'available',version:1});
  await assert.rejects(fresh.changePlanParticipant({...input,operation:'withdraw'},f.found.placement,f.token),failure('CONFLICT'));
  await f.change('invite',1); await assert.rejects(fresh.changePlanParticipant(input,f.found.placement,f.token),failure('CONFLICT'));
});

test('private exact recipient export records only the latest SELF action and organizer export only actual invitations',async()=>{
  const f=await fixture(); await f.change('allow'); const allowed=await f.point.readOwnedPlanParticipant(f.own);
  assert.deepEqual(allowed.entry,{state:'available',version:1,planRevision:1});
  assert.equal((await f.point.readOwned(scope)).entry.invitations,undefined);
  await f.change('invite',1); assert.deepEqual((await f.point.readOwnedPlanParticipant(f.own)).entry,allowed.entry);
  assert.deepEqual((await f.point.readOwned(scope)).entry.invitations,[{memberId:f.input.memberId,planRevision:1}]);
  await f.change('decline',2); assert.deepEqual((await f.point.readOwnedPlanParticipant(f.own)).entry,{state:'declined',version:3,planRevision:1});
  assert.equal(JSON.stringify((await f.point.readOwned(scope)).entry.invitations).includes('declined'),false);
  assert.equal(await f.point.readOwnedPlanParticipant({...f.own,ownerId:'acct_foreign'}),null);
});

test('individual privacy erasure is absorbing, drains private values and preserves the canonical meetup',async()=>{
  const f=await fixture(); await f.change('allow'); await f.change('invite',1); const before=await f.point.readPublished(scope);
  assert.deepEqual(await f.point.erasePlanParticipant(f.own),{erased:true}); assert.deepEqual(await f.point.erasePlanParticipant(f.own),{erased:true});
  await assert.rejects(f.change('allow',2,'allow_erased'),failure('ERASED')); assert.equal(await f.point.readOwnedPlanParticipant(f.own),null);
  assert.deepEqual(await f.point.readPublished(scope),before); assert.equal((await f.point.readOwned(scope)).entry.invitations,undefined);
  assert.equal(JSON.stringify([...f.storage.values]).includes('member_recipient'),false);
});

test('privacy drain of an absent member installs an absorbing slot only on a real retained plan',async()=>{
  const f=await fixture(); await f.point.erasePlanParticipant(f.own); await assert.rejects(f.change('allow'),failure('ERASED'));
  const before=structuredClone([...f.storage.values]); await f.point.erasePlanParticipant({...f.own,planId:'plan_'+'b'.repeat(64)}); assert.deepEqual([...f.storage.values],before);
  await f.point.erase(scope); assert.deepEqual(await f.point.erasePlanParticipant(f.own),{erased:true}); assert.equal(await f.point.readOwnedPlanParticipant(f.own),null);
});

test('final private export retention reads metadata leaves and suppresses exact recipient erasure',async()=>{
  const f=await fixture(); await f.change('allow'); const observed=await f.point.readOwnedPlanParticipant(f.own), read=f.storage.read.bind(f.storage);
  f.storage.read=async path=>{assert.equal(/\/entries\/[^/]+\.json$/.test(path),false,'Final retention fetched a whole meetup body');return read(path);};
  assert.equal(await f.point.isPlanParticipantRetained(f.own,observed.placement,observed.binding),true);
  f.storage.read=read; await f.point.erasePlanParticipant(f.own); f.storage.read=async path=>{assert.equal(/\/entries\/[^/]+\.json$/.test(path),false);return read(path);};
  assert.equal(await f.point.isPlanParticipantRetained(f.own,observed.placement,observed.binding),false);
});

const deferred=()=>{let release;const promise=new Promise(done=>{release=done;});return{promise,release};};
async function native(t,options){const database=await startCompetitionRestFixture(options);t.after(()=>database.close());
  const writer=()=>{const ledger=new FirebasePlaytestLedger({databaseUrl:database.url,clientEmail:'fixture',privateKey:'fixture'});ledger.accessToken=async()=> 'local-fixture-only';return ledger;};
  return{database,writer};}

test('two native host approvals check the actual pending requests and one last seat in the same CAS', { timeout: 10000 }, async t => {
  let armed = false, arrivals = 0;
  const gate = deferred(); t.after(gate.release);
  const n = await native(t, { beforeConditionalPut: async ({ path }) => {
    if (armed && path.includes('/entries/') && ++arrivals <= 2) {
      if (arrivals === 2) gate.release();
      await gate.promise;
    }
  } });
  const f = await fixture(n.writer()), second = { ...participant('member_second', 'acct_second'), planId: f.saved.id };
  const right = new PodGroupStore({ store: n.writer() });
  const authority = { version: 1, hostId: 'member_host', viewerId: 'member_host',
    members: new Map([['member_host', 0], [f.own.memberId, 0], [second.memberId, 0]]) };
  const input = { podId: scope.podId, planId: f.saved.id };
  const configure = { operation: 'configure', termsRevision: 0, expectedVersion: 0, requestId: 'native_seat_settings',
    capacity: 1, logistics: 'Private meeting details' };
  await f.point.changePlanAttendance(input, f.found.placement, authority, configure);
  for (const recipient of [f.own, second]) {
    await f.point.changePlanAttendance(input, f.found.placement, { ...authority, viewerId: recipient.memberId },
      { operation: 'request', termsRevision: 1, expectedVersion: 0, requestId: 'native_seat_request' }, binding(recipient));
  }
  armed = true;
  const results = await Promise.allSettled([f.point, right].map((writer, index) =>
    writer.changePlanAttendance(input, f.found.placement, authority,
      { operation: 'confirm', termsRevision: 1, expectedVersion: 1, requestId: 'native_seat_confirm_' + index,
        memberId: [f.own, second][index].memberId })));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.code, 'GROUP_CONTENT_ATTENDANCE_FULL');
  assert.ok(n.database.conflicts > 0);
  const saved = await right.inspectPlanAttendance(input, f.found.placement);
  assert.equal(saved.revision, 1);
  assert.deepEqual(Object.values(saved.attendance.slots).map(slot => slot.state).sort(), ['confirmed', 'requested']);
});

test('native independent private operations have one CAS winner without consuming a public edit revision',{timeout:10000},async t=>{
  let armed=false,count=0;const gate=deferred();t.after(()=>gate.release());
  const n=await native(t,{beforeConditionalPut:async({path})=>{if(armed&&path.includes('/entries/')&&++count<=2){if(count===2)gate.release();await gate.promise;}}});
  const f=await fixture(n.writer());await f.change('allow');const right=new PodGroupStore({store:n.writer()});armed=true;
  const results=await Promise.allSettled([f.change('invite',1),right.changePlanParticipant({...f.input,operation:'withdraw',expectedVersion:1,requestId:'native_withdraw'},f.found.placement,f.token)]);
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1);assert.equal(results.find(result=>result.status==='rejected').reason.code,'GROUP_CONTENT_CONFLICT');
  assert.ok(n.database.conflicts>0);assert.equal((await f.point.readPublished(scope)).revision,1);
});

for(const closure of ['slot','edit','cancel','plan']) test(`native held Allow cannot beat canonical ${closure} closure`,{timeout:10000},async t=>{
  let armed=false,held=false;const entered=deferred(),gate=deferred();t.after(()=>gate.release());
  const n=await native(t,{beforeConditionalPut:async({path})=>{if(armed&&!held&&path.includes('/entries/')){held=true;entered.release();await gate.promise;}}});
  const f=await fixture(n.writer()),right=new PodGroupStore({store:n.writer()});armed=true;
  const running=f.change('allow'),rejected=assert.rejects(running,failure(closure==='slot'||closure==='plan'?'ERASED':'CONFLICT'));await entered.promise;
  if(closure==='slot')await right.erasePlanParticipant(f.own);
  if(closure==='plan')await right.erase(scope);
  if(closure==='edit'||closure==='cancel')await right.revise(scope,{requestId:'native_plan_edit',expectedRevision:1,content:body('Saturday',closure==='cancel'?'cancelled':'scheduled')});
  gate.release();await rejected;assert.ok(n.database.conflicts>0);
  assert.equal(await right.readOwnedPlanParticipant(f.own),null);
});

test('missing plan body privacy cleanup does not mint a body or erase marker',async()=>{
  const f=await fixture(),path=[...f.storage.values.keys()].find(path=>path.includes('/entries/'));f.storage.values.delete(path);
  const before=structuredClone([...f.storage.values]);assert.deepEqual(await f.point.erasePlanParticipant(f.own),{erased:true});assert.deepEqual([...f.storage.values],before);
});

test('final participant receipt checks slot version and plan edit/cancel using metadata leaves',async()=>{
  const f=await fixture();await f.change('allow');const read=f.storage.read.bind(f.storage);
  f.storage.read=async path=>{assert.equal(/\/entries\/[^/]+\.json$/.test(path),false);return read(path);};
  assert.equal(await f.point.confirmPlanParticipant(f.input,f.found.placement,{state:'available',version:1},f.token),true);
  f.storage.read=read;await f.change('invite',1);f.storage.read=async path=>{assert.equal(/\/entries\/[^/]+\.json$/.test(path),false);return read(path);};
  await assert.rejects(f.point.confirmPlanParticipant(f.input,f.found.placement,{state:'available',version:1},f.token),failure('CONFLICT'));
  f.storage.read=read;const expected={state:'invited',version:2};let held=false;
  f.storage.read=async path=>{const result=await read(path);if(!held&&path.endsWith('/content/status.json')){held=true;await f.point.revise(scope,{requestId:'final_plan_edit',expectedRevision:1,content:body('Saturday')});}return result;};
  await assert.rejects(f.point.confirmPlanParticipant(f.input,f.found.placement,expected,f.token),failure('CONFLICT'));
});

test('private slot limit fails closed and canonical public edit retries never overwrite newer private metadata',async()=>{
  const f=await fixture();for(let n=0;n<32;n++)await f.change('allow',0,'bounded_'+n,{memberId:'member_'+n});
  await assert.rejects(f.change('allow',0,'bounded_extra',{memberId:'member_extra'}),failure('LIMIT'));
  const edit={requestId:'private_edit_once',expectedRevision:1,content:body('Saturday')};await f.point.revise(scope,edit);
  await f.change('allow',1,'after_edit_allow',{memberId:'member_0',planRevision:2});
  await f.point.revise(scope,edit);assert.deepEqual(await f.point.readPlanParticipant({...f.input,memberId:'member_0',planRevision:2},f.found.placement),{state:'available',version:2});
});

test('organizer export carries detached private invitation witnesses without adding them to public rows',async()=>{
  const f=await fixture();await f.change('allow');await f.change('invite',1);const owned=await f.point.readOwned(scope);
  assert.deepEqual(owned.invitationWitnesses,[{memberId:f.input.memberId,planRevision:1,binding:f.token}]);
  owned.invitationWitnesses[0].binding.actorKey='changed';assert.equal((await f.point.readOwned(scope)).invitationWitnesses[0].binding.actorKey,f.token.actorKey);
  assert.equal((await f.point.readPublished(scope)).invitationWitnesses,undefined);
});

test('malformed final metadata observations fail unavailable rather than confirming a receipt',async()=>{
  const f=await fixture();await f.change('allow');const read=f.storage.read.bind(f.storage);
  for(const suffix of ['/revision.json','/state.json','/content/status.json']) {
    f.storage.read=async path=>path.endsWith(suffix)?undefined:read(path);
    await assert.rejects(f.point.confirmPlanParticipant(f.input,f.found.placement,{state:'available',version:1},f.token),failure('STORAGE'));
  }
});

test('unknown staged foreign-Pod and replaced locator work never creates private state',async()=>{
  const storage=new MemoryStore(),point=new PodGroupStore({store:storage,now:()=>1000}),saved=await point.stage(scope,body());
  const input={podId:scope.podId,planId:saved.id,memberId:'member_recipient',planRevision:1,hostEpoch:0,memberEpoch:0,operation:'allow',expectedVersion:0,requestId:'unpublished_allow'};
  const own={...participant(),planId:saved.id},original={id:saved.id,key:'i_0000000000001000_'+saved.id};
  for(const extra of [{},{podId:'pod_foreign'},{planId:'plan_'+'a'.repeat(64)}]){
    const target={...input,...extra},witness={...original,id:target.planId,key:'i_0000000000001000_'+target.planId},before=structuredClone([...storage.values]);
    await assert.rejects(point.changePlanParticipant(target,witness,binding(own)),failure('UNAVAILABLE'));assert.deepEqual([...storage.values],before);
  }
  await point.publish(scope,1);const before=structuredClone([...storage.values]);
  await assert.rejects(point.changePlanParticipant(input,{id:saved.id,key:'i_0000000000002000_'+saved.id},binding(own)),failure('STORAGE'));assert.deepEqual([...storage.values],before);
});

test('unknown private CAS acknowledgement is pending and exact retry observes the committed slot',async()=>{
  for(const ack of [undefined,null,{schemaVersion:1,state:'erased'}]){
    const f=await fixture(),update=f.storage.update.bind(f.storage);let lost=true;
    f.storage.update=async(path,change)=>{const value=await update(path,change);if(lost&&path.includes('/entries/')){lost=false;return ack;}return value;};
    await assert.rejects(f.change('allow'),failure('STORAGE'));assert.deepEqual(await f.change('allow'),{state:'available',version:1});
  }
});

test('native committed private action with lost response resumes on a fresh instance without plan revision change',{timeout:10000},async t=>{
  const n=await native(t),f=await fixture(n.writer());let lost=false;
  const ledger=new FirebasePlaytestLedger({databaseUrl:n.database.url,clientEmail:'fixture',privateKey:'fixture',fetchImpl:async(url,options)=>{
    const response=await fetch(url,options);if(!lost&&options?.method==='PUT'&&new URL(url).pathname.includes('/entries/')&&response.ok){lost=true;await response.arrayBuffer();throw Error('PRIVATE_LOST_NATIVE_ACK');}return response;
  }});ledger.accessToken=async()=> 'local-fixture-only';const failing=new PodGroupStore({store:ledger});
  const input={...f.input,operation:'allow',expectedVersion:0,requestId:'native_exact_allow'};
  await assert.rejects(failing.changePlanParticipant(input,f.found.placement,f.token),failure('STORAGE'));
  const fresh=new PodGroupStore({store:n.writer()});assert.deepEqual(await fresh.changePlanParticipant(input,f.found.placement,f.token),{state:'available',version:1});
  assert.equal((await fresh.readPublished(scope)).revision,1);assert.equal(lost,true);
});

test('private answer states require durable invitation evidence and consistent self action metadata',async()=>{
  for(const state of ['invited','interested','declined']) {
    const f=await fixture();await f.change('allow');const path=[...f.storage.values.keys()].find(path=>path.includes('/entries/')),raw=f.storage.values.get(path);
    const selected=Object.values(raw.participation)[0];selected.state=state;selected.last.state=state;
    if(state!=='invited')selected.self.state=state;
    await assert.rejects(f.point.readPlanParticipant(f.input,f.found.placement),failure('STORAGE'));
  }
});

test('a full private plan can drain an enrolled absent recipient without growing or evicting slots',async()=>{
  const f=await fixture();for(let n=0;n<32;n++)await f.change('allow',0,'full_slot_'+n,{memberId:'member_'+n});
  const before=structuredClone([...f.storage.values]);assert.deepEqual(await f.point.erasePlanParticipant(f.own),{erased:true});assert.deepEqual([...f.storage.values],before);
  await assert.rejects(f.change('allow'),failure('LIMIT'));
  const update=f.storage.update.bind(f.storage);f.storage.update=async(path,change)=>{await update(path,change);return undefined;};
  await assert.rejects(f.point.erasePlanParticipant(f.own),failure('STORAGE'));
});

test('native full-slot cleanup exact CAS defeats a held Allow from a formerly non-full snapshot',{timeout:15000},async t=>{
  let armed=false,held=false;const entered=deferred(),gate=deferred();t.after(()=>gate.release());
  const n=await native(t,{beforeConditionalPut:async({path})=>{if(armed&&!held&&path.includes('/entries/')){held=true;entered.release();await gate.promise;}}});
  const f=await fixture(n.writer());for(let i=0;i<31;i++)await f.change('allow',0,'fill_slot_'+i,{memberId:'member_'+i});
  const right=new PodGroupStore({store:n.writer()});armed=true;const running=f.change('allow'),rejected=assert.rejects(running,failure('LIMIT'));await entered.promise;
  const finalOwn={...f.own,memberId:'member_final'};await right.changePlanParticipant({...f.input,memberId:finalOwn.memberId,operation:'allow',expectedVersion:0,requestId:'fill_slot_final'},f.found.placement,binding(finalOwn));
  assert.deepEqual(await right.erasePlanParticipant(f.own),{erased:true});gate.release();await rejected;assert.ok(n.database.conflicts>0);
  assert.deepEqual(await right.readPlanParticipant(f.input,f.found.placement),{state:'none',version:0});
});
