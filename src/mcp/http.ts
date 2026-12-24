import { createServer, type Server } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { handle, type Host } from './server.ts';

export const MCP_PORT = 47615;
const MAX_BODY = 1_000_000;

const same = (a: string, b: string): boolean => {
  const digest = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(digest(a), digest(b));
};

/**
 * MCP über HTTP, nur auf diesem Rechner erreichbar. Jede Anfrage braucht das Kennwort der App.
 * Anfragen aus Webseiten werden abgelehnt: Ein Browser schickt immer „Origin“ mit, ein MCP-Programm nicht.
 */
export function startMcp(host: Host, token: () => string | undefined, port = MCP_PORT): Promise<Server> {
  const server = createServer((req, res) => {
    const send = (status: number, body?: object, headers: Record<string, string> = {}) => {
      res.writeHead(status, { ...(body ? { 'Content-Type': 'application/json' } : {}), 'Cache-Control': 'no-store', ...headers });
      res.end(body ? JSON.stringify(body) : undefined);
    };
    const address = (req.headers.host ?? '').replace(/:\d+$/, '');
    if (req.headers.origin !== undefined || !['127.0.0.1', 'localhost'].includes(address)) return send(403);
    if (new URL(req.url ?? '/', 'http://x').pathname !== '/mcp') return send(404);
    const expected = token();
    const given = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!expected || !given || !same(given, expected)) return send(401, undefined, { 'WWW-Authenticate': 'Bearer' });
    if (req.method !== 'POST') return send(405, undefined, { Allow: 'POST' });
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        send(413);
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > MAX_BODY) return;
      let message: unknown;
      try {
        message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Kein gültiges JSON.' } });
      }
      if (!message || typeof message !== 'object' || Array.isArray(message)) return send(400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Ungültige Anfrage.' } });
      void handle(message, host).then(
        (answer) => (answer ? send(200, answer) : send(202)),
        () => send(500, { jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Interner Fehler.' } }),
      );
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', (e: NodeJS.ErrnoException) => reject(new Error(e.code === 'EADDRINUSE' ? `Der Anschluss ${port} ist schon belegt. Läuft HoneyHoney zweimal?` : e.message)));
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}
