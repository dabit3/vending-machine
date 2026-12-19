plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

fun buildConfigString(value: String) = "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

fun devConfig(name: String): String =
    providers.environmentVariable(name).orNull?.trim()?.takeIf(String::isNotEmpty)
        ?: error("Set $name to build with -PtrydevinBackend=dev.")

val backend = providers.gradleProperty("trydevinBackend").orElse("prod").get()
require(backend in setOf("prod", "dev")) { "trydevinBackend must be prod or dev." }
val devBackend = backend == "dev"
val productionConvex = "https://intent-minnow-579.convex.cloud"
val convexUrl = if (devBackend) devConfig("NEXT_PUBLIC_CONVEX_URL") else
    providers.gradleProperty("convexUrl").orElse(productionConvex).get()
val clerkKey = if (devBackend) devConfig("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY") else
    providers.gradleProperty("clerkPublishableKey").orElse("pk_live_Y2xlcmsudHJ5ZGV2aW4uYWkk").get()
if (devBackend) {
    require(Regex("https://[a-z0-9-]+\\.convex\\.cloud/?").matches(convexUrl) &&
        convexUrl.trimEnd('/') != productionConvex) { "Use the development Convex deployment for trydevinBackend=dev." }
    require(clerkKey.startsWith("pk_test_")) { "Use a Clerk development publishable key for trydevinBackend=dev." }
}

android {
    namespace = "ai.trydevin.app"
    compileSdk = 36

    defaultConfig {
        applicationId = if (devBackend) "ai.trydevin.app.dev" else "ai.trydevin.app"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "1.0"
        buildConfigField("String", "CONVEX_URL", buildConfigString(convexUrl))
        buildConfigField("String", "CLERK_PUBLISHABLE_KEY", buildConfigString(clerkKey))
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
