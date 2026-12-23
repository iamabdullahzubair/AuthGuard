import 'package:flutter_test/flutter_test.dart';
import 'package:authguard_mobile/services/authguard_api.dart';
import 'package:authguard_mobile/services/crypto_service.dart';

void main() {
  test('CryptoService generates valid P-256 JWK and 64-byte signature', () async {
    final pair = await CryptoService.generateDeviceKeyPair();
    final jwk = pair.toPublicJwk();
    expect(jwk['kty'], 'EC');
    expect(jwk['crv'], 'P-256');
    expect((jwk['x'] as String).isNotEmpty, isTrue);
    expect((jwk['y'] as String).isNotEmpty, isTrue);

    final sig = await CryptoService.signMessage(
      message: 'AuthGuard-Pending-Poll\nv1\ndev-1\n1700000000000',
      privateKeyD: pair.privateKeyD,
      publicKeyX: pair.publicKeyX,
      publicKeyY: pair.publicKeyY,
    );
    expect(sig.length, greaterThanOrEqualTo(80));
  });

  test('CryptoService generates 6-digit TOTP code', () {
    final code = CryptoService.generateTotp('JBSWY3DPEHPK3PXP');
    expect(RegExp(r'^\d{6}$').hasMatch(code), isTrue);
  });

  test('AuthGuardApi.resolveBaseUrl enforces HTTPS for remote hosts', () {
    expect(
      AuthGuardApi.resolveBaseUrl('https://auth.example.com/api/v2/'),
      'https://auth.example.com/api/v2',
    );
    expect(
      () => AuthGuardApi.resolveBaseUrl('http://evil.example.com/api/v2'),
      throwsA(isA<AuthGuardApiException>()),
    );
    expect(
      () => AuthGuardApi.resolveBaseUrl('https://user:pass@auth.example.com/api/v2'),
      throwsA(isA<AuthGuardApiException>()),
    );
  });
}
