import assert from 'node:assert/strict';
import test from 'node:test';
import { mountPodFeedView } from './pod-feed-view.mjs';
const settleView = async () => { for(let i=0;i<15;i++) await Promise.resolve(); };
const defer = () => { let resolve,reject; const promise=new Promise((a,b)=>{resolve=a;reject=b;}); return {promise,resolve,reject}; };
class ViewEvents {
  listeners = new Map();
  addEventListener(type, callback) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(callback); }
  removeEventListener(type, callback) { this.listeners.get(type)?.delete(callback); }
  dispatchEvent(event) {
    if (!event || typeof event.type !== 'string') throw new TypeError('Fixture event requires a type.');
    event.target ??= this; event.preventDefault ??= function() { this.defaultPrevented = true; }; event.stopPropagation ??= function() { this.cancelBubble = true; };
    event.currentTarget = this; for (const callback of [...this.listeners.get(event.type) || []]) callback.call(this, event);
    this['on' + event.type]?.(event);
    if (event.bubbles !== false && !event.cancelBubble && this.parentNode) this.parentNode.dispatchEvent(event);
    return !event.defaultPrevented;
  }
}
function viewMatches(node, selector) {
  if (selector.includes(',')) return selector.split(',').some(part => viewMatches(node, part.trim()));
  const last = selector.trim().startsWith('[') ? selector.trim() : selector.trim().split(/\s+/).at(-1), tag = /^([a-z][\w-]*)/i.exec(last)?.[1];
  if (tag && node.tagName !== tag.toUpperCase()) return false;
  if (last.startsWith('#') && node.id !== last.slice(1)) return false;
  for (const name of [...last.matchAll(/\.([\w-]+)/g)].map(value => value[1])) if (!node.className.split(/\s+/).includes(name)) return false;
  for (const [, name, quoted, plain] of last.matchAll(/\[([\w-]+)(?:=(?:["']([^"']*)["']|([^\]]+)))?\]/g)) {
    if (!node.hasAttribute(name) || (quoted ?? plain) !== undefined && node.getAttribute(name) !== (quoted ?? plain)) return false;
  }
  if (last.endsWith(':disabled') && !node.disabled) return false;
  return true;
}
class ViewNode extends ViewEvents {
  constructor(tag, document) { super(); this.tagName = tag.toUpperCase(); this.nodeName = this.tagName; this.ownerDocument = document; this.parentNode = null; this.children = []; this.attributes = new Map(); this.dataset = {}; this.style = {}; this._text = ''; this.value = ''; this.disabled = false; this.hidden = false; this.className = ''; this.id = ''; this.type = ''; this.name = ''; this.scrollTop = 0; this.scrollHeight = 100; this.clientHeight = 100; this.selectionStart = 0; this.selectionEnd = 0; }
  get childNodes() { return this.children; } get firstChild() { return this.children[0] ?? null; } get lastChild() { return this.children.at(-1) ?? null; }
  get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
  set textContent(value) { for (const child of this.children) { if (child.contains(this.ownerDocument.activeElement)) this.ownerDocument.activeElement = this.ownerDocument.body; child.parentNode = null; } this.children = []; this._text = String(value ?? ''); }
  set innerHTML(value) { if (value !== '') throw new Error('View fixture forbids HTML interpretation.'); this.replaceChildren(); } get innerHTML() { return this.textContent; }
  append(...nodes) { for (let node of nodes) { if (typeof node === 'string') { const text = new ViewNode('#text', this.ownerDocument); text.textContent = node; node = text; } node.remove(); node.parentNode = this; this.children.push(node); } }
  appendChild(node) { this.append(node); return node; }
  insertBefore(node, before) { if (node === before) return node; node.remove(); const index = before ? this.children.indexOf(before) : this.children.length; node.parentNode = this; this.children.splice(index < 0 ? this.children.length : index, 0, node); return node; }
  prepend(...nodes) { const old = [...this.children]; this.replaceChildren(...nodes, ...old); }
  replaceChildren(...nodes) { for (const child of this.children) { if (child.contains(this.ownerDocument.activeElement)) this.ownerDocument.activeElement = this.ownerDocument.body; child.parentNode = null; } this.children = []; this._text = ''; this.append(...nodes); }
  remove() { if (this.parentNode) { if (this.contains(this.ownerDocument.activeElement)) this.ownerDocument.activeElement = this.ownerDocument.body; const index = this.parentNode.children.indexOf(this); if (index >= 0) this.parentNode.children.splice(index, 1); this.parentNode = null; } }
  removeChild(node) { node.remove(); return node; }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  get isConnected() { return this === this.ownerDocument.body || this.parentNode?.isConnected === true; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); if (['id', 'name', 'type', 'class'].includes(name)) this[name === 'class' ? 'className' : name] = String(value); if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = String(value); }
  getAttribute(name) { if (['id', 'name', 'type', 'class'].includes(name)) return this[name === 'class' ? 'className' : name] || null; if (name.startsWith('data-')) return this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] ?? null; return this.attributes.get(name) ?? null; }
  hasAttribute(name) { return this.getAttribute(name) !== null; } removeAttribute(name) { this.attributes.delete(name); }
  querySelectorAll(selector) { return descendants(this).filter(node => viewMatches(node, selector)); } querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  closest(selector) { for (let node = this; node; node = node.parentNode) if (viewMatches(node, selector)) return node; return null; }
  get form() { return this.closest('form'); }
  get elements() { const controls = this.querySelectorAll('input,select,textarea,button'); controls.namedItem = name => controls.find(node => node.name === name || node.id === name) ?? null; return controls; }
  focus() { this.ownerDocument.activeElement = this; } blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
  setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
  requestSubmit() { this.dispatchEvent({ type: 'submit', bubbles: true }); }
  click() { if (this.disabled) return; const event = { type: 'click', bubbles: true }; this.dispatchEvent(event); if (!event.defaultPrevented && this.tagName === 'BUTTON' && this.type !== 'button') this.form?.requestSubmit(); }
  scrollIntoView(options) { (this.scrollCalls ??= []).push(options); } getBoundingClientRect() { return { top: 0, bottom: this.clientHeight, height: this.clientHeight }; }
}
class ViewDocument extends ViewEvents {
  constructor() { super(); this.defaultView = new ViewEvents(); this.defaultView.Event = class { constructor(type, options = {}) { this.type = type; Object.assign(this, options); } }; this.visibilityState = 'visible'; this.hidden = false; this.body = new ViewNode('body', this); this.activeElement = this.body; }
  createElement(tag) { return new ViewNode(tag, this); }
  createTextNode(value) { const node = new ViewNode('#text', this); node.textContent = value; return node; }
  getElementById(id) { return this.body.querySelector('#' + id); }
  querySelectorAll(selector) { return this.body.querySelectorAll(selector); }
}
const descendants = root => root.children.flatMap(child => [child, ...descendants(child)]);
const viewButton = (root, name) => descendants(root).find(node => node.tagName === 'BUTTON' && node.textContent === name);
function viewField(root, label) {
  const nodes = descendants(root), control = nodes.find(node => ['INPUT', 'TEXTAREA', 'SELECT'].includes(node.tagName) && node.getAttribute('aria-label') === label);
  if (control) return control;
  const tag = nodes.find(node => node.tagName === 'LABEL' && (node._text + node.children.filter(child => !['INPUT', 'TEXTAREA', 'SELECT'].includes(child.tagName)).map(child => child.textContent).join('')) === label);
  return tag && (tag.htmlFor ? root.ownerDocument.getElementById(tag.htmlFor) : descendants(tag).find(node => ['INPUT', 'TEXTAREA', 'SELECT'].includes(node.tagName)));
}
function viewTimer() {
  let sequence = 0; const jobs = new Map();
  return { jobs, setTimeout(callback) { const id = ++sequence; jobs.set(id, callback); return id; }, clearTimeout(id) { jobs.delete(id); },
    fire() { const next = jobs.entries().next().value; if (!next) return Promise.resolve(); jobs.delete(next[0]); return Promise.resolve(next[1]()); } };
}
const postId='post_'+'a'.repeat(64), commentId='comment_'+'b'.repeat(64);
const row=(id,text,kind='post',extra={})=>({id,kind,isMine:true,createdAt:1000,updatedAt:1000,revision:1,content:{text},author:{label:'Alice'},actions:{edit:true,cancel:false,remove:true},...extra});
const dto=data=>({targetAccountId:'acct_viewer',data:{podId:'pod_feed',...data}});
function fixture(entries=[]) {
  const document=new ViewDocument(), root=document.createElement('main'); document.body.append(root);
  const calls={history:[],create:[],comments:[],createComment:[],edit:[],editComment:[],remove:[],removeComment:[],retry:[],close:0}, behavior={}; let current=true;
  const handle={opened:Promise.resolve(dto({entries,nextCursor:null})),isCurrent:()=>current,close(){current=false;calls.close++;}};
  for(const method of Object.keys(calls).filter(key=>key!=='close'))handle[method]=async(...args)=>{calls[method].push(structuredClone(args)); if(behavior[method])return behavior[method](...args);
    if(method==='history')return dto({entries,nextCursor:null});
    if(method==='comments')return dto({parentId:args[0],parentRemoved:false,entries:[],nextCursor:null});
    if(method==='remove'||method==='removeComment')return dto({id:args.at(-1),removed:true,...(method==='removeComment'?{parentId:args[0]}:{})});
    const comment=method.includes('Comment'), input=args.at(-1), id=comment?commentId:postId;
    return dto({entry:row(id,input.content.text,comment?'comment':'post',comment?{parentId:args[0]}:{}),...(comment?{parentId:args[0]}:{})});
  };
  const timer=viewTimer();let sequence=0;const mounted=(options={})=>mountPodFeedView({root,handle,timer,createId:()=>`feed_request_${++sequence}`,...options});
  return {root,document,handle,calls,behavior,timer,mount:mounted,setCurrent:value=>{current=value;}};
}
test('feed is inline and opens its composer only from the compact Share button',async()=>{
  const f=fixture([row(postId,'Literal <img src=x> post')]),view=f.mount();await view.ready;
  const trigger=viewButton(f.root,'Share something with your Pod');assert.ok(trigger);assert.equal(trigger.getAttribute('aria-expanded'),'false');
  assert.ok(f.root.textContent.includes('Literal <img src=x> post'));assert.equal(descendants(f.root).some(n=>n.tagName==='IMG'),false);
  assert.equal(viewField(f.root,'Post').form.parentNode.hidden,true);trigger.click();await settleView();
  assert.equal(trigger.getAttribute('aria-expanded'),'true');assert.equal(f.document.activeElement,viewField(f.root,'Post'));view.close();
});
test('feed shows submitted text as Sending before durable receipt and reconciles without a history read',async()=>{
  const f=fixture(),gate=defer();f.behavior.create=()=>gate.promise;const view=f.mount();await view.ready;
  viewButton(f.root,'Share something with your Pod').click();const input=viewField(f.root,'Post');input.value='Immediate pending post';input.form.requestSubmit();
  assert.ok(f.root.textContent.includes('Immediate pending post'));assert.ok(f.root.textContent.includes('Sending'));assert.ok(f.root.querySelectorAll('[role=status]').some(n=>n.textContent==='Posting…'));
  assert.equal(f.calls.create.length,1);assert.equal(f.calls.history.length,0);assert.equal(descendants(f.root).some(n=>n.dataset.entryId===postId),false);
  input.value='Newer draft';gate.resolve(dto({entry:row(postId,'Immediate pending post')}));await settleView();
  assert.equal(f.root.textContent.split('Immediate pending post').length-1,1);assert.equal(f.root.textContent.includes('Sending'),false);assert.equal(input.value,'Newer draft');assert.equal(f.calls.history.length,0);view.close();
});
test('comments show Sending immediately and reconcile one receipt without re-reading history or losing other drafts',async()=>{
  const f=fixture([row(postId,'Parent post')]),gate=defer();f.behavior.createComment=()=>gate.promise;const view=f.mount();await view.ready;
  viewButton(f.root,'Share something with your Pod').click();viewField(f.root,'Post').value='Independent post draft';
  viewButton(f.root,'Comments').click();await settleView();const input=viewField(f.root,'Comment');input.value='Immediate pending comment';input.form.requestSubmit();
  assert.ok(f.root.textContent.includes('Immediate pending comment'));assert.ok(f.root.textContent.includes('Sending'));assert.equal(f.calls.createComment.length,1);
  assert.equal(descendants(f.root).some(n=>n.dataset.entryId===commentId),false);input.value='Newer comment draft';
  gate.resolve(dto({parentId:postId,entry:row(commentId,'Immediate pending comment','comment',{parentId:postId})}));await settleView();
  assert.equal(f.root.textContent.split('Immediate pending comment').length-1,1);assert.equal(input.value,'Newer comment draft');assert.equal(viewField(f.root,'Post').value,'Independent post draft');
  assert.equal(f.calls.comments.length,1);assert.equal(f.calls.history.length,0);view.close();
});
test('removed parent redacts its text and author while retaining independent comments and disabling fresh replies',async()=>{
  const f=fixture([row(postId,'PRIVATE_PARENT_BODY')]);f.behavior.comments=async()=>dto({parentId:postId,parentRemoved:true,entries:[row(commentId,'Independent surviving reply','comment',{parentId:postId,isMine:false,author:{label:'Bob'},actions:{edit:false,cancel:false,remove:true}})],nextCursor:null});
  const view=f.mount();await view.ready;viewButton(f.root,'Comments').click();await settleView();assert.ok(f.root.textContent.includes('Post removed'));assert.equal(f.root.textContent.includes('PRIVATE_PARENT_BODY'),false);
  assert.equal(descendants(f.root.querySelector('.pod-feed-card .pod-feed-actions')).filter(node=>node.tagName==='BUTTON').length,0);
  assert.ok(f.root.textContent.includes('Independent surviving reply'));assert.equal(viewField(f.root,'Comment').disabled,true);assert.equal(viewButton(f.root,'Post comment').disabled,true);view.close();
});
test('removing an edited post clears its copied editor body and preserves the comments surface',async()=>{
  const f=fixture([row(postId,'PRIVATE_REMOVED_EDITOR')]),view=f.mount();await view.ready;viewButton(f.root,'Edit').click();await settleView();assert.ok(viewField(f.root,'Edit text'));
  viewButton(f.root,'Remove').click();await settleView();assert.equal(viewField(f.root,'Edit text'),undefined);assert.equal(f.root.textContent.includes('PRIVATE_REMOVED_EDITOR'),false);assert.ok(viewButton(f.root,'Comments'));view.close();
});
test('unknown comment and rate-denied retry preserve exactly one provisional item and original attempt',async()=>{
  const f=fixture([row(postId,'Parent')]);f.behavior.createComment=async()=>{throw Object.assign(new Error(),{code:'POD_GROUP_UNKNOWN'});};let retries=0;
  f.behavior.retry=async()=>{if(++retries===1)throw Object.assign(new Error(),{code:'GROUP_HTTP_RATE_LIMIT'});return dto({parentId:postId,entry:row(commentId,'Uncertain comment','comment',{parentId:postId})});};
  const view=f.mount();await view.ready;viewButton(f.root,'Comments').click();await settleView();const input=viewField(f.root,'Comment');input.value='Uncertain comment';input.form.requestSubmit();await settleView();
  assert.equal(f.root.textContent.split('Uncertain comment').length-1,1);assert.ok(f.root.textContent.includes('Not confirmed'));viewButton(f.root,'Retry same request').click();await settleView();
  assert.equal(f.root.textContent.split('Uncertain comment').length-1,1);viewButton(f.root,'Retry same request').click();await settleView();assert.equal(f.root.textContent.split('Uncertain comment').length-1,1);assert.equal(f.calls.createComment.length,1);assert.equal(f.calls.retry.length,2);view.close();
});
test('refresh preserves an expanded comments form identity focus selection and drafts',async()=>{
  const f=fixture([row(postId,'Parent')]),view=f.mount();await view.ready;viewButton(f.root,'Comments').click();await settleView();const input=viewField(f.root,'Comment');input.value='Unsaved reply';input.focus();input.setSelectionRange(2,5);
  viewButton(f.root,'Refresh feed').click();await settleView();assert.equal(viewField(f.root,'Comment'),input);assert.equal(input.value,'Unsaved reply');assert.equal(f.document.activeElement,input);assert.deepEqual([input.selectionStart,input.selectionEnd],[2,5]);view.close();
});
for(const lifecycle of ['close','hidden','pagehide','guard'])test(`feed ${lifecycle} clears provisional text and rejects late durable repaint`,async()=>{
  const f=fixture(),gate=defer();f.behavior.create=()=>gate.promise;const view=f.mount();await view.ready;viewButton(f.root,'Share something with your Pod').click();const input=viewField(f.root,'Post');input.value='PRIVATE_RETIRED_PENDING';input.form.requestSubmit();
  if(lifecycle==='close')view.close();if(lifecycle==='hidden'){f.document.hidden=true;f.document.visibilityState='hidden';f.document.dispatchEvent({type:'visibilitychange'});}if(lifecycle==='pagehide')f.document.defaultView.dispatchEvent({type:'pagehide'});if(lifecycle==='guard'){f.setCurrent(false);viewButton(f.root,'Share something with your Pod').click();}
  gate.resolve(dto({entry:row(postId,'PRIVATE_RETIRED_PENDING')}));await settleView();assert.equal(f.root.textContent.includes('PRIVATE_RETIRED_PENDING'),false);assert.equal(input.value,'');assert.equal(f.calls.close,1);assert.equal(f.timer.jobs.size,0);
});
for(const kind of ['post','comment'])test(`canonical ${kind} refresh removes receipt overlays erased before their first read`,async()=>{
  const f=fixture(kind==='comment'?[row(postId,'Parent')]:[]),view=f.mount();await view.ready;
  if(kind==='comment'){viewButton(f.root,'Comments').click();await settleView();}else viewButton(f.root,'Share something with your Pod').click();
  const input=viewField(f.root,kind==='post'?'Post':'Comment');input.value='PRIVATE_ERASED_RECEIPT';input.form.requestSubmit();await settleView();assert.ok(f.root.textContent.includes('PRIVATE_ERASED_RECEIPT'));
  if(kind==='comment')f.behavior.comments=async()=>dto({parentId:postId,parentRemoved:false,entries:[],nextCursor:null});else f.behavior.history=async()=>dto({entries:[],nextCursor:null});
  viewButton(f.root,kind==='post'?'Refresh feed':'Refresh comments').click();await settleView();assert.equal(f.root.textContent.includes('PRIVATE_ERASED_RECEIPT'),false);view.close();
});
for(const kind of ['post','comment'])test(`canonical ${kind} omission clears a copied editor while preserving fresh drafts`,async()=>{
  const f=fixture([row(postId,kind==='post'?'PRIVATE_OMITTED_EDITOR':'Parent')]);if(kind==='comment')f.behavior.comments=async()=>dto({parentId:postId,parentRemoved:false,entries:[row(commentId,'PRIVATE_OMITTED_EDITOR','comment',{parentId:postId})],nextCursor:null});
  const view=f.mount();await view.ready;viewButton(f.root,'Share something with your Pod').click();viewField(f.root,'Post').value='Independent create draft';
  if(kind==='comment'){viewButton(f.root,'Comments').click();await settleView();viewField(f.root,'Comment').value='Independent reply draft';}
  const edits=descendants(f.root).filter(n=>n.tagName==='BUTTON'&&n.textContent==='Edit');edits.at(-1).click();await settleView();const copied=viewField(f.root,'Edit text');assert.equal(copied.value,'PRIVATE_OMITTED_EDITOR');
  if(kind==='post')f.behavior.history=async()=>dto({entries:[],nextCursor:null});else f.behavior.comments=async()=>dto({parentId:postId,parentRemoved:false,entries:[],nextCursor:null});
  viewButton(f.root,kind==='post'?'Refresh feed':'Refresh comments').click();await settleView();assert.equal(viewField(f.root,'Edit text'),undefined);assert.equal(copied.value,'');assert.equal(viewField(f.root,'Post').value,'Independent create draft');if(kind==='comment')assert.equal(viewField(f.root,'Comment').value,'Independent reply draft');view.close();
});
for(const failure of ['unsubscribe','observer','foreground','handle'])test(`feed teardown clears private DOM despite failing ${failure}`,async()=>{
  const f=fixture([row(postId,'PRIVATE_VISIBLE_POST')]);let hostile=false;
  if(failure==='observer')f.document.defaultView.MutationObserver=class{observe(){}disconnect(){throw new Error('PRIVATE_OBSERVER');}};
  if(failure==='handle'){const close=f.handle.close;f.handle.close=()=>{close();throw new Error('PRIVATE_CLOSE');};}
  const view=f.mount({onAuthChange:()=>()=>{if(failure==='unsubscribe')throw new Error('PRIVATE_UNSUBSCRIBE');},isForeground:()=>{if(hostile&&failure==='foreground')throw new Error('PRIVATE_GUARD');return true;}});await view.ready;
  viewButton(f.root,'Share something with your Pod').click();const input=viewField(f.root,'Post');input.value='PRIVATE_DRAFT';hostile=true;
  if(failure==='foreground')viewButton(f.root,'Share something with your Pod').click();else assert.doesNotThrow(()=>view.close());
  assert.equal(f.root.textContent.includes('PRIVATE'),false);assert.equal(input.value,'');assert.equal(f.calls.close,1);assert.equal(f.timer.jobs.size,0);
});
test('pending text sits next to the composer and idle time never refreshes an open thread',async()=>{
  const other='post_'+'d'.repeat(64),f=fixture([row(postId,'First'),row(other,'Second')]);f.behavior.comments=async id=>dto({parentId:id,parentRemoved:false,entries:[],nextCursor:null});const view=f.mount();await view.ready;
  const toggles=descendants(f.root).filter(n=>n.tagName==='BUTTON'&&n.textContent==='Comments');toggles[0].click();await settleView();toggles[1].click();await settleView();const reads=f.calls.comments.length;
  await f.timer.fire();await settleView();assert.equal(f.calls.comments.length,reads);assert.equal(f.timer.jobs.size,0);assert.equal(f.calls.comments.at(-1)[0],other);assert.equal(f.calls.comments.at(-1)[1].limit,5);assert.equal(f.calls.history.length,0);
  viewButton(f.root,'Share something with your Pod').click();const gate=defer();f.behavior.create=()=>gate.promise;viewField(f.root,'Post').value='Visible before acknowledgement';viewField(f.root,'Post').form.requestSubmit();
  const pendingNode=descendants(f.root).find(n=>n.className==='pod-feed-provisional'),list=f.root.querySelector('[aria-label="Pod feed"]');assert.ok(descendants(f.root).indexOf(pendingNode)<descendants(f.root).indexOf(list));view.close();gate.resolve(dto({entry:row(postId,'Visible before acknowledgement')}));await settleView();
});
test('throwing auth subscription consumes the opening settlement and wipes startup ownership',async()=>{
  const f=fixture(),gate=defer();f.handle.opened=gate.promise;let view;assert.doesNotThrow(()=>{view=f.mount({onAuthChange(){throw new Error('PRIVATE_SUBSCRIBE');}});});
  gate.reject(new Error('PRIVATE_OPEN_AFTER_SETUP'));await view.ready;await settleView();assert.equal(f.root.textContent,'');assert.equal(f.calls.close,1);assert.equal(f.timer.jobs.size,0);
});
test('synchronous auth retirement releases its returned subscription once and ignores the opening result',async()=>{
  const f=fixture(),gate=defer();f.handle.opened=gate.promise;let releases=0;
  const view=f.mount({onAuthChange(callback){f.setCurrent(false);callback();return()=>{releases++;};}});gate.resolve(dto({entries:[row(postId,'PRIVATE_LATE_STARTUP')],nextCursor:null}));await view.ready;
  assert.equal(releases,1);assert.equal(f.calls.close,1);assert.equal(f.root.textContent,'');view.close();assert.equal(releases,1);
});
test('canonical timestamps are shown compactly and removed parents clear time and context',async()=>{
  const f=fixture([row(postId,'Timestamped parent')]),view=f.mount();await view.ready;const stamp=f.root.querySelector('time');assert.equal(stamp.dateTime,new Date(1000).toISOString());assert.ok(stamp.textContent);
  viewButton(f.root,'Remove').click();await settleView();assert.equal(stamp.hidden,true);assert.equal(stamp.textContent,'');assert.equal(stamp.dateTime,'');view.close();
});
for(const changed of [false,true])test(`initial provisional is revealed and ACK follows only an unchanged draft=${!changed}`,async()=>{
  const f=fixture(),gate=defer();f.behavior.create=()=>gate.promise;const view=f.mount();await view.ready;viewButton(f.root,'Share something with your Pod').click();const input=viewField(f.root,'Post');input.value='Visible Sending';input.focus();input.form.requestSubmit();
  const pending=descendants(f.root).find(n=>n.className==='pod-feed-provisional');assert.equal(pending.scrollCalls.length,1);assert.equal(pending.scrollCalls[0].block,'nearest');
  if(changed){input.value='New writing';input.dispatchEvent({type:'input',bubbles:true});f.root.scrollTop=10;}
  gate.resolve(dto({entry:row(postId,'Visible Sending')}));await settleView();const canonical=descendants(f.root).find(n=>n.tagName==='ARTICLE'&&n.dataset.entryId===postId);assert.equal(canonical.scrollCalls?.length??0,changed?0:1);if(changed)assert.equal(input.value,'New writing');view.close();
});
test('new posts do not detach a focused composing comment subtree during a canonical feed refresh',async()=>{
  const f=fixture([row(postId,'Existing post')]),view=f.mount();await view.ready;viewButton(f.root,'Comments').click();await settleView();const input=viewField(f.root,'Comment');input.value='Draft 日本';input.focus();input.setSelectionRange(2,4);input.form.dispatchEvent({type:'compositionstart',bubbles:true});
  f.behavior.history=async()=>dto({entries:[row('post_'+'d'.repeat(64),'Newer post'),row(postId,'Existing post')],nextCursor:null});viewButton(f.root,'Refresh feed').click();await settleView();assert.equal(f.document.activeElement,input);assert.equal(input.isConnected,true);assert.deepEqual([input.selectionStart,input.selectionEnd],[2,4]);
  input.form.requestSubmit();await settleView();assert.equal(f.calls.createComment.length,0);input.form.dispatchEvent({type:'compositionend',bubbles:true});view.close();
});
test('feed foreground subscription switches one selected thread and ignores retired callbacks without idle history',async()=>{
  const other='post_'+'d'.repeat(64),f=fixture([row(postId,'First post'),row(other,'Second post')]),streams=[];
  f.handle.subscribe=(options,callbacks)=>{const stream={options,callbacks,closed:0};streams.push(stream);return{close(){stream.closed++;}};};
  const view=f.mount();await view.ready;assert.equal(streams.length,1);assert.deepEqual(streams[0].options,{});assert.equal(f.timer.jobs.size,0);
  for(let i=0;i<25;i++)streams[0].callbacks.onEntry(row('post_'+i.toString(16).padStart(64,'0'),'Bounded peer '+i,'post',{isMine:false}));
  assert.equal(f.root.querySelectorAll('.pod-feed-card').length,22);assert.ok(f.root.textContent.includes('Refresh this page'));assert.ok(f.root.textContent.includes('First post'));
  streams[0].callbacks.onEntry(row('post_'+'e'.repeat(64),'Peer post','post',{isMine:false}));assert.ok(f.root.textContent.includes('Peer post'));
  const toggles=descendants(f.root).filter(n=>n.tagName==='BUTTON'&&n.textContent==='Comments');
  toggles.find(n=>n.closest('article').dataset.entryId===postId).click();await settleView();
  assert.equal(streams[0].closed,1);assert.deepEqual(streams.at(-1).options,{parentId:postId});const first=streams.at(-1);
  const input=viewField(f.root,'Comment');input.value='Unsent reply';input.focus();input.setSelectionRange(2,4);
  first.callbacks.onEntry(row('post_'+'f'.repeat(64),'New post while replying','post',{isMine:false}));
  assert.ok(f.root.textContent.includes('New post while replying'));assert.equal(f.document.activeElement,input);assert.deepEqual([input.selectionStart,input.selectionEnd],[2,4]);
  first.callbacks.onEntry(row(commentId,'Peer reply','comment',{parentId:postId,isMine:false}));assert.ok(f.root.textContent.includes('Peer reply'));assert.equal(input.value,'Unsent reply');assert.equal(f.document.activeElement,input);
  toggles.find(n=>n.closest('article').dataset.entryId===other).click();await settleView();assert.equal(first.closed,1);assert.deepEqual(streams.at(-1).options,{parentId:other});
  first.callbacks.onEntry(row('comment_'+'f'.repeat(64),'PRIVATE_RETIRED_PARENT','comment',{parentId:postId}));assert.equal(f.root.textContent.includes('PRIVATE_RETIRED_PARENT'),false);
  const reads=f.calls.comments.length;streams.at(-1).callbacks.onMissed();await f.timer.fire();await settleView();assert.equal(f.calls.comments.length,reads);assert.equal(f.calls.history.length,0);
  streams.at(-1).callbacks.onClosed();assert.equal(f.root.textContent,'');assert.equal(f.calls.close,1);assert.equal(streams.at(-1).closed,1);view.close();
});

