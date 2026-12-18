'use strict';
const { test }=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs');
const path=require('path');
const vm=require('vm');
const {parse}=require('parse5');
const html=fs.readFileSync(path.join(__dirname,'../src/renderer/index.html'),'utf8');
const nodes=[];
function visit(n){nodes.push(n);for(const c of n.childNodes||[])visit(c);}
visit(parse(html));
function handler(needle){const found=nodes.filter(n=>(n.attrs||[]).some(a=>a.name==='onclick'&&a.value.includes(needle)));assert.equal(found.length,1,'exactly one intended control');const attrs=Object.fromEntries(found[0].attrs.map(a=>[a.name,a.value]));return attrs;}
test('welcome computer-access control invokes intended prompt exactly once',()=>{
 const calls=[];vm.runInNewContext(handler('What access do you have').onclick,{fireWelcomePrompt:v=>calls.push(v)},{timeout:100});
 assert.deepEqual(calls,["What access do you have to my computer? What can and can't you do?"]);
});
test('welcome saved-key control invokes intended prompt exactly once',()=>{
 const calls=[];vm.runInNewContext(handler('already saved my API key').onclick,{fireWelcomePrompt:v=>calls.push(v)},{timeout:100});
 assert.deepEqual(calls,["I've already saved my API key. Let's get started!"]);
});
test('DeepSeek link has valid separate provider attribute and no real navigation',()=>{
 const attrs=handler('https://platform.deepseek.com/api_keys');const calls=[];
 assert.equal(attrs['data-provider-key'],'deepseek');
 vm.runInNewContext(attrs.onclick,{openExternal:v=>calls.push(v)},{timeout:100});
 assert.deepEqual(calls,['https://platform.deepseek.com/api_keys']);
});
