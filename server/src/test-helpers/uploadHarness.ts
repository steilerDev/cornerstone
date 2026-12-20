/**
 * A real HTTP socket around `receiveBackupUpload` (#2405). `app.inject()` cannot show a drain,
 * an abort or an early refusal, so the transfer tests talk to a real server.
 */

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AppConfig } from '../plugins/config.js';
import { receiveBackupUpload, UploadAbortedError } from '../services/backupUploadService.js';

export interface UploadResult {
  status?: number;
  body?: { code?: string; details?: unknown; message?: string; backup?: Record<string, unknown> };
  /** A transport error that arrived BEFORE any response */
  error?: NodeJS.ErrnoException;
}

export interface ServiceServer {
  port: number;
  close: () => Promise<void>;
}

/** A server that hands every POST to the service and answers with the typed error or the entry. */
export async function startServiceServer(
  config: AppConfig,
  now?: () => Date,
  options: { keepAliveTimeout?: number } = {},
): Promise<ServiceServer> {
  const server = http.createServer((req, res) => {
    const declared = req.headers['content-length'];
    receiveBackupUpload(
      config,
      {
        raw: req,
        contentLength: declared !== undefined && /^\d+$/.test(declared) ? Number(declared) : null,
        isClosed: () => req.socket === null || req.socket.destroyed,
      },
      now,
    )
      .then((backup) => {
        res.statusCode = 201;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ backup }));
      })
      .catch((e: unknown) => {
        if (e instanceof UploadAbortedError) {
          res.statusCode = 400;
          res.end();
          return;
        }
        const err = e as {
          code?: string;
          statusCode?: number;
          details?: unknown;
          message?: string;
        };
        res.statusCode = err.statusCode ?? 500;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ code: err.code, details: err.details, message: err.message }));
      });
  });
  // Node replaces the socket timeout with the keep-alive timeout once a response is finished
  if (options.keepAliveTimeout !== undefined) server.keepAliveTimeout = options.keepAliveTimeout;
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export interface SendOptions {
  /** The request body */
  body: Buffer;
  /** Send without Content-Length (chunked) */
  chunked?: boolean;
  /** Lie about the size: send this Content-Length instead of the real one */
  declaredLength?: number;
  contentType?: string;
  /** Size of the first chunk (default 64 KiB) */
  firstChunk?: number;
  chunkSize?: number;
  /** Stop writing after this many bytes and keep the request open (the caller ends or aborts it) */
  stallAfter?: number;
  path?: string;
  headers?: Record<string, string>;
}

export interface Sending {
  req: http.ClientRequest;
  /** Resolves with the response, or with a transport error that came before any response */
  result: Promise<UploadResult>;
  /** Resolves once everything that will be written has been handed to the socket */
  written: Promise<void>;
}

/** Start a POST and write the body in chunks, honouring back-pressure. */
export function startSend(port: number, options: SendOptions): Sending {
  const { body } = options;
  const headers: Record<string, string> = {
    'content-type': options.contentType ?? 'application/gzip',
    ...options.headers,
  };
  if (!options.chunked) headers['content-length'] = String(options.declaredLength ?? body.length);
  const req = http.request({
    host: '127.0.0.1',
    port,
    method: 'POST',
    path: options.path ?? '/upload',
    agent: false,
    headers,
  });
  let responded = false;
  const result = new Promise<UploadResult>((resolve) => {
    req.on('response', (res) => {
      responded = true;
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      const finish = (): void => {
        const text = Buffer.concat(chunks).toString('utf-8');
        let json: UploadResult['body'];
        try {
          json = text ? JSON.parse(text) : undefined;
        } catch {
          json = undefined;
        }
        resolve({ status: res.statusCode, body: json });
      };
      res.on('end', finish);
      res.on('error', finish);
      res.on('close', finish);
    });
    req.on('error', (error: NodeJS.ErrnoException) => {
      if (!responded) resolve({ error });
    });
    req.on('close', () => {
      if (!responded) resolve({ error: Object.assign(new Error('closed'), { code: 'CLOSED' }) });
    });
  });
  const written = (async () => {
    const limit = options.stallAfter ?? body.length;
    let offset = 0;
    let size = options.firstChunk ?? 64 * 1024;
    while (offset < limit && !req.destroyed) {
      const end = Math.min(limit, offset + size);
      const ok = req.write(body.subarray(offset, end));
      offset = end;
      size = options.chunkSize ?? 64 * 1024;
      if (!ok) {
        await new Promise<void>((resolve) => {
          const done = (): void => {
            req.off('drain', done);
            req.off('close', done);
            resolve();
          };
          req.once('drain', done);
          req.once('close', done);
        });
      }
    }
    if (options.stallAfter === undefined && !req.destroyed) req.end();
  })();
  return { req, result, written };
}

/** Send a whole body and wait for the answer. */
export async function send(port: number, options: SendOptions): Promise<UploadResult> {
  const sending = startSend(port, options);
  const result = await sending.result;
  await sending.written.catch(() => {});
  return result;
}

/** Poll until `check` is true (no fixed sleeps; bounded). */
export async function waitFor(check: () => boolean, ms = 3000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
