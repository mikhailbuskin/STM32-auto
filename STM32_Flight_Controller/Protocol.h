#pragma once
#include <stdint.h>
#include <string.h>

// CRC-16/CCITT-FALSE, initial value 0xffff.
inline uint16_t crcUpdate(uint16_t crc, uint8_t value) {
  crc ^= uint16_t(value) << 8;
  for (int bit = 0; bit < 8; ++bit)
    crc = (crc << 1) ^ ((crc & 0x8000) ? 0x1021 : 0);
  return crc;
}

inline bool validWaypoint(const uint8_t *frame) {
  if (frame[0] != 'W' || frame[1] != 'P') return false;
  uint16_t crc = 0xffff;
  for (int i = 0; i < 10; ++i) crc = crcUpdate(crc, frame[i]);
  return crc == (frame[10] | (frame[11] << 8));
}
