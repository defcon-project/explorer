import { Router } from 'express';
import { z } from 'zod';
import { poseBanArchiveApiResponseSchema } from '@defcon/shared/dist/contracts';
import { applyCachePolicyHeaders, withCachePolicy } from '../../middleware/cachePolicy';
import { poseBanArchiveService } from '../../services/poseBanArchive.service';
import { firstValidationIssueMessage, sendInternalError, sendValidationError } from '../../utils/validation';

const downloadQuerySchema = z.object({
  format: z.enum(['csv', 'json']).default('csv'),
});

const router = Router();

/** Where the chain is relative to v23.1 and whether the archive of earlier ban events exists yet. */
router.get('/ban-archive', withCachePolicy('short'), async (_req, res) => {
  try {
    return res.json(poseBanArchiveApiResponseSchema.parse({ success: true, data: await poseBanArchiveService.status() }));
  } catch (error) {
    return sendInternalError(res, 'Failed to load the ban archive status', error);
  }
});

/** The frozen archive as a file. Its content never changes, so the hash is its ETag. */
router.get('/ban-archive/download', async (req, res) => {
  const parsed = downloadQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    applyCachePolicyHeaders(res, 'no-store');
    return sendValidationError(res, firstValidationIssueMessage(parsed.error));
  }
  try {
    const file = await poseBanArchiveService.download(parsed.data.format);
    if (!file) {
      applyCachePolicyHeaders(res, 'no-store');
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'The ban archive is created after the v23.1 upgrade activates' },
      });
    }
    const etag = `"${file.sha256}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
    if (req.headers['if-none-match'] === etag) return res.status(304).end();
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    return res.send(file.body);
  } catch (error) {
    applyCachePolicyHeaders(res, 'no-store');
    return sendInternalError(res, 'Failed to load the ban archive', error);
  }
});

export default router;