test('feed stream rows survive a held manual comments read and sender ACK merges once without reviving local removal',async()=>{
  const f=fixture([row(postId,'Parent')]),streams=[],gate=defer(),ack=defer();f.handle.subscribe=(options,callbacks)=>{streams.push(callbacks);return{close(){}};};
  const view=f.mount();await view.ready;f.behavior.comments=()=>gate.promise;viewButton(f.root,'Comments').click();await settleView();
  streams.at(-1).onEntry(row(commentId,'Peer during page read','comment',{parentId:postId,isMine:false}));gate.resolve(dto({parentId:postId,parentRemoved:false,entries:[],nextCursor:null}));await settleView();assert.ok(f.root.textContent.includes('Peer during page read'));
  const saved=row('comment_'+'c'.repeat(64),'Own streamed reply','comment',{parentId:postId});f.behavior.createComment=()=>ack.promise;
  const input=viewField(f.root,'Comment');input.value=saved.content.text;input.form.requestSubmit();await settleView();assert.ok(f.root.textContent.includes('Sending'));
  streams.at(-1).onEntry(saved);ack.resolve(dto({parentId:postId,entry:saved}));await settleView();assert.equal(descendants(f.root).filter(n=>n.tagName==='ARTICLE'&&n.dataset.entryId===saved.id).length,1);assert.equal(f.calls.comments.length,1);
  f.behavior.removeComment=async()=>dto({parentId:postId,id:saved.id,removed:true});const article=descendants(f.root).find(n=>n.tagName==='ARTICLE'&&n.dataset.entryId===saved.id);viewButton(article,'Remove').click();await settleView();streams.at(-1).onEntry(saved);
  assert.equal(descendants(f.root).some(n=>n.dataset.entryId===saved.id),false);view.close();
});

