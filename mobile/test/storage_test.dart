import 'dart:convert';

import 'package:authguard_mobile/models/paired_account.dart';
import 'package:authguard_mobile/models/approval_history.dart';
import 'package:authguard_mobile/services/storage_service.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';

PairedAccount account(String id) => PairedAccount.fromJson({
  'id': id,
  'account': id,
  'secret': 'JBSWY3DPEHPK3PXP',
  'pushCapable': false,
});

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const key = 'authguard_paired_accounts_v2';
  const secure = FlutterSecureStorage();
  test('preserves damaged originals and keeps valid accounts', () async {
    for (final raw in [
      'broken',
      jsonEncode([
        account('ok'),
        {'bad': true},
      ]),
    ]) {
      FlutterSecureStorage.setMockInitialValues({key: raw});
      final storage = StorageService();
      final items = await storage.loadAccounts();
      expect(storage.recoveryNeeded, isTrue);
      expect(items.length, raw == 'broken' ? 0 : 1);
      await storage.restoreAccounts([account('new')]);
      final all = await secure.readAll();
      expect(
        all.entries.any(
          (e) => e.key.startsWith('${key}_recovery_') && e.value == raw,
        ),
        isTrue,
      );
      expect((await storage.loadAccounts()).length, items.length + 1);
    }
  });
  test('concurrent restores merge and deduplicate across screens', () async {
    FlutterSecureStorage.setMockInitialValues({});
    await Future.wait(
      List.generate(
        12,
        (i) => StorageService().restoreAccounts([
          account('shared'),
          account('shared'),
          account(i.toString()),
        ]),
      ),
    );
    expect((await StorageService().loadAccounts()).length, 13);
  });
  test('history writes serialize and retain valid entries', () async {
    FlutterSecureStorage.setMockInitialValues({
      'authguard_approval_history_v1': '[null]',
    });
    await Future.wait(
      List.generate(
        8,
        (i) => StorageService().addHistoryEntry(
          ApprovalHistoryEntry(
            challengeId: i.toString(),
            account: 'test',
            issuer: 'test',
            decision: 'denied',
            timestamp: DateTime.utc(2026),
          ),
        ),
      ),
    );
    expect((await StorageService().loadHistory()).length, 8);
  });
}
