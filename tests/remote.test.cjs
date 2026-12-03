'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), crypto = require('node:crypto');
const Remote = require('../tracker-remote.js');
const URL1 = 'https://script.google.com/macros/s/SYNTHETIC_ENDPOINT/exec';
const URL2 = 'https://script.google.com/macros/s/OTHER_SYNTHETIC/exec';
const KEY = 'synthetic-owner-key-for-local-tests-only';
const caps = { ok:true,protocol:2,writeAuthRequired:true,writeConfigured:true,features:['revisions','trash','restore','receipts'] };
function storage(){const map=new Map();return {map,getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,String(v)),removeItem:k=>map.delete(k)};}
function harness(options={}) {
 const root={},gets=[],posts=[],local=storage(),session=storage();let polls=0;
 function node(tag){return {tag,children:[],setAttribute(){},appendChild(child){this.children.push(child);},remove(){},submit(){
  if(options.submitError)throw new Error('Blocked form');posts.push({url:this.action,payload:JSON.parse(this.children[0].value)});
 }};}
 const append=script=>{const url=new URL(script.src);gets.push(url);queueMicrotask(()=>{
  if(options.noResponse)return;
  let result;if(url.searchParams.get('action')==='capabilities')result=options.caps||caps;
  else{polls++;result=options.receipt?options.receipt(url.searchParams.get('requestId'),polls):{ok:true,protocol:2,requestId:url.searchParams.get('requestId'),results:[]};}
  root[url.searchParams.get('callback')](result);
 });};
 const doc={createElement:node,head:{appendChild:append},body:{appendChild(){}}};
 const api=Remote.create({root,document:doc,crypto,localStorage:local,sessionStorage:session,requestTimeout:5,writeTimeout:35,pollDelay:0});
 return {api,gets,posts,local,session};
}
test('only a trusted production Google endpoint is accepted',()=>{
 assert.equal(Remote.endpoint(URL1+'/'),URL1);
 for(const url of ['http://script.google.com/macros/s/test/exec','https://evil.invalid/macros/s/test/exec',URL1+'?writeKey=x',URL1+'#x',URL1.replace('/exec','/dev'),'https://script.google.com.evil.invalid/macros/s/test/exec','https://a@script.google.com/macros/s/test/exec'])assert.throws(()=>Remote.endpoint(url));
});
test('capabilities are read-only and never contain a key',async()=>{const h=harness();h.api.setKey(URL1,KEY,false);assert.equal((await h.api.capabilities(URL1)).protocol,2);assert.equal(h.posts.length,0);assert.ok(!h.gets[0].href.includes(KEY));});
test('missing key blocks POST even when protocol is supported',async()=>{const h=harness();await assert.rejects(h.api.send(URL1,{kind:'body',rows:[]}),/ključ/);assert.equal(h.posts.length,0);});
test('legacy protocol cannot receive any edit/delete/restore POST',async()=>{
 for(const op of ['upsert','delete','restore']){const h=harness({caps:{ok:true,service:'hevy-sheet-append'}});h.api.setKey(URL1,KEY,false);await assert.rejects(h.api.send(URL1,{kind:'mutations',operations:[{op}]}),/protokol 2/);assert.equal(h.posts.length,0);}
});
test('missing protection or individual capabilities blocks POST',async()=>{
 for(const variant of [{...caps,writeAuthRequired:false},{...caps,features:['revisions']},{...caps,protocol:3},{...caps,writeConfigured:false}]){const h=harness({caps:variant});h.api.setKey(URL1,KEY,false);await assert.rejects(h.api.send(URL1,{kind:'body',rows:[]}));assert.equal(h.posts.length,0);}
});
test('valid owner key travels only inside POST payload, never GET URLs',async()=>{
 const h=harness();h.api.setKey(URL1,KEY,false);const result=await h.api.send(URL1,{kind:'body',rows:[]});assert.equal(result.confirmed,true);assert.equal(h.posts.length,1);assert.equal(h.posts[0].payload.writeKey,KEY);assert.ok(h.gets.every(url=>!url.href.includes(KEY)&&!url.searchParams.has('writeKey')));
});
test('session-only is default and persistent remembering is explicit',()=>{const h=harness();h.api.setKey(URL1,KEY,false);assert.equal(h.local.map.size,0);assert.equal(h.session.map.size,1);h.api.setKey(URL1,KEY,true);assert.equal(h.local.map.size,1);assert.equal(h.session.map.size,0);h.api.forgetKey();assert.equal(h.api.hasKey(URL1),false);});
test('credential is scoped to the saved script endpoint',async()=>{const h=harness();h.api.setKey(URL1,KEY,true);assert.equal(h.api.hasKey(URL2),false);await assert.rejects(h.api.send(URL2,{kind:'body',rows:[]}));assert.equal(h.posts.length,0);});
test('blank or malformed owner keys never silently replace valid credentials',()=>{const h=harness();assert.throws(()=>h.api.setKey(URL1,'short',true));assert.equal(h.api.hasKey(URL1),false);h.api.setKey(URL1,KEY,false);assert.throws(()=>h.api.setKey(URL1,KEY+'\nextra',false));assert.equal(h.api.hasKey(URL1),true);});
test('capability cache expires on credential replacement and explicit force',async()=>{const h=harness();await h.api.capabilities(URL1);await h.api.capabilities(URL1);assert.equal(h.gets.length,1);await h.api.capabilities(URL1,true);assert.equal(h.gets.length,2);h.api.setKey(URL1,KEY,false);await h.api.capabilities(URL1);assert.equal(h.gets.length,3);});
test('an iframe submission never counts as server confirmation',async()=>{const h=harness({receipt:id=>({ok:null,pending:true,protocol:2,requestId:id})});h.api.setKey(URL1,KEY,false);await assert.rejects(h.api.send(URL1,{kind:'body',rows:[]}),error=>error.code==='CONFIRMATION_TIMEOUT'&&error.submitted===true);assert.equal(h.posts.length,1);});
test('a different request ID cannot confirm this request',async()=>{const h=harness({receipt:()=>({ok:true,protocol:2,requestId:'other',results:[]})});h.api.setKey(URL1,KEY,false);await assert.rejects(h.api.send(URL1,{kind:'body',rows:[]}),error=>error.code==='CONFIRMATION_TIMEOUT');});
test('explicit server conflict is surfaced without claiming success',async()=>{const h=harness({receipt:id=>({ok:false,protocol:2,requestId:id,code:'CONFLICT',error:'Concurrent change',conflicts:[{id:'x',currentRevision:2,deleted:false}]})});h.api.setKey(URL1,KEY,false);await assert.rejects(h.api.send(URL1,{kind:'mutations',operations:[]}),error=>error.code==='CONFLICT'&&error.receipt.conflicts[0].currentRevision===2);});
test('delayed receipt can confirm, without re-submitting POST',async()=>{const h=harness({receipt:(id,n)=>n<3?{ok:null,pending:true,protocol:2,requestId:id}:{ok:true,protocol:2,requestId:id,results:[]}});h.api.setKey(URL1,KEY,false);assert.equal((await h.api.send(URL1,{kind:'body',rows:[]})).confirmed,true);assert.equal(h.posts.length,1);});
test('form failure is not presented as a confirmed write',async()=>{const h=harness({submitError:true});h.api.setKey(URL1,KEY,false);await assert.rejects(h.api.send(URL1,{kind:'body',rows:[]}),/Blocked form/);assert.equal(h.posts.length,0);});
test('credential storage failure throws before success is returned',()=>{const h=harness();h.session.setItem=()=>{throw new Error('Quota');};assert.throws(()=>h.api.setKey(URL1,KEY,false),/Quota/);assert.equal(h.api.hasKey(URL1),false);});
