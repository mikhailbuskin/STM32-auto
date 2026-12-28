#pragma once
#include <stdint.h>
#include "DroneErrors.h"

enum FlightMode : uint8_t { NO_FLIGHT, LEVEL, ALTITUDE, POSITION, RETURN_HOME };

inline uint8_t requested_mode(int pulse) {
  if (pulse < 1200 || pulse >= 2100) return LEVEL;
  if (pulse < 1600) return ALTITUDE;
  return pulse < 1950 ? POSITION : RETURN_HOME;
}

// Drop assistance immediately. Require continuous healthy status before
// restoring it so an intermittent sensor cannot repeatedly change modes.
constexpr uint32_t recovery_ms = 2000;

struct RecoveryGate {
  bool blocked = false, timing = false;
  uint32_t since = 0;

  bool ready(bool failed, bool airborne, uint32_t now) {
    if (!airborne || failed) {
      blocked = airborne && failed;
      timing = false;
    } else if (blocked) {
      if (!timing) {
        timing = true;
        since = now;
      }
      if (uint32_t(now - since) >= recovery_ms) blocked = false;
    }
    return !failed && !blocked;
  }
};

struct ModeSelector {
  bool lost = false;
  uint8_t requested = NO_FLIGHT;
  RecoveryGate altitude, navigation;

  uint8_t select(uint8_t request, const bool *fault, bool airborne,
                 bool homeReady, uint32_t now) {
    lost = fault[NO_RECEIVER];
    // Track both even when the other group currently limits the mode.
    bool pressure = altitude.ready(fault[NO_PRESSURE], airborne, now);
    bool position = navigation.ready(fault[NO_GPS] || fault[NO_COMPASS], airborne, now);
    requested = lost ? (airborne ? RETURN_HOME : LEVEL) : request;
    if (fault[NO_IMU]) return NO_FLIGHT;
    if (!pressure || requested == LEVEL) return LEVEL;
    if (!position || requested == ALTITUDE) return ALTITUDE;
    if (requested == RETURN_HOME && airborne && homeReady) return RETURN_HOME;
    return POSITION;
  }
};

inline bool must_disarm(const bool *fault, bool airborne) {
  return fault[NO_IMU] || (!airborne && fault[NO_RECEIVER]);
}
