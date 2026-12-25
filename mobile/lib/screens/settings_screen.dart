import 'recovery_screen.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:local_auth/local_auth.dart';
import 'package:material_ui/material_ui.dart';

import '../services/backup_service.dart';
import '../services/storage_service.dart';

class SettingsScreen extends StatefulWidget {
  final StorageService storage;

  const SettingsScreen({super.key, required this.storage});

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  final _deviceNameController = TextEditingController();
  final _apiOverrideController = TextEditingController();
  final _localAuth = LocalAuthentication();
  bool _biometric = false;
  bool _loading = true;
  bool _changed = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final name = await widget.storage.getDeviceName();
    final bio = await widget.storage.getBiometricEnabled();
    final api = kDebugMode ? await widget.storage.getApiOverride() : '';
    if (!mounted) return;
    setState(() {
      _deviceNameController.text = name;
      _biometric = bio;
      _apiOverrideController.text = api;
      _loading = false;
    });
  }

  Future<void> _toggleBiometric(bool value) async {
    if (!value) {
      await widget.storage.setBiometricEnabled(false);
      if (!mounted) return;
      setState(() {
        _biometric = false;
        _changed = true;
      });
      return;
    }

    try {
      final canCheck =
          await _localAuth.canCheckBiometrics ||
          await _localAuth.isDeviceSupported();
      if (!canCheck) {
        if (!mounted) return;
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'Biometric or screen lock is not set up on this device.',
            ),
          ),
        );
        return;
      }

      final ok = await _localAuth.authenticate(
        localizedReason: 'Verify your identity to enable App Lock',
      );
      if (!mounted) return;
      if (ok) {
        await widget.storage.setBiometricEnabled(true);
        if (!mounted) return;
        setState(() {
          _biometric = true;
          _changed = true;
        });
      } else {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Biometric verification cancelled')),
        );
      }
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text('Biometric error: $e')));
    }
  }

  Future<void> _exportBackup() async {
    final accounts = await widget.storage.loadAccounts();
    if (!mounted) return;
    if (accounts.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('No paired accounts to back up.')),
      );
      return;
    }
    final passController = TextEditingController();
    final confirmController = TextEditingController();
    final passphrase = await showDialog<String>(
      context: context,
      builder: (ctx) {
        String? error;
        return StatefulBuilder(
          builder: (ctx, setDialogState) => AlertDialog(
            title: const Text('Export encrypted backup'),
            content: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Text(
                    'Create a strong passphrase to encrypt your accounts with AES-256-GCM. You will need this exact passphrase to restore.',
                  ),
                  const SizedBox(height: 14),
                  TextField(
                    controller: passController,
                    obscureText: true,
                    decoration: const InputDecoration(
                      labelText: 'Passphrase (min 8 chars)',
                      border: OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: confirmController,
                    obscureText: true,
                    decoration: const InputDecoration(
                      labelText: 'Confirm passphrase',
                      border: OutlineInputBorder(),
                    ),
                  ),
                  if (error != null) ...[
                    const SizedBox(height: 10),
                    Text(
                      error!,
                      style: TextStyle(
                        color: Theme.of(ctx).colorScheme.error,
                        fontSize: 12,
                      ),
                    ),
                  ],
                ],
              ),
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.of(ctx).pop(),
                child: const Text('Cancel'),
              ),
              FilledButton(
                onPressed: () {
                  final p = passController.text;
                  if (p.length < 8) {
                    setDialogState(
                      () => error = 'Use at least 8 characters.',
                    );
                    return;
                  }
                  if (p != confirmController.text) {
                    setDialogState(
                      () => error = 'Passphrases do not match.',
                    );
                    return;
                  }
                  Navigator.of(ctx).pop(p);
                },
                child: const Text('Encrypt & Copy'),
              ),
            ],
          ),
        );
      },
    );
    passController.dispose();
    confirmController.dispose();
    if (passphrase == null || !mounted) return;

    try {
      final backupJson = BackupService.exportEncryptedBackup(
        accounts: accounts,
        passphrase: passphrase,
      );
      await Clipboard.setData(ClipboardData(text: backupJson));
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            'Encrypted backup (${accounts.length} accounts) copied to clipboard. Store it safely.',
          ),
        ),
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(e.toString())));
    }
  }

  Future<void> _restoreBackup() async {
    final backupController = TextEditingController();
    final passController = TextEditingController();
    final result = await showDialog<({String raw, String passphrase})>(
      context: context,
      builder: (ctx) {
        String? error;
        return StatefulBuilder(
          builder: (ctx, setDialogState) => AlertDialog(
            title: const Text('Restore from backup'),
            content: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  TextField(
                    controller: backupController,
                    maxLines: 4,
                    decoration: const InputDecoration(
                      labelText: 'Encrypted backup JSON',
                      border: OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: passController,
                    obscureText: true,
                    decoration: const InputDecoration(
                      labelText: 'Passphrase',
                      border: OutlineInputBorder(),
                    ),
                  ),
                  if (error != null) ...[
                    const SizedBox(height: 10),
                    Text(
                      error!,
                      style: TextStyle(
                        color: Theme.of(ctx).colorScheme.error,
                        fontSize: 12,
                      ),
                    ),
                  ],
                ],
              ),
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.of(ctx).pop(),
                child: const Text('Cancel'),
              ),
              FilledButton(
                onPressed: () {
                  if (backupController.text.trim().isEmpty ||
                      passController.text.isEmpty) {
                    setDialogState(
                      () => error = 'Enter both the backup and passphrase.',
                    );
                    return;
                  }
                  Navigator.of(ctx).pop((
                    raw: backupController.text,
                    passphrase: passController.text,
                  ));
                },
                child: const Text('Restore'),
              ),
            ],
          ),
        );
      },
    );
    backupController.dispose();
    passController.dispose();
    if (result == null || !mounted) return;

    try {
      final restored = BackupService.importEncryptedBackup(
        rawBackup: result.raw,
        passphrase: result.passphrase,
      );
      final count = await widget.storage.restoreAccounts(restored);
      if (count > 0) _changed = true;
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            count == 0
                ? 'All accounts in this backup are already on this device.'
                : 'Restored $count account(s).',
          ),
        ),
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(e.toString())));
    }
  }

  Future<void> _save() async {
    await widget.storage.setDeviceName(_deviceNameController.text);
    await widget.storage.setBiometricEnabled(_biometric);
    if (kDebugMode) {
      await widget.storage.setApiOverride(_apiOverrideController.text);
    }
    if (!mounted) return;
    ScaffoldMessenger.of(context)
        .showSnackBar(const SnackBar(content: Text('Settings saved')));
    Navigator.of(context).pop(true);
  }

  @override
  void dispose() {
    _deviceNameController.dispose();
    _apiOverrideController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (didPop) return;
        Navigator.of(context).pop(_changed);
      },
      child: Scaffold(
        appBar: AppBar(title: const Text('Settings')),
        body: _loading
            ? const Center(child: CircularProgressIndicator())
            : ListView(
                padding: const EdgeInsets.all(20),
                children: [
                  ListTile(
                    leading: const Icon(Icons.restore),
                    title: const Text('Account recovery'),
                    subtitle: Text(
                      widget.storage.recoveryNeeded
                          ? 'Review saved copies'
                          : 'View secure copies on this device',
                    ),
                    onTap: () async {
                      await Navigator.of(context).push(MaterialPageRoute<void>(
                        builder: (_) => RecoveryScreen(storage: widget.storage),
                      ));
                      if (mounted) setState(() => _changed = true);
                    },
                  ),
                  SwitchListTile(
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(18),
                    ),
                    tileColor: Theme.of(context).colorScheme.surfaceContainer,
                    title: const Text('App lock'),
                    subtitle: const Text(
                      'Verify your identity to open AuthGuard and approve sign-ins.',
                    ),
                    value: _biometric,
                    onChanged: _toggleBiometric,
                  ),
                  const SizedBox(height: 16),
                  TextField(
                    controller: _deviceNameController,
                    decoration: const InputDecoration(
                      labelText: 'Device name',
                      border: OutlineInputBorder(),
                    ),
                  ),
                  if (kDebugMode) ...[
                    const SizedBox(height: 16),
                    TextField(
                      controller: _apiOverrideController,
                      decoration: const InputDecoration(
                        labelText: 'API Base URL Override (Optional)',
                        hintText: 'http://192.168.1.6:3100/api/v2',
                        helperText: 'Leave empty to use default AuthGuard backend. For Emulator use http://10.0.2.2:3100/api/v2',
                        helperMaxLines: 2,
                        border: OutlineInputBorder(),
                      ),
                    ),
                  ],
                  const SizedBox(height: 24),
                  FilledButton(
                    onPressed: _save,
                    style: FilledButton.styleFrom(
                      padding: const EdgeInsets.symmetric(vertical: 16),
                    ),
                    child: const Text('Save Settings'),
                  ),
                  const SizedBox(height: 28),
                  const Divider(),
                  const SizedBox(height: 12),
                  Text(
                    'Encrypted Backup',
                    style: Theme.of(context).textTheme.titleSmall?.copyWith(
                          fontWeight: FontWeight.w700,
                        ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'Export your paired accounts as an AES-256-GCM encrypted backup or restore on a new phone.',
                    style: Theme.of(context).textTheme.bodySmall?.copyWith(
                          color: Theme.of(context).colorScheme.onSurfaceVariant,
                        ),
                  ),
                  const SizedBox(height: 14),
                  Row(
                    children: [
                      Expanded(
                        child: OutlinedButton.icon(
                          onPressed: _exportBackup,
                          icon: const Icon(Icons.upload_file_rounded),
                          label: const Text('Export'),
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: OutlinedButton.icon(
                          onPressed: _restoreBackup,
                          icon: const Icon(Icons.download_rounded),
                          label: const Text('Restore'),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
      ),
    );
  }
}
