import 'dart:async';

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
          localizedReason: 'Confirm your identity to approve this sign-in',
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

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final expired = _secondsLeft == 0;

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
                  color: theme.colorScheme.primary.withValues(alpha: 0.15),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Icon(
                  Icons.verified_user_rounded,
                  color: theme.colorScheme.primary,
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Review sign-in',
                      style: theme.textTheme.titleMedium?.copyWith(
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    Text(
                      '${widget.account.issuer} · ${widget.account.account}',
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
                : theme.colorScheme.primary,
          ),
          const SizedBox(height: 18),
          if (widget.challenge.hasContext) ...[
            _SignInContextCard(challenge: widget.challenge),
            const SizedBox(height: 16),
          ],
          Text(
            expired ? 'Request expired. Start a new sign-in to try again.' : 'Choose the matching number only if you started this sign-in.',
            style: theme.textTheme.bodyMedium,
          ),
          const SizedBox(height: 14),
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
              label: const Text('Deny Sign-In'),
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
        color: theme.colorScheme.surfaceContainerHighest.withValues(alpha: 0.55),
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
