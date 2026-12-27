import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

import '../models/paired_account.dart';
import 'crypto_service.dart';

class AuthGuardApiException implements Exception {
  final String message;
  final int? statusCode;

  AuthGuardApiException(this.message, [this.statusCode]);

  @override
  String toString() => message;
}

class PairingRevoked implements Exception {}

class EnrollmentCompletionResult {
  final String deviceId;
  final String? issuerName;
  final String? tenantSlug;
  final String? primaryColor;

  const EnrollmentCompletionResult({
    required this.deviceId,
    this.issuerName,
    this.tenantSlug,
    this.primaryColor,
  });
}

class AuthGuardApi {
  /// Default backend URL configured at build time via `--dart-define=API_BASE_URL=...`.
  /// In debug builds, Settings -> API Base URL Override can also override this.
  static const String defaultApiBaseUrl = String.fromEnvironment(
    'API_BASE_URL',
    defaultValue: 'https://api.authguard.app/api/v2',
  );

  static const Set<String> _devLocalHosts = {
    '10.0.2.2',
    '127.0.0.1',
    'localhost',
  };

  static bool _isDevLocalOrLanHost(String host) {
    if (_devLocalHosts.contains(host)) return true;
    final ipv4 = RegExp(r'^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$')
        .firstMatch(host);
    if (ipv4 == null) return false;
    final a = int.tryParse(ipv4.group(1)!) ?? -1;
    final b = int.tryParse(ipv4.group(2)!) ?? -1;
    if (a == 10) return true;
    if (a == 192 && b == 168) return true;
    if (a == 172 && b >= 16 && b <= 31) return true;
    return false;
  }

  /// Validates and normalizes an API base URL.
  /// Uses [defaultApiBaseUrl] unless a debug override is explicitly provided.
  /// Enforces HTTPS in release builds and for all non-local hosts.
  static String resolveBaseUrl(String rawUrl, {String override = ''}) {
    final candidate = (kDebugMode && override.trim().isNotEmpty)
        ? override.trim()
        : (rawUrl.trim().isNotEmpty ? rawUrl.trim() : defaultApiBaseUrl);
    if (candidate.isEmpty) {
      throw AuthGuardApiException('Server API URL is missing');
    }

    final uri = Uri.tryParse(candidate);
    if (uri == null ||
        !uri.hasScheme ||
        uri.host.isEmpty ||
        uri.userInfo.isNotEmpty ||
        uri.hasQuery ||
        uri.hasFragment) {
      throw AuthGuardApiException('Invalid AuthGuard server URL');
    }

    final scheme = uri.scheme.toLowerCase();
    final host = uri.host.toLowerCase();
    final isDevLocal = kDebugMode && _isDevLocalOrLanHost(host);

    if (scheme != 'https' && !(scheme == 'http' && isDevLocal)) {
      throw AuthGuardApiException(
        'Insecure server URL blocked: HTTPS is required',
      );
    }

    return uri.toString().replaceAll(RegExp(r'/+$'), '');
  }

  static Future<EnrollmentCompletionResult> completeEnrollment({
    required String apiBaseUrl,
    required String enrollToken,
    required DeviceKeyPairData keyPair,
    required String deviceName,
    required String totpCode,
    String? fcmToken,
  }) async {
    final validatedBase = resolveBaseUrl(apiBaseUrl);
    final uri = Uri.parse('$validatedBase/end-users/enrollments/complete');
    final pushSubscription = (fcmToken != null && fcmToken.trim().isNotEmpty)
        ? {'type': 'fcm', 'platform': 'android', 'token': fcmToken.trim()}
        : {'type': 'mobile_poll', 'platform': 'android'};
    final response = await http
        .post(
          uri,
          headers: {
            'Content-Type': 'application/json',
            'X-AuthGuard-Number-Entry': '1',
          },
          body: jsonEncode({
            'enroll_token': enrollToken,
            'push_subscription': pushSubscription,
            'public_key': keyPair.toPublicJwk(),
            'device_name': deviceName,
            'totp_code': totpCode,
          }),
        )
        .timeout(const Duration(seconds: 15));

    final body = _decodeJson(response.body);
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw AuthGuardApiException(
        body['message']?.toString() ??
            'Enrollment failed (${response.statusCode})',
        response.statusCode,
      );
    }

