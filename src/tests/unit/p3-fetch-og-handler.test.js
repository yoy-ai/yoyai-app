import { describe, it, expect, vi, afterEach } from 'vitest';
import https from 'node:https';

const handlerModule = require('../../ipc/fetch-og-handler');

function setup() {
  const handlers = new Map();
  const ipcMain = { handle: vi.fn((name, fn) => handlers.set(name, fn)) };
  handlerModule.register(ipcMain);
  return { handlers, ipcMain };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('P3 fetch-og IPC handler', () => {
  it('registers exactly one fetch-og handler', () => {
    const { handlers, ipcMain } = setup();
    expect([...handlers.keys()]).toEqual(['fetch-og']);
    expect(ipcMain.handle).toHaveBeenCalledOnce();
  });

  it.each([
    ['empty input', ''],
    ['relative input', '/docs'],
    ['javascript input', 'javascript:alert(1)'],
    ['file input', 'file:///tmp/example.html'],
  ])('rejects %s without network work', async (_label, url) => {
    const { handlers } = setup();
    await expect(handlers.get('fetch-og')({}, url)).resolves.toBeNull();
  });

  it.each([
    ['localhost', 'http://localhost/secret'],
    ['loopback', 'http://127.0.0.1/secret'],
    ['private RFC1918', 'http://192.168.1.1/secret'],
    ['link local', 'http://169.254.1.1/secret'],
    ['private 172', 'http://172.16.0.1/secret'],
    ['local suffix', 'http://printer.local/secret'],
  ])('rejects %s targets before fetch', async (_label, url) => {
    const { handlers } = setup();
    await expect(handlers.get('fetch-og')({}, url)).resolves.toBeNull();
  });

  it('rejects malformed hostnames rather than making a request', async () => {
    const { handlers } = setup();
    await expect(handlers.get('fetch-og')({}, 'https://example.com`/page')).resolves.toBeNull();
  });

  it('parses OG metadata, decodes entities, and returns card identity fields', async () => {
    const response = {
      statusCode: 200,
      headers: {},
      on(event, callback) {
        if (event === 'data') callback('<meta property="og:title" content="A &amp; B"><meta property="og:description" content="Desc &quot;quoted&quot;"><meta property="og:image" content="https://cdn.example/image.png">');
        if (event === 'end') callback();
        return this;
      },
    };
    const request = { on: vi.fn().mockReturnThis() };
    vi.spyOn(https, 'get').mockImplementation((_options, callback) => {
      callback(response);
      return request;
    });

    const { handlers } = setup();
    await expect(handlers.get('fetch-og')({}, 'https://example.com/article')).resolves.toEqual({
      title: 'A & B',
      description: 'Desc "quoted"',
      image: 'https://cdn.example/image.png',
      favicon: 'https://www.google.com/s2/favicons?domain=example.com&sz=32',
      url: 'https://example.com/article',
      domain: 'example.com',
    });
  });
});
