package com.stm32.gateway

import android.Manifest
import android.app.PendingIntent
import android.content.*
import android.content.pm.PackageManager
import android.hardware.usb.UsbManager
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.stm32.gateway.ui.theme.STM32_GatewayTheme
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

class MainActivity : ComponentActivity() {
    private val prefs by lazy { getSharedPreferences("relay", MODE_PRIVATE) }
    private val usb by lazy { getSystemService(UsbManager::class.java) }
    private val usbAction = "com.stm32.gateway.USB_PERMISSION"
    private var message by mutableStateOf("")
    private val camera = registerForActivityResult(ActivityResultContracts.RequestPermission()) {
        if (it) startGateway() else message = "Camera permission required"
    }
    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (usb.controller()?.let { usb.hasPermission(it) } == true) startGateway()
            else message = "USB access denied or controller disconnected"
        }
    }

    private fun startGateway() {
        message = ""
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            camera.launch(Manifest.permission.CAMERA)
            return
        }
        val device = usb.controller()
        if (device != null && !usb.hasPermission(device)) {
            usb.requestPermission(device, PendingIntent.getBroadcast(this, 0,
                Intent(usbAction).setPackage(packageName), PendingIntent.FLAG_IMMUTABLE))
            return
        }
        startForegroundService(Intent(this, GatewayService::class.java))
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        ContextCompat.registerReceiver(this, receiver, IntentFilter(usbAction), ContextCompat.RECEIVER_NOT_EXPORTED)
        setContent {
            STM32_GatewayTheme {
                var url by remember { mutableStateOf(prefs.getString("url", "https://setmage.com/drone-camera")!!) }
                var token by remember { mutableStateOf(prefs.getString("token", "")!!) }
                Surface(Modifier.fillMaxSize()) {
                    Column(Modifier.safeDrawingPadding().verticalScroll(rememberScrollState()).padding(24.dp),
                        verticalArrangement = Arrangement.spacedBy(16.dp)) {
                        Text("Drone camera", style = MaterialTheme.typography.headlineMedium)
                        OutlinedTextField(url, { url = it.trim() }, label = { Text("Relay HTTPS URL") },
                            singleLine = true, enabled = !GatewayService.running)
                        OutlinedTextField(token, { token = it.trim() }, label = { Text("Camera token") },
                            singleLine = true, visualTransformation = PasswordVisualTransformation(),
                            enabled = !GatewayService.running)
                        Button(onClick = {
                            val origin = url.toHttpUrlOrNull()
                            if (origin?.isHttps != true || origin.query != null ||
                                origin.fragment != null || origin.username.isNotEmpty() || origin.password.isNotEmpty() ||
                                token.length < 32 || token.any { it.code !in 33..126 }) {
                                message = "Enter https://your-host and a token of at least 32 characters"
                            } else {
                                prefs.edit().putString("url", origin.toString().trimEnd('/'))
                                    .putString("token", token).apply()
                                startGateway()
                            }
                        }) { Text(if (GatewayService.running) "Reconnect USB" else "Start camera") }
                        if (GatewayService.running) OutlinedButton(onClick = {
                            stopService(Intent(this@MainActivity, GatewayService::class.java))
                        }) { Text("Stop camera") }
                        Text(message)
                        Text(GatewayService.cameraStatus)
                        Text(GatewayService.usbStatus)
                        Text(GatewayService.networkStatus)
                        Text(GatewayService.photoStatus)
                    }
                }
            }
        }
    }

    override fun onDestroy() {
        unregisterReceiver(receiver)
        super.onDestroy()
    }
}