test('main Feed appends an older physical batch without replacing visible posts or fetching comments',async()=>{
  const olderId='post_'+'c'.repeat(64),f=fixture([row(postId,'Newest retained')]);f.handle.opened=Promise.resolve(dto({entries:[row(postId,'Newest retained')],nextCursor:'cursor_1'}));
  f.behavior.history=async()=>dto({entries:[row(olderId,'Older retained')],nextCursor:'cursor_2'});const view=f.mount();await view.ready;
  const list=f.root.querySelector('[aria-label="Pod feed"]'),existing=list.children[0];(viewButton(f.root,'Load older')??viewButton(f.root,'Older')).click();await settleView();
  assert.ok(f.root.textContent.includes('Newest retained'),'Loading older posts replaced the current visible batch.');assert.ok(f.root.textContent.includes('Older retained'));assert.equal(list.children[0],existing);
  assert.equal(f.calls.history.length,1);assert.equal(f.calls.history[0][0].cursor,'cursor_1');assert.equal(f.calls.comments.length,0);assert.ok(viewButton(f.root,'Load older'));view.close();
});

test('older Feed fetch preserves the latest live rows, retained revision, focused comment and scroll anchor',async()=>{
  const olderId='post_'+'c'.repeat(64),peerId='post_'+'d'.repeat(64),second='post_'+'e'.repeat(64),f=fixture([row(postId,'Newest'),row(second,'Second')]),gate=defer(),streams=[];
  f.handle.opened=Promise.resolve(dto({entries:[row(postId,'Newest'),row(second,'Second')],nextCursor:'cursor_1'}));f.handle.subscribe=(options,callbacks)=>{streams.push(callbacks);return{close(){}};};
  f.behavior.history=()=>gate.promise;const view=f.mount();await view.ready;viewButton(f.root,'Comments').click();await settleView();const draft=viewField(f.root,'Comment');draft.value='Retained reply draft';draft.focus();draft.setSelectionRange(2,6);
  f.root.scrollTop=100;f.root.getBoundingClientRect=()=>({top:0,bottom:200,height:200});const list=f.root.querySelector('[aria-label="Pod feed"]');
  for(const li of list.children)li.getBoundingClientRect=()=>({top:list.children.indexOf(li)*100-f.root.scrollTop,bottom:(list.children.indexOf(li)+1)*100-f.root.scrollTop,height:100});
  const parent=list.children[0];draft.getBoundingClientRect=()=>({top:parent.getBoundingClientRect().top+40,bottom:parent.getBoundingClientRect().top+80,height:40});
  (viewButton(f.root,'Load older')??viewButton(f.root,'Older')).click();await settleView();
  streams.at(-1).onEntry(row(peerId,'Latest peer arrival'));streams.at(-1).onEntry(row(postId,'Fresh live edit','post',{revision:3}));
  gate.resolve(dto({entries:[row(postId,'Stale overlap'),row(olderId,'Older arrival')],nextCursor:null}));await settleView();
  for(const text of ['Latest peer arrival','Fresh live edit','Older arrival','Second'])assert.ok(f.root.textContent.includes(text),text);
  assert.equal(f.root.textContent.includes('Stale overlap'),false);const retainedCard=descendants(f.root).find(node=>node.tagName==='ARTICLE'&&node.dataset.entryId===postId);assert.equal(viewField(retainedCard,'Comment')===draft,true);assert.equal(f.document.activeElement===draft,true);assert.equal(draft.value,'Retained reply draft');assert.deepEqual([draft.selectionStart,draft.selectionEnd],[2,6]);
  assert.equal(f.root.scrollTop,200);assert.equal(f.calls.comments.length,1);view.close();
});

