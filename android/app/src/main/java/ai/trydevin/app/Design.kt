package ai.trydevin.app

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

internal object Space {
    val xs = 4.dp
    val sm = 8.dp
    val md = 12.dp
    val lg = 16.dp
    val xl = 24.dp
}

internal val ControlShape = RoundedCornerShape(10.dp)
internal val CodeFont = FontFamily(Font(R.font.ibm_plex_mono_medium, FontWeight.Medium))
internal val EyebrowStyle = TextStyle(
    fontFamily = CodeFont, fontWeight = FontWeight.Medium,
    fontSize = 11.sp, lineHeight = 16.sp, letterSpacing = 1.6.sp,
)

@OptIn(ExperimentalTextApi::class)
private val sans = FontFamily(
    listOf(FontWeight.Normal, FontWeight.Medium, FontWeight.SemiBold, FontWeight.Bold).map { weight ->
        Font(R.font.inter, weight, variationSettings = FontVariation.Settings(FontVariation.weight(weight.weight)))
    },
)

private fun type(size: Int, height: Int, weight: FontWeight = FontWeight.Normal, tracking: Double = 0.0) =
    TextStyle(fontFamily = sans, fontSize = size.sp, lineHeight = height.sp,
        fontWeight = weight, letterSpacing = tracking.sp)

private val typography = Typography(
    displayLarge = type(48, 52, FontWeight.SemiBold, -1.4),
    displayMedium = type(40, 44, FontWeight.SemiBold, -1.2),
    displaySmall = type(34, 38, FontWeight.SemiBold, -1.0),
    headlineLarge = type(32, 36, FontWeight.SemiBold, -0.9),
    headlineMedium = type(28, 34, FontWeight.SemiBold, -0.7),
    headlineSmall = type(23, 28, FontWeight.SemiBold, -0.4),
    titleLarge = type(20, 26, FontWeight.SemiBold, -0.3),
    titleMedium = type(17, 23, FontWeight.SemiBold, -0.2),
    titleSmall = type(15, 21, FontWeight.SemiBold),
    bodyLarge = type(16, 24),
    bodyMedium = type(15, 22),
    bodySmall = type(13, 19),
    labelLarge = type(14, 20, FontWeight.Medium).copy(fontFamily = CodeFont),
    labelMedium = type(12, 17, FontWeight.Medium),
    labelSmall = type(11, 16, FontWeight.Medium),
)

private val brand = Color(0xFF467BF7)
private val ink = Color(0xFF121212)
private val light = lightColorScheme(
    primary = brand, onPrimary = ink,
    primaryContainer = Color(0xFFE5EEFF), onPrimaryContainer = Color(0xFF153770),
    secondary = Color(0xFF5E5E5E), onSecondary = Color.White,
    secondaryContainer = Color(0xFFEEEEEE), onSecondaryContainer = Color(0xFF202020),
    tertiary = Color(0xFF2D60CF), onTertiary = Color.White,
    background = Color(0xFFFAFAFA), onBackground = Color(0xFF202020),
    surface = Color.White, onSurface = Color(0xFF202020),
    surfaceVariant = Color(0xFFF1F1F1), onSurfaceVariant = Color(0xFF5E5E5E),
    surfaceContainer = Color.White, surfaceContainerHigh = Color.White,
    surfaceContainerHighest = Color(0xFFE8E8E8),
    outline = Color(0xFF858585), outlineVariant = Color(0xFFDCDCDC),
    error = Color(0xFFB42318), onError = Color.White,
)
private val darkColors = darkColorScheme(
    primary = brand, onPrimary = ink,
    primaryContainer = Color(0xFF203865), onPrimaryContainer = Color(0xFFE5EEFF),
    secondary = Color(0xFF9B9B9B), onSecondary = ink,
    secondaryContainer = Color(0xFF262626), onSecondaryContainer = Color(0xFFF2F2F2),
    tertiary = Color(0xFF8EADFF), onTertiary = ink,
    background = ink, onBackground = Color(0xFFF2F2F2),
    surface = Color(0xFF161616), onSurface = Color(0xFFF2F2F2),
    surfaceVariant = Color(0xFF1A1A1A), onSurfaceVariant = Color(0xFF9B9B9B),
    surfaceContainer = Color(0xFF202020), surfaceContainerHigh = Color(0xFF202020),
    surfaceContainerHighest = Color(0xFF303030),
    outline = Color(0xFF767676), outlineVariant = Color(0xFF333333),
    error = Color(0xFFFF897C), onError = ink,
)

private val shapes = Shapes(
    extraSmall = RoundedCornerShape(6.dp),
    small = RoundedCornerShape(8.dp),
    medium = ControlShape,
    large = RoundedCornerShape(14.dp),
    extraLarge = RoundedCornerShape(18.dp),
)

@Composable
internal fun TryDevinTheme(dark: Boolean, content: @Composable () -> Unit) =
    MaterialTheme(colorScheme = tryDevinColors(dark), typography = typography, shapes = shapes, content = content)

internal fun tryDevinColors(dark: Boolean) = if (dark) darkColors else light
