import 'dart:async';
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import '../models/paired_account.dart';
import '../services/authguard_api.dart';
import '../services/crypto_service.dart';
import '../services/fcm_service.dart';
import '../services/storage_service.dart';
import 'pair_account_screen.dart';
import 'push_approval_sheet.dart';
import 'settings_screen.dart';

class HomeScreen extends StatefulWidget {
  final StorageService storage;
  final VoidCallback? onSettingsChanged;

  const HomeScreen({
    super.key,
    required this.storage,
    this.onSettingsChanged,
  });

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> with WidgetsBindingObserver {
  static const List<int> _pollBackoffSeconds = [10, 15, 30, 60];

  List<PairedAccount> _accounts = [];
  bool _loading = true;
  bool _checkingLogins = false;
  bool _modalOpen = false;
  bool _isForeground = true;
  bool _biometricEnabled = false;
  String _deviceName = 'AuthGuard Android';
  String _apiOverride = '';
  int _remainingSeconds = CryptoService.remainingTotpSeconds();
  int _backoffIndex = 0;
  Timer? _tickTimer;
  Timer? _pollTimer;
  StreamSubscription<PendingLoginChallenge>? _fcmSub;
  final Set<String> _handledChallenges = {};

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _fcmSub = FcmService.challengeStream.listen((challenge) {
      _presentChallenge(challenge);
    });
    _loadState();
    _tickTimer = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!mounted) return;
      setState(() => _remainingSeconds = CryptoService.remainingTotpSeconds());
    });
  }

  void _scheduleNextPoll({bool resetBackoff = false}) {
    _pollTimer?.cancel();
    if (!_isForeground || !mounted) return;
    if (resetBackoff) _backoffIndex = 0;
    final delaySec = _pollBackoffSeconds[_backoffIndex];
    _pollTimer = Timer(Duration(seconds: delaySec), () async {
      await _checkPendingLogins(silent: true);
      if (_backoffIndex < _pollBackoffSeconds.length - 1) {
        _backoffIndex++;
      }
      _scheduleNextPoll();
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      _isForeground = true;
      _checkPendingLogins(silent: true);
      _scheduleNextPoll(resetBackoff: true);
    } else if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.hidden) {
      _isForeground = false;
      _pollTimer?.cancel();
    }
  }

  Future<void> _loadState() async {
    final accounts = await widget.storage.loadAccounts();
    final bio = await widget.storage.getBiometricEnabled();
    final name = await widget.storage.getDeviceName();
    final override = await widget.storage.getApiOverride();
    if (!mounted) return;
    setState(() {
      _accounts = accounts;
      _biometricEnabled = bio;
      _deviceName = name;
      _apiOverride = override;
      _loading = false;
    });
    _checkPendingLogins(silent: true);
    _scheduleNextPoll(resetBackoff: true);
    final initial = FcmService.consumeInitialChallenge();
    if (initial != null) {
      _presentChallenge(initial);
    }
  }

  Future<void> _presentChallenge(PendingLoginChallenge challenge) async {
    if (_modalOpen || _handledChallenges.contains(challenge.challengeId)) {
      return;
    }
    final matching = _accounts.where((a) => a.deviceId == challenge.deviceId);
    if (matching.isEmpty || !mounted) return;
    final account = matching.first;
    final resolvedChallenge = challenge.apiBaseUrl.isNotEmpty
        ? challenge
        : PendingLoginChallenge(
            challengeId: challenge.challengeId,
            nonce: challenge.nonce,
            options: challenge.options,
            expiresAt: challenge.expiresAt,
            userId: challenge.userId,
            account: challenge.account,
            apiBaseUrl: AuthGuardApi.resolveBaseUrl(
              account.apiBaseUrl,
              override: _apiOverride,
            ),
            deviceId: challenge.deviceId,
          );

    _modalOpen = true;
    final result = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => PushApprovalSheet(
        account: account,
        challenge: resolvedChallenge,
        requireBiometric: _biometricEnabled,
      ),
    );
    _modalOpen = false;
    if (result != null) {
      _handledChallenges.add(challenge.challengeId);
      _backoffIndex = 0;
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              result == 'approved'
                  ? 'Sign-in approved for ${account.account}'
                  : 'Sign-in denied',
            ),
          ),
        );
      }
    }
  }

  Future<void> _checkPendingLogins({bool silent = false}) async {
    if (_checkingLogins || _modalOpen || _accounts.isEmpty) return;
    final pushAccounts = _accounts.where((a) => a.pushCapable).toList();
    if (pushAccounts.isEmpty) return;

    if (!silent) {
      setState(() => _checkingLogins = true);
    }

    try {
      for (final account in pushAccounts) {
        final challenges = await AuthGuardApi.fetchPendingChallenges(
          account: account,
          apiOverride: _apiOverride,
        );
        for (final challenge in challenges) {
          if (_handledChallenges.contains(challenge.challengeId)) continue;
          if (!mounted) return;
          _modalOpen = true;
          final result = await showModalBottomSheet<String>(
            context: context,
            isScrollControlled: true,
            useSafeArea: true,
            builder: (_) => PushApprovalSheet(
              account: account,
              challenge: challenge,
              requireBiometric: _biometricEnabled,
            ),
          );
          _modalOpen = false;
          if (result != null) {
            _handledChallenges.add(challenge.challengeId);
            _backoffIndex = 0;
            if (mounted) {
              ScaffoldMessenger.of(context).showSnackBar(
                SnackBar(
                  content: Text(
                    result == 'approved'
                        ? 'Sign-in approved for ${account.account}'
                        : 'Sign-in denied',
                  ),
                ),
              );
            }
          }
          return;
        }
      }
      if (!silent && mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('No pending login requests')),
        );
      }
    } catch (e) {
      if (!silent && mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Could not check requests: $e')),
        );
      }
    } finally {
      if (mounted && !silent) {
        setState(() => _checkingLogins = false);
      }
    }
  }

  Future<void> _openPairScreen() async {
    final added = await Navigator.of(context).push<PairedAccount>(
      MaterialPageRoute(
        builder: (_) => PairAccountScreen(
          defaultDeviceName: _deviceName,
          apiOverride: _apiOverride,
        ),
      ),
    );
    if (added == null) return;
    final updated = [added, ..._accounts.where((a) => a.id != added.id)];
    await widget.storage.saveAccounts(updated);
    if (!mounted) return;
    setState(() => _accounts = updated);
    _scheduleNextPoll(resetBackoff: true);
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text('Paired ${added.account} successfully')),
    );
  }

  Future<void> _removeAccount(PairedAccount account) async {
    final confirm = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Remove Account?'),
        content: Text(
          'Remove ${account.account} from this device? You may need to re-enroll to use push login again.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Remove'),
          ),
        ],
      ),
    );
    if (confirm != true) return;
    final updated = _accounts.where((a) => a.id != account.id).toList();
    await widget.storage.saveAccounts(updated);
    if (!mounted) return;
    setState(() => _accounts = updated);
    _scheduleNextPoll(resetBackoff: true);
  }

  String _formatCode(String code) {
    if (code.length != 6) return code;
    return '${code.substring(0, 3)} ${code.substring(3)}';
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _fcmSub?.cancel();
    _tickTimer?.cancel();
    _pollTimer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final progress = _remainingSeconds / 30.0;

    return Scaffold(
      appBar: AppBar(
        title: const Row(
          children: [
            Icon(Icons.shield_rounded, size: 22),
            SizedBox(width: 8),
            Text('AuthGuard'),
          ],
        ),
        actions: [
          IconButton(
            tooltip: 'Check Login Requests',
            onPressed: _checkingLogins
                ? null
                : () => _checkPendingLogins(silent: false),
            icon: _checkingLogins
                ? const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  )
                : const Icon(Icons.notifications_active_outlined),
          ),
          IconButton(
            tooltip: 'Settings',
            onPressed: () async {
              final changed = await Navigator.of(context).push<bool>(
                MaterialPageRoute(
                  builder: (_) => SettingsScreen(storage: widget.storage),
                ),
              );
              if (changed == true) {
                _loadState();
                widget.onSettingsChanged?.call();
              }
            },
            icon: const Icon(Icons.settings_outlined),
          ),
        ],
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : _accounts.isEmpty
              ? Center(
                  child: Padding(
                    padding: const EdgeInsets.all(28),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(
                          Icons.qr_code_2_rounded,
                          size: 72,
                          color: theme.colorScheme.primary,
                        ),
                        const SizedBox(height: 16),
                        Text(
                          'No Accounts Paired Yet',
                          style: theme.textTheme.titleLarge?.copyWith(
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        const SizedBox(height: 8),
                        Text(
                          'Scan your AuthGuard V2 pairing QR code or paste the pairing payload to generate offline TOTP codes and approve push logins.',
                          textAlign: TextAlign.center,
                          style: theme.textTheme.bodyMedium?.copyWith(
                            color: theme.colorScheme.onSurfaceVariant,
                          ),
                        ),
                        const SizedBox(height: 24),
                        FilledButton.icon(
                          onPressed: _openPairScreen,
                          icon: const Icon(Icons.add_rounded),
                          label: const Text('Pair Account'),
                        ),
                      ],
                    ),
                  ),
                )
              : ListView.separated(
                  padding: const EdgeInsets.fromLTRB(16, 16, 16, 96),
                  itemCount: _accounts.length,
                  separatorBuilder: (_, _) => const SizedBox(height: 12),
                  itemBuilder: (context, index) {
                    final item = _accounts[index];
                    final code = CryptoService.generateTotp(item.secret);
                    return Card(
                      elevation: 0,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(16),
                        side: BorderSide(
                          color: theme.colorScheme.outlineVariant,
                        ),
                      ),
                      child: InkWell(
                        borderRadius: BorderRadius.circular(16),
                        onTap: () {
                          Clipboard.setData(ClipboardData(text: code));
                          ScaffoldMessenger.of(context).showSnackBar(
                            SnackBar(
                              content: Text('Copied code for ${item.account}'),
                              duration: const Duration(seconds: 2),
                            ),
                          );
                        },
                        onLongPress: () => _removeAccount(item),
                        child: Padding(
                          padding: const EdgeInsets.all(16),
                          child: Row(
                            children: [
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Row(
                                      children: [
                                        Text(
                                          item.issuer,
                                          style: theme.textTheme.labelMedium
                                              ?.copyWith(
                                            color: theme.colorScheme.primary,
                                            fontWeight: FontWeight.w700,
                                          ),
                                        ),
                                        if (item.pushCapable) ...[
                                          const SizedBox(width: 8),
                                          Container(
                                            padding: const EdgeInsets.symmetric(
                                              horizontal: 8,
                                              vertical: 2,
                                            ),
                                            decoration: BoxDecoration(
                                              color: theme
                                                  .colorScheme.primaryContainer,
                                              borderRadius:
                                                  BorderRadius.circular(10),
                                            ),
                                            child: Text(
                                              'Push Paired',
                                              style: theme.textTheme.labelSmall
                                                  ?.copyWith(
                                                color: theme.colorScheme
                                                    .onPrimaryContainer,
                                              ),
                                            ),
                                          ),
                                        ],
                                      ],
                                    ),
                                    const SizedBox(height: 4),
                                    Text(
                                      item.account,
                                      style:
                                          theme.textTheme.bodyMedium?.copyWith(
                                        color:
                                            theme.colorScheme.onSurfaceVariant,
                                      ),
                                    ),
                                    const SizedBox(height: 10),
                                    Text(
                                      _formatCode(code),
                                      style: theme.textTheme.headlineMedium
                                          ?.copyWith(
                                        fontWeight: FontWeight.w800,
                                        letterSpacing: 2,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                              SizedBox(
                                width: 44,
                                height: 44,
                                child: Stack(
                                  alignment: Alignment.center,
                                  children: [
                                    CircularProgressIndicator(
                                      value: progress,
                                      strokeWidth: 4,
                                      color: _remainingSeconds <= 5
                                          ? theme.colorScheme.error
                                          : theme.colorScheme.primary,
                                    ),
                                    Text(
                                      '$_remainingSeconds',
                                      style: theme.textTheme.labelSmall
                                          ?.copyWith(fontWeight: FontWeight.w700),
                                    ),
                                  ],
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    );
                  },
                ),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: _openPairScreen,
        icon: const Icon(Icons.qr_code_scanner_rounded),
        label: const Text('Pair'),
      ),
    );
  }
}
