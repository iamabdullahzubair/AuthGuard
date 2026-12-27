export interface AuthGuardErrorOptions {
  message: string;
  status?: number;
  code?: string;
  retryAfterSeconds?: number | null;
  requestId?: string | null;
  details?: unknown;
  cause?: unknown;
}

export class AuthGuardError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds: number | null;
  readonly requestId: string | null;
  readonly details?: unknown;
  constructor(options: AuthGuardErrorOptions);
}

export interface AuthGuardClientConfig {
  apiKey: string;
  baseUrl: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export interface RequestOptions {
  idempotencyKey?: string;
  timeoutMs?: number;
}

export interface VerifyWebhookSignatureParams {
  payload: string | Buffer | Uint8Array;
  signature: string;
  secret: string;
  timestamp?: string | number | Date;
  toleranceSeconds?: number;
  nowMs?: number;
}

export function verifyWebhookSignature(params: VerifyWebhookSignatureParams): boolean;

export type EnrollmentMode = 'authguard_mobile' | 'authenticator';
export type PushVerificationMode = 'number_choice' | 'number_entry';

export interface CreateUserParams {
  email: string;
  externalId?: string;
}

export interface UserStatusQuery {
  email?: string;
  username?: string;
  externalId?: string;
}

export interface StartEnrollmentParams {
  mode?: EnrollmentMode;
}

export interface VerifyEnrollmentParams {
  enrollmentId: string;
  code: string;
}

export interface VerifyTotpParams {
  code: string;
}

export interface EndUserContext {
  ipAddress?: string;
  country?: string;
  locationLabel?: string;
  userAgent?: string;
  deviceFingerprint?: string;
}

export interface CreatePushChallengeParams {
  verificationMode?: PushVerificationMode;
  endUserContext?: EndUserContext;
}

export interface PollPushChallengeParams {
  challengeToken: string;
}

export interface VerifyRecoveryCodeParams {
  code: string;
}

export interface IssueTrustedDeviceParams {
  deviceLabel?: string;
}

export interface VerifyTrustedDeviceParams {
  deviceToken: string;
}

export interface PasskeyRegistrationOptionsParams {
  rpId: string;
  origin: string;
  rpName?: string;
}

export interface VerifyPasskeyRegistrationParams {
  challengeId: string;
  response: Record<string, unknown>;
  deviceLabel?: string;
  requireUserVerification?: boolean;
}

export interface PasskeyAuthenticationOptionsParams {
  rpId: string;
  origin: string;
}

export interface VerifyPasskeyAuthenticationParams {
  challengeId: string;
  response: Record<string, unknown>;
  requireUserVerification?: boolean;
}

export class AuthGuardClient {
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly timeoutMs: number;

  constructor(config: AuthGuardClientConfig);

  request<T = unknown>(
    method: string,
    path: string,
    options?: {
      query?: Record<string, string | number | boolean | undefined | null>;
      body?: unknown;
      idempotencyKey?: string;
      timeoutMs?: number;
    }
  ): Promise<T>;

  createUser<T = Record<string, unknown>>(params: CreateUserParams, options?: RequestOptions): Promise<T>;
  getUserStatus<T = Record<string, unknown>>(query: UserStatusQuery, options?: RequestOptions): Promise<T>;
  listDevices<T = Record<string, unknown>>(userId: string, options?: RequestOptions): Promise<T>;
  startEnrollment<T = Record<string, unknown>>(
    userId: string,
    params?: StartEnrollmentParams,
    options?: RequestOptions
  ): Promise<T>;
  verifyEnrollment<T = Record<string, unknown>>(
    userId: string,
    params: VerifyEnrollmentParams,
    options?: RequestOptions
  ): Promise<T>;
  verifyTotp<T = Record<string, unknown>>(
    userId: string,
    params: VerifyTotpParams,
    options?: RequestOptions
  ): Promise<T>;

  createPushChallenge<T = Record<string, unknown>>(
    userId: string,
    params?: CreatePushChallengeParams,
    options?: RequestOptions
  ): Promise<T>;
  pollPushChallenge<T = Record<string, unknown>>(
    challengeId: string,
    params: PollPushChallengeParams,
    options?: RequestOptions
  ): Promise<T>;

  verifyRecoveryCode<T = Record<string, unknown>>(
    userId: string,
    params: VerifyRecoveryCodeParams,
    options?: RequestOptions
  ): Promise<T>;

  issueTrustedDevice<T = Record<string, unknown>>(
    userId: string,
    params?: IssueTrustedDeviceParams,
    options?: RequestOptions
  ): Promise<T>;
  verifyTrustedDevice<T = Record<string, unknown>>(
    userId: string,
    params: VerifyTrustedDeviceParams,
    options?: RequestOptions
  ): Promise<T>;
  revokeTrustedDevice<T = Record<string, unknown>>(
    userId: string,
    deviceId: string,
    options?: RequestOptions
  ): Promise<T>;

  getPasskeyRegistrationOptions<T = Record<string, unknown>>(
    userId: string,
    params: PasskeyRegistrationOptionsParams,
    options?: RequestOptions
  ): Promise<T>;
  verifyPasskeyRegistration<T = Record<string, unknown>>(
    userId: string,
    params: VerifyPasskeyRegistrationParams,
    options?: RequestOptions
  ): Promise<T>;
  getPasskeyAuthenticationOptions<T = Record<string, unknown>>(
    userId: string,
    params: PasskeyAuthenticationOptionsParams,
    options?: RequestOptions
  ): Promise<T>;
  verifyPasskeyAuthentication<T = Record<string, unknown>>(
    userId: string,
    params: VerifyPasskeyAuthenticationParams,
    options?: RequestOptions
  ): Promise<T>;
}
