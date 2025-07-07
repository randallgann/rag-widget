import { Router } from 'express';
import { 
  triggerTranscription, 
  checkTranscriptionHealth,
  getTranscriptionStatus 
} from '../controllers/transcriptionController';
import { validateAuth0Token } from '../middlewares/auth';
import { rateLimiter } from '../middlewares/rateLimiter';

const router = Router();

// Health check (no auth required)
router.get('/health', checkTranscriptionHealth);

// Transcription endpoints (require authentication)
router.post('/trigger', 
  validateAuth0Token, 
  rateLimiter,
  triggerTranscription
);

router.get('/status/:messageId',
  validateAuth0Token,
  getTranscriptionStatus
);

export default router;