    final data = body['data'] as Map<String, dynamic>? ?? {};
    final deviceId = data['deviceId']?.toString() ?? '';
    if (deviceId.isEmpty) {
      throw AuthGuardApiException('Server did not return a deviceId');
    }
    final rawIssuer = data['issuerName']?.toString().trim();
    final rawSlug = data['tenantSlug']?.toString().trim();
    return EnrollmentCompletionResult(
      deviceId: deviceId,
      issuerName: (rawIssuer != null && rawIssuer.isNotEmpty) ? rawIssuer : null,
      tenantSlug: (rawSlug != null && rawSlug.isNotEmpty) ? rawSlug : null,
      primaryColor: PairedAccount.sanitizeHexColor(data['primaryColor']),
    );
  }

  static Future<List<PendingLoginChallenge>> fetchPendingChallenges({
    required PairedAccount account,
    String apiOverride = '',
  }) async {
    if (!account.pushCapable ||
        account.deviceId.isEmpty ||
        account.privateKeyD.isEmpty) {
      return [];
    }

    final baseUrl = resolveBaseUrl(account.apiBaseUrl, override: apiOverride);

    final data = await _deviceRequest(account, baseUrl, revoke: false);
    if (data['revoked'] == true && data['deviceId'] == account.deviceId) {
      throw PairingRevoked();
    }
    final items = data['challenges'] as List<dynamic>? ?? [];
    return items
        .map(
          (item) => PendingLoginChallenge.fromJson(
            item as Map<String, dynamic>,
            apiBaseUrl: baseUrl,
            deviceId: account.deviceId,
          ),
        )
        .toList();
  }

  static Future<void> revokeDevice(
    PairedAccount account, {
    String apiOverride = '',
  }) async {
    final data = await _deviceRequest(
      account,
      resolveBaseUrl(account.apiBaseUrl, override: apiOverride),
      revoke: true,
    );
    if (data['revoked'] != true || data['deviceId'] != account.deviceId) {
      throw AuthGuardApiException('Could not confirm device removal.');
    }
  }

  static Future<Map<String, dynamic>> _deviceRequest(
    PairedAccount account,
    String baseUrl, {
    required bool revoke,
  }) async {
    final purpose = revoke
        ? 'AuthGuard-Revoke-Device'
        : 'AuthGuard-Pending-Poll';
    final action = revoke ? 'revoke' : 'pending';
    final ts = DateTime.now().millisecondsSinceEpoch;
    final message = '$purpose\nv1\n${account.deviceId}\n$ts';
    final signature = await CryptoService.signMessage(
      message: message,
      privateKeyD: account.privateKeyD,
      publicKeyX: account.publicKeyX,
      publicKeyY: account.publicKeyY,
    );

    final uri = Uri.parse('$baseUrl/end-users/push-login/$action');
    final response = await http
        .post(
          uri,
          headers: {
            'Content-Type': 'application/json',
            'X-AuthGuard-Number-Entry': '1',
          },
          body: jsonEncode({
            'device_id': account.deviceId,
            'ts': ts,
            'signature': signature,
          }),
        )
        .timeout(const Duration(seconds: 10));

    final body = _decodeJson(response.body);
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw AuthGuardApiException(
        body['message']?.toString() ?? 'Failed to check pending logins',
        response.statusCode,
      );
    }

    return body['data'] as Map<String, dynamic>? ?? {};
  }

  static Future<String> respondToPushLogin({
    required PairedAccount account,
    required PendingLoginChallenge challenge,
    required String decision,
    required int chosenNumber,
  }) async {
    final validatedBase = resolveBaseUrl(challenge.apiBaseUrl);
    final message =
        'AuthGuard-Push-Login\nv1\n${challenge.challengeId}\n${challenge.nonce}\n$decision\n$chosenNumber\n${account.deviceId}';
    final signature = await CryptoService.signMessage(
      message: message,
      privateKeyD: account.privateKeyD,
      publicKeyX: account.publicKeyX,
      publicKeyY: account.publicKeyY,
    );

    final uri = Uri.parse('$validatedBase/end-users/push-login/respond');
    final response = await http
        .post(
          uri,
          headers: {
            'Content-Type': 'application/json',
            'X-AuthGuard-Number-Entry': '1',
          },
          body: jsonEncode({
            'challenge_id': challenge.challengeId,
            'device_id': account.deviceId,
            'decision': decision,
            'chosen_number': chosenNumber,
            'signature': signature,
          }),
        )
        .timeout(const Duration(seconds: 12));

    final body = _decodeJson(response.body);
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw AuthGuardApiException(
        body['message']?.toString() ?? 'Failed to respond to login request',
        response.statusCode,
      );
    }

    final data = body['data'] as Map<String, dynamic>? ?? {};
    return parseDecision(data);
  }

  static String parseDecision(Map<String, dynamic> data) {
    if (data['numberMatched'] == false && data['status'] == 'denied') {
      return 'number_mismatch';
    }
    if (data['status'] == 'approved' || data['status'] == 'denied') {
      return data['status'] as String;
    }
    throw AuthGuardApiException('Could not confirm the sign-in decision.');
  }

  static Map<String, dynamic> _decodeJson(String raw) {
    try {
      final parsed = jsonDecode(raw);
      return parsed is Map<String, dynamic> ? parsed : {};
    } catch (_) {
      return {};
    }
  }
}
