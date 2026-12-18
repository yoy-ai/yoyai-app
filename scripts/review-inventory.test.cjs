'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {classify,extract,parseFile,delta,writeNew}=require('./review-inventory.cjs');
test('specific ownership is not shadowed by src/runtime catch-all',()=>{
 assert.equal(classify('src/runtime/sdk/graduated-summarizer.js').task,'R08');
 assert.equal(classify('src/runtime/sdk/memory/OutcomeLearning.js').task,'R10');
 assert.equal(classify('src/tools/cdp-browser.js').task,'R15');
 assert.equal(classify('src/mcp/plugin-slot.js').task,'R14');
 assert.equal(classify('resources/gh/darwin/bin/gh').task,'R21');
});
test('ambiguity and unmapped paths are explicit, never marked verified',()=>{
 assert.equal(classify('src/runtime/sdk/memory/OutcomeLearning.js').assignment,'ambiguous');
 assert.equal(classify('new-unknown-module.xyz').task,'UNCLASSIFIED');
 assert.equal(classify('src/tests/unit/r09-cjk-token-estimation.test.js').task,'R09');
});
test('real AST includes anonymous callbacks, class methods and dynamic requires',()=>{
 const r=extract('class A { run(){ return [1].map(x=>x+1); } } const 動作=()=>import(name); require("./local");','test.js');
 assert.equal(r.symbols.length,4);
 assert.ok(r.symbols.some(x=>x.name==='<anonymous>'));
 assert.ok(r.links.some(x=>x.dynamic));
 assert.ok(r.symbols.every(x=>x.readStatus==='not_reviewed'&&x.testStatus==='not_verified'));
});
test('syntax failures are not silently accepted',()=>{
 assert.throws(()=>extract('function broken( {','broken.js'));
 assert.equal(parseFile('<script>function broken( {</script>','page.html').status,'partial');
});
test('HTML inline scripts retain page source locations and external links',()=>{
 const r=parseFile('<html>\n<script src="app.js"></script>\n<script>function yes(){}</script>\n<script type="application/ld+json">{}</script></html>','page.html');
 assert.equal(r.symbols.length,1);assert.equal(r.symbols[0].line,3);
 assert.equal(r.links[0].target,'app.js');assert.ok(r.htmlBoundary);
});
test('Unicode and path spaces survive inventory identities',()=>{
 const r=extract('const 翻譯 = () => 1;','a folder/檔案.js');assert.equal(r.symbols[0].name,'翻譯');
});
test('incremental detection catches content changes, additions and removals',()=>{
 const r=delta([{path:'same',sha256:'a'},{path:'changed',sha256:'b'},{path:'gone',sha256:'c'},{path:'unknown',sha256:null}], [{path:'same',sha256:'a'},{path:'changed',sha256:'x'},{path:'new',sha256:'n'},{path:'unknown',sha256:null}]);
 assert.deepEqual(r.unchanged,['same']);assert.deepEqual(r.changed,['changed','unknown']);assert.deepEqual(r.added,['new']);assert.deepEqual(r.deleted,['gone']);
});
test('existing evidence never overwritten, new directory created exclusively',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'r00-inventory-'));const out=path.join(root,'snapshot');
 try {writeNew(out,{'findings.jsonl':'synthetic evidence'});assert.throws(()=>writeNew(out,{'findings.jsonl':''}),/EEXIST/);assert.equal(fs.readFileSync(path.join(out,'findings.jsonl'),'utf8'),'synthetic evidence');}
 finally {fs.rmSync(root,{recursive:true,force:true});}
});

test("HTML comments containing script tags do not create phantom scripts",()=>{
 const r=parseFile('<!-- injected <script src>. -->\n<script>function real(){}</script>','page.html');
 assert.equal(r.status,'parsed_inline_scripts');assert.equal(r.symbols.length,1);assert.equal(r.symbols[0].line,2);
});
