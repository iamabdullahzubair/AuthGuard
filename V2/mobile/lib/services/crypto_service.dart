import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';
import 'package:otp/otp.dart' as otp_lib;
import 'package:pointycastle/export.dart';

class DeviceKeyPairData {
  final String privateKeyD;
  final String publicKeyX;
  final String publicKeyY;

  const DeviceKeyPairData({
    required this.privateKeyD,
    required this.publicKeyX,
    required this.publicKeyY,
  });

  Map<String, dynamic> toPublicJwk() => {
        'kty': 'EC',
        'crv': 'P-256',
        'x': publicKeyX,
        'y': publicKeyY,
      };
}

class CryptoService {
  static final _domainParams = ECDomainParameters('prime256v1');

  static String _b64UrlNoPad(List<int> bytes) =>
      base64UrlEncode(bytes).replaceAll('=', '');

  static Uint8List _b64UrlDecode(String value) {
    final normalized = base64Url.normalize(value);
    return Uint8List.fromList(base64Url.decode(normalized));
  }

  static Uint8List _bigIntTo32Bytes(BigInt value) {
    final out = Uint8List(32);
    var v = value;
    for (var i = 31; i >= 0; i--) {
      out[i] = (v & BigInt.from(0xff)).toInt();
      v >>= 8;
    }
    return out;
  }

  static BigInt _bytesToBigInt(Uint8List bytes) {
    var result = BigInt.zero;
    for (final b in bytes) {
      result = (result << 8) | BigInt.from(b);
    }
    return result;
  }

  static FortunaRandom _secureRandom() {
    final rng = FortunaRandom();
    final seed = Uint8List(32);
    final sysRng = Random.secure();
    for (var i = 0; i < seed.length; i++) {
      seed[i] = sysRng.nextInt(256);
    }
    rng.seed(KeyParameter(seed));
    return rng;
  }

  static Future<DeviceKeyPairData> generateDeviceKeyPair() async {
    final generator = ECKeyGenerator()
      ..init(
        ParametersWithRandom(
          ECKeyGeneratorParameters(_domainParams),
          _secureRandom(),
        ),
      );
    final pair = generator.generateKeyPair();
    final priv = pair.privateKey;
    final pub = pair.publicKey;
    final x = pub.Q!.x!.toBigInteger()!;
    final y = pub.Q!.y!.toBigInteger()!;

    return DeviceKeyPairData(
      privateKeyD: _b64UrlNoPad(_bigIntTo32Bytes(priv.d!)),
      publicKeyX: _b64UrlNoPad(_bigIntTo32Bytes(x)),
      publicKeyY: _b64UrlNoPad(_bigIntTo32Bytes(y)),
    );
  }

  static Future<String> signMessage({
    required String message,
    required String privateKeyD,
    required String publicKeyX,
    required String publicKeyY,
  }) async {
    final d = _bytesToBigInt(_b64UrlDecode(privateKeyD));
    final privKey = ECPrivateKey(d, _domainParams);
    final signer = ECDSASigner(SHA256Digest(), HMac(SHA256Digest(), 64))
      ..init(true, PrivateKeyParameter<ECPrivateKey>(privKey));

    final sig =
        signer.generateSignature(Uint8List.fromList(utf8.encode(message)))
            as ECSignature;

    final rBytes = _bigIntTo32Bytes(sig.r);
    final sBytes = _bigIntTo32Bytes(sig.s);
    final ieeeP1363 = Uint8List(64)
      ..setRange(0, 32, rBytes)
      ..setRange(32, 64, sBytes);
    return _b64UrlNoPad(ieeeP1363);
  }

  static String generateTotp(String secret) {
    final clean = secret.replaceAll(' ', '').toUpperCase();
    return otp_lib.OTP.generateTOTPCodeString(
      clean,
      DateTime.now().millisecondsSinceEpoch,
      length: 6,
      interval: 30,
      algorithm: otp_lib.Algorithm.SHA1,
      isGoogle: true,
    );
  }

  static int remainingTotpSeconds() {
    final epochSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    return 30 - (epochSec % 30);
  }
}
