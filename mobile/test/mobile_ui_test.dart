import 'package:authguard_mobile/models/paired_account.dart';
import 'package:authguard_mobile/screens/home_screen.dart';
import 'package:authguard_mobile/screens/push_approval_sheet.dart';
import 'package:authguard_mobile/services/app_update.dart';
import 'package:authguard_mobile/services/storage_service.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

final account = PairedAccount(
  id: 'test',
  account: 'long.account.name@example.invalid',
  issuer: 'Example workspace with a long title',
  secret: 'JBSWY3DPEHPK3PXP',
  apiBaseUrl: 'https://example.invalid/api/v2',
  deviceId: 'device',
  deviceName: 'Phone',
  privateKeyD: '',
  publicKeyX: '',
  publicKeyY: '',
  pairedAt: DateTime.utc(2026),
  pushCapable: false,
);

class TestStorage extends StorageService {
  @override
  Future<List<PairedAccount>> loadAccounts() async => [account];
  @override
  Future<bool> getBiometricEnabled() async => false;
  @override
  Future<String> getDeviceName() async => 'Phone';
  @override
  Future<String> getApiOverride() async => '';
}

void main() {
  test('Only a higher installed-package build triggers an update', () {
    const data = '{"version":"1.1.0","build":1012}';
    expect(AppUpdate.parse(data, 1011)?.version, '1.1.0');
    expect(AppUpdate.parse(data, 1012), isNull);
    expect(AppUpdate.parse(data, 1013), isNull);
    expect(() => AppUpdate.parse('{"build":"bad"}', 1), throwsFormatException);
  });

  testWidgets(
    'Compact home displays offline accounts and manual update action',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(320, 520);
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        MaterialApp(home: HomeScreen(storage: TestStorage())),
      );
      await tester.pump();
      expect(find.byTooltip('Check for updates'), findsOneWidget);
      expect(find.text(account.account), findsOneWidget);
      expect(find.text('Pair account'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('Recovery reminder stays visible on compact screens', (
    tester,
  ) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(320, 520);
    addTearDown(tester.view.reset);
    final storage = TestStorage()..recoveryNeeded = true;
    await tester.pumpWidget(MaterialApp(home: HomeScreen(storage: storage)));
    await tester.pump();
    await tester.pump(const Duration(seconds: 15));
    expect(find.text('Review account recovery'), findsOneWidget);
    expect(find.text(account.account), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('Approval is scrollable on a short screen and expires', (
    tester,
  ) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(320, 290);
    addTearDown(tester.view.reset);
    final request = PendingLoginChallenge(
      challengeId: 'test',
      nonce: 'nonce',
      options: const [21, 42, 63],
      expiresAt: DateTime.now().subtract(const Duration(seconds: 5)),
      userId: 'user',
      account: account.account,
      apiBaseUrl: account.apiBaseUrl,
      deviceId: account.deviceId,
    );
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: PushApprovalSheet(
            account: account,
            challenge: request,
            requireBiometric: false,
          ),
        ),
      ),
    );
    expect(find.text('Review sign-in'), findsOneWidget);
    expect(
      tester
          .widget<FilledButton>(find.widgetWithText(FilledButton, '42'))
          .onPressed,
      isNull,
    );
    await tester.ensureVisible(find.text('Close'));
    await tester.pumpWidget(const SizedBox());
  });
}
