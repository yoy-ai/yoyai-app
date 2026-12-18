/**
 * Migration Script: Convert legacy YOY chat history to DCI-compatible .jsonl
 * 
 * Reads from:
 * - C:\YOY\user_memories\chat_history\*.json  (daily conversation files)
 * - C:\YOY\memory-v2\conversations.jsonl      (v2 memory pipeline)
 * - C:\YOY\chat_history.json                   (main chat history)
 * 
 * Writes to:
 * - C:\YOY\legacy-memory\legacy-conversations.jsonl  (DCI-searchable)
 * 
 * Each output line: {dateText, date, timestamp, user, assistant}
 */

'use strict';

const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');

const DATA_DIR = process.platform === 'win32' ? 'C:\\YOY' : require('os').homedir() + '/YOY';
const LEGACY_DIR = path.join(DATA_DIR, 'legacy-memory');
const OUTPUT_FILE = path.join(LEGACY_DIR, 'legacy-conversations.jsonl');

async function migrate() {
  console.log('[DCI Migration] Starting legacy memory migration...');
  console.log('[DCI Migration] DATA_DIR:', DATA_DIR);
  console.log('[DCI Migration] Output:', OUTPUT_FILE);
  
  // Ensure output directory exists
  await fsp.mkdir(LEGACY_DIR, { recursive: true });
  
  let totalEntries = 0;
  const outputLines = [];
  
  // ── Source 1: user_memories/chat_history/*.json ──
  const chatHistoryDir = path.join(DATA_DIR, 'user_memories', 'chat_history');
  const chatFiles = await fsp.readdir(chatHistoryDir).catch(() => []);
  const jsonFiles = chatFiles.filter(f => f.endsWith('.json')).sort();
  console.log('[DCI Migration] Found', jsonFiles.length, 'daily chat history files');
  
  for (const file of jsonFiles) {
    const filepath = path.join(chatHistoryDir, file);
    const raw = await fsp.readFile(filepath, 'utf8').catch(() => null);
    if (!raw) continue;
    
    try {
      const data = JSON.parse(raw);
      const date = data.date || file.replace('.json', '');
      const conversations = data.conversations || [];
      
      for (const conv of conversations) {
        const messages = conv.messages || [];
        // Pair up user/assistant messages
        for (let i = 0; i < messages.length - 1; i += 2) {
          const userMsg = messages[i];
          const aiMsg = messages[i + 1];
          
          if (userMsg?.role === 'user' && aiMsg?.role === 'assistant') {
            // Skip empty/system messages
            const userText = (userMsg.content || '').trim();
            const aiText = (aiMsg.content || '').trim();
            if (!userText || userText === 'No response') continue;
            if (userText.length < 2) continue;
            
            outputLines.push(JSON.stringify({
              dateText: `[Date: ${date}]`,
              date: date,
              timestamp: userMsg.timestamp || aiMsg.timestamp || date,
              user: userText,
              assistant: aiText,
            }));
            totalEntries++;
          }
        }
      }
    } catch (e) {
      console.log('[DCI Migration] Skipped', file, ':', e.message);
    }
  }
  
  // ── Source 2: memory-v2/conversations.jsonl ──
  const v2File = path.join(DATA_DIR, 'memory-v2', 'conversations.jsonl');
  const v2Content = await fsp.readFile(v2File, 'utf8').catch(() => null);
  if (v2Content) {
    const lines = v2Content.split('\n').filter(l => l.trim());
    console.log('[DCI Migration] Found', lines.length, 'entries in memory-v2/conversations.jsonl');
    
    for (const line of lines) {
      try {
        const entry = JSON.parse(line);
        const userText = (entry.user || '').trim();
        const aiText = (entry.ai || entry.assistant || '').trim();
        if (!userText || userText.length < 2) continue;
        
        // Extract date from timestamp or date field
        let date = entry.date || '';
        if (!date && entry.ts) {
          try { date = new Date(entry.ts).toISOString().split('T')[0]; } catch (_) {}
        }
        if (!date && entry.storedAt) {
          try { date = new Date(entry.storedAt).toISOString().split('T')[0]; } catch (_) {}
        }
        
        outputLines.push(JSON.stringify({
          dateText: `[Date: ${date}]`,
          date: date,
          timestamp: entry.ts || entry.storedAt || entry.timestamp || date,
          user: userText,
          assistant: aiText,
        }));
        totalEntries++;
      } catch (_) {}
    }
  }
  
  // ── Source 3: chat_history.json (main conversation history) ──
  const mainHistFile = path.join(DATA_DIR, 'chat_history.json');
  const mainHistContent = await fsp.readFile(mainHistFile, 'utf8').catch(() => null);
  if (mainHistContent) {
    try {
      const mainHist = JSON.parse(mainHistContent);
      const messages = mainHist.messages || mainHist;
      if (Array.isArray(messages)) {
        console.log('[DCI Migration] Found', messages.length, 'messages in chat_history.json');
        
        for (let i = 0; i < messages.length - 1; i += 2) {
          const userMsg = messages[i];
          const aiMsg = messages[i + 1];
          
          if (userMsg?.role === 'user' && aiMsg?.role === 'assistant') {
            const userText = (userMsg.content || '').trim();
            const aiText = (aiMsg.content || '').trim();
            if (!userText || userText.length < 2) continue;
            
            let date = '';
            if (userMsg.timestamp) {
              try { date = new Date(userMsg.timestamp).toISOString().split('T')[0]; } catch (_) {}
            }
            
            outputLines.push(JSON.stringify({
              dateText: `[Date: ${date}]`,
              date: date,
              timestamp: userMsg.timestamp || aiMsg.timestamp || '',
              user: userText,
              assistant: aiText,
            }));
            totalEntries++;
          }
        }
      }
    } catch (e) {
      console.log('[DCI Migration] Skipped chat_history.json:', e.message);
    }
  }
  
  // ── Deduplicate by user+assistant content hash ──
  const seen = new Set();
  const dedupedLines = [];
  let dedupCount = 0;
  
  for (const line of outputLines) {
    try {
      const entry = JSON.parse(line);
      // Hash on first 200 chars of user + assistant to catch dupes
      const hash = (entry.user || '').substring(0, 200) + '||' + (entry.assistant || '').substring(0, 200);
      if (seen.has(hash)) {
        dedupCount++;
        continue;
      }
      seen.add(hash);
      dedupedLines.push(line);
    } catch (_) {
      dedupedLines.push(line);
    }
  }
  
  // ── Write output ──
  await fsp.writeFile(OUTPUT_FILE, dedupedLines.join('\n') + '\n', 'utf8');
  
  console.log('');
  console.log('═══════════════════════════════════════════════════');
  console.log('  DCI LEGACY MEMORY MIGRATION COMPLETE');
  console.log('═══════════════════════════════════════════════════');
  console.log('  Raw entries found:    ', totalEntries);
  console.log('  Duplicates removed:   ', dedupCount);
  console.log('  Unique entries saved: ', dedupedLines.length);
  console.log('  Output file:          ', OUTPUT_FILE);
  console.log('  File size:            ', (dedupedLines.join('\n').length / 1024).toFixed(1), 'KB');
  console.log('═══════════════════════════════════════════════════');
  
  return { totalEntries, deduped: dedupedLines.length, duplicates: dedupCount };
}

migrate().then(result => {
  process.exit(0);
}).catch(err => {
  console.error('[DCI Migration] FATAL:', err);
  process.exit(1);
});
