package com.stm32.gateway

import org.junit.Assert.*
import org.junit.Test

class CameraGeometryTest {
    private fun choose(vararg sizes: Pair<Int, Int>) =
        CameraGeometry.preview(sizes.toList(), { it.first }, { it.second })

    @Test fun prefersSupported720p() {
        assertEquals(1280 to 720, choose(1920 to 1080, 1280 to 720, 640 to 480))
    }

    @Test fun keepsNativeDimensionsWithout720p() {
        assertEquals(960 to 540, choose(960 to 540, 1920 to 1080))
        assertEquals(1024 to 768, choose(640 to 480, 1024 to 768))
    }

    @Test fun onlyQuarterTurnsSwapDimensionsEvenWithCropAndFlip() {
        assertFalse(CameraGeometry.swapsAxes(1f, 0f))
        assertFalse(CameraGeometry.swapsAxes(-0.98f, 0f))
        assertTrue(CameraGeometry.swapsAxes(0f, 1f))
        assertTrue(CameraGeometry.swapsAxes(0.000001f, -0.97f))
    }
}
