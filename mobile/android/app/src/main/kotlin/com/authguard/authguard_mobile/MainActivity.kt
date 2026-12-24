package com.authguard.authguard_mobile

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.WindowManager
import io.flutter.embedding.android.FlutterFragmentActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterFragmentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Block screenshots, screen recording, and recent-apps previews of TOTP codes.
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "authguard/releases")
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "build" -> {
                        @Suppress("DEPRECATION")
                        val info = packageManager.getPackageInfo(packageName, 0)
                        @Suppress("DEPRECATION")
                        result.success(info.versionCode)
                    }
                    "download" -> {
                        val link = Uri.parse("https://authguard.duckdns.org/downloads/authguard.apk")
                        try {
                            startActivity(Intent(Intent.ACTION_VIEW, link))
                            result.success(null)
                        } catch (_: android.content.ActivityNotFoundException) {
                            result.error("NO_BROWSER", "No browser installed", null)
                        }
                    }
                    else -> result.notImplemented()
                }
            }
    }
}
