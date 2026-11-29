plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Номер збірки і сховище оновлень підставляє GitHub Actions: -PvCode=… -PvName=… -PupdateRepo=owner/repo
val vCode = (project.findProperty("vCode") as String?)?.toIntOrNull() ?: 1
val vName = (project.findProperty("vName") as String?) ?: "1.0.0"
val updateRepo = (project.findProperty("updateRepo") as String?) ?: ""
// Номер «рідної» частини (Kotlin): росте лише тоді, коли міняється сама оболонка — тоді плашка пропонує новий APK
val nativeRev = (project.findProperty("nativeRev") as String?)?.toIntOrNull() ?: 0

android {
    namespace = "ua.reis.nav"
    compileSdk = 34

    defaultConfig {
        applicationId = "ua.reis.nav"
        // (оболонка №11, п. 53) Android 9 і новіші: з Android 9 телефон перевіряє підпис схемою v3 — новий ключ програми
        // (ротація) діє, і APK, підписаний лише старим розкритим ключем, поверх «Рейсу» вже не стане. На Android 8 перекрити
        // старий ключ неможливо, тож його не підтримуємо (рішення Олексія 29.11).
        minSdk = 28
        targetSdk = 34
        versionCode = vCode
        versionName = vName
        buildConfigField("String", "UPDATE_REPO", "\"$updateRepo\"")
        buildConfigField("int", "NATIVE_REV", "$nativeRev")
    }
    buildFeatures { buildConfig = true }

    signingConfigs {
        // Один і той самий ключ у кожній збірці — інакше Android не поставить оновлення поверх старої версії.
        create("release") {
            storeFile = file("../keystore/reis.jks")
            storePassword = "reis-nav-2026"
            keyAlias = "reis"
            keyPassword = "reis-nav-2026"
        }
    }
    // (оболонка №11) Два варіанти застосунку.
    //  github — як досі: reis.apk з випусків GitHub, сам пропонує й ставить новий APK (src/github: дозвіл на встановлення,
    //           ApkProvider, installApk / apkInBrowser), підпис — нашим ключем.
    //  play   — для Google Play: магазин забороняє застосунку оновлювати самого себе, тож встановлення APK у ньому немає зовсім;
    //           оновлення інтерфейсу (web.zip, з підписом) лишається. Нашим ключем НЕ підписуємо — у магазин іде пакет,
    //           підписаний ключем завантаження з Play Console (його тут немає).
    // Підпис стоїть на варіанті, а не на типі збірки: підпис типу збірки (release) переважив би підпис варіанта.
    flavorDimensions += "store"
    productFlavors {
        create("github") {
            dimension = "store"
            signingConfig = signingConfigs.getByName("release")
            buildConfigField("boolean", "SELF_UPDATE", "true")
        }
        create("play") {
            dimension = "store"
            buildConfigField("boolean", "SELF_UPDATE", "false")
        }
    }
    buildTypes {
        release { isMinifyEnabled = false }
        debug { signingConfig = signingConfigs.getByName("release") }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    lint { abortOnError = false; checkReleaseBuilds = false }
    // рушій голосу (.so) — стиснутим у APK: менше качати; Android розпакує під час встановлення
    packaging { jniLibs { useLegacyPackaging = true } }
}
