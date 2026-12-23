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
  });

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
        pairedAt: DateTime.tryParse((json['pairedAt'] as String?) ?? '') ??
            DateTime.now(),
        pushCapable: (json['pushCapable'] as bool?) ?? true,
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
  final DateTime expiresAt;
  final String userId;
  final String account;
  final String apiBaseUrl;
  final String deviceId;

  const PendingLoginChallenge({
    required this.challengeId,
    required this.nonce,
    required this.options,
    required this.expiresAt,
    required this.userId,
    required this.account,
    required this.apiBaseUrl,
    required this.deviceId,
  });

  factory PendingLoginChallenge.fromJson(
    Map<String, dynamic> json, {
    required String apiBaseUrl,
    required String deviceId,
  }) {
    final rawOptions = (json['options'] as List<dynamic>? ?? [])
        .map((e) => (e as num).toInt())
        .toList();
    return PendingLoginChallenge(
      challengeId: json['challengeId'] as String,
      nonce: json['nonce'] as String,
      options: rawOptions,
      expiresAt: DateTime.parse(json['expiresAt'] as String),
      userId: json['userId'] as String,
      account: (json['account'] as String?) ?? '',
      apiBaseUrl: apiBaseUrl,
      deviceId: deviceId,
    );
  }
}
