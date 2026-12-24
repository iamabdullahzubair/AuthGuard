import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;

class AppUpdate {
  static const channel = MethodChannel('authguard/releases');
  static final manifest = Uri.https(
    'authguard.duckdns.org',
    '/downloads/version.json',
  );

  final int build;
  final String version;
  const AppUpdate(this.build, this.version);

  static AppUpdate? parse(String body, int installed) {
    final data = jsonDecode(body);
    if (data is! Map ||
        data['build'] is! int ||
        data['version'] is! String ||
        !RegExp(r'^\d+\.\d+\.\d+$').hasMatch(data['version']) ||
        data['build'] <= 0) {
      throw const FormatException('Invalid release metadata');
    }
    return data['build'] > installed
        ? AppUpdate(data['build'], data['version'])
        : null;
  }

  static Future<AppUpdate?> check() async {
    final installed = await channel.invokeMethod<int>('build');
    if (installed == null) throw StateError('Missing build number');
    final response = await http
        .get(manifest, headers: {'Cache-Control': 'no-cache'})
        .timeout(const Duration(seconds: 6));
    if (response.statusCode != 200) {
      throw StateError('Update service unavailable');
    }
    return parse(response.body, installed);
  }

  // Android opens the fixed portal URL. Metadata cannot supply a download URL.
  static Future<void> download() => channel.invokeMethod<void>('download');
}
