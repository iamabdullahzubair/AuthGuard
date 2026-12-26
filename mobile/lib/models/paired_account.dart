import 'dart:convert';

class PairedAccount {
  final String id;
  final String account;
  final String issuer;
  final String secret;
  final String apiBaseUrl;
  final String deviceId;
  final String deviceName;
  final String privateKeyD;
  final String publicKeyX;
  final String publicKeyY;
  final DateTime pairedAt;
  final bool pushCapable;
  final bool pinned;

  const PairedAccount({
    required this.id,
    required this.account,
    required this.issuer,
    required this.secret,
    required this.apiBaseUrl,
    required this.deviceId,
    required this.deviceName,
    required this.privateKeyD,
    required this.publicKeyX,
    required this.publicKeyY,
    required this.pairedAt,
    this.pushCapable = true,
    this.pinned = false,
  });

  PairedAccount copyWith({bool? pinned}) => PairedAccount(
    id: id,
    account: account,
    issuer: issuer,
    secret: secret,
    apiBaseUrl: apiBaseUrl,
    deviceId: deviceId,
    deviceName: deviceName,
    privateKeyD: privateKeyD,
    publicKeyX: publicKeyX,
    publicKeyY: publicKeyY,
    pairedAt: pairedAt,
    pushCapable: pushCapable,
    pinned: pinned ?? this.pinned,
  );

  Map<String, dynamic> toJson() => {
    'id': id,
    'account': account,
    'issuer': issuer,
    'secret': secret,
    'apiBaseUrl': apiBaseUrl,
    'deviceId': deviceId,
    'deviceName': deviceName,
    'privateKeyD': privateKeyD,
    'publicKeyX': publicKeyX,
    'publicKeyY': publicKeyY,
    'pairedAt': pairedAt.toIso8601String(),
    'pushCapable': pushCapable,
    'pinned': pinned,
  };

  factory PairedAccount.fromJson(Map<String, dynamic> json) => PairedAccount(
    id: json['id'] as String,
    account: json['account'] as String,
    issuer: (json['issuer'] as String?) ?? 'AuthGuard',
    secret: json['secret'] as String,
    apiBaseUrl: (json['apiBaseUrl'] as String?) ?? '',
    deviceId: (json['deviceId'] as String?) ?? '',
    deviceName: (json['deviceName'] as String?) ?? 'Android Device',
    privateKeyD: (json['privateKeyD'] as String?) ?? '',
    publicKeyX: (json['publicKeyX'] as String?) ?? '',
    publicKeyY: (json['publicKeyY'] as String?) ?? '',
    pairedAt:
        DateTime.tryParse((json['pairedAt'] as String?) ?? '') ??
        DateTime.now(),
    pushCapable: (json['pushCapable'] as bool?) ?? true,
    pinned: (json['pinned'] as bool?) ?? false,
  );

  static String encodeList(List<PairedAccount> items) =>
      jsonEncode(items.map((e) => e.toJson()).toList());

  static List<PairedAccount> decodeList(String raw) {
    final decoded = jsonDecode(raw) as List<dynamic>;
    return decoded
        .map((e) => PairedAccount.fromJson(e as Map<String, dynamic>))
        .toList();
  }
}

class PendingLoginChallenge {
  final String challengeId;
  final String nonce;
  final List<int> options;
  final String mode;
  final DateTime expiresAt;
  final String userId;
  final String account;
  final String apiBaseUrl;
  final String deviceId;
  final String? ipAddress;
  final String? userAgent;
  final String? location;

  const PendingLoginChallenge({
    required this.challengeId,
    required this.nonce,
    required this.options,
    this.mode = 'number_choice',
    required this.expiresAt,
    required this.userId,
    required this.account,
    required this.apiBaseUrl,
    required this.deviceId,
    this.ipAddress,
    this.userAgent,
    this.location,
  });

  bool get isNumberEntry => mode == 'number_entry';

  bool get hasContext =>
      (ipAddress != null && ipAddress!.trim().isNotEmpty) ||
      (location != null && location!.trim().isNotEmpty) ||
      (userAgent != null && userAgent!.trim().isNotEmpty);

  /// Compact browser/OS summary derived from the request User-Agent string.
  String? get deviceSummary {
    final ua = userAgent?.trim() ?? '';
    if (ua.isEmpty) return null;
    final lower = ua.toLowerCase();

    String browser;
    if (lower.contains('edg/')) {
      browser = 'Edge';
    } else if (lower.contains('opr/') || lower.contains('opera')) {
      browser = 'Opera';
    } else if (lower.contains('chrome/') && !lower.contains('edg/')) {
      browser = 'Chrome';
    } else if (lower.contains('firefox/')) {
      browser = 'Firefox';
    } else if (lower.contains('safari/') && !lower.contains('chrome/')) {
      browser = 'Safari';
    } else if (lower.contains('curl/')) {
      browser = 'curl';
    } else if (lower.contains('postman')) {
      browser = 'Postman';
    } else {
      browser = ua.length > 36 ? '${ua.substring(0, 36)}…' : ua;
    }

    String? os;
    if (lower.contains('windows')) {
      os = 'Windows';
    } else if (lower.contains('android')) {
      os = 'Android';
    } else if (lower.contains('iphone') || lower.contains('ipad')) {
      os = 'iOS';
    } else if (lower.contains('mac os x') || lower.contains('macintosh')) {
      os = 'macOS';
    } else if (lower.contains('linux')) {
      os = 'Linux';
    }

    return os != null ? '$browser on $os' : browser;
  }

  static String? _cleanOptional(Object? value) {
    if (value == null) return null;
    final trimmed = value.toString().trim();
    return trimmed.isEmpty ? null : trimmed;
  }

  factory PendingLoginChallenge.fromJson(
    Map<String, dynamic> json, {
    required String apiBaseUrl,
    required String deviceId,
  }) {
    final mode = json['mode']?.toString() ?? 'number_choice';
    if (mode != 'number_entry' && mode != 'number_choice') {
      throw const FormatException('Unsupported verification mode');
    }
    final rawOptions = mode == 'number_entry'
        ? <int>[]
        : (json['options'] as List<dynamic>? ?? []).cast<int>().toList();
    if (mode == 'number_choice' &&
        (rawOptions.length != 3 ||
            rawOptions.toSet().length != 3 ||
            rawOptions.any((n) => n < 10 || n > 99))) {
      throw const FormatException('Invalid verification choices');
    }
    return PendingLoginChallenge(
      challengeId: json['challengeId'] as String,
      nonce: json['nonce'] as String,
      options: rawOptions,
      mode: mode,
      expiresAt: DateTime.parse(json['expiresAt'] as String),
      userId: json['userId'] as String,
      account: (json['account'] as String?) ?? '',
      apiBaseUrl: apiBaseUrl,
      deviceId: deviceId,
      ipAddress: _cleanOptional(json['ipAddress']),
      userAgent: _cleanOptional(json['userAgent']),
      location: _cleanOptional(json['location']),
    );
  }
}