test('empty and failed older Feed batches retain rows and consume only successful physical cursors',async()=>{
  const f=fixture([row(postId,'Keep visible')]);f.handle.opened=Promise.resolve(dto({entries:[row(postId,'Keep visible')],nextCursor:'cursor_1'}));let attempt=0;
  f.behavior.history=async()=>{if(++attempt===2)throw new Error('PRIVATE_READ');return dto({entries:[],nextCursor:attempt===1?'cursor_2':null});};
  const view=f.mount();await view.ready;const older=()=>viewButton(f.root,'Load older')??viewButton(f.root,'Older');older().click();await settleView();assert.ok(f.root.textContent.includes('Keep visible'));
  older().click();await settleView();assert.ok(f.root.textContent.includes('Keep visible'));older().click();await settleView();assert.deepEqual(f.calls.history.map(args=>args[0].cursor),['cursor_1','cursor_2','cursor_2']);
  assert.equal(older().hidden,true);view.close();
});

test('Feed retains safe explicit window continuation for local drafts and comment state',async()=>{
  const f=fixture([row(postId,'Initial window')]);f.handle.opened=Promise.resolve(dto({entries:[row(postId,'Initial window')],nextCursor:'cursor_1'}));
  f.behavior.history=async({cursor})=>{const index=cursor===null?0:Number(cursor.split('_')[1]);return dto({entries:[row('post_'+index.toString(16).padStart(64,'0'),'Batch '+index)],nextCursor:'cursor_'+(index+1)});};
  const view=f.mount();await view.ready;for(let n=0;n<4;n++){(viewButton(f.root,'Load older')??viewButton(f.root,'Older')).click();await settleView();}
  assert.equal(f.root.querySelectorAll('.pod-feed-card').length,5);const continuation=viewButton(f.root,'Continue to older posts');assert.ok(continuation);
  viewButton(f.root,'Share something with your Pod').click();const compose=viewField(f.root,'Post');compose.value='Keep global draft';viewButton(f.root,'Comments').click();await settleView();
  const comment=viewField(f.root,'Comment');comment.value='Protected comment';continuation.click();await settleView();assert.equal(f.calls.history.length,4);assert.equal(comment.value,'Protected comment');assert.equal(comment.isConnected,true);
  comment.value='';viewButton(f.root,'Comments').click();await settleView();continuation.click();await settleView();assert.equal(f.calls.history.length,5);assert.equal(compose.value,'Keep global draft');assert.equal(f.root.textContent.includes('Initial window'),false);assert.equal(f.root.querySelectorAll('.pod-feed-card').length,1);
  viewButton(f.root,'Refresh feed').click();await settleView();assert.equal(f.calls.history.at(-1)[0].cursor,null);view.close();
});

