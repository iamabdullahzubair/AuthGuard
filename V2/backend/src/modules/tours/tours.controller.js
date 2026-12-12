import { z } from 'zod';
import { APIResponse } from '../../common/APIResponse.js';
import * as service from './tours.service.js';
import { ToursError } from './tours.service.js';

const progressSchema = z
  .object({
    version: z.number().int().positive().max(100).default(1),
    status: z.enum(['in_progress', 'dismissed', 'completed']),
    currentStep: z.number().int().min(0).max(100),
  })
  .strict();

function parseProgress(input) {
  const parsed = progressSchema.safeParse(input);
  if (!parsed.success) {
    throw new ToursError(
      400,
      parsed.error.issues[0]?.message || 'Invalid tour progress',
      'INVALID_TOUR_PROGRESS'
    );
  }
  return parsed.data;
}

export const toursController = {
  async get(req, res) {
    const version = Number(req.query.version || 1);
    if (!Number.isInteger(version) || version < 1 || version > 100) {
      throw new ToursError(400, 'Invalid tour version', 'INVALID_TOUR_VERSION');
    }
    const progress = await service.getTourProgress({
      member: req.member,
      tenant: req.tenant,
      isImpersonating: req.isImpersonating,
      tourKey: req.params.tourKey,
      version,
    });
    return APIResponse.success(res, { progress });
  },
  async save(req, res) {
    const input = parseProgress(req.body);
    const progress = await service.saveTourProgress({
      member: req.member,
      tenant: req.tenant,
      isImpersonating: req.isImpersonating,
      tourKey: req.params.tourKey,
      ...input,
    });
    return APIResponse.success(res, { progress }, { message: 'Tour progress saved' });
  },
};
