/**
 * semantic-tools-pure.js — pure math/classifier helpers for semantic-tools.js
 *
 * [u285 seam-1] Lifted from src/runtime/sdk/semantic-tools.js L44..L167 (2026-11-04).
 * Pinned lineage base: aaee906fef2fffbde52b11fd646e04e7a64bc3f1 (origin/main @ lane start)
 * [2026-11-18 fay] _kMeans decomposed into 4 phase owners (_seedCentroids/_assignStep/
 * _updateCentroids/_buildClusters) — debt L131 CC 48 -> <30. Algorithm preserved
 * statement-for-statement: same random-call order, same strict > comparisons, same
 * all-vectors-taken edge break. Zone sha re-anchored in r151 G2 (byte-verbatim
 * guarantee of the u285 lift expired here, by design).
 *
 * Leaf module: exports only. Never requires the host back (no cycle).
 * Zero closure / fs / IPC / DOM dependencies — Math only.
 */
// [u285 seam-1] ZONE-BEGIN (behaviour-pinned 2026-11-18, sha anchored in r151)
/**
 * Safe cosine similarity — returns 0 for mismatched/null vectors
 */
function _cosineSim(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

/**
 * Seed initial centroids via k-means++ (squared-distance weighted picks)
 */
function _seedCentroids(vectors, k) {
  const centroids = [vectors[Math.floor(Math.random() * vectors.length)].slice()];
  while (centroids.length < k) {
    const dists = vectors.map(v => {
      const minDist = Math.min(...centroids.map(c => 1 - _cosineSim(v, c)));
      return minDist * minDist;
    });
    const totalDist = dists.reduce((a, b) => a + b, 0);
    let r = Math.random() * totalDist;
    for (let i = 0; i < vectors.length; i++) {
      r -= dists[i];
      if (r <= 0) {
        centroids.push(vectors[i].slice());
        break;
      }
    }
    if (centroids.length === vectors.length) break; // edge case
  }
  return centroids;
}

/**
 * Assign each vector to its most-similar centroid; true if any assignment changed
 */
function _assignStep(vectors, centroids, assignments) {
  let changed = false;
  for (let i = 0; i < vectors.length; i++) {
    let bestIdx = 0;
    let bestSim = _cosineSim(vectors[i], centroids[0]);
    for (let j = 1; j < centroids.length; j++) {
      const sim = _cosineSim(vectors[i], centroids[j]);
      if (sim > bestSim) {
        bestSim = sim;
        bestIdx = j;
      }
    }
    if (assignments[i] !== bestIdx) {
      assignments[i] = bestIdx;
      changed = true;
    }
  }
  return changed;
}

/**
 * Recompute each centroid as the normalised mean of its members (in place)
 */
function _updateCentroids(vectors, centroids, assignments) {
  for (let j = 0; j < centroids.length; j++) {
    const members = vectors.filter((_, i) => assignments[i] === j);
    if (members.length === 0) continue;
    const dim = centroids[j].length;
    for (let d = 0; d < dim; d++) {
      centroids[j][d] = members.reduce((sum, v) => sum + v[d], 0) / members.length;
    }
    // Normalize
    const norm = Math.sqrt(centroids[j].reduce((s, v) => s + v * v, 0));
    if (norm > 0) {
      for (let d = 0; d < dim; d++) centroids[j][d] /= norm;
    }
  }
}

/**
 * Collect non-empty { centroid, indices } clusters from the final assignments
 */
function _buildClusters(vectors, centroids, assignments) {
  const clusters = [];
  for (let j = 0; j < centroids.length; j++) {
    const indices = [];
    for (let i = 0; i < vectors.length; i++) {
      if (assignments[i] === j) indices.push(i);
    }
    if (indices.length > 0) {
      clusters.push({ centroid: centroids[j], indices });
    }
  }
  return clusters;
}

/**
 * Simple K-means clustering for vectors
 * Returns array of { centroid, indices } clusters
 */
function _kMeans(vectors, k, maxIter = 20) {
  if (!vectors.length) return [];
  if (vectors.length <= k) {
    return vectors.map((_, i) => ({ centroid: vectors[i], indices: [i] }));
  }
  const centroids = _seedCentroids(vectors, k);
  const assignments = new Array(vectors.length).fill(0);
  for (let iter = 0; iter < maxIter; iter++) {
    if (!_assignStep(vectors, centroids, assignments)) break;
    _updateCentroids(vectors, centroids, assignments);
  }
  return _buildClusters(vectors, centroids, assignments);
}

/**
 * Urgency keywords and their weights for priority scoring
 */
const URGENCY_SIGNALS = {
  critical: {
    keywords: ["urgent", "asap", "emergency", "critical", "immediately", "right now", "broken", "down", "crashed", "security breach", "data loss"],
    weight: 1.0,
  },
  high: {
    keywords: ["important", "soon", "deadline", "today", "tonight", "blocker", "blocking", "stuck", "fix", "bug", "error", "fail"],
    weight: 0.7,
  },
  medium: {
    keywords: ["should", "need", "please", "can you", "when", "next", "update", "review", "check"],
    weight: 0.4,
  },
};

/**
 * Classify similarity score into a human-readable category
 */
function _classifySimilarity(score) {
  if (score >= 0.95) return "near-identical";
  if (score >= 0.85) return "highly-similar";
  if (score >= 0.70) return "related";
  if (score >= 0.50) return "loosely-related";
  return "unrelated";
}
// [u285 seam-1] ZONE-END

module.exports = { _cosineSim, _kMeans, URGENCY_SIGNALS, _classifySimilarity };
