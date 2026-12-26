import 'package:authguard_mobile/services/authguard_api.dart';
import 'package:authguard_mobile/models/paired_account.dart';
import 'package:authguard_mobile/screens/push_approval_sheet.dart';
import 'package:authguard_mobile/services/fcm_service.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

void main() {
  test('Mismatched number is distinct from deliberate denial', () {
    expect(
      AuthGuardApi.parseDecision({'status': 'denied', 'numberMatched': false}),
      'number_mismatch',
    );
    expect(
      AuthGuardApi.parseDecision({'status': 'denied', 'numberMatched': true}),
      'denied',
    );
    expect(
      () => AuthGuardApi.parseDecision({}),
      throwsA(isA<AuthGuardApiException>()),
    );
  });
  test(
    'Polling accepts typed entry without choices and rejects unknown modes',
    () {
      final raw = {
        'challengeId': 'id',
        'nonce': 'nonce',
        'userId': 'user',
        'mode': 'number_entry',
        'expiresAt': DateTime.now()
            .add(const Duration(minutes: 1))
            .toIso8601String(),
      };
      PendingLoginChallenge parse() => PendingLoginChallenge.fromJson(
        raw,
        apiBaseUrl: 'https://example.invalid',
        deviceId: 'dev',
      );
      expect(parse().isNumberEntry, isTrue);
      raw['mode'] = 'future';
      expect(parse, throwsFormatException);
    },
  );
  test('FcmService parses number_entry challenge without options', () {
    final expiry = DateTime.now()
        .add(const Duration(seconds: 60))
        .toIso8601String();
    final challenge = FcmService.parseChallenge({
      'type': 'login_request',
      'challenge_id': 'c1',
      'nonce': 'n1',
      'device_id': 'd1',
      'mode': 'number_entry',
      'expires_at': expiry,
      'user_id': 'u1',
      'account': 'user@example.com',
    });
    expect(challenge, isNotNull);
    expect(challenge!.mode, 'number_entry');
    expect(challenge.isNumberEntry, isTrue);
    expect(challenge.options, isEmpty);
  });

  test('FcmService rejects number_choice challenge missing valid options', () {
    final expiry = DateTime.now()
        .add(const Duration(seconds: 60))
        .toIso8601String();
    final challenge = FcmService.parseChallenge({
      'type': 'login_request',
      'challenge_id': 'c2',
      'nonce': 'n2',
      'device_id': 'd1',
      'mode': 'number_choice',
      'options': '[]',
      'expires_at': expiry,
    });
    expect(challenge, isNull);
  });

  testWidgets(
    'PushApprovalSheet renders numeric entry input for number_entry mode',
    (tester) async {
      final account = PairedAccount(
        id: 'acc-1',
        account: 'user@example.com',
        issuer: 'Acme',
        secret: 'JBSWY3DPEHPK3PXP',
        apiBaseUrl: 'https://auth.example.com/api/v2',
        deviceId: 'd1',
        deviceName: 'Pixel',
        privateKeyD: 'priv',
        publicKeyX: 'x',
        publicKeyY: 'y',
        pairedAt: DateTime.utc(2026),
      );
      final challenge = PendingLoginChallenge(
        challengeId: 'c1',
        nonce: 'n1',
        options: const [],
        mode: 'number_entry',
        expiresAt: DateTime.now().add(const Duration(seconds: 60)),
        userId: 'u1',
        account: 'user@example.com',
        apiBaseUrl: 'https://auth.example.com/api/v2',
        deviceId: 'd1',
      );

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: PushApprovalSheet(
              account: account,
              challenge: challenge,
              requireBiometric: false,
            ),
          ),
        ),
      );

      expect(find.byType(TextField), findsOneWidget);
      expect(find.text('Approve Sign-In'), findsOneWidget);
      expect(find.text('Deny Sign-In'), findsOneWidget);
      expect(
        find.text(
          'Type the 2-digit number shown on the sign-in screen to approve.',
        ),
        findsOneWidget,
      );
      final field = find.byType(TextField);
      final button = find.widgetWithText(FilledButton, 'Approve Sign-In');
      for (final digits in ['0', '00', '09', '1', '10', '99']) {
        await tester.enterText(field, digits);
        await tester.pump();
        expect(
          tester.widget<FilledButton>(button).onPressed != null,
          ['10', '99'].contains(digits),
        );
      }
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(320, 520);
      tester.view.viewInsets = FakeViewPadding(bottom: 220);
      addTearDown(tester.view.reset);
      await tester.pump();
      await tester.ensureVisible(find.text('Deny Sign-In'));
      await tester.pump();
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox.shrink());
    },
  );
}
