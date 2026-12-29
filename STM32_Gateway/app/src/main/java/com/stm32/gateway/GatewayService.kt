package com.stm32.gateway

import android.app.*
import android.content.Intent
import android.content.pm.ServiceInfo
import android.hardware.camera2.CameraManager
import android.hardware.usb.UsbManager
import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.*
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.asRequestBody
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class GatewayService : Service() {
    companion object {
        var running by mutableStateOf(false)
        var cameraStatus by mutableStateOf("Camera stopped")
        var usbStatus by mutableStateOf("")
        var networkStatus by mutableStateOf("")
        var photoStatus by mutableStateOf("")
    }

    private val main = Handler(Looper.getMainLooper())
    private val client = OkHttpClient.Builder().pingInterval(12, TimeUnit.SECONDS)
        .callTimeout(240, TimeUnit.SECONDS).build()
    private val serial = Executors.newSingleThreadExecutor()
    private val disk = Executors.newSingleThreadExecutor()
    private val uploads = Executors.newSingleThreadScheduledExecutor()
    private val saving = mutableSetOf<Long>()
    private val prefs by lazy { getSharedPreferences("relay", MODE_PRIVATE) }
    private val directory by lazy { File(noBackupFilesDir, "photos").apply { mkdirs() } }
    private val origin by lazy { prefs.getString("url", "")!! }
    private val token by lazy { prefs.getString("token", "")!! }
    private lateinit var link: VideoLink
    private lateinit var rear: RearCamera
    @Volatile private var active = false

    private fun request(path: String) = Request.Builder().url(origin + path)
        .header("Authorization", "Bearer $token")

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val usb = getSystemService(UsbManager::class.java)
        val channel = NotificationChannel("camera", "Drone camera", NotificationManager.IMPORTANCE_LOW)
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        val notification = Notification.Builder(this, channel.id)
            .setContentTitle("Drone camera active").setSmallIcon(android.R.drawable.ic_menu_camera)
            .setContentIntent(PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java),
                PendingIntent.FLAG_IMMUTABLE)).setOngoing(true).build()
        var types = ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
        if (usb.controller()?.let { usb.hasPermission(it) } == true)
            types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
        startForeground(1, notification, types)
        if (active) return START_NOT_STICKY
        active = true
        running = true
        link = VideoLink(this, client, request("/pixel").build()) { id ->
            // The internet path can only retry a saved transfer, never trigger the camera.
            if (active && id in 1..0xffffffffL && File(directory, "$id.pending").isFile)
                uploads.execute { drainUploads(id) }
        }
        rear = RearCamera(getSystemService(CameraManager::class.java), link, ::save)
        rear.open()
        serial.execute {
            while (active) {
                try {
                    usb.readPhotos({ active }) { id ->
                        main.post {
                            if (!active || id in saving) return@post
                            when {
                                File(directory, "$id.jpg").exists() ->
                                    link.report(id, "Uploaded", stage = "download")
                                File(directory, "$id.pending").exists() -> {
                                    link.report(id, "Saved on Pixel · uploading", stage = "upload")
                                    uploads.execute { drainUploads(id) }
                                }
                                else -> rear.capture(id)
                            }
                        }
                    }
                } catch (e: Exception) { if (active) usbStatus = "USB · ${e.message}" }
                if (active) Thread.sleep(1000)
            }
        }
        // Recover pending files on startup and retry failed transfers while running.
        uploads.scheduleWithFixedDelay({ drainUploads() }, 0, 3, TimeUnit.SECONDS)
        return START_NOT_STICKY
    }

    private fun save(id: Long, bytes: ByteArray) {
        saving.add(id)
        disk.execute {
            val result = runCatching {
                val temp = File(directory, "$id.part")
                temp.writeBytes(bytes)
                check(temp.renameTo(File(directory, "$id.pending")))
            }
            main.post {
                saving.remove(id)
                if (active) {
                    if (result.isSuccess) {
                        link.report(id, "Saved on Pixel · uploading", stage = "upload")
                        uploads.execute { drainUploads(id) }
                    } else link.report(id, "Cannot save JPEG on Pixel", true)
                }
            }
        }
    }

    // Both new captures and retries use the same worker, so a file is sent only once at a time.
    private fun drainUploads(only: Long? = null) {
        val pending = if (only != null) listOf(File(directory, "$only.pending")).filter { it.isFile }
            else directory.listFiles()?.filter { it.extension == "pending" }
                ?.sortedByDescending { it.nameWithoutExtension.toLong() } ?: return
        if (pending.isEmpty() || !active) return
        main.post { if (active) link.prioritizePhotos(true) }
        try {
            // A rejected file must not permanently block other requests.
            for (file in pending) {
                if (!active) break
                val id = file.nameWithoutExtension.toLong()
                try {
                    val body = file.asRequestBody("image/jpeg".toMediaType())
                    val put = request("/photos/$id").put(body).build()
                    client.newCall(put).execute().use { check(it.isSuccessful) }
                    check(file.renameTo(File(directory, "$id.jpg")))
                    main.post { if (active) link.report(id, "Uploaded", stage = "download") }
                } catch (_: Exception) {
                    main.post {
                        if (active) link.report(id, "Upload failed · saved on Pixel", failed = true, stage = "upload")
                    }
                }
            }
        } finally {
            main.post { if (active) link.prioritizePhotos(false) }
        }
    }

    override fun onDestroy() {
        active = false
        serial.shutdown()
        disk.shutdown()
        uploads.shutdownNow()
        client.dispatcher.cancelAll()
        if (::rear.isInitialized) rear.close()
        if (::link.isInitialized) link.close()
        running = false
        cameraStatus = "Camera stopped"
        networkStatus = ""
        usbStatus = ""
        super.onDestroy()
    }
}
