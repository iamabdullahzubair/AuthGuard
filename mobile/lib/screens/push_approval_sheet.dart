import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:local_auth/local_auth.dart';

import '../models/paired_account.dart';
import '../services/authguard_api.dart';

class PushApprovalSheet extends StatefulWidget {
  final PairedAccount account;
  final PendingLoginChallenge challenge;
  final bool requireBiometric;

  const PushApprovalSheet({
    super.key,
    required this.account,
    required this.challenge,
    required this.requireBiometric,
  });

  @override
  State<PushApprovalSheet> createState() => _PushApprovalSheetState();
}

class _PushApprovalSheetState extends State<PushApprovalSheet> {
  final LocalAuthentication _localAuth = LocalAuthentication();
  final TextEditingController _numberController = TextEditingController();
  final _entryFocus = FocusNode();
  bool _submitting = false;
  String? _error;
  late Timer _timer;
  int _secondsLeft = 0;

  @override
  void initState() {
    super.initState();
    _updateRemaining();
    _timer = Timer.periodic(const Duration(seconds: 1), (_) {
      _updateRemaining();
    });
  }

  void _updateRemaining() {
    final diff = widget.challenge.expiresAt
        .difference(DateTime.now())
        .inSeconds;
    if (!mounted) return;
    setState(() => _secondsLeft = diff > 0 ? diff : 0);
  }

  @override
  void dispose() {
    _timer.cancel();
    _entryFocus.dispose();
    _numberController.dispose();
    super.dispose();
  }

