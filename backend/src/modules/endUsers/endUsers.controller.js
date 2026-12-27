import { z } from 'zod';
import { env } from '../../config/env.js';
import { APIResponse } from '../../common/APIResponse.js';
import { endUserContextSchema } from './adaptiveRiskPolicy.js';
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
  mode: z.enum(['authguard_mobile', 'authenticator']).optional(),
});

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
  push_subscription: mobilePushSubscriptionSchema,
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
}).refine(input => input.decision !== 'approved' || input.chosen_number >= 10,
  {message:'Approval requires a two-digit number',path:['chosen_number']});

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
    try {
      const data = await service.verifyEnrollment({
        tenantId: req.tenant.id,
        userId: req.params.userId,
        enrollmentId,
        code,
        req,
      });
      return APIResponse.success(res, data);
    } catch (error) {
      // A rejected code is a completed attempt. Commit its counter and audit record.
      if (!['INVALID_TOTP', 'ENROLLMENT_ATTEMPTS_EXCEEDED'].includes(error.code)) throw error;
      return APIResponse.error(res, {
        statusCode: error.status,
        code: error.code,
        message: error.message,
      });
    }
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

  async clearPushCooldown(req, res) {
    return APIResponse.success(
      res,
      await service.clearPushCooldown({
        tenantId: req.tenant.id,
        userId: req.params.userId,
        req,
      }),
      { message: 'Push login cooldown cleared' }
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

  async regenerateRecoveryCodes(req, res) {
    return APIResponse.success(
      res,
      await service.regenerateRecoveryCodes({
        tenantId: req.tenant.id,
        userId: req.params.userId,
        req,
      }),
      {
        statusCode: 201,
        message: 'Recovery codes generated. Save them now; they are shown only once.',
      }
    );
  },

  async recoveryCodesStatus(req, res) {
    return APIResponse.success(
      res,
      await service.getRecoveryCodesStatus({
        tenantId: req.tenant.id,
        userId: req.params.userId,
      })
    );
  },

  async integrationVerifyRecoveryCode(req, res) {
    const { code } = parse(
      z.object({ code: z.string().trim().min(1).max(64) }),
      req.body
    );
    return APIResponse.success(
      res,
      await service.verifyRecoveryCode({
        tenantId: req.tenant.id,
        userId: req.params.userId,
        code,
        req,
      })
    );
  },

  async trustedDevices(req, res) {
    const { userId } = parse(z.object({ userId: z.string().uuid() }), req.params);
    return APIResponse.success(
      res,
      await service.listTrustedDevices({
        tenantId: req.tenant.id,
        userId,
      })
    );
  },

  async revokeTrustedDevice(req, res) {
    const { userId, deviceId } = parse(
      z.object({ userId: z.string().uuid(), deviceId: z.string().uuid() }),
      req.params
    );
    return APIResponse.success(
      res,
      await service.revokeTrustedDevice({
        tenantId: req.tenant.id,
        userId,
        deviceId,
        req,
      }),
      { message: 'Trusted device revoked' }
    );
  },

  async integrationIssueTrustedDevice(req, res) {
    const { userId } = parse(z.object({ userId: z.string().uuid() }), req.params);
    const input = parse(
      z
        .object({
          deviceLabel: z.string().trim().min(1).max(120).optional(),
        })
        .strict(),
      req.body ?? {}
    );
    return APIResponse.success(
      res,
      await service.issueTrustedDevice({
        tenantId: req.tenant.id,
        userId,
        deviceLabel: input.deviceLabel,
        req,
      }),
      {
        statusCode: 201,
        message: 'Trusted device issued. Store this token securely; it is shown only once.',
      }
    );
  },

  async integrationVerifyTrustedDevice(req, res) {
    const { userId } = parse(z.object({ userId: z.string().uuid() }), req.params);
    const input = parse(
      z
        .object({
          deviceToken: z.string().min(1).max(256),
        })
        .strict(),
      req.body ?? {}
    );
    return APIResponse.success(
      res,
      await service.verifyTrustedDevice({
        tenantId: req.tenant.id,
        userId,
        deviceToken: input.deviceToken,
        req,
      })
    );
  },

  async passkeys(req, res) {
    const { userId } = parse(z.object({ userId: z.string().uuid() }), req.params);
    return APIResponse.success(
      res,
      await service.listPasskeys({
        tenantId: req.tenant.id,
        userId,
      })
    );
  },

  async revokePasskey(req, res) {
    const { userId, passkeyId } = parse(
      z.object({ userId: z.string().uuid(), passkeyId: z.string().uuid() }),
      req.params
    );
    return APIResponse.success(
      res,
      await service.revokePasskey({
        tenantId: req.tenant.id,
        userId,
        passkeyId,
        req,
      }),
      { message: 'Passkey revoked' }
    );
  },

  async integrationPasskeyRegisterOptions(req, res) {
    const { userId } = parse(z.object({ userId: z.string().uuid() }), req.params);
    const input = parse(
      z
        .object({
          rpId: z.string().trim().min(1).max(253),
          origin: z.string().trim().min(1).max(255),
          rpName: z.string().trim().min(1).max(120).optional(),
        })
        .strict(),
      req.body ?? {}
    );
    return APIResponse.success(
      res,
      await service.beginPasskeyRegistration({
        tenantId: req.tenant.id,
        userId,
        rpId: input.rpId,
        origin: input.origin,
        rpName: input.rpName,
        req,
      }),
      { statusCode: 201 }
    );
  },

  async integrationPasskeyRegisterVerify(req, res) {
    const { userId } = parse(z.object({ userId: z.string().uuid() }), req.params);
    const input = parse(
      z
        .object({
          challengeId: z.string().uuid(),
          response: z.record(z.string(), z.unknown()),
          deviceLabel: z.string().trim().min(1).max(120).optional(),
          requireUserVerification: z.boolean().optional(),
        })
        .strict(),
      req.body ?? {}
    );
    try {
      const data = await service.verifyPasskeyRegistration({
        tenantId: req.tenant.id,
        userId,
        challengeId: input.challengeId,
        response: input.response,
        deviceLabel: input.deviceLabel,
        requireUserVerification: input.requireUserVerification,
        req,
      });
      return APIResponse.success(res, data, { statusCode: 201, message: 'Passkey registered' });
    } catch (error) {
      // Commit single-use challenge consumption and failure audit log on expected 4xx rejections.
      if (!(error instanceof service.EndUserError) || error.status < 400 || error.status >= 500) {
        throw error;
      }
      return APIResponse.error(res, {
        statusCode: error.status,
        code: error.code,
        message: error.message,
      });
    }
  },

  async integrationPasskeyAuthOptions(req, res) {
    const { userId } = parse(z.object({ userId: z.string().uuid() }), req.params);
    const input = parse(
      z
        .object({
          rpId: z.string().trim().min(1).max(253),
          origin: z.string().trim().min(1).max(255),
        })
        .strict(),
      req.body ?? {}
    );
    return APIResponse.success(
      res,
      await service.beginPasskeyAuthentication({
        tenantId: req.tenant.id,
        userId,
        rpId: input.rpId,
        origin: input.origin,
        req,
      }),
      { statusCode: 201 }
    );
  },

  async integrationPasskeyAuthVerify(req, res) {
    const { userId } = parse(z.object({ userId: z.string().uuid() }), req.params);
    const input = parse(
      z
        .object({
          challengeId: z.string().uuid(),
          response: z.record(z.string(), z.unknown()),
          requireUserVerification: z.boolean().optional(),
        })
        .strict(),
      req.body ?? {}
    );
    try {
      const data = await service.verifyPasskeyAuthentication({
        tenantId: req.tenant.id,
        userId,
        challengeId: input.challengeId,
        response: input.response,
        requireUserVerification: input.requireUserVerification,
        req,
      });
      return APIResponse.success(res, data);
    } catch (error) {
      // Commit single-use challenge consumption and failure audit log on expected 4xx rejections.
      if (!(error instanceof service.EndUserError) || error.status < 400 || error.status >= 500) {
        throw error;
      }
      return APIResponse.error(res, {
        statusCode: error.status,
        code: error.code,
        message: error.message,
      });
    }
  },

  async createPushLoginChallenge(req, res) {
    const input = parse(
      z
        .object({
          verificationMode: z.enum(['number_choice', 'number_entry']).optional(),
          endUserContext: endUserContextSchema.optional(),
        })
        .strict(),
      req.body ?? {}
    );
    try {
      return APIResponse.success(
        res,
        await service.createPushLoginChallenge({
          tenantId: req.tenant.id,
          userId: req.params.userId,
          verificationMode: input.verificationMode,
          endUserContext: input.endUserContext,
          purpose: 'login',
          req,
        }),
        { statusCode: 201, message: 'Push login request sent' }
      );
    } catch (error) {
      if (error.code !== 'PUSH_MFA_COOLDOWN') throw error;
      if (Number.isFinite(error.retryAfterSeconds) && error.retryAfterSeconds > 0) {
        res.set('Retry-After', String(Math.max(1, Math.ceil(error.retryAfterSeconds))));
      }
      return APIResponse.error(res, {
        statusCode: 429,
        code: error.code,
        message: error.message,
      });
    }
  },

  async createTestPushChallenge(req, res) {
    const input = parse(
      z
        .object({
          verificationMode: z.enum(['number_choice', 'number_entry']).optional(),
        })
        .strict(),
      req.body ?? {}
    );
    try {
      return APIResponse.success(
        res,
        await service.createPushLoginChallenge({
          tenantId: req.tenant.id,
          userId: req.params.userId,
          verificationMode: input.verificationMode,
          purpose: 'test',
          req,
        }),
        { statusCode: 201, message: 'Test push request sent' }
      );
    } catch (error) {
      if (error.code !== 'PUSH_MFA_COOLDOWN') throw error;
      if (Number.isFinite(error.retryAfterSeconds) && error.retryAfterSeconds > 0) {
        res.set('Retry-After', String(Math.max(1, Math.ceil(error.retryAfterSeconds))));
      }
      return APIResponse.error(res, {
        statusCode: 429,
        code: error.code,
        message: error.message,
      });
    }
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

  async revokeOwnDevice(req,res){
    const {device_id,ts,signature}=parse(pendingPushSchema,req.body);
    return APIResponse.success(res,await service.revokeOwnDevice({deviceId:device_id,ts,signature},req));
  },
  async getPendingPushChallenges(req, res) {
    const input = parse(pendingPushSchema, req.body);
    return APIResponse.success(
      res,
      await service.getPendingPushChallenges({
        deviceId: input.device_id,
        ts: input.ts,
        signature: input.signature,
        supportsEntry: req.get('X-AuthGuard-Number-Entry') === '1',
      })
    );
  },

  async completeMobile(req, res) {
    const input = parse(completeSchema, req.body);
    return APIResponse.success(
      res,
      await service.completeMobileEnrollment({
        token: input.enroll_token,
        subscription: {...input.push_subscription, numberEntry: req.get('X-AuthGuard-Number-Entry') === '1'},
        publicKey: input.public_key,
        deviceName: input.device_name,
        code: input.totp_code,
        req,
      })
    );
  },
};