for(const operation of ['post','remove'])test(`held passive older Feed read lets an explicit ${operation} supersede it without stale repaint`,async()=>{
  const f=fixture([row(postId,'PRIVATE_OLD_BODY')]),gate=defer(),created='post_'+'f'.repeat(64);f.handle.opened=Promise.resolve(dto({entries:[row(postId,'PRIVATE_OLD_BODY')],nextCursor:'cursor_1'}));
  f.behavior.history=()=>gate.promise;f.behavior.create=async()=>dto({entry:row(created,'New durable post')});const view=f.mount();await view.ready;
  viewButton(f.root,'Share something with your Pod').click();const input=viewField(f.root,'Post');input.value='New durable post';viewButton(f.root,'Load older').click();await settleView();
  assert.equal(viewButton(f.root,'Post').disabled,false,'A passive older read blocked the ready composer');assert.equal(viewButton(f.root,'Remove').disabled,false);
  if(operation==='post')input.form.requestSubmit();else viewButton(f.root,'Remove').click();await settleView();
  assert.equal(f.calls[operation==='post'?'create':'remove'].length,1);gate.resolve(dto({entries:[row(postId,'PRIVATE_STALE_REPLAY'),row('post_'+'c'.repeat(64),'Unowned late page')],nextCursor:'cursor_2'}));await settleView();
  assert.equal(f.root.textContent.includes('PRIVATE_STALE_REPLAY'),false);assert.equal(f.root.textContent.includes('Unowned late page'),false);
  if(operation==='post')assert.ok(f.root.textContent.includes('New durable post'));else assert.equal(f.root.textContent.includes('PRIVATE_OLD_BODY'),false);
  viewButton(f.root,'Load older').click();await settleView();assert.equal(f.calls.history.at(-1)[0].cursor,'cursor_1');view.close();
});

test('Feed keeps newest captured live revision when same-ID callbacks arrive out of order during a blocking refresh',async()=>{
  const f=fixture([row(postId,'Original')]),gate=defer(),streams=[];f.handle.subscribe=(scope,hooks)=>{streams.push(hooks);return{close(){}};};
  const view=f.mount();await view.ready;f.behavior.history=()=>gate.promise;viewButton(f.root,'Refresh feed').click();await settleView();
  streams[0].onEntry(row(postId,'Highest captured','post',{revision:3}));streams[0].onEntry(row(postId,'Lower delayed','post',{revision:1}));
  gate.resolve(dto({entries:[row(postId,'Page revision','post',{revision:2})],nextCursor:null}));await settleView();assert.ok(f.root.textContent.includes('Highest captured'));assert.equal(f.root.textContent.includes('Lower delayed'),false);view.close();
});

test('Feed orders delayed live creates by canonical time and ID while retaining anonymous physical stubs',async()=>{
  const newest='post_'+'f'.repeat(64),middle='post_'+'d'.repeat(64),late='post_'+'c'.repeat(64),newer='post_'+'e'.repeat(64),streams=[];
  const f=fixture([row(newest,'Canonical newest','post',{createdAt:5000,updatedAt:5000}),{id:middle,kind:'post',removed:true},row(postId,'Canonical oldest')]);
  f.handle.subscribe=(scope,hooks)=>{streams.push(hooks);return{close(){}};};const view=f.mount();await view.ready;
  streams[0].onEntry(row(late,'First arrival older','post',{createdAt:3000,updatedAt:3000}));streams[0].onEntry(row(newer,'Second arrival newer','post',{createdAt:4000,updatedAt:4000}));
  const order=()=>f.root.querySelectorAll('.pod-feed-card').map(card=>card.dataset.entryId);assert.deepEqual(order().filter(id=>id!==middle),[newest,newer,late,postId]);
  assert.ok(order().indexOf(newest)<order().indexOf(middle));assert.ok(order().indexOf(middle)<order().indexOf(postId));
  streams[0].onEntry(row(late,'Duplicate own receipt','post',{createdAt:3000,updatedAt:3000}));assert.equal(order().filter(id=>id===late).length,1);view.close();
});

