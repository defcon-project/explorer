import { Router, Request, Response } from 'express';
import { burnApiResponseSchema } from '@defcon/shared/dist/contracts';
import { withCachePolicy } from '../middleware/cachePolicy';
import { readBurnPage } from '../services/burn.service';
import { firstValidationIssueMessage, parsePaginationQuery, sendInternalError, sendValidationError } from '../utils/validation';

const router = Router();

// GET /api/burn - What was burned: the sum, the list, and what waits for a block
router.get('/', withCachePolicy('short'), async (req: Request, res: Response) => {
  const paginationParsed = parsePaginationQuery(req.query as Record<string, unknown>, { page: 1, limit: 20 });
  if (!paginationParsed.success) {
    return sendValidationError(res, firstValidationIssueMessage(paginationParsed.error));
  }
  const { page, limit } = paginationParsed.data;
  try {
    return res.json(burnApiResponseSchema.parse({ success: true, ...(await readBurnPage(page, limit)) }));
  } catch (error) {
    return sendInternalError(res, 'Failed to fetch the burned coins', error);
  }
});

export default router;
