package com.stm32.gateway

import kotlin.math.abs

internal object CameraGeometry {
    // Prefer a native 720p stream. If unavailable, keep both dimensions of the
    // closest supported 16:9 format, or the closest pixel count on other sensors.
    fun <T> preview(sizes: List<T>, width: (T) -> Int, height: (T) -> Int): T {
        return sizes.minWith(compareBy<T>(
            { width(it) * 9 != height(it) * 16 },
            { abs(width(it).toLong() * height(it) - 1280L * 720) }
        ))
    }

    // Camera2's texture matrix already includes the display transform. Its
    // first column is the direction of the output x-axis in texture space.
    fun swapsAxes(scaleX: Float, skewY: Float) = abs(skewY) > abs(scaleX)
}