test('Feed boundary reports its held passive read without losing focused fallback or locking Share',async()=>{
  const f=fixture([row(postId,'Visible')]),gate=defer();f.handle.opened=Promise.resolve(dto({entries:[row(postId,'Visible')],nextCursor:'cursor_1'}));f.behavior.history=()=>gate.promise;
  const view=f.mount();await view.ready;const older=viewButton(f.root,'Load older');older.focus();older.click();await settleView();
  assert.equal(older.textContent,'Loading older posts…');assert.equal(f.document.activeElement===older,true);assert.equal(older.getAttribute('aria-disabled'),'true');assert.equal(viewButton(f.root,'Share something with your Pod').disabled,false);
  gate.resolve(dto({entries:[],nextCursor:null}));await settleView();assert.equal(older.hidden,true);assert.equal(older.textContent,'Load older');view.close();
});

test('a late superseded Feed append error cannot replace an unknown mutation or its exact retry',async()=>{
  const f=fixture([row(postId,'Visible')]),gate=defer(),saved='post_'+'e'.repeat(64);f.handle.opened=Promise.resolve(dto({entries:[row(postId,'Visible')],nextCursor:'cursor_1'}));f.behavior.history=()=>gate.promise;
  f.behavior.create=async()=>{throw Object.assign(new Error(),{code:'POD_GROUP_UNKNOWN'});};f.behavior.retry=async()=>dto({entry:row(saved,'Exact unknown post')});
  const view=f.mount();await view.ready;viewButton(f.root,'Load older').click();viewButton(f.root,'Share something with your Pod').click();const input=viewField(f.root,'Post');input.value='Exact unknown post';input.form.requestSubmit();await settleView();
  gate.reject(new Error('PRIVATE_LATE_READ'));await settleView();assert.ok(f.root.textContent.includes('Not confirmed'));assert.equal(f.root.textContent.includes('Could not load older'),false);assert.equal(f.calls.create.length,1);
  viewButton(f.root,'Retry same request').click();await settleView();assert.equal(f.calls.retry.length,1);assert.equal(f.root.textContent.split('Exact unknown post').length-1,1);view.close();
});

test('older Feed rows cannot revive a locally removed post or its author/time/actions',async()=>{
  const f=fixture([row(postId,'PRIVATE_REMOVED_PAGE')]);f.handle.opened=Promise.resolve(dto({entries:[row(postId,'PRIVATE_REMOVED_PAGE')],nextCursor:'cursor_1'}));
  f.behavior.history=async()=>dto({entries:[row(postId,'PRIVATE_STALE_PAGE')],nextCursor:null});const view=f.mount();await view.ready;viewButton(f.root,'Remove').click();await settleView();viewButton(f.root,'Load older').click();await settleView();
  assert.equal(f.root.textContent.includes('PRIVATE'),false);const card=f.root.querySelector('.pod-feed-card');assert.equal(card.querySelector('time').hidden,true);assert.equal(viewButton(card,'Edit'),undefined);assert.equal(viewButton(card,'Remove'),undefined);view.close();
});

function scrollFixture(f){
  f.root.className='competition-content';let sequence=0;const frames=new Map();f.document.defaultView.requestAnimationFrame=callback=>{const id=++sequence;frames.set(id,callback);return id;};f.document.defaultView.cancelAnimationFrame=id=>frames.delete(id);
  return()=>{for(const [id,callback]of[...frames]){frames.delete(id);callback();}};
}
test('Feed boundary requires deliberate gestures and pauses when its newer page is still visible',async()=>{
  const f=fixture([row(postId,'Visible')]),frame=scrollFixture(f);f.handle.opened=Promise.resolve(dto({entries:[row(postId,'Visible')],nextCursor:'cursor_1'}));let page=1;
  f.behavior.history=async()=>dto({entries:[],nextCursor:'cursor_'+(++page)});const view=f.mount();await view.ready;
  f.root.dispatchEvent({type:'scroll',timeStamp:1});frame();await settleView();assert.equal(f.calls.history.length,0);
  for(let gesture=0;gesture<4;gesture++){
    const stamp=1000+gesture*1000;f.root.dispatchEvent({type:'wheel',deltaY:100,deltaX:0,timeStamp:stamp});frame();await settleView();
    f.root.dispatchEvent({type:'scroll',timeStamp:stamp+10});f.root.dispatchEvent({type:'wheel',deltaY:80,deltaX:0,timeStamp:stamp+20});frame();await settleView();assert.equal(f.calls.history.length,gesture+1);
  }
  assert.ok(viewButton(f.root,'Continue to older posts'));f.root.dispatchEvent({type:'wheel',deltaY:100,deltaX:0,timeStamp:6000});frame();await settleView();assert.equal(f.calls.history.length,4);
  view.close();for(const type of ['wheel','scroll','touchstart','touchmove','touchend','touchcancel','keydown'])assert.equal(f.root.listeners.get(type)?.size??0,0);
});

test('Feed explicit window navigation keeps only twenty starts and Refresh always returns latest',async()=>{
  const f=fixture([row(postId,'Initial')]);f.handle.opened=Promise.resolve(dto({entries:[row(postId,'Initial')],nextCursor:'cursor_1'}));
  f.behavior.history=async({cursor})=>{const index=cursor===null?0:Number(cursor.slice(7));return dto({entries:[row('post_'+index.toString(16).padStart(64,'0'),'Physical '+index)],nextCursor:'cursor_'+(index+1)});};
  const view=f.mount();await view.ready;for(let window=0;window<25;window++){
    if(window){viewButton(f.root,'Continue to older posts').click();await settleView();}
    for(let page=0;page<4;page++){viewButton(f.root,'Load older').click();await settleView();}
  }
  let back=0;while(!viewButton(f.root,'Newer posts').hidden){assert.ok(back++<20);viewButton(f.root,'Newer posts').click();await settleView();}
  assert.equal(back,19);assert.notEqual(f.calls.history.at(-1)[0].cursor,null);viewButton(f.root,'Refresh feed').click();await settleView();assert.equal(f.calls.history.at(-1)[0].cursor,null);assert.equal(viewButton(f.root,'Newer posts').hidden,true);view.close();
});

test('Feed owner retirement disposes the boundary and ignores a late older page in a replacement view',async()=>{
  const f=fixture([row(postId,'PRIVATE_OLD_OWNER')]),frame=scrollFixture(f),gate=defer();f.handle.opened=Promise.resolve(dto({entries:[row(postId,'PRIVATE_OLD_OWNER')],nextCursor:'cursor_1'}));f.behavior.history=()=>gate.promise;
  const old=f.mount();await old.ready;viewButton(f.root,'Load older').click();const next=fixture([row('post_'+'f'.repeat(64),'New owner')]);const current=mountPodFeedView({root:f.root,handle:next.handle});await current.ready;
  gate.resolve(dto({entries:[row(postId,'PRIVATE_LATE_OLD_OWNER')],nextCursor:null}));await settleView();frame();assert.equal(f.root.textContent.includes('PRIVATE'),false);assert.ok(f.root.textContent.includes('New owner'));assert.equal(f.calls.close,1);current.close();
});

