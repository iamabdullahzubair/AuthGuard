import 'dart:convert';

import 'package:material_ui/material_ui.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import '../models/paired_account.dart';
import '../services/authguard_api.dart';
import '../services/crypto_service.dart';
import '../services/fcm_service.dart';

class PairAccountScreen extends StatefulWidget {
  final String defaultDeviceName;
  final String apiOverride;

  const PairAccountScreen({
    super.key,
    required this.defaultDeviceName,
    required this.apiOverride,
  });

  @override
  State<PairAccountScreen> createState() => _PairAccountScreenState();
}

class _PairAccountScreenState extends State<PairAccountScreen>
    with SingleTickerProviderStateMixin {
  late TabController _tabController;
  final _payloadController = TextEditingController();
  final _deviceNameController = TextEditingController();
  final _manualIssuerController = TextEditingController();
  final _manualAccountController = TextEditingController();
  final _manualSecretController = TextEditingController();
  bool _processing = false;
  bool _scannedOnce = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _tabController = TabController(length: 3, vsync: this);
    _deviceNameController.text = widget.defaultDeviceName;
  }

  @override
  void dispose() {
    _tabController.dispose();
    _payloadController.dispose();
    _deviceNameController.dispose();
    _manualIssuerController.dispose();
    _manualAccountController.dispose();
    _manualSecretController.dispose();
    super.dispose();
  }

  Future<void> _handleManualEntry() async {
    if (_processing) return;
    final issuer = _manualIssuerController.text.trim();
    final accountName = _manualAccountController.text.trim();
    final cleanedSecret = _manualSecretController.text
        .replaceAll(RegExp(r'[\s-]'), '')
        .toUpperCase();

    if (issuer.isEmpty) {
      setState(() => _error = 'Enter a service or issuer name.');
      return;
    }
    if (accountName.isEmpty) {
      setState(() => _error = 'Enter an account email or username.');
      return;
    }
    if (cleanedSecret.length < 8 ||
        !RegExp(r'^[A-Z2-7]+=*$').hasMatch(cleanedSecret)) {
      setState(
        () => _error =
            'Enter a valid Base32 setup key (letters A–Z and digits 2–7).',
      );
      return;
    }

    setState(() {
      _processing = true;
      _error = null;
    });

    try {
      // Sanity-check that the key produces a valid TOTP code before saving.
      CryptoService.generateTotp(cleanedSecret);
      final account = PairedAccount(
        id: DateTime.now().microsecondsSinceEpoch.toString(),
        account: accountName,
        issuer: issuer,
        secret: cleanedSecret,
        apiBaseUrl: '',
        deviceId: '',
        deviceName: _deviceNameController.text.trim().isEmpty
            ? widget.defaultDeviceName
            : _deviceNameController.text.trim(),
        privateKeyD: '',
        publicKeyX: '',
        publicKeyY: '',
        pairedAt: DateTime.now(),
        pushCapable: false,
      );
      if (!mounted) return;
      Navigator.of(context).pop(account);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _processing = false;
        _error = 'Invalid setup key: $e';
      });
    }
  }

  Future<void> _handleRawInput(String raw) async {
    if (_processing) return;
    final trimmed = raw.trim();
    if (trimmed.isEmpty) {
      setState(
        () => _error = 'Please scan a QR code or paste a pairing payload.',
      );
      return;
    }

    setState(() {
      _processing = true;
      _error = null;
    });

    try {
      PairedAccount account;
      if (trimmed.startsWith('otpauth://')) {
        account = _parseOtpAuthUri(trimmed);
      } else {
        account = await _enrollAuthGuardV2(trimmed);
      }
      if (!mounted) return;
      Navigator.of(context).pop(account);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _processing = false;
        _scannedOnce = false;
        _error = e.toString();
      });
    }
  }

  PairedAccount _parseOtpAuthUri(String rawUri) {
    final uri = Uri.parse(rawUri);
    final secret = uri.queryParameters['secret'] ?? '';
    if (secret.isEmpty) {
      throw AuthGuardApiException('otpauth URI does not contain a secret');
    }
    final label = uri.pathSegments.isNotEmpty
        ? Uri.decodeComponent(uri.pathSegments.last)
        : 'Account';
    final issuer =
        uri.queryParameters['issuer'] ??
        (label.contains(':') ? label.split(':').first : 'Authenticator');
    final accountName = label.contains(':')
        ? label.split(':').sublist(1).join(':')
        : label;

    return PairedAccount(
      id: DateTime.now().microsecondsSinceEpoch.toString(),
      account: accountName,
      issuer: issuer,
      secret: secret,
      apiBaseUrl: '',
      deviceId: '',
      deviceName: _deviceNameController.text.trim().isEmpty
          ? widget.defaultDeviceName
          : _deviceNameController.text.trim(),
      privateKeyD: '',
      publicKeyX: '',
      publicKeyY: '',
      pairedAt: DateTime.now(),
      pushCapable: false,
    );
  }

  Future<PairedAccount> _enrollAuthGuardV2(String rawJson) async {
    final decoded = jsonDecode(rawJson);
    if (decoded is! Map<String, dynamic>) {
      throw AuthGuardApiException('Invalid AuthGuard pairing payload');
    }

    final enrollToken = decoded['enroll_token']?.toString() ?? '';
    final secret = decoded['secret']?.toString() ?? '';
    final accountName = decoded['account']?.toString() ?? 'User';
    final rawQrIssuerName = decoded['issuerName']?.toString().trim();
    final qrIssuerName = (rawQrIssuerName != null && rawQrIssuerName.isNotEmpty)
        ? rawQrIssuerName
        : null;
    final issuer = qrIssuerName ?? decoded['issuer']?.toString() ?? 'AuthGuard';
    final rawQrSlug = decoded['tenantSlug']?.toString().trim();
    final qrTenantSlug = (rawQrSlug != null && rawQrSlug.isNotEmpty)
        ? rawQrSlug
        : null;
    final qrPrimaryColor = PairedAccount.sanitizeHexColor(
      decoded['primaryColor'],
    );

    // Always use our pinned backend URL (or explicit debug override in Settings)
    // instead of trusting an arbitrary URL from a scanned QR payload.
    final apiBaseUrl = AuthGuardApi.resolveBaseUrl(
      AuthGuardApi.defaultApiBaseUrl,
      override: widget.apiOverride,
    );

    if (enrollToken.isEmpty || secret.isEmpty) {
      throw AuthGuardApiException('Payload missing enroll_token or secret');
    }

    final deviceName = _deviceNameController.text.trim().isEmpty
        ? widget.defaultDeviceName
        : _deviceNameController.text.trim();

    final keyPair = await CryptoService.generateDeviceKeyPair();
    final totpCode = CryptoService.generateTotp(secret);
    final fcmToken = await FcmService.getToken();

    final completion = await AuthGuardApi.completeEnrollment(
      apiBaseUrl: apiBaseUrl,
      enrollToken: enrollToken,
      keyPair: keyPair,
      deviceName: deviceName,
      totpCode: totpCode,
      fcmToken: fcmToken,
    );

    final resolvedIssuerName = completion.issuerName ?? qrIssuerName ?? issuer;
    final resolvedTenantSlug = completion.tenantSlug ?? qrTenantSlug;
    final resolvedPrimaryColor = completion.primaryColor ?? qrPrimaryColor;

    return PairedAccount(
      id: completion.deviceId,
      account: accountName,
      issuer: resolvedIssuerName,
      secret: secret,
      apiBaseUrl: apiBaseUrl,
      deviceId: completion.deviceId,
      deviceName: deviceName,
      privateKeyD: keyPair.privateKeyD,
      publicKeyX: keyPair.publicKeyX,
      publicKeyY: keyPair.publicKeyY,
      pairedAt: DateTime.now(),
      pushCapable: true,
      issuerName: resolvedIssuerName,
      tenantSlug: resolvedTenantSlug,
      primaryColor: resolvedPrimaryColor,
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Scaffold(
      appBar: AppBar(
        title: const Text('Pair account'),
        bottom: TabBar(
          controller: _tabController,
          tabs: const [
            Tab(icon: Icon(Icons.qr_code_scanner_rounded), text: 'Scan QR'),
            Tab(icon: Icon(Icons.paste_rounded), text: 'Payload'),
            Tab(icon: Icon(Icons.key_rounded), text: 'Setup Key'),
          ],
        ),
      ),
      body: TabBarView(
        controller: _tabController,
        children: [
          Stack(
            children: [
              MobileScanner(
                onDetect: (capture) {
                  if (_scannedOnce || _processing) return;
                  final code = capture.barcodes.firstOrNull?.rawValue;
                  if (code != null && code.isNotEmpty) {
                    _scannedOnce = true;
                    _handleRawInput(code);
                  }
                },
              ),
              Center(
                child: IgnorePointer(
                  child: FractionallySizedBox(
                    widthFactor: 0.7,
                    heightFactor: 0.55,
                    child: DecoratedBox(
                      decoration: BoxDecoration(
                        border: Border.all(
                          color: theme.colorScheme.primary,
                          width: 2.5,
                        ),
                        borderRadius: BorderRadius.circular(26),
                      ),
                    ),
                  ),
                ),
              ),
              Align(
                alignment: Alignment.bottomCenter,
                child: Container(
                  width: double.infinity,
                  padding: const EdgeInsets.all(16),
                  color: Colors.black.withValues(alpha: 0.7),
                  child: Text(
                    _processing ? 'Pairing device with AuthGuard...' : 'Point camera at the AuthGuard V2 Pairing QR or TOTP QR',
                    textAlign: TextAlign.center,
                    style: const TextStyle(color: Colors.white),
                  ),
                ),
              ),
            ],
          ),
          SingleChildScrollView(
            padding: const EdgeInsets.all(20),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  'Paste the pairing data or authenticator link from your account settings.',
                  style: theme.textTheme.bodyMedium?.copyWith(
                    color: theme.colorScheme.onSurfaceVariant,
                  ),
                ),
                const SizedBox(height: 16),
                TextField(
                  controller: _deviceNameController,
                  decoration: const InputDecoration(
                    labelText: 'Device Name',
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 14),
                TextField(
                  controller: _payloadController,
                  maxLines: 6,
                  decoration: const InputDecoration(
                    labelText: 'Pairing JSON or otpauth:// URI',
                    hintText: '{"enroll_token": "...", "secret": "..."}',
                    border: OutlineInputBorder(),
                  ),
                ),
                if (_error != null) ...[
                  const SizedBox(height: 12),
                  Text(
                    _error!,
                    style: TextStyle(color: theme.colorScheme.error),
                  ),
                ],
                const SizedBox(height: 18),
                FilledButton.icon(
                  onPressed: _processing
                      ? null
                      : () => _handleRawInput(_payloadController.text),
                  icon: _processing
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : const Icon(Icons.link_rounded),
                  label: Text(_processing ? 'Pairing...' : 'Complete Pairing'),
                  style: FilledButton.styleFrom(
                    padding: const EdgeInsets.symmetric(vertical: 16),
                  ),
                ),
              ],
            ),
          ),
          SingleChildScrollView(
            padding: const EdgeInsets.all(20),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  'Enter the Base32 setup key provided by your service to generate offline TOTP codes.',
                  style: theme.textTheme.bodyMedium?.copyWith(
                    color: theme.colorScheme.onSurfaceVariant,
                  ),
                ),
                const SizedBox(height: 16),
                TextField(
                  controller: _manualIssuerController,
                  textInputAction: TextInputAction.next,
                  decoration: const InputDecoration(
                    labelText: 'Service / Issuer',
                    hintText: 'e.g. GitHub, AWS, Google',
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 14),
                TextField(
                  controller: _manualAccountController,
                  textInputAction: TextInputAction.next,
                  decoration: const InputDecoration(
                    labelText: 'Account',
                    hintText: 'e.g. you@example.com',
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 14),
                TextField(
                  controller: _manualSecretController,
                  textCapitalization: TextCapitalization.characters,
                  autocorrect: false,
                  enableSuggestions: false,
                  decoration: const InputDecoration(
                    labelText: 'Setup key (Base32)',
                    hintText: 'JBSWY3DPEHPK3PXP',
                    helperText: 'Spaces and hyphens are ignored automatically.',
                    border: OutlineInputBorder(),
                  ),
                ),
                if (_error != null) ...[
                  const SizedBox(height: 12),
                  Text(
                    _error!,
                    style: TextStyle(color: theme.colorScheme.error),
                  ),
                ],
                const SizedBox(height: 18),
                FilledButton.icon(
                  onPressed: _processing ? null : _handleManualEntry,
                  icon: const Icon(Icons.add_rounded),
                  label: const Text('Add account'),
                  style: FilledButton.styleFrom(
                    padding: const EdgeInsets.symmetric(vertical: 16),
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
