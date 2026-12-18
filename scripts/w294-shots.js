#!/usr/bin/env node
/** W294 evidence screenshots — chat list in light + dark, real Chrome 390x844 */
const { chromium } = require('playwright');
const OUT = '/Users/andyliteco.com.au/YOY/DavidParker/workspace/missions/m-chatlink-rnd-20261024/evidence/W294';
(async () => {
  const b = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
  for (const scheme of ['light', 'dark']) {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, colorScheme: scheme });
    const p = await ctx.newPage();
    await p.goto('http://127.0.0.1:8899/index.html', { waitUntil: 'domcontentloaded' });
    await p.waitForTimeout(900);
    await p.evaluate(() => {
      const box = document.getElementById('msgs');
      box.classList.add('open');
      box.innerHTML = '';
      window._lastMsgDate = null;
      const yesterday = Date.now() - 86400000;
      if (typeof window._insertDateSep === 'function') window._insertDateSep(yesterday);
      window.addMsg('Can you check the Sydney weather for tomorrow?', 'u');
      window.addMsg('Sure — tomorrow in Sydney is 24°C, mostly sunny with a light northerly. Good day for the balcony.', 'a');
      if (typeof window._insertDateSep === 'function') window._insertDateSep(Date.now());
      window.addMsg('Perfect. Also remind me about the supplier call at 3pm.', 'u');
      window.addMsg('Reminder set for 3:00pm — I will ping you 10 minutes before.', 'a');
    });
    await p.waitForTimeout(700);
    await p.screenshot({ path: OUT + '/w294-p2-' + scheme + '.png' });
    await ctx.close();
  }
  await b.close();
  console.log('SHOTS_OK');
})().catch(e => { console.error(e); process.exit(1); });