  Future<void> _submit({
    required String decision,
    required int chosenNumber,
  }) async {
    if (_submitting) return;
    setState(() {
      _submitting = true;
      _error = null;
    });

    try {
      if (decision == 'approved' && widget.requireBiometric) {
        final canCheck =
            await _localAuth.canCheckBiometrics ||
            await _localAuth.isDeviceSupported();
        if (!canCheck) {
          if (!mounted) return;
          setState(() {
            _submitting = false;
            _error = 'Biometric or device lock is unavailable. Enable device security to approve.';
          });
          return;
        }
        final ok = await _localAuth.authenticate(
          localizedReason: widget.challenge.isTest
              ? 'No actual sign-in will occur. Confirm to approve this test push.'
              : 'Confirm your identity to approve this sign-in',
        );
        if (!ok) {
          if (!mounted) return;
          setState(() {
            _submitting = false;
            _error = 'Biometric verification cancelled';
          });
          return;
        }
      }

      if (!mounted) return;
      if (!widget.challenge.expiresAt.isAfter(DateTime.now())) {
        setState(() {
          _submitting = false;
          _secondsLeft = 0;
        });
        return;
      }
      final result = await AuthGuardApi.respondToPushLogin(
        account: widget.account,
        challenge: widget.challenge,
        decision: decision,
        chosenNumber: chosenNumber,
      );

      if (!mounted) return;
      Navigator.of(context).pop(result);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _error = e.toString();
      });
    }
  }

  Color? _parseBrandColor(String? hex) {
    final safe = PairedAccount.sanitizeHexColor(hex);
    if (safe == null) return null;
    final value = int.tryParse(safe.substring(1), radix: 16);
    if (value == null) return null;
    return Color(0xFF000000 | value);
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final isTest = widget.challenge.isTest;
    final brandColor = _parseBrandColor(widget.account.primaryColor);
    final accentColor = brandColor ?? theme.colorScheme.primary;
    final expired = _secondsLeft == 0;
    final digits = _numberController.text;
    final number = int.tryParse(digits);
    final valid =
        digits.length == 2 && number != null && number >= 10 && number <= 99;
    final isDark = theme.brightness == Brightness.dark;
    final testBadgeBg = Colors.amber.withValues(alpha: isDark ? 0.18 : 0.14);
    final testBadgeBorder = Colors.amber.withValues(alpha: isDark ? 0.45 : 0.55);
    final testBadgeFg = isDark ? Colors.amber.shade200 : Colors.amber.shade900;

    return SingleChildScrollView(
      padding: EdgeInsets.only(
        left: 20,
        right: 20,
        top: 20,
        bottom: MediaQuery.of(context).viewInsets.bottom + 24,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Container(
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(
                  color: accentColor.withValues(alpha: 0.15),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Icon(
                  Icons.verified_user_rounded,
                  color: accentColor,
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Wrap(
                      spacing: 8,
                      runSpacing: 4,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        Text(
                          isTest ? 'Test verification' : 'Review sign-in',
                          style: theme.textTheme.titleMedium?.copyWith(
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        if (isTest)
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 7,
                              vertical: 2,
                            ),
                            decoration: BoxDecoration(
                              color: testBadgeBg,
                              borderRadius: BorderRadius.circular(999),
                              border: Border.all(color: testBadgeBorder),
                            ),
                            child: Text(
                              'TEST PUSH',
                              style: theme.textTheme.labelSmall?.copyWith(
                                color: testBadgeFg,
                                fontWeight: FontWeight.w700,
                                letterSpacing: 0.4,
                              ),
                            ),
                          ),
                      ],
                    ),
                    Text(
                      widget.account.displaySlug != null
                          ? '${widget.account.displayIssuer} (@${widget.account.displaySlug}) · ${widget.account.account}'
                          : '${widget.account.displayIssuer} · ${widget.account.account}',
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: theme.colorScheme.onSurfaceVariant,
                      ),
                    ),
                  ],
                ),
              ),
              Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: 10,
                  vertical: 6,
                ),
                decoration: BoxDecoration(
                  color: expired
                      ? theme.colorScheme.errorContainer
                      : theme.colorScheme.surfaceContainerHighest,
                  borderRadius: BorderRadius.circular(20),
                ),
                child: Text(
                  expired ? 'Expired' : '${_secondsLeft}s',
                  style: theme.textTheme.labelMedium?.copyWith(
                    fontWeight: FontWeight.w600,
                    color: expired ? theme.colorScheme.onErrorContainer : null,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 18),
          LinearProgressIndicator(
            value: (_secondsLeft / 60).clamp(0.0, 1.0),
            color: _secondsLeft < 10
                ? theme.colorScheme.error
                : accentColor,
          ),
          const SizedBox(height: 18),
          if (widget.challenge.hasContext) ...[
            _SignInContextCard(challenge: widget.challenge),
            const SizedBox(height: 16),
          ],
          Text(
            expired
                ? isTest
                      ? 'Test request expired. Send another test push to try again.'
                      : 'Request expired. Start a new sign-in to try again.'
                : widget.challenge.isNumberEntry
                ? isTest
                      ? 'Type the 2-digit number shown on the test prompt.'
                      : 'Type the 2-digit number shown on the sign-in screen to approve.'
                : isTest
                ? 'Choose the matching number to verify push delivery.'
                : 'Choose the matching number only if you started this sign-in.',
            style: theme.textTheme.bodyMedium,
          ),
          if (isTest && !expired) ...[
            const SizedBox(height: 6),
            Text(
              'No actual sign-in will occur',
              style: theme.textTheme.bodySmall?.copyWith(
                color: theme.colorScheme.onSurfaceVariant,
              ),
            ),
          ],
          const SizedBox(height: 14),
          if (widget.challenge.isNumberEntry) ...[
            if (!expired && !isTest)
              const Text(
                'Only approve if you started this sign-in. A wrong number denies the request.',
              ),
            const SizedBox(height: 12),
            Center(
              child: SizedBox(
                width: 136,
                height: 64,
                child: Stack(
                  fit: StackFit.expand,
                  children: [
                    TextField(
                      controller: _numberController,
                      focusNode: _entryFocus,
                      enabled: !_submitting && !expired,
                      keyboardType: TextInputType.number,
                      textInputAction: TextInputAction.done,
                      textAlign: TextAlign.center,
                      maxLength: 2,
                      showCursor: false,
                      enableInteractiveSelection: false,
                      style: const TextStyle(color: Colors.transparent),
                      inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                      decoration: const InputDecoration(
                        border: InputBorder.none,
                        counterText: '',
                        semanticCounterText: 'Two-digit sign-in number',
                      ),
                      onChanged: (_) => setState(() => _error = null),
                      onTap: () => _numberController.selection =
                          TextSelection.collapsed(offset: digits.length),
                    ),
                    IgnorePointer(
                      child: ExcludeSemantics(
                        child: ListenableBuilder(
                          listenable: _entryFocus,
                          builder: (context, _) => Row(
                            mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                            children: [
                              for (int i = 0; i < 2; i++)
                                Container(
                                  width: 54,
                                  height: 60,
                                  alignment: Alignment.center,
                                  decoration: BoxDecoration(
                                    borderRadius: BorderRadius.circular(12),
                                    border: Border.all(
                                      width: 2,
                                      color:
                                          _entryFocus.hasFocus &&
                                              i == digits.length.clamp(0, 1)
                                          ? theme.colorScheme.primary
                                          : theme.colorScheme.outline,
                                    ),
                                  ),
                                  child: Text(
                                    i < digits.length ? digits[i] : '',
                                    style: theme.textTheme.headlineSmall,
                                  ),
                                ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
            if (!expired && digits.length == 2 && !valid)
              Text(
                'Enter a number from 10 to 99.',
                textAlign: TextAlign.center,
                style: TextStyle(color: theme.colorScheme.error),
              ),
            const SizedBox(height: 12),
            FilledButton.icon(
              onPressed: _submitting || expired || !valid
                  ? null
                  : () {
                      _entryFocus.unfocus();
                      _submit(decision: 'approved', chosenNumber: number);
                    },
              icon: const Icon(Icons.check_rounded),
              label: Text(isTest ? 'Approve Test' : 'Approve Sign-In'),
              style: FilledButton.styleFrom(
                padding: const EdgeInsets.symmetric(vertical: 14),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(12),
                ),
              ),
            ),
          ] else
            Row(
              children: widget.challenge.options.map((numOption) {
                return Expanded(
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 4),
                    child: FilledButton.tonal(
                      onPressed: (_submitting || expired)
                          ? null
                          : () => _submit(
                              decision: 'approved',
                              chosenNumber: numOption,
                            ),
                      style: FilledButton.styleFrom(
                        padding: const EdgeInsets.symmetric(vertical: 18),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(14),
                        ),
                      ),
                      child: Text(
                        numOption.toString().padLeft(2, '0'),
                        style: theme.textTheme.headlineSmall?.copyWith(
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                    ),
                  ),
                );
              }).toList(),
            ),
          if (_error != null) ...[
            const SizedBox(height: 12),
            Text(
              _error!,
              style: TextStyle(color: theme.colorScheme.error, fontSize: 13),
              textAlign: TextAlign.center,
            ),
          ],
          const SizedBox(height: 16),
          if (expired)
            FilledButton(
              onPressed: () => Navigator.of(context).pop(),
              child: const Text('Close'),
            )
          else
            OutlinedButton.icon(
              onPressed: _submitting
                  ? null
                  : () => _submit(
                      decision: 'denied',
                      chosenNumber: widget.challenge.options.isNotEmpty
                          ? widget.challenge.options.first
                          : 0,
                    ),
              icon: const Icon(Icons.close_rounded),
              label: Text(isTest ? 'Deny Test' : 'Deny Sign-In'),
              style: OutlinedButton.styleFrom(
                foregroundColor: theme.colorScheme.error,
                padding: const EdgeInsets.symmetric(vertical: 14),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(12),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _SignInContextCard extends StatelessWidget {
  final PendingLoginChallenge challenge;

  const _SignInContextCard({required this.challenge});

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final rows = <({IconData icon, String label, String value})>[
      if (challenge.deviceSummary != null)
        (
          icon: Icons.devices_rounded,
          label: 'Device',
          value: challenge.deviceSummary!,
        ),
      if (challenge.ipAddress != null && challenge.ipAddress!.isNotEmpty)
        (
          icon: Icons.public_rounded,
          label: 'IP address',
          value: challenge.ipAddress!,
        ),
      if (challenge.location != null && challenge.location!.isNotEmpty)
        (
          icon: Icons.location_on_outlined,
          label: 'Location',
          value: challenge.location!,
        ),
    ];

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      decoration: BoxDecoration(
        color: theme.colorScheme.surfaceContainerHighest.withValues(
          alpha: 0.55,
        ),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(
          color: theme.colorScheme.outlineVariant.withValues(alpha: 0.6),
        ),
      ),
      child: Column(
        children: [
          for (var i = 0; i < rows.length; i++) ...[
            if (i > 0) const SizedBox(height: 8),
            Row(
              children: [
                Icon(
                  rows[i].icon,
                  size: 16,
                  color: theme.colorScheme.onSurfaceVariant,
                ),
                const SizedBox(width: 10),
                Text(
                  rows[i].label,
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: theme.colorScheme.onSurfaceVariant,
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(
                    rows[i].value,
                    textAlign: TextAlign.end,
                    overflow: TextOverflow.ellipsis,
                    style: theme.textTheme.bodySmall?.copyWith(
                      fontWeight: FontWeight.w600,
                      color: theme.colorScheme.onSurface,
                    ),
                  ),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}
