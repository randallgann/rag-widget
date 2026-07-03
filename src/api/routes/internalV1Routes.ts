import { Router } from 'express';
import { requestId, problemErrorHandler } from '../middlewares/problemDetails';
import { authenticateGatewayRequest } from '../controllers/v1/v1ForwardAuthController';

/**
 * @route   GET /internal/v1/authenticate
 * @desc    Forward-auth endpoint for the APISIX gateway (M3): authenticates
 *          the X-API-Key, checks action scope / rate limit / spend pre-gate,
 *          and returns 204 + X-LLM-* principal headers or a problem+json
 *          401/402/403/429 that APISIX relays to the client.
 * @access  Internal (X-Gateway-Secret required — controller enforces; the
 *          ingress never routes /internal, and the NetworkPolicy restricts
 *          who can reach the pod at all)
 */
const router = Router();

router.use(requestId);
router.get('/authenticate', authenticateGatewayRequest);
router.use(problemErrorHandler);

export default router;
