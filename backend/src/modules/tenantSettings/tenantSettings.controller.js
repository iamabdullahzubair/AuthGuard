import { z } from 'zod';
import { APIResponse } from '../../common/APIResponse.js';
import * as service from './tenantSettings.service.js';
import { TenantSettingsError } from './tenantSettings.service.js';

const brandingSchema = z
  .object({
    issuerName: z.string().trim().min(2).max(80).optional(),
    primaryColor: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    logoUrl: z.union([z.literal(''), z.string().url().max(2048)]).optional(),
    verificationMode: z.enum(['number_choice']).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'Provide at least one setting to update');

const wrapParse = (schema, input) => {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new TenantSettingsError(
      400,
      parsed.error.issues[0]?.message || 'Invalid request',
      'INVALID_INPUT'
    );
  }
  return parsed.data;
};

export const tenantSettingsController = {
  async get(req, res) {
    return APIResponse.success(res, await service.getSettings(req.tenant.id));
  },
  async updateBranding(req, res) {
    const input = wrapParse(brandingSchema, req.body);
    return APIResponse.success(
      res,
      await service.updateBranding({ tenantId: req.tenant.id, input, req }),
      { message: 'Tenant branding updated' }
    );
  },
  async stats(req, res) {
    return APIResponse.success(res, await service.getStats(req.tenant.id));
  },
};
