/**
 * A11y Bridge — Unit Tests (simplified, no vi.mock)
 * Tests core logic of the A11yBridge module.
 */
const { describe, it, expect, beforeEach } = global;
const { execFile } = require('child_process');
const path = require('path');

// Direct require — we'll test the parsing and logic functions
const { A11yBridge } = require('../../tools/a11y-bridge');

// Helper to create a bridge with mocked exec
function createBridgeWithMock(mockFn) {
  const bridge = new A11yBridge({ helperPath: '/usr/bin/echo' });
  // Override _exec to use our mock
  bridge._exec = mockFn;
  return bridge;
}

// ── A11yBridge Tests ──────────────────────────────────────────────────────

describe('A11yBridge', () => {
  describe('constructor', () => {
    it('creates instance with options', () => {
      const b = new A11yBridge({ helperPath: '/test/a11y-tree', timeout: 3000, cacheTTL: 1000 });
      expect(b.helperPath).toBe('/test/a11y-tree');
      expect(b._timeout).toBe(3000);
      expect(b._cacheTTL).toBe(1000);
    });

    it('uses defaults when no options', () => {
      const b = new A11yBridge({ helperPath: '/test/a11y-tree' });
      expect(b._timeout).toBe(5000);
      expect(b._cacheTTL).toBe(2000);
    });
  });

  describe('isAvailable', () => {
    it('returns true when helper outputs version', async () => {
      const b = createBridgeWithMock(async () => 'a11y-tree v1.0.0');
      expect(await b.isAvailable()).toBe(true);
    });

    it('returns false on exec error', async () => {
      const b = createBridgeWithMock(async () => { throw new Error('not found'); });
      expect(await b.isAvailable()).toBe(false);
    });

    it('returns false when _exec throws error', async () => {
      const b = new A11yBridge({ helperPath: null });
      expect(await b.isAvailable()).toBe(false);
    });
  });

  describe('snapshot', () => {
    it('parses JSON tree on success', async () => {
      const mockTree = {
        ref: '@e0', role: 'AXApplication', label: 'Safari',
        children: [
          { ref: '@e1', role: 'AXButton', label: 'Search', children: null },
        ],
      };
      const b = createBridgeWithMock(async (args) => JSON.stringify(mockTree));
      const result = await b.snapshot({ app: 'Safari' });
      expect(result).toBeTruthy();
      expect(result.role).toBe('AXApplication');
      expect(result.children).toHaveLength(1);
      expect(b._snapshotCache).toBeTruthy();
    });

    it('returns null on parse error', async () => {
      const b = createBridgeWithMock(async () => { throw new Error('fail'); });
      const result = await b.snapshot({ app: 'Safari' });
      expect(result).toBeNull();
    });
  });

  describe('find', () => {
    it('parses array of matching elements', async () => {
      const b = createBridgeWithMock(async () => '[{"ref":"@e5","role":"AXButton","label":"Save"}]');
      const results = await b.find({ role: 'AXButton', label: 'Save' });
      expect(Array.isArray(results)).toBe(true);
      expect(results[0].label).toBe('Save');
    });

    it('returns empty array on failure', async () => {
      const b = createBridgeWithMock(async () => { throw new Error('err'); });
      const results = await b.find({ role: 'AXButton' });
      expect(results).toEqual([]);
    });
  });

  describe('click', () => {
    it('returns error when no snapshot cached', async () => {
      const b = createBridgeWithMock(async () => 'ok');
      const result = await b.click('@e5');
      expect(result.success).toBe(false);
      expect(result.error).toContain('No snapshot');
    });
  });

  describe('getFocused', () => {
    it('returns element info', async () => {
      const b = createBridgeWithMock(async () => '{"ref":"@e3","role":"AXTextField","label":"Search"}');
      const result = await b.getFocused();
      expect(result).toBeTruthy();
      expect(result.role).toBe('AXTextField');
    });

    it('returns null on error response', async () => {
      const b = createBridgeWithMock(async () => '{"error":"No focused element"}');
      const result = await b.getFocused();
      expect(result).toBeNull();
    });
  });

  describe('listWindows', () => {
    it('returns window array', async () => {
      const b = createBridgeWithMock(async () => JSON.stringify([
        { name: 'Safari', pid: 123, active: true },
        { name: 'Finder', pid: 456, active: false },
      ]));
      const windows = await b.listWindows();
      expect(windows).toHaveLength(2);
    });

    it('returns empty array on failure', async () => {
      const b = createBridgeWithMock(async () => { throw new Error('err'); });
      const windows = await b.listWindows();
      expect(windows).toEqual([]);
    });
  });

  describe('findElement', () => {
    it('finds by role + label', async () => {
      const mockTree = {
        ref: '@e0', role: 'AXApplication', label: 'Safari',
        children: [
          { ref: '@e1', role: 'AXButton', label: 'Save', position: [100, 200], size: [80, 30], children: null },
          { ref: '@e2', role: 'AXTextField', label: 'Email', position: [200, 300], size: [200, 25], children: null },
        ],
      };
      const b = createBridgeWithMock(async () => JSON.stringify(mockTree));
      const el = await b.findElement('Save button');
      expect(el).toBeTruthy();
      expect(el.role).toBe('AXButton');
      expect(el.label).toBe('Save');
    });

    it('returns null when nothing matches', async () => {
      const b = createBridgeWithMock(async () => 'null');
      const el = await b.findElement('nonexistent');
      expect(el).toBeNull();
    });
  });

  describe('smartClick', () => {
    it('uses native AXPress when available', async () => {
      const mockTree = {
        ref: '@e0', role: 'AXApplication',
        children: [{ ref: '@e1', role: 'AXButton', label: 'OK', children: null }],
      };
      let callCount = 0;
      const b = createBridgeWithMock(async (args) => {
        callCount++;
        if (callCount === 1) return JSON.stringify(mockTree); // snapshot
        return JSON.stringify({ success: true, action: 'AXPress', ref: '@e1' }); // click
      });
      const result = await b.smartClick('OK button');
      expect(result.success).toBe(true);
      expect(result.method).toBe('a11y-native');
    });

    it('returns coords fallback when AXPress fails', async () => {
      const mockTree = {
        ref: '@e0', role: 'AXApplication',
        children: [{ ref: '@e1', role: 'AXButton', label: 'Cancel', position: [300, 400], size: [80, 30], children: null }],
      };
      let callCount = 0;
      const b = createBridgeWithMock(async (args) => {
        callCount++;
        if (callCount === 1) return JSON.stringify(mockTree);
        return JSON.stringify({ success: false, error: 'AXPress not supported' });
      });
      const result = await b.smartClick('Cancel button');
      expect(result.success).toBe(true);
      expect(result.method).toBe('a11y-coords');
      expect(result.x).toBe(340);
      expect(result.y).toBe(415);
    });

    it('returns vision fallback when element not found', async () => {
      const b = createBridgeWithMock(async () => 'null');
      const result = await b.smartClick('nonexistent');
      expect(result.success).toBe(false);
      expect(result.fallback).toBe('vision');
    });
  });

  describe('cache', () => {
    it('caches snapshot results', async () => {
      const mockTree = { ref: '@e0', role: 'AXApp' };
      const b = createBridgeWithMock(async () => JSON.stringify(mockTree));
      await b.snapshot({});
      expect(b._snapshotCache).toBeTruthy();
      expect(b._cacheExpiry).toBeGreaterThan(Date.now());
    });

    it('cache expires after TTL', async () => {
      const b = new A11yBridge({ helperPath: '/test', cacheTTL: 0 });
      b._snapshotCache = { ref: '@e0' };
      b._cacheExpiry = Date.now() - 1;
      expect(b._cacheValid()).toBe(false);
    });
  });
});
