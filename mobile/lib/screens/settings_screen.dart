import 'package:flutter/foundation.dart';
import 'package:local_auth/local_auth.dart';
import 'package:material_ui/material_ui.dart';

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
                ],
              ),
      ),
    );
  }
}
