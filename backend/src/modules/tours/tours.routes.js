import { Router } from 'express';
import { requirePasswordChangeComplete, requireSession } from '../auth/auth.middleware.js';
import { toursController } from './tours.controller.js';

const router = Router();
const wrap = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

router.use(requireSession, requirePasswordChangeComplete);
router.get('/:tourKey', wrap(toursController.get));
router.put('/:tourKey', wrap(toursController.save));

export default router;
