package com.stm32.gateway

import android.hardware.usb.*

private fun UsbDevice.interfaces() = (0 until interfaceCount).map { getInterface(it) }
fun UsbManager.controller() = deviceList.values.firstOrNull { device ->
    device.interfaces().any { it.interfaceClass == UsbConstants.USB_CLASS_CDC_DATA } &&
        device.interfaces().any { it.interfaceClass == UsbConstants.USB_CLASS_COMM && it.interfaceSubclass == 2 }
}

fun UsbManager.readPhotos(active: () -> Boolean, capture: (Long) -> Unit) {
    val device = controller() ?: error("Connect STM32")
    check(hasPermission(device)) { "Tap Reconnect USB" }
    val control = device.interfaces().first { it.interfaceClass == UsbConstants.USB_CLASS_COMM }
    val data = device.interfaces().first { it.interfaceClass == UsbConstants.USB_CLASS_CDC_DATA }
    val input = (0 until data.endpointCount).map { data.getEndpoint(it) }.first {
        it.direction == UsbConstants.USB_DIR_IN && it.type == UsbConstants.USB_ENDPOINT_XFER_BULK
    }
    val port = checkNotNull(openDevice(device))
    try {
        check(port.claimInterface(control, true) && port.claimInterface(data, true))
        val line = byteArrayOf(0, -62, 1, 0, 0, 0, 8) // 115200 8N1
        check(port.controlTransfer(0x21, 0x20, 0, control.id, line, line.size, 500) == line.size)
        check(port.controlTransfer(0x21, 0x22, 3, control.id, null, 0, 500) >= 0)
        val parser = PhotoParser()
        val bytes = ByteArray(input.maxPacketSize)
        GatewayService.usbStatus = "STM32 connected"
        while (active() && deviceList[device.deviceName] == device) {
            val count = port.bulkTransfer(input, bytes, bytes.size, 500)
            if (count > 0) parser.accept(bytes, count, capture)
            else Thread.sleep(25)
        }
    } finally { port.close() }
}
