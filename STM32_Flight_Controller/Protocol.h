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

// WA, signed latitude and longitude, command ID, altitude in dm (0 = hold), CRC (little-endian).
constexpr unsigned waypointBytes = 16;
constexpr unsigned waypointBits = waypointBytes * 10; // 8N1

inline bool validWaypoint(const uint8_t *frame) {
  if (frame[0] != 'W' || frame[1] != 'A') return false;
  uint16_t crc = 0xffff;
  for (int i = 0; i < 14; ++i) crc = crcUpdate(crc, frame[i]);
  const uint16_t dm = frame[12] | (frame[13] << 8);
  return (dm == 0 || (dm >= 10 && dm <= 1200)) && crc == (frame[14] | (frame[15] << 8));
}

// PH, nonzero little-endian request ID, eight reserved bytes, CRC.
inline bool validPhoto(const uint8_t *frame) {
  if (frame[0] != 'P' || frame[1] != 'H' ||
      !(frame[2] | frame[3] | frame[4] | frame[5])) return false;
  for (int i = 6; i < 14; i++) if (frame[i]) return false;
  uint16_t crc = 0xffff;
  for (int i = 0; i < 14; i++) crc = crcUpdate(crc, frame[i]);
  return crc == (frame[14] | (frame[15] << 8));
}
