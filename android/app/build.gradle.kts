import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

// Release signing: the keystore and its password from the environment (scripts/android-release.sh
// pulls them from the secrets source) or from local.properties, which is gitignored. Never in git.
val local = Properties().apply { rootProject.file("local.properties").takeIf { it.exists() }?.inputStream()?.use { load(it) } }
fun secret(name: String): String? = System.getenv(name)?.takeIf { it.isNotEmpty() } ?: local.getProperty(name)
val keystore = secret("ANDROID_KEYSTORE_FILE")

android {
    namespace = "ai.languid.android"
    compileSdk = 35

    defaultConfig {
        applicationId = "ai.languid.android"
        minSdk = 26
        targetSdk = 35
        versionCode = 12
        versionName = "0.3.9"
    }

    signingConfigs {
        if (keystore != null) create("release") {
            storeFile = file(keystore)
            storeType = "pkcs12"
            storePassword = secret("ANDROID_KEYSTORE_PASSWORD")
            keyAlias = "languid"
            keyPassword = secret("ANDROID_KEYSTORE_PASSWORD")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            // Unsigned without a keystore; scripts/android-release.sh refuses to publish that.
            signingConfig = signingConfigs.findByName("release")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        compose = true
    }
}

dependencies {
    val bom = platform("androidx.compose:compose-bom:2024.12.01")
    implementation(bom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("androidx.work:work-runtime-ktx:2.10.0")
    implementation("androidx.core:core-ktx:1.15.0")
    // UnifiedPush: push through the phone's distributor (ntfy and others), no Google services. 3.0.x is built with
    // Kotlin 2.0, as this app is; 3.1 and later need Kotlin 2.2.
    implementation("org.unifiedpush.android:connector:3.0.10")
    debugImplementation("androidx.compose.ui:ui-tooling")
}
