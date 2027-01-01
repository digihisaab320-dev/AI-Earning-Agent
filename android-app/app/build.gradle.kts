plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}
android {
    namespace = "com.myearning.ai"
    compileSdk = 35
    defaultConfig {
        applicationId = "com.digihisaab.aiearningagent"
        minSdk = 26
        targetSdk = 35
        versionCode = 35
        versionName = "0.10.25"
        buildConfigField("String", "AGENT_WORKER_URL", "\"https://myearning-ai-backend-staging.digitalhisaab-app.workers.dev\"")
        buildConfigField("String", "TRADING_WORKER_URL", "\"https://myearning-trading-staging.digitalhisaab-app.workers.dev\"")
        buildConfigField("boolean", "TRADING_STAGING", "true")
    }
    signingConfigs {
        create("release") {
            val keystorePath = System.getenv("MYEARNING_KEYSTORE_PATH")
            if (!keystorePath.isNullOrBlank()) {
                storeFile = file(keystorePath)
                storePassword = System.getenv("MYEARNING_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("MYEARNING_KEY_ALIAS")
                keyPassword = System.getenv("MYEARNING_KEY_PASSWORD")
            }
        }
    }
    buildTypes {
        getByName("debug") {
            // Keep staging QA installable beside the permanent production app.
            applicationIdSuffix = ".stagingqa"
            versionNameSuffix = "-staging-qa"
        }
        getByName("release") {
            buildConfigField("String", "AGENT_WORKER_URL", "\"https://myearning-ai-backend.digitalhisaab-app.workers.dev\"")
            buildConfigField("String", "TRADING_WORKER_URL", "\"https://myearning-trading-backend.digitalhisaab-app.workers.dev\"")
            buildConfigField("boolean", "TRADING_STAGING", "false")
            signingConfig = signingConfigs.getByName("release")
            isMinifyEnabled = false
        }
    }
    buildFeatures { compose = true; buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}
dependencies {
    implementation(platform("androidx.compose:compose-bom:2024.12.01"))
    implementation("androidx.activity:activity-compose:1.10.0")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.media3:media3-common:1.9.0")
    implementation("androidx.media3:media3-effect:1.9.0")
    implementation("androidx.media3:media3-transformer:1.9.0")
    implementation("androidx.work:work-runtime-ktx:2.10.0")
    debugImplementation("androidx.compose.ui:ui-tooling")
    testImplementation("junit:junit:4.13.2")
}