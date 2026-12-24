import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import '../models/approval_history.dart';
import '../models/paired_account.dart';

class StorageService {
  static const _accountsKey = 'authguard_paired_accounts_v2';
  static const _historyKey = 'authguard_approval_history_v1';
  static const _maxHistoryEntries = 50;
  static const _biometricKey = 'authguard_biometric_lock';
  static const _deviceNameKey = 'authguard_device_name';
  static const _apiOverrideKey = 'authguard_api_override';

  final FlutterSecureStorage _storage = const FlutterSecureStorage();

  Future<List<PairedAccount>> loadAccounts() async {
    final raw = await _storage.read(key: _accountsKey);
    if (raw == null || raw.isEmpty) return [];
    try {
      return PairedAccount.decodeList(raw);
    } catch (_) {
      return [];
    }
  }

  Future<void> saveAccounts(List<PairedAccount> accounts) async {
    await _storage.write(
      key: _accountsKey,
      value: PairedAccount.encodeList(accounts),
    );
  }

  Future<bool> getBiometricEnabled() async {
    final val = await _storage.read(key: _biometricKey);
    return val == 'true';
  }

  Future<void> setBiometricEnabled(bool enabled) async {
    await _storage.write(key: _biometricKey, value: enabled.toString());
  }

  Future<String> getDeviceName() async {
    final val = await _storage.read(key: _deviceNameKey);
    return (val == null || val.trim().isEmpty) ? 'AuthGuard Android' : val;
  }

  Future<void> setDeviceName(String name) async {
    await _storage.write(key: _deviceNameKey, value: name.trim());
  }

  Future<String> getApiOverride() async {
    return (await _storage.read(key: _apiOverrideKey)) ?? '';
  }

  Future<void> setApiOverride(String url) async {
    await _storage.write(key: _apiOverrideKey, value: url.trim());
  }

  Future<List<ApprovalHistoryEntry>> loadHistory() async {
    final raw = await _storage.read(key: _historyKey);
    if (raw == null || raw.isEmpty) return [];
    try {
      return ApprovalHistoryEntry.decodeList(raw);
    } catch (_) {
      return [];
    }
  }

  Future<void> addHistoryEntry(ApprovalHistoryEntry entry) async {
    final current = await loadHistory();
    final updated = [entry, ...current].take(_maxHistoryEntries).toList();
    await _storage.write(
      key: _historyKey,
      value: ApprovalHistoryEntry.encodeList(updated),
    );
  }

  Future<void> clearHistory() async {
    await _storage.delete(key: _historyKey);
  }
}
