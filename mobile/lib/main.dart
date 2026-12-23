import 'package:local_auth/local_auth.dart';
import 'package:material_ui/material_ui.dart';
import 'screens/home_screen.dart';
import 'services/fcm_service.dart';
import 'services/storage_service.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await FcmService.initialize();
  runApp(const AuthGuardApp());
}

class AuthGuardApp extends StatelessWidget {
  const AuthGuardApp({super.key});

  @override
  Widget build(BuildContext context) {
    const seed = Color(0xFF3B82F6);
    return MaterialApp(
      title: 'AuthGuard',
      debugShowCheckedModeBanner: false,
      themeMode: ThemeMode.dark,
      theme: ThemeData(
        colorScheme: ColorScheme.fromSeed(
          seedColor: seed,
          brightness: Brightness.dark,
        ),
        useMaterial3: true,
      ),
      darkTheme: ThemeData(
        colorScheme: ColorScheme.fromSeed(
          seedColor: seed,
          brightness: Brightness.dark,
        ),
        useMaterial3: true,
      ),
      home: const _LaunchGate(),
    );
  }
}

class _LaunchGate extends StatefulWidget {
  const _LaunchGate();

  @override
  State<_LaunchGate> createState() => _LaunchGateState();
}

class _LaunchGateState extends State<_LaunchGate> with WidgetsBindingObserver {
  final StorageService _storage = StorageService();
  final LocalAuthentication _localAuth = LocalAuthentication();
  bool _unlocked = false;
  bool _checking = true;
  bool _authenticating = false;
  bool _biometricEnabled = false;
  bool _biometricUnavailable = false;
  bool _needsReauthOnResume = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _checkGate();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.hidden) {
      if (!_authenticating && _biometricEnabled) {
        _needsReauthOnResume = true;
        setState(() {
          _unlocked = false;
          _biometricUnavailable = false;
        });
      }
    } else if (state == AppLifecycleState.resumed) {
      if (_needsReauthOnResume && !_authenticating) {
        _needsReauthOnResume = false;
        _checkGate();
      }
    }
  }

  Future<void> _refreshBiometricSetting() async {
    final enabled = await _storage.getBiometricEnabled();
    if (!mounted) return;
    _biometricEnabled = enabled;
  }

  Future<void> _checkGate() async {
    if (_authenticating) return;
    setState(() {
      _checking = true;
      _biometricUnavailable = false;
    });

    final requireBio = await _storage.getBiometricEnabled();
    _biometricEnabled = requireBio;
    if (!requireBio) {
      if (!mounted) return;
      setState(() {
        _unlocked = true;
        _checking = false;
      });
      return;
    }

    final canCheck = await _localAuth.canCheckBiometrics ||
        await _localAuth.isDeviceSupported();
    if (!canCheck) {
      if (!mounted) return;
      setState(() {
        _unlocked = false;
        _checking = false;
        _biometricUnavailable = true;
      });
      return;
    }

    _authenticating = true;
    try {
      final ok = await _localAuth.authenticate(
        localizedReason: 'Unlock AuthGuard Authenticator',
      );
      if (!mounted) return;
      setState(() {
        _unlocked = ok;
        _checking = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _unlocked = false;
        _checking = false;
      });
    } finally {
      _authenticating = false;
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_checking) {
      return const Scaffold(
        body: Center(child: CircularProgressIndicator()),
      );
    }
    if (!_unlocked) {
      return Scaffold(
        body: Center(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Icon(Icons.lock_outline_rounded, size: 64),
                const SizedBox(height: 16),
                Text(
                  _biometricUnavailable
                      ? 'Biometric or screen lock is unavailable on this device. Enable a device lock in Android Settings to unlock AuthGuard.'
                      : 'AuthGuard is locked',
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: 16),
                FilledButton(
                  onPressed: _checkGate,
                  child: const Text('Unlock'),
                ),
              ],
            ),
          ),
        ),
      );
    }
    return HomeScreen(
      storage: _storage,
      onSettingsChanged: _refreshBiometricSetting,
    );
  }
}
