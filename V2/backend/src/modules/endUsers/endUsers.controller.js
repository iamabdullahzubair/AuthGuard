import { z } from 'zod';
import { env } from '../../config/env.js';
import { APIResponse } from '../../common/APIResponse.js';
import * as service from './endUsers.service.js';

export class EndUserRequestError extends Error {
  constructor(status, message, code = 'INVALID_REQUEST') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const email = z.string().trim().email().max(254);

function parse(schema, value) {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new EndUserRequestError(400, result.error.issues[0]?.message || 'Invalid request');
  }
  return result.data;
}

const userSchema = z.object({
  email,
  externalId: z.string().trim().min(1).max(128).optional(),
});

const enrollmentSchema = z.object({
  mode: z.enum(['authguard_pwa', 'authenticator']).default('authenticator'),
});

const webPushSubscriptionSchema = z
  .object({
    endpoint: z.string().url().max(2048),
    keys: z
      .object({
        p256dh: z.string().min(16).max(256),
        auth: z.string().min(8).max(128),
      })
      .strict(),
  })
  .strict();

const mobilePushSubscriptionSchema = z
  .object({
    type: z.enum(['mobile_poll', 'fcm']),
    platform: z.enum(['android', 'ios']).optional(),
    token: z.string().min(10).max(4096).optional(),
  })
  .strict()
  .refine((val) => val.type !== 'fcm' || Boolean(val.token), 'FCM token is required for fcm push');

const completeSchema = z.object({
  enroll_token: z.string().min(32).max(100),
  push_subscription: z.union([webPushSubscriptionSchema, mobilePushSubscriptionSchema]),
  public_key: z
    .object({
      kty: z.literal('EC'),
      crv: z.literal('P-256'),
      x: z.string().min(20).max(100),
      y: z.string().min(20).max(100),
      ext: z.boolean().optional(),
      key_ops: z.array(z.string()).optional(),
    })
    .passthrough(),
  device_name: z.string().trim().min(1).max(120),
  totp_code: z.string().regex(/^\d{6}$/),
});

const pendingPushSchema = z.object({
  device_id: z.string().min(1).max(64),
  ts: z.number().int(),
  signature: z
    .string()
    .min(80)
    .max(100)
    .regex(/^[A-Za-z0-9_-]+$/),
});
const pushDecisionSchema = z.object({
  challenge_id: z.string().uuid(),
  device_id: z.string().min(1).max(64),
  decision: z.enum(['approved', 'denied']),
  chosen_number: z.number().int().min(0).max(99),
  signature: z
    .string()
    .min(80)
    .max(100)
    .regex(/^[A-Za-z0-9_-]+$/),
});