for(const destination of ['Feed refresh','comments'])test(`explicit ${destination} waits for a held passive Feed read while composing remains usable`,async()=>{
  const f=fixture([row(postId,'Visible')]),gate=defer();f.handle.opened=Promise.resolve(dto({entries:[row(postId,'Visible')],nextCursor:'cursor_1'}));let active=0,maximum=0,reads=0;
  f.behavior.history=async()=>{active++;maximum=Math.max(maximum,active);try{if(++reads===1)await gate.promise;return dto({entries:[row(postId,'Current visible')],nextCursor:null});}finally{active--;}};
  f.behavior.comments=async()=>{active++;maximum=Math.max(maximum,active);try{return dto({parentId:postId,parentRemoved:false,entries:[],nextCursor:null});}finally{active--;}};
  const view=f.mount();await view.ready;viewButton(f.root,'Load older').click();await settleView();
  viewButton(f.root,destination==='Feed refresh'?'Refresh feed':'Comments').click();await settleView();assert.equal(f.calls.history.length+f.calls.comments.length,1,'An explicit read overlapped the unresolved physical append');
  viewButton(f.root,'Share something with your Pod').click();assert.equal(viewButton(f.root,'Post').disabled,false);viewField(f.root,'Post').value='Usable draft';
  gate.resolve(dto({entries:[],nextCursor:'cursor_2'}));await settleView();assert.equal(f.calls.history.length+f.calls.comments.length,2);assert.equal(maximum,1);assert.equal(viewField(f.root,'Post').value,'Usable draft');view.close();
});

test('a focused Feed fallback reaches a stable end message without moving scroll or requesting another page',async()=>{
  const f=fixture([row(postId,'Visible')]);f.handle.opened=Promise.resolve(dto({entries:[row(postId,'Visible')],nextCursor:'cursor_1'}));f.behavior.history=async()=>dto({entries:[],nextCursor:null});
  const view=f.mount();await view.ready;const older=viewButton(f.root,'Load older');f.root.scrollTop=120;older.focus();older.click();await settleView();
  const end=f.root.querySelector('.pod-feed-end');assert.ok(end);assert.equal(end.hidden,false);assert.equal(f.document.activeElement===end,true);assert.equal(f.root.scrollTop,120);assert.equal(f.calls.history.length,1);view.close();
});

for(const focused of ['Share','comment'])test(`Feed anchors the visible reader card when a focused ${focused} draft is offscreen during older/live overlap`,async()=>{
  const first='post_'+'f'.repeat(64),second='post_'+'e'.repeat(64),peer='post_'+'d'.repeat(64),gate=defer(),streams=[];
  const entries=[row(first,'First visible','post',{createdAt:5000,updatedAt:5000}),row(second,'Second visible','post',{createdAt:3000,updatedAt:3000}),row(postId,'Last parent')];
  const f=fixture(entries);f.root.className='competition-content';f.handle.opened=Promise.resolve(dto({entries,nextCursor:'cursor_1'}));f.behavior.history=()=>gate.promise;f.handle.subscribe=(scope,hooks)=>{streams.push(hooks);return{close(){}};};
  const view=f.mount();await view.ready;const list=f.root.querySelector('[aria-label="Pod feed"]');f.root.getBoundingClientRect=()=>({top:0,bottom:150,height:150});
  for(const li of list.children)li.getBoundingClientRect=()=>({top:list.children.indexOf(li)*100-f.root.scrollTop,bottom:(list.children.indexOf(li)+1)*100-f.root.scrollTop,height:100});
  let input,reader;
  if(focused==='Share'){
    viewButton(f.root,'Share something with your Pod').click();input=viewField(f.root,'Post');input.getBoundingClientRect=()=>({top:-300,bottom:-220,height:80});f.root.scrollTop=100;reader=list.children[1];
  }else{
    const parent=list.children[2],article=parent.querySelector('article');viewButton(article,'Comments').click();await settleView();input=viewField(article,'Comment');
    input.getBoundingClientRect=()=>({top:parent.getBoundingClientRect().top+200,bottom:parent.getBoundingClientRect().top+280,height:80});reader=list.children[0];
  }
  input.value='Retained offscreen draft';input.focus();input.setSelectionRange(2,7);const offset=reader.getBoundingClientRect().top;
  viewButton(f.root,'Load older').click();await settleView();streams.at(-1).onEntry(row(peer,'Live during older','post',{createdAt:focused==='Share'?6000:2000,updatedAt:6000}));
  assert.equal(reader.getBoundingClientRect().top,offset,'Offscreen form focus displaced the actual reader card');assert.equal(f.document.activeElement===input,true);assert.deepEqual([input.selectionStart,input.selectionEnd],[2,7]);
  gate.resolve(dto({entries:[],nextCursor:null}));await settleView();assert.equal(reader.getBoundingClientRect().top,offset);assert.equal(input.value,'Retained offscreen draft');assert.equal(f.calls.history.length,1);view.close();
});

const rollingId=index=>'post_'+index.toString(16).padStart(64,'0');
async function rollingFeed(count=1){
  const initial=row(rollingId(0),'Initial physical page','post',{createdAt:100000,updatedAt:100000}),f=fixture([initial]),frame=scrollFixture(f);
  f.handle.opened=Promise.resolve(dto({entries:[initial],nextCursor:'cursor_1'}));
  f.behavior.history=async({cursor})=>{const page=Number(cursor.slice(7));return dto({entries:Array.from({length:count},(_,offset)=>row(rollingId(page*3+offset),'Physical '+page+':'+offset,'post',{createdAt:100000-(page*3+offset)*100,updatedAt:100000})),nextCursor:'cursor_'+(page+1)});};
  const view=f.mount();await view.ready;for(let page=0;page<4;page++){viewButton(f.root,'Load older').click();await settleView();}
  const list=f.root.querySelector('[aria-label="Pod feed"]');f.root.getBoundingClientRect=()=>({top:0,bottom:200,height:200});
  const geometry=()=>{for(const li of list.children)li.getBoundingClientRect=()=>({top:list.children.indexOf(li)*100-f.root.scrollTop,bottom:(list.children.indexOf(li)+1)*100-f.root.scrollTop,height:100});};
  geometry();let gesture=0;const scroll=async()=>{f.root.dispatchEvent({type:'wheel',deltaY:120,deltaX:0,timeStamp:1000+(gesture++)*1000});frame();await settleView();};
  return{...f,view,list,geometry,scroll};
}

test('fresh Feed boundary gestures continue past five physical pages with bounded rows and stable visible overlap',async()=>{
  const f=await rollingFeed(3);assert.equal(f.calls.history.length,4);assert.equal(f.list.children.length,13);f.root.scrollTop=1000;
  const reader=f.list.children[10],offset=reader.getBoundingClientRect().top;await f.scroll();
  assert.equal(f.calls.history.length,5,'A fresh sixth-page gesture hit a hard history cap');assert.equal(f.calls.history.at(-1)[0].limit,3);assert.equal(f.calls.history.at(-1)[0].cursor,'cursor_5');
  assert.equal(f.list.children.length,15);assert.equal(f.root.textContent.includes('Initial physical page'),false);assert.equal(reader.isConnected,true);assert.equal(reader.getBoundingClientRect().top,offset);
  f.geometry();await f.scroll();assert.equal(f.calls.history.length,6);assert.equal(f.list.children.length,15);assert.equal(reader.getBoundingClientRect().top,offset);f.view.close();
});

for(const protection of ['collapsed draft','IME','expanded comments','edit','focused control'])test(`Feed rolling eviction pauses on a protected offscreen ${protection} and retries the exact cursor after release`,async()=>{
  const f=await rollingFeed(),first=f.list.children[0],card=first.querySelector('article');f.root.scrollTop=350;let input;
  if(['collapsed draft','IME','expanded comments'].includes(protection)){
    viewButton(card,'Comments').click();await settleView();input=viewField(card,'Comment');
    if(protection==='collapsed draft')input.value='PRIVATE_COLLAPSED_DRAFT';
    if(protection==='IME')input.form.dispatchEvent({type:'compositionstart',bubbles:true});
    if(protection!=='expanded comments')viewButton(card,'Comments').click();
  }
  if(protection==='edit')viewButton(card,'Edit').click();
  if(protection==='focused control')viewButton(card,'Edit').focus();
  const before=f.calls.history.length;await f.scroll();assert.equal(f.calls.history.length,before);assert.ok(f.root.textContent.includes('paused'),'A protected eviction silently stopped');assert.equal(first.isConnected,true);
  if(input){if(protection==='collapsed draft')assert.equal(input.value,'PRIVATE_COLLAPSED_DRAFT');input.value='';if(protection==='IME')input.form.dispatchEvent({type:'compositionend',bubbles:true});if(protection==='expanded comments')viewButton(card,'Comments').click();}
  if(protection==='edit')viewButton(f.root,'Discard edit').click();
  if(protection==='focused control')viewButton(f.root,'Continue to older posts').focus();
  await f.scroll();assert.equal(f.calls.history.length,before+1);assert.equal(f.calls.history.at(-1)[0].cursor,'cursor_5');f.view.close();
});

