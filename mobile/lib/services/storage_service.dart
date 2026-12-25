import 'dart:convert';

import 'crypto_service.dart';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../models/approval_history.dart';
import '../models/paired_account.dart';

class RecoveryArchive {
  final String key;
  final DateTime date;
  final List<PairedAccount> available;
  final int unreadable;
  final int existing;
  final bool reviewed;

  const RecoveryArchive(
    this.key,
    this.date,
    this.available,
    this.unreadable,
    this.existing,
    this.reviewed,
  );
}

class StorageService {
  static const _accountsKey = 'authguard_paired_accounts_v2';
  static const _historyKey = 'authguard_approval_history_v1';
  static const _maxHistoryEntries = 50;
  static const _biometricKey = 'authguard_biometric_lock';
  static const _deviceNameKey = 'authguard_device_name';
  static const _apiOverrideKey = 'authguard_api_override';

  final FlutterSecureStorage _storage = const FlutterSecureStorage();

  static Future<void> _tail = Future.value();
  static Future<T> _serialized<T>(Future<T> Function() operation) {
    final result = _tail.then((_) => operation());
    _tail = result.then<void>((_) {}, onError: (Object _) {});
    return result;
  }

  static const _archivePrefix = '${_accountsKey}_recovery_v1_';
  static const _reviewedKey = 'authguard_reviewed_account_archives';
  bool recoveryNeeded = false;

  Set<String> _reviewed(Map<String, String> values) =>
      (values[_reviewedKey] ?? '')
          .split(',')
          .where((s) => s.isNotEmpty)
          .toSet();

  Future<List<RecoveryArchive>> recoveryArchives() => _serialized(() async {
    final current = (await _accounts()).map((a) => a.id).toSet();
    final values = await _storage.readAll();
    final reviewed = _reviewed(values);
    final archives = <RecoveryArchive>[];
    for (final entry in values.entries.where(
      (e) => e.key.startsWith(_archivePrefix),
    )) {
      final micros = int.tryParse(entry.key.substring(_archivePrefix.length));
      if (micros == null) continue;
      final available = <PairedAccount>[];
      final seen = <String>{};
      var existing = 0;
      var unreadable = 0;
      try {
        for (final row in jsonDecode(entry.value) as List) {
          try {
            final item = _validate(
              PairedAccount.fromJson(row as Map<String, dynamic>),
            );
            if (!seen.add(item.id)) {
              unreadable++;
            } else if (current.contains(item.id)) {
              existing++;
            } else {
              available.add(item);
            }
          } catch (_) {
            unreadable++;
          }
        }
      } catch (_) {
        unreadable++;
      }
      archives.add(
        RecoveryArchive(
          entry.key,
          DateTime.fromMicrosecondsSinceEpoch(micros),
          available,
          unreadable,
          existing,
          reviewed.contains(entry.key),
        ),
      );
    }
    return archives..sort((a, b) => b.date.compareTo(a.date));
  });

  Future<void> markReviewed(String archive) => _serialized(() async {
    final values = await _storage.readAll();
    if (!archive.startsWith(_archivePrefix) || !values.containsKey(archive)) {
      throw StateError('Archive unavailable');
    }
    final reviewed = _reviewed(values)..add(archive);
    await _storage.write(key: _reviewedKey, value: reviewed.join(','));
    recoveryNeeded = values.keys.any(
      (k) => k.startsWith(_archivePrefix) && !reviewed.contains(k),
    );
  });

  Future<List<T>> _read<T>(
    String key,
    T Function(Map<String, dynamic>) parse,
  ) async {
    final raw = await _storage.read(key: key);
    final records = <T>[];
    var damaged = false;
    if (raw != null) {
      try {
        for (final row in jsonDecode(raw) as List) {
          try {
            records.add(parse(row as Map<String, dynamic>));
          } catch (_) {
            damaged = true;
          }
        }
      } catch (_) {
        damaged = true;
      }
      if (damaged) {
        final archive =
            '${key}_recovery_v1_${DateTime.now().microsecondsSinceEpoch}';
        await _storage.write(key: archive, value: raw);
        if (await _storage.read(key: archive) != raw) {
          throw StateError('Could not preserve damaged storage');
        }
        await _storage.write(key: key, value: jsonEncode(records));
      }
    }
    if (key == _accountsKey) {
      final values = await _storage.readAll();
      final reviewed = _reviewed(values);
      recoveryNeeded = values.keys.any(
        (k) => k.startsWith(_archivePrefix) && !reviewed.contains(k),
      );
    }
    return records;
  }

  PairedAccount _validate(PairedAccount item) {
    if (item.id.trim().isEmpty || item.secret.trim().isEmpty) {
      throw const FormatException('Invalid account');
    }
    CryptoService.generateTotp(item.secret);
    return item;
  }

  Future<List<PairedAccount>> _accounts() {
    final ids = <String>{};
    return _read(_accountsKey, (row) {
      final item = _validate(PairedAccount.fromJson(row));
      if (!ids.add(item.id)) throw const FormatException('Duplicate account');
      return item;
    });
  }

  Future<List<PairedAccount>> loadAccounts() => _serialized(_accounts);

  Future<List<PairedAccount>> updateAccounts(
    List<PairedAccount> Function(List<PairedAccount>) change,
  ) => _serialized(() async {
    final updated = change(await _accounts());
    final ids = <String>{};
    for (final item in updated) {
      if (!ids.add(_validate(item).id)) {
        throw const FormatException('Duplicate account');
      }
    }
    await _storage.write(
      key: _accountsKey,
      value: PairedAccount.encodeList(updated),
    );
    return updated;
  });

  Future<int> restoreAccounts(List<PairedAccount> incoming) async {
    var count = 0;
    await updateAccounts((current) {
      final ids = current.map((a) => a.id).toSet();
      final added = incoming.where((a) => ids.add(a.id)).toList();
      count = added.length;
      return [...current, ...added];
    });
    return count;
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

  Future<List<ApprovalHistoryEntry>> _history() =>
      _read(_historyKey, ApprovalHistoryEntry.fromJson);

  Future<List<ApprovalHistoryEntry>> loadHistory() => _serialized(_history);

  Future<void> addHistoryEntry(ApprovalHistoryEntry entry) =>
      _serialized(() async {
        final updated = [
          entry,
          ...await _history(),
        ].take(_maxHistoryEntries).toList();
        await _storage.write(
          key: _historyKey,
          value: ApprovalHistoryEntry.encodeList(updated),
        );
      });

  Future<void> clearHistory() =>
      _serialized(() => _storage.delete(key: _historyKey));
}
