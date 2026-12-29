package com.stm32.gateway

// CDC is a byte stream. Shift past invalid prefixes and keep partial frames between reads.
class PhotoParser {
    private val frame = ByteArray(16)
    private var size = 0

    fun accept(data: ByteArray, count: Int, capture: (Long) -> Unit) {
        for (i in 0 until count) {
            frame[size++] = data[i]
            if (size != 16) continue
            val id = decode()
            if (id != 0L) {
                size = 0
                capture(id)
            } else {
                frame.copyInto(frame, 0, 1, 16)
                size--
            }
        }
    }

    private fun decode(): Long {
        if (frame[0] != 80.toByte() || frame[1] != 72.toByte() || (6..13).any { frame[it] != 0.toByte() }) return 0
        var crc = 0xffff
        for (i in 0..13) {
            crc = crc xor ((frame[i].toInt() and 255) shl 8)
            repeat(8) { crc = ((crc shl 1) xor (if (crc and 32768 != 0) 0x1021 else 0)) and 65535 }
        }
        if (frame[14] != crc.toByte() || frame[15] != (crc shr 8).toByte()) return 0
        return (2..5).toList().foldRight(0L) { i, n -> (n shl 8) or (frame[i].toLong() and 255) }
    }
}