test('Feed rechecks rolling eviction after a held response and retains its cursor when the candidate becomes visible',async()=>{
  const f=await rollingFeed(),gate=defer(),original=f.behavior.history;f.root.scrollTop=350;f.behavior.history=()=>gate.promise;await f.scroll();assert.equal(f.calls.history.length,5);
  f.root.scrollTop=0;const before=[...f.list.children];gate.resolve(await original({cursor:'cursor_5'}));await settleView();assert.deepEqual(f.list.children.map(node=>node.querySelector('article').dataset.entryId),before.map(node=>node.querySelector('article').dataset.entryId));
  assert.ok(f.root.textContent.includes('paused'));f.root.scrollTop=350;f.behavior.history=original;await f.scroll();assert.equal(f.calls.history.length,6);assert.equal(f.calls.history.at(-1)[0].cursor,'cursor_5');f.view.close();
});

test('Feed preserves the visible card when a successful older read clears a multi-line pause notice', async () => {
  const f = await rollingFeed(3), first = f.list.children[0], reader = f.list.children[8];
  const status = f.root.querySelector('[role="status"]');
  for (const li of f.list.children) li.getBoundingClientRect = () => {
    const top = (status.textContent ? 84 : 0) + f.list.children.indexOf(li) * 100 - f.root.scrollTop;
    return { top, bottom: top + 100, height: 100 };
  };
  f.root.scrollTop = 850;
  viewButton(first, 'Edit').click(); await f.scroll(); assert.match(status.textContent, /paused/);
  viewButton(f.root, 'Discard edit').click();
  const gate = defer(), original = f.behavior.history; f.behavior.history = () => gate.promise;
  await f.scroll(); const top = reader.getBoundingClientRect().top;
  gate.resolve(await original({ cursor: 'cursor_5' })); await settleView();
  assert.equal(status.textContent, ''); assert.equal(reader.isConnected, true);
  assert.equal(reader.getBoundingClientRect().top, top); f.view.close();
});

for (const navigation of ['Continue to older posts', 'Refresh feed']) {
  test(`Feed keeps a reply draft started during a held ${navigation} when its parent would leave the window`, async () => {
    const f = await rollingFeed(), card = f.list.children[0].querySelector('article');
    const gate = defer(), original = f.behavior.history;
    f.behavior.history = () => gate.promise;
    viewButton(f.root, navigation).click(); await settleView();
    assert.equal(f.calls.history.length, 5);
    viewButton(card, 'Comments').click();
    const input = viewField(card, 'Comment');
    input.value = 'Keep this reply'; input.focus(); input.setSelectionRange(2, 6);
    input.form.dispatchEvent({ type: 'compositionstart', bubbles: true });
    viewButton(card, 'Comments').click();
    gate.resolve(await original({ cursor: 'cursor_5' })); await settleView();
    assert.equal(card.isConnected, true); assert.equal(input.value, 'Keep this reply');
    assert.equal(f.root.textContent.includes('Physical 5:'), false);
    assert.match(f.root.textContent, /draft|comments/i);
    input.form.dispatchEvent({ type: 'compositionend', bubbles: true });
    input.value = ''; viewButton(f.root, navigation).focus(); f.behavior.history = () => original({ cursor: 'cursor_5' });
    viewButton(f.root, navigation).click(); await settleView();
    assert.equal(f.calls.history.length, 6); assert.deepEqual(f.calls.history[5][0], f.calls.history[4][0]);
    assert.equal(f.root.textContent.includes('Physical 5:'), true); f.view.close();
  });
}

test('Feed moves keyboard focus to Refresh when returning to its newest window hides Newer posts', async () => {
  const f = await rollingFeed(); f.root.scrollTop = 350; await f.scroll();
  const newer = viewButton(f.root, 'Newer posts'); assert.equal(newer.hidden, false);
  f.behavior.history = async () => dto({ entries: [row(rollingId(0), 'Newest again')], nextCursor: 'cursor_1' });
  newer.focus(); newer.click(); await settleView();
  assert.equal(newer.hidden, true);
  assert.equal(f.document.activeElement === viewButton(f.root, 'Refresh feed'), true);
  f.view.close();
});

test('invalid rolling Feed receipt preserves exact page, cursor, scopes and retry position',async()=>{
  const f=await rollingFeed(),original=f.behavior.history;f.root.scrollTop=350;const ids=f.list.children.map(node=>node.querySelector('article').dataset.entryId);
  f.behavior.history=async()=>{throw Object.assign(new Error('PRIVATE_INVALID_RECEIPT'),{code:'POD_GROUP_UNAVAILABLE'});};await f.scroll();
  assert.deepEqual(f.list.children.map(node=>node.querySelector('article').dataset.entryId),ids);assert.equal(f.root.textContent.includes('PRIVATE_INVALID_RECEIPT'),false);
  f.behavior.history=original;await f.scroll();assert.equal(f.calls.history.at(-1)[0].cursor,'cursor_5');assert.equal(f.calls.history.length,6);f.view.close();
});

test('the fifth-page Feed button safely rolls and retries its same cursor after a read failure',async()=>{
  const f=await rollingFeed(3),original=f.behavior.history,reader=f.list.children[10];f.root.scrollTop=1000;const offset=reader.getBoundingClientRect().top;let failed=false;
  f.behavior.history=async input=>{if(!failed){failed=true;throw new Error('PRIVATE_OLDER_FAILURE');}return original(input);};
  (viewButton(f.root,'Load older')??viewButton(f.root,'Continue to older posts')).click();await settleView();
  assert.equal(f.calls.history.at(-1)[0].cursor,'cursor_5');assert.equal(reader.isConnected,true);assert.ok(f.root.textContent.includes('Could not load older posts'));
  assert.ok(viewButton(f.root,'Load older'),'Safe rolling should remain available to a keyboard user');viewButton(f.root,'Load older').click();await settleView();
  assert.equal(f.calls.history.at(-1)[0].cursor,'cursor_5');assert.equal(reader.isConnected,true);assert.equal(reader.getBoundingClientRect().top,offset);assert.equal(f.list.children.length,15);f.view.close();
});

test('Feed keeps new live and sender overlay rows after rolling evicts the first physical page',async()=>{
  const f=await rollingFeed(),streams=[];f.handle.subscribe=(scope,hooks)=>{streams.push(hooks);return{close(){}};};
  const retained=f.list.children.at(-1).querySelector('article');viewButton(retained,'Comments').click();await settleView();viewButton(retained,'Comments').click();
  f.root.scrollTop=350;await f.scroll();assert.equal(f.calls.history.length,5);
  const peer=row('post_'+'f'.repeat(64),'New live after roll','post',{createdAt:200000,updatedAt:200000});streams.at(-1).onEntry(peer);assert.ok(f.root.textContent.includes('New live after roll'));
  f.behavior.create=async()=>dto({entry:peer});viewButton(f.root,'Share something with your Pod').click();viewField(f.root,'Post').value=peer.content.text;viewField(f.root,'Post').form.requestSubmit();await settleView();
  assert.equal(f.root.querySelectorAll('.pod-feed-card').filter(card=>card.dataset.entryId===peer.id).length,1);
  f.geometry();await f.scroll();assert.equal(f.calls.history.length,6);assert.equal(f.root.querySelectorAll('.pod-feed-card').filter(card=>card.dataset.entryId===peer.id).length,1);assert.equal(f.list.children.length,6);f.view.close();
});

test('held rolling Feed response cannot evict a newer page that acquired retained keyboard focus',async()=>{
  const f=await rollingFeed(),gate=defer(),original=f.behavior.history,first=f.list.children[0],focus=viewButton(first,'Edit');f.root.scrollTop=350;f.behavior.history=()=>gate.promise;
  await f.scroll();focus.focus();gate.resolve(await original({cursor:'cursor_5'}));await settleView();assert.equal(first.isConnected,true);assert.equal(f.document.activeElement===focus,true);assert.ok(f.root.textContent.includes('paused'));
  viewButton(f.root,'Continue to older posts').focus();f.behavior.history=original;await f.scroll();assert.equal(f.calls.history.at(-1)[0].cursor,'cursor_5');assert.equal(f.calls.history.length,6);f.view.close();
});
