package com.stm32.gateway

import org.junit.Assert.assertEquals
import org.junit.Test

class PhotoParserTest {
    @Test fun readsFragmentedAndCoalescedFramesAndRecoversAfterBadCrc() {
        val packet = byteArrayOf(80,72,-46,2,-106,73,0,0,0,0,0,0,0,0,88,109)
        val bad = packet.clone().apply { this[2] = 0 }
        val parser = PhotoParser()
        val ids = mutableListOf<Long>()
        for (chunk in listOf(bad + packet.take(7).toByteArray(), packet.drop(7).toByteArray() + packet)) {
            parser.accept(chunk, chunk.size) { ids.add(it) }
        }
        assertEquals(listOf(1234567890L, 1234567890L), ids)
    }
}
