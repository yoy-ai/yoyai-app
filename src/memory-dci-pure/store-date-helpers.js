// Extracted from store.js byte-verbatim; methods are grafted onto DCIStore.prototype.
const RECENCY_BOOST = {
  today: 0.5,
  yesterday: 0.4,
  thisWeek: 0.3,
  thisMonth: 0.15,
  thisQuarter: 0.05,
};

const methods = {
  _relativeTime(dateStr) {
    if (!dateStr) return "";
    try {
      const date = new Date(dateStr + "T00:00:00");
      const now = new Date();
      const nowDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const diffMs = nowDate - date;
      const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
      if (diffDays === 0) return "today";
      if (diffDays === 1) return "yesterday";
      if (diffDays < 7) return diffDays + " days ago";
      if (diffDays < 14) return "last week";
      if (diffDays < 30) return Math.floor(diffDays / 7) + " weeks ago";
      if (diffDays < 60) return "last month";
      if (diffDays < 365) return Math.floor(diffDays / 30) + " months ago";
      const yrs = Math.floor(diffDays / 365);
      return yrs + " year" + (yrs > 1 ? "s" : "") + " ago";
    } catch {
      return "";
    }
  },

  _recencyBoost(dateStr) {
    if (!dateStr) return 0;
    try {
      const date = new Date(dateStr + "T00:00:00");
      const now = new Date();
      const nowDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const diffDays = Math.floor((nowDate - date) / (1000 * 60 * 60 * 24));
      if (diffDays <= 0) return RECENCY_BOOST.today;
      if (diffDays === 1) return RECENCY_BOOST.yesterday;
      if (diffDays <= 7) return RECENCY_BOOST.thisWeek;
      if (diffDays <= 30) return RECENCY_BOOST.thisMonth;
      if (diffDays <= 90) return RECENCY_BOOST.thisQuarter;
      return 0;
    } catch {
      return 0;
    }
  },

  _parseDateRange(rangeStr) {
    if (!rangeStr) return { after: null, before: null };
    const lower = rangeStr.toLowerCase().trim();
    const now = new Date();
    if (lower === "today") {
      const t = now.toISOString().split("T")[0];
      return { after: t, before: t };
    }
    if (lower === "yesterday") {
      const y = new Date(now.getTime() - 86400000).toISOString().split("T")[0];
      return { after: y, before: y };
    }
    if (lower.includes("last week") || lower.includes("past week")) {
      return { after: new Date(now.getTime() - 7 * 86400000).toISOString().split("T")[0], before: null };
    }
    if (lower.includes("last month") || lower.includes("past month")) {
      return { after: new Date(now.getTime() - 30 * 86400000).toISOString().split("T")[0], before: null };
    }
    if (lower.includes("last") && lower.includes("days")) {
      const num = parseInt(lower.match(/(\d+)\s*days/)?.[1] || "7", 10);
      return { after: new Date(now.getTime() - num * 86400000).toISOString().split("T")[0], before: null };
    }
    const monthMap = {
      january: "01",
      february: "02",
      march: "03",
      april: "04",
      may: "05",
      june: "06",
      july: "07",
      august: "08",
      september: "09",
      october: "10",
      november: "11",
      december: "12",
    };
    for (const [name, num] of Object.entries(monthMap)) {
      if (lower.includes(name)) {
        const yearMatch = lower.match(/(\d{4})/);
        const year = yearMatch ? yearMatch[1] : now.getFullYear().toString();
        return { after: year + "-" + num + "-01", before: year + "-" + num + "-31" };
      }
    }
    const ymMatch = lower.match(/^(\d{4})-(\d{2})$/);
    if (ymMatch) return { after: ymMatch[1] + "-" + ymMatch[2] + "-01", before: ymMatch[1] + "-" + ymMatch[2] + "-31" };
    const ymdMatch = lower.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (ymdMatch) return { after: lower, before: lower };
    return { after: null, before: null };
  },

  _isInRange(dateStr, after, before) {
    if (!dateStr) return true;
    if (after && dateStr < after) return false;
    if (before && dateStr > before) return false;
    return true;
  },
};

module.exports = { RECENCY_BOOST, methods };
