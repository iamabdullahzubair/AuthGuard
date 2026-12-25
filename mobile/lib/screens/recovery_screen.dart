import 'package:material_ui/material_ui.dart';

import '../services/storage_service.dart';

class RecoveryScreen extends StatefulWidget {
  final StorageService storage;
  const RecoveryScreen({super.key, required this.storage});
  @override
  State<RecoveryScreen> createState() => _RecoveryScreenState();
}

class _RecoveryScreenState extends State<RecoveryScreen> {
  late Future<List<RecoveryArchive>> archives = widget.storage
      .recoveryArchives();
  bool busy = false;

  Future<void> run(Future<String> Function() action) async {
    if (busy) return;
    setState(() => busy = true);
    String message;
    try {
      message = await action();
    } catch (_) {
      message = 'Could not update secure storage. Please retry.';
    }
    if (!mounted) return;
    setState(() {
      archives = widget.storage.recoveryArchives();
      busy = false;
    });
    ScaffoldMessenger.of(context)
        .showSnackBar(SnackBar(content: Text(message)));
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Account recovery')),
    body: FutureBuilder<List<RecoveryArchive>>(
      future: archives,
      builder: (context, snapshot) {
        if (snapshot.hasError) {
          return Center(
            child: TextButton(
              onPressed: () =>
                  setState(() => archives = widget.storage.recoveryArchives()),
              child: const Text('Storage unavailable. Retry'),
            ),
          );
        }
        if (!snapshot.hasData) {
          return const Center(child: CircularProgressIndicator());
        }
        if (snapshot.data!.isEmpty) {
          return const Center(
            child: Text('No recovery copies on this device.'),
          );
        }
        return ListView(
          padding: const EdgeInsets.all(16),
          children: [
            const Text(
              'Restore missing accounts from secure copies on this device. Existing accounts stay unchanged. For unreadable entries, use an encrypted backup in Settings or pair again.',
            ),
            for (final archive in snapshot.data!)
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        '${MaterialLocalizations.of(context).formatMediumDate(archive.date)} ${TimeOfDay.fromDateTime(archive.date).format(context)}',
                        style: Theme.of(context).textTheme.titleMedium,
                      ),
                      Text(
                        '${archive.existing} already saved, ${archive.unreadable} unreadable or duplicate',
                      ),
                      for (final item in archive.available)
                        ListTile(
                          contentPadding: EdgeInsets.zero,
                          title: Text(item.account),
                          subtitle: Text(item.issuer),
                          trailing: TextButton(
                            onPressed: busy
                                ? null
                                : () => run(() async {
                                    final count = await widget.storage
                                        .restoreAccounts([item]);
                                    return count == 1
                                        ? 'Account restored.'
                                        : 'Already saved.';
                                  }),
                            child: const Text('Restore'),
                          ),
                        ),
                      if (archive.reviewed)
                        const Text('Reviewed')
                      else
                        TextButton(
                          onPressed: busy
                              ? null
                              : () => run(() async {
                                  await widget.storage.markReviewed(
                                    archive.key,
                                  );
                                  return 'Reminder cleared. The secure copy is still available.';
                                }),
                          child: const Text('Mark reviewed'),
                        ),
                    ],
                  ),
                ),
              ),
          ],
        );
      },
    ),
  );
}
