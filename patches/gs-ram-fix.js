// Patch: Fix RAM check in generative-service.js to use available (free+inactive+speculative) on macOS
// os.freemem() only reports "free" pages, not reclaimable "inactive" pages on macOS.
// This causes the GS to refuse to load when there's actually plenty of available RAM.

const fs = require('fs');
const path = require('path');

const filePath = path.join(__dirname, '..', 'src', 'runtime', 'sdk', 'generative-service.js');
let content = fs.readFileSync(filePath, 'utf8');

const oldLine = '      const freeGB = os.freemem() / (1024 * 1024 * 1024);';

const newBlock = `      // Use available memory (free + inactive + speculative) on macOS for accurate reading
      const freeGB = (() => {
        if (process.platform === 'darwin') {
          try {
            const { execSync } = require('child_process');
            const vm = execSync('vm_stat', { encoding: 'utf8' });
            const ps = 16384; // macOS page size on Apple Silicon
            const g = (label) => parseInt((vm.match(new RegExp(label + ':\\\\s+(\\\\d+)')) || [])[1] || '0', 10);
            return ((g('Pages free') + g('Pages inactive') + g('Pages speculative')) * ps) / (1024*1024*1024);
          } catch (_) { /* fallback */ }
        }
        return os.freemem() / (1024*1024*1024);
      })();`;

if (content.includes(oldLine)) {
  content = content.replace(oldLine, newBlock);
  fs.writeFileSync(filePath, content, 'utf8');
  console.log('✅ Patch applied: GS RAM check now uses available memory on macOS');
} else if (content.includes('Pages inactive')) {
  console.log('✅ Already patched');
} else {
  console.log('❌ Could not find target line to patch');
  console.log('Looking for:', oldLine);
}
