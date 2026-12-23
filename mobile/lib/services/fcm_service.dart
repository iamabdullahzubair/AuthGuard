import 'dart:async';
import 'dart:convert';
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import '../models/paired_account.dart';

@pragma('vm:entry-point')
Future<void> _firebaseMessagingBackgroundHandler(RemoteMessage message) async {
  try {
    await Firebase.initializeApp();
  } catch (_) {}
}

class FcmService {
  static bool _initialized = false;
  static PendingLoginChallenge? _initialChallenge;
  static final StreamController<PendingLoginChallenge> _controller =
      StreamController<PendingLoginChallenge>.broadcast();

  static Stream<PendingLoginChallenge> get challengeStream =>
      _controller.stream;

  static PendingLoginChallenge? consumeInitialChallenge() {
    final c = _initialChallenge;
    _initialChallenge = null;
    return c;
  }

  static Future<void> initialize() async {
    if (_initialized) return;
    try {
      await Firebase.initializeApp();
      FirebaseMessaging.onBackgroundMessage(
        _firebaseMessagingBackgroundHandler,
      );
      final messaging = FirebaseMessaging.instance;
      await messaging.requestPermission(
        alert: true,
        badge: true,
        sound: true,
      );

      FirebaseMessaging.onMessage.listen((message) {
        final challenge = _parseChallenge(message.data);
        if (challenge != null) {
          _controller.add(challenge);
        }
      });

      FirebaseMessaging.onMessageOpenedApp.listen((message) {
        final challenge = _parseChallenge(message.data);
        if (challenge != null) {
          _controller.add(challenge);
        }
      });

      final initialMessage = await messaging.getInitialMessage();
      if (initialMessage != null) {
        _initialChallenge = _parseChallenge(initialMessage.data);
      }

      _initialized = true;
    } catch (_) {
      // Allow graceful fallback to foreground polling if Firebase isn't available.
    }
  }

  static Future<String?> getToken() async {
    if (!_initialized) {
      await initialize();
    }
    if (!_initialized) return null;
    try {
      // ignore: deprecated_member_use
      return await FirebaseMessaging.instance.getToken();
    } catch (_) {
      return null;
    }
  }

  static PendingLoginChallenge? _parseChallenge(Map<String, dynamic> data) {
    if (data['type'] != 'login_request') return null;
    final challengeId = data['challenge_id']?.toString() ?? '';
    final nonce = data['nonce']?.toString() ?? '';
    final deviceId = data['device_id']?.toString() ?? '';
    final apiBaseUrl = data['api_base_url']?.toString() ?? '';
    final expiresRaw = data['expires_at']?.toString() ?? '';
    if (challengeId.isEmpty || nonce.isEmpty || deviceId.isEmpty) return null;

    List<int> options = [];
    try {
      final decoded = jsonDecode(data['options']?.toString() ?? '[]');
      if (decoded is List) {
        options = decoded.map((e) => (e as num).toInt()).toList();
      }
    } catch (_) {}

    return PendingLoginChallenge(
      challengeId: challengeId,
      nonce: nonce,
      options: options,
      expiresAt: DateTime.tryParse(expiresRaw) ??
          DateTime.now().add(const Duration(minutes: 2)),
      userId: data['user_id']?.toString() ?? '',
      account: data['account']?.toString() ?? '',
      apiBaseUrl: apiBaseUrl,
      deviceId: deviceId,
    );
  }
}
