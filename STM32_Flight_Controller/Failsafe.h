#pragma once
#include <stdint.h>
#include "DroneErrors.h"

enum FlightMode : uint8_t { NO_FLIGHT, LEVEL, ALTITUDE, POSITION, RETURN_HOME };

inline uint8_t requested_mode(int pulse) {
  if (pulse < 1200 || pulse >= 2100) return LEVEL;
  if (pulse < 1600) return ALTITUDE;
  return pulse < 1950 ? POSITION : RETURN_HOME;
}

inline uint8_t available_mode(const bool *fault) {
  if (fault[NO_IMU]) return NO_FLIGHT;
  if (fault[NO_PRESSURE]) return LEVEL;
  if (fault[NO_COMPASS] || fault[NO_GPS]) return ALTITUDE;
  return RETURN_HOME;
}

// Require a switch change to restore lost assistance. Acquiring a waypoint
// while already in position hold is normal, so it does not lower this limit.
struct ModeSelector {
  uint8_t previous = NO_FLIGHT, limit = RETURN_HOME;
  bool lost = false;

  uint8_t select(uint8_t request, const bool *fault, bool airborne, bool homeReady) {
    bool linkLost = fault[NO_RECEIVER];
    if (!airborne || linkLost != lost || (!linkLost && previous != request))
      limit = RETURN_HOME;
    previous = request;
    lost = linkLost;
    uint8_t capability = available_mode(fault);
    if (capability < limit) limit = capability;
    if (linkLost) request = airborne ? RETURN_HOME : LEVEL;
    if (request > limit) request = limit;
    if (request == RETURN_HOME && !(airborne && homeReady)) return POSITION;
    return request;
  }
};

inline bool must_disarm(const bool *fault, bool airborne) {
  return fault[NO_IMU] || (!airborne && fault[NO_RECEIVER]);
}
