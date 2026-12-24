import 'dart:convert';

class ApprovalHistoryEntry {
  final String challengeId;
  final String account;
  final String issuer;
  final String decision; // 'approved' | 'denied'
  final DateTime timestamp;
  final String? deviceSummary;
  final String? ipAddress;
  final String? location;

  const ApprovalHistoryEntry({
    required this.challengeId,
    required this.account,
    required this.issuer,
    required this.decision,
    required this.timestamp,
    this.deviceSummary,
    this.ipAddress,
    this.location,
  });

  bool get isApproved => decision == 'approved';

  Map<String, dynamic> toJson() => {
        'challengeId': challengeId,
        'account': account,
        'issuer': issuer,
        'decision': decision,
        'timestamp': timestamp.toIso8601String(),
        if (deviceSummary != null) 'deviceSummary': deviceSummary,
        if (ipAddress != null) 'ipAddress': ipAddress,
        if (location != null) 'location': location,
      };

  factory ApprovalHistoryEntry.fromJson(Map<String, dynamic> json) =>
      ApprovalHistoryEntry(
        challengeId: (json['challengeId'] as String?) ?? '',
        account: (json['account'] as String?) ?? '',
        issuer: (json['issuer'] as String?) ?? 'AuthGuard',
        decision: (json['decision'] as String?) ?? 'denied',
        timestamp: DateTime.tryParse((json['timestamp'] as String?) ?? '') ??
            DateTime.now(),
        deviceSummary: json['deviceSummary'] as String?,
        ipAddress: json['ipAddress'] as String?,
        location: json['location'] as String?,
      );

  static String encodeList(List<ApprovalHistoryEntry> items) =>
      jsonEncode(items.map((e) => e.toJson()).toList());

  static List<ApprovalHistoryEntry> decodeList(String raw) {
    final decoded = jsonDecode(raw) as List<dynamic>;
    return decoded
        .map((e) => ApprovalHistoryEntry.fromJson(e as Map<String, dynamic>))
        .toList();
  }
}
