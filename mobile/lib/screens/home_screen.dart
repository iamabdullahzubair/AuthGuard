import 'recovery_screen.dart';
import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import '../models/approval_history.dart';
import '../models/paired_account.dart';
import '../services/app_update.dart';
import '../services/authguard_api.dart';
import '../services/crypto_service.dart';
import '../services/fcm_service.dart';
import '../services/storage_service.dart';
import 'history_screen.dart';
import 'pair_account_screen.dart';
import 'push_approval_sheet.dart';
import 'settings_screen.dart';

class HomeScreen extends StatefulWidget {
  final StorageService storage;
  final VoidCallback? onSettingsChanged;

  const HomeScreen({super.key, required this.storage, this.onSettingsChanged});

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> with WidgetsBindingObserver {
  static const List<int> _pollBackoffSeconds = [10, 15, 30];

  List<PairedAccount> _accounts = [];
  bool _loading = true;
  bool _pollInFlight = false;
  bool _checkingLogins = false;
  int _connectionIssueCount = 0;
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
  final TextEditingController _searchController = TextEditingController();
  String _searchQuery = '';

  Color? _parseBrandColor(String? hex) {
    final safe = PairedAccount.sanitizeHexColor(hex);
    if (safe == null) return null;
    final value = int.tryParse(safe.substring(1), radix: 16);
    if (value == null) return null;
    return Color(0xFF000000 | value);
  }

  List<PairedAccount> get _visibleAccounts {
    final query = _searchQuery.trim().toLowerCase();
    final filtered = query.isEmpty
        ? _accounts
        : _accounts.where((a) {
            return a.displayIssuer.toLowerCase().contains(query) ||
                a.issuer.toLowerCase().contains(query) ||
                (a.displaySlug?.toLowerCase().contains(query) ?? false) ||
                a.account.toLowerCase().contains(query);
          }).toList();
    final pinned = filtered.where((a) => a.pinned).toList();
    final unpinned = filtered.where((a) => !a.pinned).toList();
    return [...pinned, ...unpinned];
  }

  Future<void> _togglePin(PairedAccount account) async {
    final updated = await _mutate((items) => items
        .map((a) => a.id == account.id ? a.copyWith(pinned: !a.pinned) : a)
        .toList());
    if (updated == null) return;
    if (!mounted) return;
    setState(() => _accounts = updated);
    HapticFeedback.selectionClick();
  }

  AppUpdate? _update;
  DateTime? _lastCheck;

  Future<void> _checkUpdate({bool manual = false}) async {
    if (!manual &&
        _lastCheck != null &&
        DateTime.now().difference(_lastCheck!) < const Duration(hours: 4)) {
      return;
    }
    _lastCheck = DateTime.now();
    try {
      final release = await AppUpdate.check();
      if (!mounted) return;
      setState(() => _update = release);
      if (manual) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              release == null
                  ? 'AuthGuard is up to date'
                  : 'Version ${release.version} available',
            ),
            action: release == null
                ? null
                : SnackBarAction(label: 'Download', onPressed: _download),
          ),
        );
      }
    } catch (_) {
      if (manual && mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Unable to check for updates. Try again later.'),
          ),
        );
      }
    }
  }

  Future<void> _download() async {
    try {
      await AppUpdate.download();
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'Download the Android APK from the AuthGuard portal.',
            ),
          ),
        );
      }
    }
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _fcmSub = FcmService.challengeStream.listen((challenge) {
      _presentChallenge(challenge);
    });
    _loadState();
    _checkUpdate();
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
      _checkUpdate();
      _checkPendingLogins(silent: true);
      _scheduleNextPoll(resetBackoff: true);
    } else if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.hidden) {
      _isForeground = false;
      _pollTimer?.cancel();
    }
  }

  Future<List<PairedAccount>?> _mutate(List<PairedAccount> Function(List<PairedAccount>) change) async {
    try {
      return await widget.storage.updateAccounts(change);
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Could not save accounts. Check device storage and retry.')),
        );
      }
      return null;
    }
  }

  bool _storageFailed = false;
  Future<void> _loadState() async {
    try {
      await _readState();
    } catch (_) {
      if (mounted) setState(() => _storageFailed = true);
    }
  }

  Future<void> _readState() async {
    final accounts = await widget.storage.loadAccounts();
    final bio = await widget.storage.getBiometricEnabled();
    final name = await widget.storage.getDeviceName();
    final override = await widget.storage.getApiOverride();
    if (!mounted) return;
    setState(() {
      _storageFailed = false;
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
    if (!mounted ||
        !_isForeground ||
        !challenge.expiresAt.isAfter(DateTime.now()) ||
        _modalOpen ||
        _handledChallenges.contains(challenge.challengeId)) {
      return;
    }
    final matching = _accounts.where((a) => a.deviceId == challenge.deviceId);
    if (matching.isEmpty || !mounted) return;
    final account = matching.first;
    final resolvedChallenge = PendingLoginChallenge(
      challengeId: challenge.challengeId,
      nonce: challenge.nonce,
      options: challenge.options,
      mode: challenge.mode,
      expiresAt: challenge.expiresAt,
      userId: challenge.userId,
      account: challenge.account,
      apiBaseUrl: AuthGuardApi.resolveBaseUrl(
        account.apiBaseUrl,
        override: _apiOverride,
      ),
      deviceId: challenge.deviceId,
      ipAddress: challenge.ipAddress,
      userAgent: challenge.userAgent,
      location: challenge.location,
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
      await widget.storage.addHistoryEntry(
        ApprovalHistoryEntry(
          challengeId: challenge.challengeId,
          account: account.account,
          issuer: account.issuer,
          decision: result == 'approved' ? 'approved' : 'denied',
          timestamp: DateTime.now(),
          deviceSummary: resolvedChallenge.deviceSummary,
          ipAddress: resolvedChallenge.ipAddress,
          location: resolvedChallenge.location,
        ),
      );
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              result == 'approved'
                  ? 'Sign-in approved for ${account.account}'
                  : result == 'number_mismatch'
                      ? 'The number did not match. Sign-in denied. Start a new sign-in to try again.'
                      : 'Sign-in denied',
            ),
          ),
        );
      }
    }
  }

  Future<void> _checkPendingLogins({bool silent = false}) async {
    if (!mounted ||
        !_isForeground ||
        _pollInFlight ||
        _modalOpen ||
        _accounts.isEmpty) {
      return;
    }
    final pushAccounts = _accounts.where((a) => a.pushCapable).toList();
    if (pushAccounts.isEmpty) return;

    _pollInFlight = true;
    if (!silent) {
      setState(() => _checkingLogins = true);
    }

    try {
      var failed = 0;
      for (final account in pushAccounts) {
        if (!mounted || !_isForeground || _modalOpen) return;
        final List<PendingLoginChallenge> challenges;
        try {
          challenges = await AuthGuardApi.fetchPendingChallenges(
            account: account,
            apiOverride: _apiOverride,
          );
        } on PairingRevoked {
          await _forgetAccount(account);
          continue;
        } catch (_) {
          failed++;
          continue;
        }
        for (final challenge in challenges) {
          if (_handledChallenges.contains(challenge.challengeId) ||
              !challenge.expiresAt.isAfter(DateTime.now())) {
            continue;
          }
          await _presentChallenge(challenge);
          return;
        }
      }
      if (mounted && _connectionIssueCount != failed) {
        setState(() => _connectionIssueCount = failed);
      }
      if (!silent && mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              failed == 0
                  ? 'No pending login requests'
                  : 'Could not check $failed account(s). Please retry.',
            ),
          ),
        );
      }
    } catch (e) {
      if (mounted) {
        setState(() => _connectionIssueCount = pushAccounts.length);
      }
      if (!silent && mounted) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text('Could not check requests: $e')));
      }
    } finally {
      _pollInFlight = false;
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
    final updated = await _mutate((items) => [added, ...items.where((a) => a.id != added.id)]);
    if (updated == null) return;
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
          account.pushCapable
              ? 'Revoke this pairing and remove the account? Legacy shared codes may stop working on other devices. An internet connection is required.'
              : 'Remove this account locally? Remove the factor separately with your provider.',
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
    if (account.pushCapable) {
      try {
        await AuthGuardApi.revokeDevice(account, apiOverride: _apiOverride);
      } catch (_) {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              content: Text(
                'Could not confirm revocation. Account kept. Check your connection and retry.',
              ),
            ),
          );
        }
        return;
      }
    }
    await _forgetAccount(account);
  }

  Future<void> _forgetAccount(PairedAccount account) async {
    if (!mounted) return;
    final updated = await _mutate((items) => items.where((a) => a.id != account.id).toList());
    if (updated == null) return;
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
    _searchController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final progress = _remainingSeconds / 30.0;
    if (_storageFailed) {
      return Scaffold(
        body: Center(child: ElevatedButton(
          onPressed: _loadState, child: const Text('Storage unavailable. Retry'),
        )),
      );
    }
    final visibleAccounts = _visibleAccounts;

    return Scaffold(
      appBar: AppBar(
        title: const Row(
          children: [
            Icon(Icons.shield_rounded, size: 22),
            SizedBox(width: 8),
            Flexible(child: FittedBox(child: Text('AuthGuard'))),
          ],
        ),
        bottom: widget.storage.recoveryNeeded
            ? PreferredSize(
                preferredSize: const Size.fromHeight(48),
                child: TextButton.icon(
                  icon: const Icon(Icons.restore),
                  label: const Text('Review account recovery'),
                  onPressed: () async {
                    await Navigator.of(context).push(MaterialPageRoute<void>(
                      builder: (_) => RecoveryScreen(storage: widget.storage),
                    ));
                    if (mounted) await _loadState();
                  },
                ),
              )
            : null,
        actions: [
          IconButton(
            tooltip: 'Check for updates',
            onPressed: () => _checkUpdate(manual: true),
            icon: Badge(
              isLabelVisible: _update != null,
              child: const Icon(Icons.system_update_rounded),
            ),
          ),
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
            tooltip: 'Approval History',
            onPressed: () {
              Navigator.of(context).push(
                MaterialPageRoute(
                  builder: (_) => ApprovalHistoryScreen(storage: widget.storage),
                ),
              );
            },
            icon: const Icon(Icons.history_rounded),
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
          : SafeArea(
              top: false,
              child: Center(
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 620),
                  child: ListView.builder(
                    padding: const EdgeInsets.fromLTRB(18, 12, 18, 108),
                    itemCount: visibleAccounts.length + 1 + (visibleAccounts.isEmpty && _accounts.isNotEmpty ? 1 : 0),
                    itemBuilder: (context, index) {
                      if (index == 0) {
                        return Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            if (_connectionIssueCount > 0 &&
                                _accounts.any((a) => a.pushCapable))
                              Card(
                                margin: const EdgeInsets.only(bottom: 12),
                                color: theme.colorScheme.errorContainer
                                    .withValues(alpha: 0.55),
                                child: ListTile(
                                  leading: Icon(
                                    Icons.wifi_off_rounded,
                                    color: theme.colorScheme.onErrorContainer,
                                  ),
                                  title: Text(
                                    'Unable to reach server',
                                    style: theme.textTheme.titleSmall?.copyWith(
                                      color:
                                          theme.colorScheme.onErrorContainer,
                                      fontWeight: FontWeight.w700,
                                    ),
                                  ),
                                  subtitle: Text(
                                    'Offline TOTP codes still work. Check your connection to receive push approvals.',
                                    style: theme.textTheme.bodySmall?.copyWith(
                                      color:
                                          theme.colorScheme.onErrorContainer,
                                    ),
                                  ),
                                  trailing: TextButton(
                                    onPressed: _checkingLogins
                                        ? null
                                        : () => _checkPendingLogins(
                                              silent: false,
                                            ),
                                    child: const Text('Retry'),
                                  ),
                                ),
                              ),
                            if (_update != null)
                              Card(
                                child: ListTile(
                                  leading: const Icon(
                                    Icons.system_update_rounded,
                                  ),
                                  title: Text(
                                    'Update available · ${_update!.version}',
                                  ),
                                  subtitle: Text(
                                    'Build ${_update!.build} · Tap to download the APK',
                                  ),
                                  trailing: const Icon(Icons.download_rounded),
                                  onTap: _download,
                                ),
                              ),
                            Container(
                              padding: const EdgeInsets.all(22),
                              decoration: BoxDecoration(
                                gradient: const LinearGradient(
                                  begin: Alignment.topLeft,
                                  end: Alignment.bottomRight,
                                  colors: [
                                    Color(0xFF403380),
                                    Color(0xFF282D5D),
                                    Color(0xFF16565F),
                                  ],
                                ),
                                borderRadius: BorderRadius.circular(26),
                                border: Border.all(color: Colors.white12),
                              ),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Row(
                                    children: [
                                      Icon(
                                        Icons.shield_outlined,
                                        size: 18,
                                        color: theme.colorScheme.primary,
                                      ),
                                      const SizedBox(width: 8),
                                      Flexible(
                                        child: Text(
                                          'AUTHENTICATOR',
                                          style: theme.textTheme.labelSmall
                                              ?.copyWith(
                                                color:
                                                    theme.colorScheme.primary,
                                                letterSpacing: 1.7,
                                                fontWeight: FontWeight.w800,
                                              ),
                                        ),
                                      ),
                                    ],
                                  ),
                                  const SizedBox(height: 22),
                                  Text(
                                    _accounts.isEmpty
                                        ? 'Pair your first account'
                                        : 'Your accounts',
                                    style: theme.textTheme.headlineSmall
                                        ?.copyWith(
                                          fontWeight: FontWeight.w700,
                                          letterSpacing: -0.6,
                                        ),
                                  ),
                                  const SizedBox(height: 6),
                                  Text(
                                    _accounts.isEmpty
                                        ? 'Scan a pairing QR code to generate offline codes and review sign-in requests.'
                                        : '${_accounts.length} paired  ·  ${_accounts.where((a) => a.pushCapable).length} with approvals',
                                    style: theme.textTheme.bodyMedium?.copyWith(
                                      color: const Color(0xFFD5DBF9),
                                      height: 1.45,
                                    ),
                                  ),
                                  if (_accounts.isEmpty) ...[
                                    const SizedBox(height: 24),
                                    FilledButton.icon(
                                      onPressed: _openPairScreen,
                                      icon: const Icon(
                                        Icons.qr_code_scanner_rounded,
                                      ),
                                      label: const Text('Pair account'),
                                    ),
                                  ],
                                ],
                              ),
                            ),
                            const SizedBox(height: 24),
                            if (_accounts.isEmpty)
                              const ListTile(
                                contentPadding: EdgeInsets.zero,
                                leading: Icon(Icons.lock_outline_rounded),
                                title: Text('Keep your QR code private'),
                                subtitle: Text(
                                  'Only scan codes from a service you trust. Never share a pairing code or screenshot.',
                                ),
                              )
                            else ...[
                              if (_accounts.length >= 2) ...[
                                TextField(
                                  controller: _searchController,
                                  onChanged: (value) =>
                                      setState(() => _searchQuery = value),
                                  decoration: InputDecoration(
                                    hintText: 'Search accounts…',
                                    prefixIcon:
                                        const Icon(Icons.search_rounded),
                                    suffixIcon: _searchQuery.isNotEmpty
                                        ? IconButton(
                                            tooltip: 'Clear search',
                                            onPressed: () {
                                              _searchController.clear();
                                              setState(() => _searchQuery = '');
                                            },
                                            icon: const Icon(
                                              Icons.close_rounded,
                                            ),
                                          )
                                        : null,
                                    isDense: true,
                                    filled: true,
                                    fillColor:
                                        theme.colorScheme.surfaceContainer,
                                    border: OutlineInputBorder(
                                      borderRadius: BorderRadius.circular(14),
                                      borderSide: BorderSide(
                                        color: theme.colorScheme.outlineVariant,
                                      ),
                                    ),
                                    enabledBorder: OutlineInputBorder(
                                      borderRadius: BorderRadius.circular(14),
                                      borderSide: BorderSide(
                                        color: theme.colorScheme.outlineVariant,
                                      ),
                                    ),
                                  ),
                                ),
                                const SizedBox(height: 12),
                              ],
                              Text(
                                'Tap to copy  ·  Hold to remove',
                                style: theme.textTheme.labelMedium?.copyWith(
                                  color: theme.colorScheme.onSurfaceVariant,
                                ),
                              ),
                            ],
                            const SizedBox(height: 12),
                          ],
                        );
                      }
                      if (visibleAccounts.isEmpty) {
                        return Padding(
                          padding: const EdgeInsets.symmetric(vertical: 32),
                          child: Column(
                            children: [
                              Icon(
                                Icons.search_off_rounded,
                                size: 36,
                                color: theme.colorScheme.onSurfaceVariant,
                              ),
                              const SizedBox(height: 8),
                              Text(
                                'No accounts match "$_searchQuery"',
                                style: theme.textTheme.bodyMedium?.copyWith(
                                  color: theme.colorScheme.onSurfaceVariant,
                                ),
                              ),
                            ],
                          ),
                        );
                      }
                      final item = visibleAccounts[index - 1];
                      final code = CryptoService.generateTotp(item.secret);
                      final brandColor = _parseBrandColor(item.primaryColor);
                      final accentColor = brandColor ?? theme.colorScheme.primary;
                      final accent = _remainingSeconds <= 5
                          ? theme.colorScheme.error
                          : accentColor;
                      return Card(
                        color: theme.colorScheme.surfaceContainer,
                        margin: const EdgeInsets.only(bottom: 14),
                        clipBehavior: Clip.antiAlias,
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(22),
                          side: BorderSide(
                            color: brandColor != null
                                ? brandColor.withValues(alpha: 0.65)
                                : item.pushCapable
                                    ? theme.colorScheme.primary.withValues(alpha: 0.45)
                                    : theme.colorScheme.outlineVariant,
                          ),
                        ),
                        child: InkWell(
                          onTap: () {
                            HapticFeedback.lightImpact();
                            Clipboard.setData(ClipboardData(text: code));
                            ScaffoldMessenger.of(context)
                              ..hideCurrentSnackBar()
                              ..showSnackBar(
                                const SnackBar(
                                  content: Text('Code copied'),
                                  duration: Duration(seconds: 2),
                                ),
                              );
                          },
                          onLongPress: () => _removeAccount(item),
                          child: Padding(
                            padding: const EdgeInsets.all(18),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Row(
                                  children: [
                                    CircleAvatar(
                                      radius: 20,
                                      backgroundColor: brandColor != null
                                          ? brandColor.withValues(alpha: 0.2)
                                          : item.pushCapable
                                              ? theme.colorScheme.primaryContainer
                                              : theme.colorScheme.surfaceContainerHighest,
                                      child: Icon(
                                        item.pushCapable
                                            ? Icons.verified_user_rounded
                                            : Icons.key_rounded,
                                        size: 20,
                                        color: brandColor ??
                                            (item.pushCapable
                                                ? theme.colorScheme.primary
                                                : theme.colorScheme.onSurfaceVariant),
                                      ),
                                    ),
                                    const SizedBox(width: 12),
                                    Expanded(
                                      child: Column(
                                        crossAxisAlignment:
                                            CrossAxisAlignment.start,
                                        children: [
                                          Text(
                                            item.displayIssuer,
                                            maxLines: 2,
                                            overflow: TextOverflow.ellipsis,
                                            style: theme.textTheme.titleMedium
                                                ?.copyWith(
                                                  fontWeight: FontWeight.bold,
                                                ),
                                          ),
                                          if (item.displaySlug != null)
                                            Text(
                                              '@${item.displaySlug}',
                                              maxLines: 1,
                                              overflow: TextOverflow.ellipsis,
                                              style: theme.textTheme.labelSmall
                                                  ?.copyWith(
                                                    color: accentColor,
                                                    fontWeight: FontWeight.w600,
                                                  ),
                                            ),
                                          Text(
                                            item.account,
                                            style: theme.textTheme.bodySmall
                                                ?.copyWith(
                                                  color: theme
                                                      .colorScheme
                                                      .onSurfaceVariant,
                                                ),
                                          ),
                                          const SizedBox(height: 6),
                                          Container(
                                            padding: const EdgeInsets.symmetric(
                                              horizontal: 8,
                                              vertical: 3,
                                            ),
                                            decoration: BoxDecoration(
                                              color: brandColor != null
                                                  ? brandColor.withValues(alpha: 0.16)
                                                  : item.pushCapable
                                                      ? theme.colorScheme.primaryContainer
                                                          .withValues(alpha: 0.7)
                                                      : theme.colorScheme
                                                          .surfaceContainerHighest,
                                              borderRadius: BorderRadius.circular(20),
                                            ),
                                            child: Row(
                                              mainAxisSize: MainAxisSize.min,
                                              children: [
                                                Icon(
                                                  item.pushCapable
                                                      ? Icons.verified_user_rounded
                                                      : Icons.key_rounded,
                                                  size: 12,
                                                  color: brandColor ??
                                                      (item.pushCapable
                                                          ? theme.colorScheme.primary
                                                          : theme.colorScheme
                                                              .onSurfaceVariant),
                                                ),
                                                const SizedBox(width: 4),
                                                Flexible(
                                                  child: Text(
                                                    item.pushCapable
                                                        ? 'AuthGuard · Push'
                                                        : 'External · TOTP',
                                                    maxLines: 1,
                                                    overflow: TextOverflow.ellipsis,
                                                    style: theme.textTheme.labelSmall
                                                        ?.copyWith(
                                                          fontWeight: FontWeight.w600,
                                                          color: brandColor ??
                                                              (item.pushCapable
                                                                  ? theme.colorScheme.primary
                                                                  : theme.colorScheme
                                                                      .onSurfaceVariant),
                                                        ),
                                                  ),
                                                ),
                                              ],
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                                    IconButton(
                                      tooltip: item.pinned
                                          ? 'Unpin account'
                                          : 'Pin to top',
                                      visualDensity: VisualDensity.compact,
                                      onPressed: () => _togglePin(item),
                                      icon: Icon(
                                        item.pinned
                                            ? Icons.push_pin_rounded
                                            : Icons.push_pin_outlined,
                                        size: 19,
                                        color: item.pinned
                                            ? theme.colorScheme.primary
                                            : theme
                                                .colorScheme
                                                .onSurfaceVariant,
                                      ),
                                    ),
                                  ],
                                ),
                                const SizedBox(height: 18),
                                Row(
                                  children: [
                                    Expanded(
                                      child: Align(
                                        alignment: Alignment.centerLeft,
                                        child: FittedBox(
                                          fit: BoxFit.scaleDown,
                                          child: Text(
                                            _formatCode(code),
                                            style: theme
                                                .textTheme
                                                .headlineMedium
                                                ?.copyWith(
                                                  fontFeatures: const [
                                                    FontFeature.tabularFigures(),
                                                  ],
                                                  fontWeight: FontWeight.w700,
                                                  letterSpacing: 2,
                                                ),
                                          ),
                                        ),
                                      ),
                                    ),
                                    const SizedBox(width: 8),
                                    const Icon(Icons.copy_rounded, size: 17),
                                    const SizedBox(width: 18),
                                    SizedBox.square(
                                      dimension: 42,
                                      child: Stack(
                                        fit: StackFit.expand,
                                        children: [
                                          CircularProgressIndicator(
                                            value: progress,
                                            strokeWidth: 3,
                                            color: accent,
                                            backgroundColor: Colors.white12,
                                          ),
                                          Center(
                                            child: Text(
                                              '$_remainingSeconds',
                                              style: theme.textTheme.labelMedium
                                                  ?.copyWith(color: accent),
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                                  ],
                                ),
                              ],
                            ),
                          ),
                        ),
                      );
                    },
                  ),
                ),
              ),
            ),
      floatingActionButton: _accounts.isEmpty
          ? null
          : FloatingActionButton.extended(
              onPressed: _openPairScreen,
              backgroundColor: theme.colorScheme.primary,
              foregroundColor: theme.colorScheme.onPrimary,
              icon: const Icon(Icons.qr_code_scanner_rounded),
              label: const Text('Pair account'),
            ),
    );
  }
}
