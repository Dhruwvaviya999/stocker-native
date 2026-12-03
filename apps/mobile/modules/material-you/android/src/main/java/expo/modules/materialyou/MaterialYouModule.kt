package expo.modules.materialyou

import android.os.Build
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Reads the phone's Material You accent: the colour Android derives from the
 * wallpaper and hands to every app that opts into dynamic colour.
 *
 * `system_accent1_500` is the seed of that palette (Android 12 and newer). The
 * JS side builds the rest of the scheme from it, so this module stays a single
 * synchronous read with no listeners to leak.
 */
class MaterialYouModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MaterialYou")

    // "#RRGGBB", or null below Android 12 where there is no wallpaper palette.
    Function("getSystemAccent") {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
        return@Function null
      }
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      val argb = context.getColor(android.R.color.system_accent1_500)
      String.format("#%06X", 0xFFFFFF and argb)
    }
  }
}
