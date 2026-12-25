import http from 'node:http';
import type { AddressInfo } from 'node:net';

/** What the played node sends: the text itself, because only the text still holds a large amount exactly. */
export type RawAnswer = { status?: number; body: string };

/**
 * A node on a free local port that answers each call with the text `answer` gives for it. `client` is
 * the explorer's node client: it asks this one from now on, never a real node on the same machine.
 */
export async function startRawNode(client: object, answer: (method: string, params: unknown[]) => RawAnswer) {
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const { method, params } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { method: string; params: unknown[] };
      const { status = 200, body } = answer(method, params);
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(body);
    });
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  // Throws when the client keeps its HTTP client elsewhere, so a test cannot reach another node.
  (client as { client: { defaults: { baseURL: string } } }).client.defaults.baseURL =
    `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  return {
    close: () => new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}

/** An output's two amounts as the node writes them: DFCN with eight decimals, and whole satoshis. */
export function rawAmounts(sat: bigint): { value: string; valueSat: string } {
  const digits = sat.toString().padStart(9, '0');
  return { value: `@${digits.slice(0, -8)}.${digits.slice(-8)}@`, valueSat: `@${digits}@`.replace(/^@0+(?=\d)/, '@') };
}

/** JSON text in which the marked amounts are bare numbers with all their digits. */
export function rawJson(value: unknown): string {
  return JSON.stringify(value).replace(/"@([\d.]+)@"/g, '$1');
}
