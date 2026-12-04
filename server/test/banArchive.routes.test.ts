import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { poseBanArchiveApiResponseSchema } from '@defcon/shared/dist/contracts';
import banArchiveRoutes from '../src/routes/v1/banArchive.v1.routes';
import { poseBanArchiveService } from '../src/services/poseBanArchive.service';

const SHA = 'e'.repeat(64);

describe('ban archive routes', () => {
  const app = express();
  app.use('/api/v1/masternodes', banArchiveRoutes);
  afterEach(() => vi.restoreAllMocks());

  it('reports a pending archive before the v23.1 activation', async () => {
    vi.spyOn(poseBanArchiveService, 'status').mockResolvedValue({
      generatedAt: new Date().toISOString(),
      era: { current: 'q60', v231Height: 187200, v231ActivatedAt: null, tipHeight: 181477 },
      archive: { status: 'pending', freezesAtHeight: 187212 },
    });
    const res = await request(app).get('/api/v1/masternodes/ban-archive');
    expect(res.status).toBe(200);
    expect(poseBanArchiveApiResponseSchema.safeParse(res.body).success).toBe(true);
    expect(res.body.data.archive).toEqual({ status: 'pending', freezesAtHeight: 187212 });
  });

  it('does not pass on a malformed archive status', async () => {
    vi.spyOn(poseBanArchiveService, 'status').mockResolvedValue({
      generatedAt: new Date().toISOString(),
      era: { current: 'v231', v231Height: 187200, v231ActivatedAt: new Date().toISOString(), tipHeight: null },
      archive: { status: 'frozen', csvSha256: 'not-a-hash' },
    } as never);
    const res = await request(app).get('/api/v1/masternodes/ban-archive');
    expect(res.status).toBe(500);
    expect(res.body.success).toBe(false);
  });

  it('answers 404 without caching until the archive is frozen', async () => {
    vi.spyOn(poseBanArchiveService, 'download').mockResolvedValue(null);
    const res = await request(app).get('/api/v1/masternodes/ban-archive/download');
    expect(res.status).toBe(404);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('serves the frozen file as an attachment with its hash as ETag', async () => {
    const download = vi.spyOn(poseBanArchiveService, 'download').mockResolvedValue({
      body: 'era,detected_at\r\n', sha256: SHA, filename: 'deftrack-pose-bans-before-v23.1-187200.csv', contentType: 'text/csv; charset=utf-8',
    });
    const res = await request(app).get('/api/v1/masternodes/ban-archive/download');
    expect(res.status).toBe(200);
    expect(download).toHaveBeenCalledWith('csv');
    expect(res.text).toBe('era,detected_at\r\n');
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toBe('attachment; filename="deftrack-pose-bans-before-v23.1-187200.csv"');
    expect(res.headers.etag).toBe(`"${SHA}"`);
    expect(res.headers['cache-control']).toBe('public, max-age=86400, immutable');

    const again = await request(app).get('/api/v1/masternodes/ban-archive/download').set('If-None-Match', `"${SHA}"`);
    expect(again.status).toBe(304);
  });

  it('passes the JSON format through and refuses an unknown one', async () => {
    const download = vi.spyOn(poseBanArchiveService, 'download').mockResolvedValue({
      body: '{}\n', sha256: SHA, filename: 'x.json', contentType: 'application/json; charset=utf-8',
    });
    expect((await request(app).get('/api/v1/masternodes/ban-archive/download').query({ format: 'json' })).status).toBe(200);
    expect(download).toHaveBeenCalledWith('json');
    const bad = await request(app).get('/api/v1/masternodes/ban-archive/download').query({ format: 'xlsx' });
    expect(bad.status).toBe(400);
    expect(download).toHaveBeenCalledTimes(1);
  });

  it('does not serve a file that fails its integrity check', async () => {
    vi.spyOn(poseBanArchiveService, 'download').mockRejectedValue(new Error('PoSe ban archive content does not match its stored hash'));
    const res = await request(app).get('/api/v1/masternodes/ban-archive/download');
    expect(res.status).toBe(500);
    expect(res.headers['cache-control']).toContain('no-store');
  });
});
