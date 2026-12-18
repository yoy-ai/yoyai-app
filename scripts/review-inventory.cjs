'use strict';
// R00 read-only inventory. Never executes indexed code or overwrites evidence.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const parser = require('@babel/parser');
const VERSION = 'r00-inventory-2';
const rules = [
 ['R08', /summari|graduat|digest/i], ['R09', /(?:^|\/)(?:aco|preflight-budgeter)|context-window|attention-control|context-orchestr/i],
 ['R04', /token|prompt-cache|usage|billing/i], ['R11', /emotion|relationship|persona|soul/i],
 ['R10', /learning|preference|outcome|lesson|reflection|pattern-hub/i],
 ['R07', /memory-dci|(?:^|\/)memory\/|recall|semantic|embedding|fact-index/i],
 ['R13', /file-manager|knowledge|attachment|(?:^|[\/-])kb(?:[\/.\-])|document-store|indexer/i],
 ['R15', /automation|browser|cdp|playwright|app-control|mouse|keyboard|a11y|perceive|focus-window/i],
 ['R19', /tts|stt|speech|voice|audio-play|microphone|multimodal|vision/i],
 ['R16', /creative|media|docx|chart|diagram|spreadsheet|presentation|image-gen|pdf/i],
 ['R06', /privacy|secret|keyring|safe-storage|telemetry|diagnostic|data-export|gdpr|pii/i],
 ['R05', /security|sandbox|permission|ipc|preload/i], ['R03', /registry|provider|failover|smart-rout|model-select/i],
 ['R12', /(?:^|\/)context\.[cm]?js$|system-prompt|prompt-assembl|identity/i],
 ['R02', /chatroom|telegram|channel|topic|scheduler|schedule/i],
 ['R01', /autoloop|block-run|turn-manager|task-state|task-store|run-lifecycle|session-bridge/i],
 ['R14', /(?:^src\/(?:tools|tool-handlers|mcp|integrations|email|calendar)\/)|tool-executor|(?:^|\/)tools\.js$/i],
 ['R17', /i18n|locale|translation|accessib|renderer/i], ['R18', /onboarding|starter|first-run|setup-wizard|api-key|^src\/account\//i],
 ['R20', /perf|startup|lazy|memory-leak/i], ['R21', /updater|auto-restart|watchdog|migration|backup|restore|^build|^deploy\/|^legal\/|^\.github\/|^scripts\/|^resources\//i],
 ['R24', /website|landing|marketing/i], ['R27', /feedback/i], ['R22', /journey|e2e|cross-system/i]
];
function classify(p) {
 if (p.startsWith('resources/gh/')) return { task:'R21', candidates:['R21'], basis:'Bundled GitHub CLI dependency, not website', assignment:'dependency-boundary' };
 const explicit = p.match(/(?:^|\/)r(\d{2})[-.]/i);
 const candidates = [...new Set(rules.filter(([,re])=>re.test(p)).map(([task])=>task))];
 if (explicit && +explicit[1] <= 27) candidates.unshift('R'+explicit[1]);
 const unique=[...new Set(candidates)];
 return {task:unique[0] || 'UNCLASSIFIED',candidates:unique,basis:unique.length?'Filename routing only; caller verification required':'No ownership rule matched',assignment:unique.length>1?'ambiguous':unique.length?'provisional':'unclassified'};
}
function extract(code, name) {
 const ast=parser.parse(code,{sourceType:'unambiguous',allowReturnOutsideFunction:true,plugins:[...( /\.[cm]?tsx?$/.test(name)?['typescript']:[]),'jsx'],errorRecovery:false});
 const symbols=[], links=[];
 function walk(n,parent,field) {
  if (!n || typeof n!=='object') return;
  if (/Function|Method|ClassDeclaration|ClassExpression/.test(n.type||'')) {
   const label=n.id?.name || n.key?.name || (parent?.type==='VariableDeclarator'?parent.id?.name:null) || (parent?.type==='ObjectProperty'?parent.key?.name:null) || '<anonymous>';
   symbols.push({kind:n.type,name:label,line:n.loc?.start.line,endLine:n.loc?.end.line,readStatus:'not_reviewed',testStatus:'not_verified'});
  }
  if (n.type==='ImportDeclaration' || n.type==='ExportAllDeclaration' || n.type==='ExportNamedDeclaration' && n.source) links.push({kind:n.type,line:n.loc?.start.line,target:n.source.value});
  if (n.type==='CallExpression' && (n.callee?.name==='require' || n.callee?.type==='Import')) links.push({kind:n.callee.name||'import',line:n.loc?.start.line,target:n.arguments[0]?.type==='StringLiteral'?n.arguments[0].value:null,dynamic:n.arguments[0]?.type!=='StringLiteral'});
  for(const [k,v] of Object.entries(n)) { if(['loc','start','end','comments','tokens','extra'].includes(k)) continue; if(Array.isArray(v)) for(const x of v) walk(x,n,k); else if(v && typeof v==='object') walk(v,n,k); }
 }
 walk(ast,null,null); return {symbols,links};
}
function parseFile(text,p) {
 if(/\.[cm]?[jt]sx?$/.test(p)) return {...extract(text,p),status:'parsed'};
 if(/\.html?$/.test(p)) {
  const symbols=[],links=[],failures=[]; let scripts=0;
  const document=require('parse5').parse(text,{sourceCodeLocationInfo:true});
  function visit(node) {
   if(node.tagName==='script') {
    const attrs=Object.fromEntries((node.attrs||[]).map(a=>[a.name,a.value]));
    if(attrs.src) links.push({kind:'script-src',target:attrs.src});
    else if(!attrs.type || /^(module|text\/javascript|application\/javascript)$/i.test(attrs.type)) {
     scripts++;const loc=node.sourceCodeLocation;const body=(node.childNodes||[]).map(n=>n.value||'').join('');
     const line=(loc?.startTag?.endLine||1)-1;
     try {const r=extract(body,p+'.js');symbols.push(...r.symbols.map(s=>({...s,line:s.line+line,endLine:s.endLine+line,inlineScript:scripts})));links.push(...r.links);}catch(e){failures.push({script:scripts,line,error:e.reasonCode||e.name});}
    }
   }
   for(const attr of node.attrs||[]) {
    if(!/^on[a-z]+$/i.test(attr.name))continue;
    const line=(node.sourceCodeLocation?.attrs?.[attr.name]?.startLine||1)-1;
    try {const r=extract(attr.value,p+'.js');symbols.push({kind:'InlineEventHandler',name:attr.name,line:line+1,readStatus:'not_reviewed',testStatus:'not_verified'},...r.symbols.map(s=>({...s,line:s.line+line,endLine:s.endLine+line})));links.push(...r.links);}catch(e){failures.push({attribute:attr.name,line,error:e.reasonCode||e.name});}
   }
   for(const child of node.childNodes||[])visit(child);
   if(node.content)visit(node.content);
  }
  visit(document);
  return {symbols,links,failures,status:failures.length?'partial':'parsed_inline_scripts',htmlBoundary:'parse5 DOM with inline event attributes; runtime-generated scripts require manual review'};
 }
 return {symbols:[],links:[],status:'not_applicable_or_unsupported',reason:'No JS/TS parser for this asset or language; no symbols claimed'};
}
function delta(old,items) {
 const prev=new Map(old.map(x=>[x.path,x])); const added=[],changed=[],unchanged=[];
 for(const x of items){const o=prev.get(x.path);( !o?added:o.sha256!==x.sha256 || o.sha256==null?changed:unchanged).push(x.path);prev.delete(x.path);}
 return {added,changed,unchanged,deleted:[...prev.keys()],evidenceReuse:'Hashes identify change only; dependency changes require invalidation. No test or review status auto-promoted.'};
}
function writeNew(out,artifacts) {
 fs.mkdirSync(path.dirname(out),{recursive:true});fs.mkdirSync(out); // EEXIST fails closed
 for(const [name,value] of Object.entries(artifacts)) fs.writeFileSync(path.join(out,name),value,{flag:'wx'});
}
function inventory(repo,out,previous) {
 const git=(...a)=>execFileSync('git',a,{cwd:repo,encoding:'utf8',timeout:30000,maxBuffer:16*1024*1024});
 const head=git('rev-parse','HEAD').trim();const tree=git('status','--porcelain');
 const files=git('ls-files','-z').split('\0').filter(Boolean);const untracked=git('ls-files','--others','--exclude-standard','-z').split('\0').filter(Boolean);
 const items=[],symbols=[];
 for(const p of [...new Set([...files,...untracked])].sort()) {
  const item={path:p,tracked:files.includes(p),head,...classify(p),readStatus:'not_reviewed',testStatus:'not_verified'};
  try {
   const file=path.join(repo,p),stat=fs.lstatSync(file);item.bytes=stat.size;
   if(stat.isSymbolicLink()){item.sha256=crypto.createHash('sha256').update(fs.readlinkSync(file)).digest('hex');item.parseStatus='excluded_symlink_not_followed';}
   else if(!stat.isFile()){item.parseStatus='excluded_nonregular';}
   else {
    // Stream hashes via git hash-object for very large/binary assets? SHA256 is streamed below only within bounded files.
    if(stat.size>8*1024*1024){item.parseStatus='excluded_over_8MiB';item.sha256=null;item.reason='Bounded scan; must not reuse evidence for unhashed files';}
    else {const b=fs.readFileSync(file);item.sha256=crypto.createHash('sha256').update(b).digest('hex');
     if(/(?:^|\/)(?:\.env|config\.json)|\.(?:key|pem)$/.test(p)){item.parseStatus='excluded_sensitive_config';}
     else {try{const r=parseFile(b.toString('utf8'),p);item.parseStatus=r.status;item.parseDetails=r.failures||r.reason||r.htmlBoundary;item.links=r.links;for(const s of r.symbols) symbols.push({...s,path:p,task:item.task,sha256:item.sha256});item.symbolCount=r.symbols.length;}catch(e){item.parseStatus='parse_failed';item.parseError=e.reasonCode||e.name;}}
    }
   }
  }catch(e){item.parseStatus='read_failed';item.error=e.code||e.name;} items.push(item);
 }
 if(git('rev-parse','HEAD').trim()!==head || git('status','--porcelain')!==tree) throw Error('Repository changed during scan: do not accept snapshot');
 const old=previous?fs.readFileSync(previous,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s)):[];
 const manifest={version:VERSION,generatedAt:new Date().toISOString(),repo,head,worktree:tree||'clean',trackedFiles:files.length,untrackedFiles:untracked.length,totalItems:items.length,symbols:symbols.length,parser:require('@babel/parser/package.json').version,exclusions:'Ignored paths (node_modules/dist etc.) not scanned; bundled dependencies (resources/gh/) are listed separately as dependencyBoundaries, not reviewed per-file; external runtime configuration and websites are separate pending inventory. Over-size/symlink/unsupported files remain listed.',unclassified:items.filter(x=>x.task==='UNCLASSIFIED').map(x=>x.path),dependencyBoundaries:items.filter(x=>x.assignment==='dependency-boundary').map(x=>x.path),ambiguous:items.filter(x=>x.assignment==='ambiguous').map(x=>x.path),parseFailures:items.filter(x=>/failed|partial/.test(x.parseStatus)).map(x=>x.path),status:'inventory_generated_not_review_acceptance'};
 writeNew(out,{'review-manifest.json':JSON.stringify(manifest,null,2),'review-items.jsonl':items.map(x=>JSON.stringify(x)).join('\n')+'\n','symbols.jsonl':symbols.map(x=>JSON.stringify(x)).join('\n')+'\n','delta.json':JSON.stringify(delta(old,items),null,2)});
 console.log(JSON.stringify({out,tracked:files.length,untracked:untracked.length,symbols:symbols.length,unclassified:manifest.unclassified.length,ambiguous:manifest.ambiguous.length,parseFailures:manifest.parseFailures},null,2));return manifest;
}
module.exports={classify,extract,parseFile,delta,writeNew,inventory};
if(require.main===module){const [repo,out,previous]=process.argv.slice(2);if(!repo||!out)throw Error('Usage: node review-inventory.cjs REPO NEW_OUTPUT_DIR [OLD_ITEMS_JSONL]');inventory(path.resolve(repo),path.resolve(out),previous);}
