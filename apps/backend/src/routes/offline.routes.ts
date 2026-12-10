import { Router, Response, NextFunction } from 'express';
import {
  AuthRequest,
  getAuthenticatedRestaurantId,
  requireAnyPermission,
} from '../middleware/auth';
import { getOfflinePermit } from '../services/offline.service';

const router = Router();

/**
 * GET /api/offline/permit
 *
 * Authenticated tenant check-in endpoint. The response is intentionally the
 * only way a POS terminal learns that offline selling is currently allowed:
 * entitlement changes made by a platform SUPER_ADMIN take effect at the next
 * check-in, and the signed permit expires after a short window (default 2 hours, configurable via OFFLINE_PERMIT_TTL_SECONDS) so revocation takes effect sooner.
 */
router.get(
  '/permit',
  requireAnyPermission(['pos.use', 'orders.create']),
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const restaurantId = getAuthenticatedRestaurantId(req);
      const permit = await getOfflinePermit(restaurantId);
      res.json(permit);
    } catch (error) {
      next(error);
    }
  }
);

export default router;
