plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

fun config(key: String, default: String) =
    providers.gradleProperty(key).orElse(default).get().let { "\"" + it.replace("\\", "\\\\").replace("\"", "\\\"") + "\"" }

android {
    namespace = "ai.trydevin.app"
    compileSdk = 36

    defaultConfig {
        applicationId = "ai.trydevin.app"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "1.0"
        buildConfigField("String", "CONVEX_URL", config("convexUrl", "https://intent-minnow-579.convex.cloud"))
        buildConfigField("String", "CLERK_PUBLISHABLE_KEY", config("clerkPublishableKey", "pk_live_Y2xlcmsudHJ5ZGV2aW4uYWkk"))
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
kotlin {
    jvmToolchain(17)
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2026.02.00"))
    implementation("androidx.activity:activity-compose:1.11.0")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.9.4")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("dev.convex:android-convexmobile:0.8.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.10.0")
    implementation("com.clerk:clerk-android-api:1.0.10")
    implementation("com.clerk:clerk-android-ui:1.0.10")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
    implementation("org.commonmark:commonmark:0.24.0")
    implementation("org.commonmark:commonmark-ext-autolink:0.24.0")
    testImplementation("junit:junit:4.13.2")
}
