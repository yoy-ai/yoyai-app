// Search bar functions — extracted from index.html
let _srchMatches = [],
  _srchIdx = -1;
function toggleSearchBar() {
  const bar = document.getElementById("search-bar");
  if (!bar) return;
  if (bar.style.display === "flex") {
    closeSearch();
    return;
  }
  bar.style.display = "flex";
  const inp = document.getElementById("search-input");
  if (inp) {
    inp.value = "";
    inp.focus();
  }
  updateSearchCount();
}

function closeSearch() {
  const bar = document.getElementById("search-bar");
  if (bar) bar.style.display = "none";
  clearSearchHighlights();
  _srchMatches = [];
  _srchIdx = -1;
  updateSearchCount();
}

function clearSearchHighlights() {
  document.querySelectorAll("mark.search-hl").forEach((mark) => {
    const parent = mark.parentNode;
    if (parent) {
      parent.replaceChild(document.createTextNode(mark.textContent), mark);
      parent.normalize();
    }
  });
}

function runSearch(query) {
  clearSearchHighlights();
  _srchMatches = [];
  _srchIdx = -1;
  if (!query || query.trim().length < 1) {
    updateSearchCount();
    return;
  }

  const escapedQ = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(escapedQ, "gi");
  const bubbles = document.querySelectorAll(".message-bubble");
  const allMarks = [];

  bubbles.forEach((bubble) => {
    // Walk text nodes only — never corrupts HTML attributes or tags
    const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT, null);
    const textNodes = [];
    let n;
    while ((n = walker.nextNode())) {
      if (regex.test(n.nodeValue)) textNodes.push(n);
      regex.lastIndex = 0;
    }
    textNodes.forEach((textNode) => {
      const parent = textNode.parentNode;
      if (!parent || parent.nodeName === "MARK") return;
      const text = textNode.nodeValue;
      const parts = text.split(regex);
      const hits = text.match(regex) || [];
      if (!hits.length) return;
      const frag = document.createDocumentFragment();
      parts.forEach((part, i) => {
        if (part) frag.appendChild(document.createTextNode(part));
        if (i < hits.length) {
          const mark = document.createElement("mark");
          mark.className = "search-hl";
          mark.textContent = hits[i];
          frag.appendChild(mark);
          allMarks.push(mark);
        }
      });
      parent.replaceChild(frag, textNode);
    });
  });

  _srchMatches = allMarks;
  if (_srchMatches.length > 0) {
    _srchIdx = 0;
    scrollToMatch(0);
  }
  updateSearchCount();
}

function scrollToMatch(idx) {
  _srchMatches.forEach((m) => m.classList.remove("search-hl-cur"));
  if (idx >= 0 && idx < _srchMatches.length) {
    _srchMatches[idx].classList.add("search-hl-cur");
    _srchMatches[idx].scrollIntoView({
      behavior: "smooth",
      block: "center",
    });
  }
}

function searchNav(dir) {
  if (!_srchMatches.length) return;
  _srchIdx = (_srchIdx + dir + _srchMatches.length) % _srchMatches.length;
  scrollToMatch(_srchIdx);
  updateSearchCount();
}

function updateSearchCount() {
  const el = document.getElementById("search-count");
  const inp = document.getElementById("search-input");
  const up = document.getElementById("search-up-btn");
  const dn = document.getElementById("search-down-btn");
  if (!el) return;
  if (!_srchMatches.length) {
    el.textContent = inp?.value?.trim().length ? "0 results" : "";
  } else {
    el.textContent = `${_srchIdx + 1} / ${_srchMatches.length}`;
  }
  if (up) up.disabled = _srchMatches.length < 2;
  if (dn) dn.disabled = _srchMatches.length < 2;
}

// ── Window exports for HTML onclick access ──
window.closeSearch = closeSearch;
window.searchNav = searchNav;
window.toggleSearchBar = toggleSearchBar;

// ── Auto-export to window (for cross-file scope sharing) ──
window.clearSearchHighlights = clearSearchHighlights;
window.runSearch = runSearch;
window.scrollToMatch = scrollToMatch;
window.updateSearchCount = updateSearchCount;

// ── Escape closes the search bar (W331b, 2026-11-09) ──
// Only fires when the bar is visible; global lightbox Escape (index.html)
// is unaffected — both handlers check their own visibility state.
document.addEventListener("keydown", function (e) {
  if (e.key !== "Escape") return;
  const bar = document.getElementById("search-bar");
  if (bar && bar.style.display === "flex") {
    e.stopPropagation();
    closeSearch();
    document.getElementById("menu-btn")?.focus?.();
  }
});