export const endUsersController = {
  async integrationUserStatus(req, res) {
    const input = parse(
      z
        .object({
          email: z.string().trim().email().max(254).optional(),
          username: z.string().trim().min(1).max(254).optional(),
          externalId: z.string().trim().min(1).max(128).optional(),
        })
        .refine(
          (value) => [value.email, value.username, value.externalId].filter(Boolean).length === 1,
          'Provide exactly one email, username, or externalId'
        ),
      req.query
    );
    const identifier = input.email?.toLowerCase() || input.username || input.externalId;
    return APIResponse.success(
      res,
      await service.getUserEnrollmentStatus(req.tenant.id, identifier)
    );
  },

  async list(req, res) {
    const query = parse(
      z.object({
        search: z.string().trim().max(120).default(''),
        limit: z.coerce.number().int().min(1).max(100).default(25),
        offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
      }),
      req.query
    );
    return APIResponse.success(res, await service.listUsers(req.tenant.id, query));
  },

  async create(req, res) {
    const input = parse(userSchema, req.body);
    return APIResponse.success(
      res,
      await service.createUser({ tenantId: req.tenant.id, ...input, req }),
      { statusCode: 201, message: 'End user created' }
    );
  },

  async status(req, res) {
    const { status } = parse(z.object({ status: z.enum(['active', 'disabled']) }), req.body);
    return APIResponse.success(
      res,
      await service.changeUserStatus({
        tenantId: req.tenant.id,
        userId: req.params.userId,
        status,
        req,
      })
    );
  },

  async remove(req, res) {
    return APIResponse.success(
      res,
      await service.removeUser({
        tenantId: req.tenant.id,
        userId: req.params.userId,
        req,
      }),
      { message: 'End user removed' }
    );
  },

  async resetFactor(req, res) {
    return APIResponse.success(
      res,
      await service.resetUserFactor({
        tenantId: req.tenant.id,
        userId: req.params.userId,
        req,
      }),
      { message: 'End-user authenticator reset' }
    );
  },

  async enroll(req, res) {
    const { mode } = parse(enrollmentSchema, req.body || {});
    return APIResponse.success(
      res,
      await service.beginEnrollment({
        tenantId: req.tenant.id,
        userId: req.params.userId,
        mode,
        memberId: req.member?.id,
        req,
      }),
      {
        statusCode: 201,
        message: 'Enrollment started. This QR and secret are shown only once.',
      }
    );
  },

  async verifyEnrollment(req, res) {
    const { enrollmentId, code } = parse(
      z.object({
        enrollmentId: z.string().uuid(),
        code: z.string().regex(/^\d{6}$/),
      }),
      req.body
    );
    return APIResponse.success(
      res,
      await service.verifyEnrollment({
        tenantId: req.tenant.id,
        userId: req.params.userId,
        enrollmentId,
        code,
        req,
      })
    );
  },

  async devices(req, res) {
    return APIResponse.success(
      res,
      await service.getDevices({
        tenantId: req.tenant.id,
        userId: req.params.userId,
      })
    );
  },

  async revokeDevice(req, res) {
    return APIResponse.success(
      res,
      await service.removeDevice({
        tenantId: req.tenant.id,
        userId: req.params.userId,
        deviceId: req.params.deviceId,
        req,
      })
    );
  },

  async integrationCreate(req, res) {
    const input = parse(userSchema, req.body);
    return APIResponse.success(
      res,
      await service.onboardViaApi({ tenantId: req.tenant.id, ...input, req }),
      { statusCode: 201, message: 'End user and TOTP enrollment created' }
    );
  },

  async integrationStatus(req, res) {
    const { status } = parse(z.object({ status: z.enum(['active', 'disabled']) }), req.body);
    return APIResponse.success(
      res,
      await service.changeUserStatus({
        tenantId: req.tenant.id,
        userId: req.params.userId,
        status,
        req,
      })
    );
  },

  async integrationRemove(req, res) {
    return APIResponse.success(
      res,
      await service.removeUser({
        tenantId: req.tenant.id,
        userId: req.params.userId,
        req,
      }),
      { message: 'End user removed' }
    );
  },

  async integrationResetFactor(req, res) {
    return APIResponse.success(
      res,
      await service.resetUserFactor({
        tenantId: req.tenant.id,
        userId: req.params.userId,
        req,
      }),
      { message: 'End-user authenticator reset' }
    );
  },

  async integrationRevokeDevice(req, res) {
    return APIResponse.success(
      res,
      await service.removeDevice({
        tenantId: req.tenant.id,
        userId: req.params.userId,
        deviceId: req.params.deviceId,
        req,
      })
    );
  },

  async integrationDevices(req, res) {
    return APIResponse.success(
      res,
      await service.getDevices({
        tenantId: req.tenant.id,
        userId: req.params.userId,
      })
    );
  },

  async integrationEnroll(req, res) {
    const { mode } = parse(enrollmentSchema, req.body || {});
    const data = await service.beginEnrollment({
      tenantId: req.tenant.id,
      userId: req.params.userId,
      mode,
      req,
    });
    return APIResponse.success(res, data, { statusCode: 201 });
  },

  async integrationVerifyEnrollment(req, res) {
    const { enrollmentId, code } = parse(
      z.object({
        enrollmentId: z.string().uuid(),
        code: z.string().regex(/^\d{6}$/),
      }),
      req.body
    );
    return APIResponse.success(
      res,
      await service.verifyEnrollment({
        tenantId: req.tenant.id,
        userId: req.params.userId,
        enrollmentId,
        code,
        req,
      })
    );
  },

  async integrationVerify(req, res) {
    const { code } = parse(z.object({ code: z.string().regex(/^\d{6}$/) }), req.body);
    return APIResponse.success(
      res,
      await service.verifyTotp({
        tenantId: req.tenant.id,
        userId: req.params.userId,
        code,
        req,
      })
    );
  },

  async createPushLoginChallenge(req, res) {
    return APIResponse.success(
      res,
      await service.createPushLoginChallenge({
        tenantId: req.tenant.id,
        userId: req.params.userId,
        req,
      }),
      { statusCode: 201, message: 'Push login request sent' }
    );
  },

  async pollPushLoginChallenge(req, res) {
    const { challenge_token: challengeToken } = parse(
      z.object({ challenge_token: z.string().min(40).max(100) }),
      req.body
    );
    return APIResponse.success(
      res,
      await service.pollPushLoginChallenge({
        tenantId: req.tenant.id,
        challengeId: req.params.challengeId,
        challengeToken,
      })
    );
  },

  async respondToPushLogin(req, res) {
    const input = parse(pushDecisionSchema, req.body);
    return APIResponse.success(
      res,
      await service.respondToPushLogin({
        challengeId: input.challenge_id,
        deviceId: input.device_id,
        decision: input.decision,
        chosenNumber: input.chosen_number,
        signature: input.signature,
        req,
      })
    );
  },

  async getPendingPushChallenges(req, res) {
    const input = parse(pendingPushSchema, req.body);
    return APIResponse.success(
      res,
      await service.getPendingPushChallenges({
        deviceId: input.device_id,
        ts: input.ts,
        signature: input.signature,
      })
    );
  },

  async getPushLoginDetails(req, res) {
    return APIResponse.success(res, await service.getPushLoginDetails(req.params.challengeId));
  },

  async completePwa(req, res) {
    const input = parse(completeSchema, req.body);
    return APIResponse.success(
      res,
      await service.completePwaEnrollment({
        token: input.enroll_token,
        subscription: input.push_subscription,
        publicKey: input.public_key,
        deviceName: input.device_name,
        code: input.totp_code,
        req,
      })
    );
  },

  async vapidKey(_req, res) {
    const key = env.V2_VAPID_PUBLIC_KEY;
    if (!key) {
      return APIResponse.error(res, {
        statusCode: 503,
        code: 'PUSH_NOT_CONFIGURED',
        message: 'V2 PWA push pairing is not configured',
      });
    }
    return APIResponse.success(res, { publicKey: key });
  },
};
