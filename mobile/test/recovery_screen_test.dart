import 'package:authguard_mobile/screens/recovery_screen.dart';
import 'package:material_ui/material_ui.dart';

import 'dart:convert';

import 'package:authguard_mobile/models/paired_account.dart';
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
  testWidgets(
    'recovery survives restart and restores missing accounts without exposing secrets',
    (tester) async {
      const archive =
          'authguard_paired_accounts_v2_recovery_v1_1700000000000000';
      FlutterSecureStorage.setMockInitialValues({
        key: jsonEncode([account('existing')]),
        archive: jsonEncode([account('existing'), account('missing'), null]),
      });
      final storage = StorageService();
      await storage.loadAccounts();
      expect(storage.recoveryNeeded, isTrue);
      await tester.pumpWidget(
        MaterialApp(home: RecoveryScreen(storage: storage)),
      );
      await tester.pumpAndSettle();
      expect(find.text('missing'), findsOneWidget);
      expect(find.text('JBSWY3DPEHPK3PXP'), findsNothing);
      await tester.tap(find.text('Restore'));
      await tester.pumpAndSettle();
      expect((await storage.loadAccounts()).map((a) => a.id), [
        'existing',
        'missing',
      ]);
      expect(storage.recoveryNeeded, isTrue);
      await tester.tap(find.text('Mark reviewed'));
      await tester.pumpAndSettle();
      final restarted = StorageService();
      await restarted.loadAccounts();
      expect(restarted.recoveryNeeded, isFalse);
      expect((await restarted.recoveryArchives()).single.reviewed, isTrue);
      expect(await secure.read(key: archive), isNotNull);
      await secure.write(key: key, value: 'broken');
      await restarted.loadAccounts();
      expect(restarted.recoveryNeeded, isTrue);
    },
  );
}
