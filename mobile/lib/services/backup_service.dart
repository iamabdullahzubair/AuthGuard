import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:pointycastle/export.dart';

import '../models/paired_account.dart';

class BackupException implements Exception {
  final String message;
  const BackupException(this.message);

  @override
  String toString() => message;
}

/// Stateless AES-256-GCM + PBKDF2-HMAC-SHA256 encrypted account backup helper.
class BackupService {
  static const int _iterations = 100000;
  static const int _saltLength = 16;
  static const int _nonceLength = 12;
  static const int _keyLength = 32;
  static const int _macBitLength = 128;

  static Uint8List _randomBytes(int length) {
    final rng = Random.secure();
    return Uint8List.fromList(List.generate(length, (_) => rng.nextInt(256)));
  }

  static Uint8List _deriveKey(String passphrase, Uint8List salt, int iterations) {
    final derivator = PBKDF2KeyDerivator(HMac(SHA256Digest(), 64))
      ..init(Pbkdf2Parameters(salt, iterations, _keyLength));
    return derivator.process(Uint8List.fromList(utf8.encode(passphrase)));
  }

  /// Encrypts [accounts] with [passphrase] into a portable JSON backup string.
  static String exportEncryptedBackup({
    required List<PairedAccount> accounts,
    required String passphrase,
  }) {
    if (accounts.isEmpty) {
      throw const BackupException('There are no accounts to back up.');
    }
    if (passphrase.length < 8) {
      throw const BackupException('Use a passphrase of at least 8 characters.');
    }

    final salt = _randomBytes(_saltLength);
    final nonce = _randomBytes(_nonceLength);
    final key = _deriveKey(passphrase, salt, _iterations);
    final plaintext = Uint8List.fromList(
      utf8.encode(PairedAccount.encodeList(accounts)),
    );

    final cipher = GCMBlockCipher(AESEngine())
      ..init(
        true,
        AEADParameters(KeyParameter(key), _macBitLength, nonce, Uint8List(0)),
      );
    final ciphertext = cipher.process(plaintext);

    return jsonEncode({
      'format': 'authguard-backup',
      'version': 1,
      'kdf': 'PBKDF2-SHA256',
      'iterations': _iterations,
      'salt': base64Encode(salt),
      'nonce': base64Encode(nonce),
      'ciphertext': base64Encode(ciphertext),
      'accountCount': accounts.length,
      'createdAt': DateTime.now().toUtc().toIso8601String(),
    });
  }

  /// Decrypts and authenticates an AuthGuard backup JSON string.
  static List<PairedAccount> importEncryptedBackup({
    required String rawBackup,
    required String passphrase,
  }) {
    if (passphrase.isEmpty) {
      throw const BackupException('Enter the backup passphrase.');
    }

    final Map<String, dynamic> envelope;
    try {
      final decoded = jsonDecode(rawBackup.trim());
      if (decoded is! Map<String, dynamic>) {
        throw const FormatException('Not an object');
      }
      envelope = decoded;
    } catch (_) {
      throw const BackupException('Invalid backup format. Paste the full JSON backup.');
    }

    if (envelope['format'] != 'authguard-backup' || envelope['version'] != 1) {
      throw const BackupException('Unsupported AuthGuard backup version.');
    }

    final iterations = envelope['iterations'];
    final saltRaw = envelope['salt'];
    final nonceRaw = envelope['nonce'];
    final cipherRaw = envelope['ciphertext'];
    if (iterations is! int ||
        iterations < 10000 ||
        iterations > 1000000 ||
        saltRaw is! String ||
        nonceRaw is! String ||
        cipherRaw is! String) {
      throw const BackupException('Backup metadata is invalid or corrupted.');
    }

    final Uint8List salt;
    final Uint8List nonce;
    final Uint8List ciphertext;
    try {
      salt = Uint8List.fromList(base64Decode(saltRaw));
      nonce = Uint8List.fromList(base64Decode(nonceRaw));
      ciphertext = Uint8List.fromList(base64Decode(cipherRaw));
    } catch (_) {
      throw const BackupException('Backup encoding is corrupted.');
    }

    final key = _deriveKey(passphrase, salt, iterations);
    final Uint8List plaintext;
    try {
      final cipher = GCMBlockCipher(AESEngine())
        ..init(
          false,
          AEADParameters(KeyParameter(key), _macBitLength, nonce, Uint8List(0)),
        );
      plaintext = cipher.process(ciphertext);
    } on InvalidCipherTextException {
      throw const BackupException('Incorrect passphrase or tampered backup data.');
    } catch (_) {
      throw const BackupException('Could not decrypt this backup.');
    }

    try {
      return PairedAccount.decodeList(utf8.decode(plaintext));
    } catch (_) {
      throw const BackupException('Decrypted backup payload is corrupted.');
    }
  }
}
