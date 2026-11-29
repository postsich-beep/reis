package ua.reis.nav

/**
 * (оболонка №11) Варіант «play» (Google Play): той самий місток, але без установлення APK — немає installApk / apkInBrowser,
 * дозволу REQUEST_INSTALL_PACKAGES і ApkProvider; info() віддає inst:false, checkUpdate новий APK не пропонує.
 * Оновлення інтерфейсу (web.zip із перевіркою підпису) лишається — його Google Play дозволяє (код у WebView).
 */
class AppBridge(act: MainActivity) : Bridge(act)
