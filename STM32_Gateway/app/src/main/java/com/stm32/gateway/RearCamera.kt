package com.stm32.gateway

import android.annotation.SuppressLint
import android.graphics.ImageFormat
import android.graphics.SurfaceTexture
import android.util.Size
import android.hardware.camera2.*
import android.media.ImageReader
import android.os.Handler
import android.os.Looper

// All camera state and callbacks are serialized on the main looper. JPEG I/O runs separately.
class RearCamera(private val manager: CameraManager, private val link: VideoLink,
                 private val save: (Long, ByteArray) -> Unit) {
    private val handler = Handler(Looper.getMainLooper())
    private var device: CameraDevice? = null
    private var session: CameraCaptureSession? = null
    private var reader: ImageReader? = null
    private var jpegOrientation = 0
    private var capturing = 0L
    private var closed = false
    private val retry = Runnable { open() }
    private val timeout = Runnable { restart("Capture timed out") }

    @SuppressLint("MissingPermission")
    fun open() {
        if (closed) return
        GatewayService.cameraStatus = "Opening rear camera"
        try {
            val id = manager.cameraIdList.first {
                manager.getCameraCharacteristics(it)[CameraCharacteristics.LENS_FACING] == CameraCharacteristics.LENS_FACING_BACK
            }
            val characteristics = manager.getCameraCharacteristics(id)
            val map = characteristics[CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP]!!
            val previewSize = CameraGeometry.preview(
                map.getOutputSizes(SurfaceTexture::class.java).toList(), Size::getWidth, Size::getHeight
            )
            // Match the upright preview for the fixed Pixel mount, independent of UI rotation.
            jpegOrientation = checkNotNull(characteristics[CameraCharacteristics.SENSOR_ORIENTATION])
            val sizes = map.getOutputSizes(ImageFormat.JPEG).sortedByDescending { it.width.toLong() * it.height }
            val size = sizes.firstOrNull { it.width * it.height <= 13000000 } ?: sizes.first()
            manager.openCamera(id, object : CameraDevice.StateCallback() {
                override fun onOpened(camera: CameraDevice) {
                    if (closed) return camera.close()
                    device = camera
                    try {
                        val previewSurface = link.previewSurface(previewSize)
                        val output = ImageReader.newInstance(size.width, size.height, ImageFormat.JPEG, 2)
                        reader = output
                        output.setOnImageAvailableListener({ source ->
                            if (source !== reader) return@setOnImageAvailableListener
                            val bytes = source.acquireNextImage()?.use {
                                val buf = it.planes[0].buffer
                                ByteArray(buf.remaining()).also { result -> buf.get(result) }
                            } ?: return@setOnImageAvailableListener
                            val id = capturing
                            handler.removeCallbacks(timeout)
                            capturing = 0
                            if (id != 0L) save(id, bytes)
                        }, handler)
                        @Suppress("DEPRECATION")
                        camera.createCaptureSession(listOf(previewSurface, output.surface),
                            object : CameraCaptureSession.StateCallback() {
                                override fun onConfigured(s: CameraCaptureSession) {
                                    if (camera !== device) return s.close()
                                    try {
                                        val preview = camera.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW)
                                        preview.addTarget(previewSurface)
                                        s.setRepeatingRequest(preview.build(), null, handler)
                                        session = s
                                        GatewayService.cameraStatus = "Rear camera · $previewSize video · $size JPEG"
                                    } catch (_: Exception) { restart("Preview failed") }
                                }
                                override fun onConfigureFailed(s: CameraCaptureSession) {
                                    if (camera === device) restart("Unsupported camera session")
                                }
                            }, handler)
                    } catch (_: Exception) { restart("Camera setup failed") }
                }
                override fun onDisconnected(camera: CameraDevice) {
                    camera.close()
                    if (device == null || camera === device) restart("Camera disconnected")
                }
                override fun onError(camera: CameraDevice, error: Int) {
                    camera.close()
                    if (device == null || camera === device) restart("Camera unavailable ($error)")
                }
            }, handler)
        } catch (_: Exception) { restart("Cannot open rear camera") }
    }

    fun capture(id: Long) {
        if (id == capturing) return
        if (session == null || capturing != 0L) return link.report(id, "Camera busy or unavailable", true)
        capturing = id
        try {
            val still = device!!.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE)
            still.addTarget(reader!!.surface)
            still.set(CaptureRequest.JPEG_ORIENTATION, jpegOrientation)
            still.set(CaptureRequest.JPEG_QUALITY, 98.toByte())
            link.report(id, "Taking photo…")
            session!!.capture(still.build(), null, handler)
            handler.postDelayed(timeout, 8000)
        } catch (_: Exception) { restart("Capture failed") }
    }

    private fun restart(reason: String) {
        handler.removeCallbacks(retry)
        handler.removeCallbacks(timeout)
        session?.close()
        session = null
        device?.close()
        device = null
        reader?.close()
        reader = null
        if (!closed) {
            if (capturing != 0L) link.report(capturing, reason, true)
            capturing = 0
            GatewayService.cameraStatus = "$reason · retrying"
            handler.postDelayed(retry, 3000)
        }
    }

    fun close() {
        closed = true
        restart("Stopped")
    }
}
