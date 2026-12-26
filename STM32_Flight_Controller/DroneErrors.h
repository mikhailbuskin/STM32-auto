#pragma once
#include <stdint.h>

// Array indices match the in-flight LED codes. Slot zero means no error.
enum DroneError : uint8_t {
  LOW_VOLTAGE = 1, LATE_LOOP, LEVEL_FAILED, NO_GPS, INVALID_HOVER,
  NO_TAKEOFF, TAKEOFF_RANGE, NO_RECEIVER, NO_IMU, NO_PRESSURE, NO_COMPASS,
  ERROR_COUNT
};

static bool errors[ERROR_COUNT] = {};
static uint8_t startup_led;

// Bits 1–7 of frame byte 16, before shifting to leave room for heading lock.
inline uint8_t live_errors() {
  return errors[NO_IMU] | (errors[NO_PRESSURE] << 1) | (errors[NO_COMPASS] << 2)
       | (errors[NO_GPS] << 3) | (errors[NO_RECEIVER] << 4)
       | (errors[LOW_VOLTAGE] << 5) | (errors[LATE_LOOP] << 6);
}

inline uint8_t priority_error(bool gps_requested) {
  if (startup_led) return startup_led;
  const uint8_t priority[] = {NO_IMU, NO_RECEIVER, LEVEL_FAILED, INVALID_HOVER,
                              NO_TAKEOFF, TAKEOFF_RANGE, LOW_VOLTAGE, NO_PRESSURE,
                              NO_COMPASS, LATE_LOOP};
  for (uint8_t code : priority) if (errors[code]) return code;
  return errors[NO_GPS] && gps_requested ? NO_GPS : 0;
}

// Byte 16 already carries the seven live faults. Byte 2 adds the other errors.
inline uint8_t extra_errors() {
  return 0x80 | errors[LEVEL_FAILED] | (errors[INVALID_HOVER] << 1)
       | (errors[NO_TAKEOFF] << 2) | (errors[TAKEOFF_RANGE] << 3)
       | (startup_led ? 0x10 : 0);
}
