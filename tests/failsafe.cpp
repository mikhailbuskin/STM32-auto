#include <cassert>
#include "../STM32_Flight_Controller/Failsafe.h"

// Exercise the actual interrupt and failsafe functions against simulated inputs.
struct { uint16_t CCR1; } timer;
auto TIM2 = &timer;
struct { unsigned SR2; } bus;
auto I2C2 = &bus;
constexpr unsigned I2C_SR2_BUSY = 1;
uint32_t now, receiver_time;
uint16_t receiver_frame[6];
bool receiver_seen, imu = true, pressure = true, compass = true;
int channel_1, channel_2, channel_3, channel_4, channel_5, channel_6;
int requested_flight_mode, start, takeoff_detected, waypoint_set, home_point_recorded, flight_mode, heading_lock;
int actual_pressure = 101325;
int barometer_counter = 1, temperature_counter = 2;
void reset_position_hold() { waypoint_set = 0; }
int return_to_home_step, return_to_home_lat_factor, return_to_home_lon_factor;
int fly_to_new_waypoint, fly_to_new_waypoint_step, pid_altitude_setpoint;
int pid_output_altitude, pid_i_mem_altitude, manual_throttle, manual_altitude_change;
int pid_i_mem_roll, pid_i_mem_pitch, pid_i_mem_yaw;
int pid_last_roll_d_error, pid_last_pitch_d_error, pid_last_yaw_d_error;
void noInterrupts() {}
void interrupts() {}
uint32_t millis() { return now; }
bool gyro_signalen() { return imu; }
bool read_barometer() { return pressure; }
bool read_compass() { return compass; }
#include "../STM32_Flight_Controller/input_capture_mode_handlers.ino"
#include "../STM32_Flight_Controller/Failsafe.ino"

void pulse(unsigned width) {
  timer.CCR1 += width;
  handler_channel_1();
}

void ppm_frame(unsigned throttle) {
  pulse(5000);
  for (int i = 0; i < 6; ++i) pulse(i == 2 ? throttle : 1500);
}

int main() {
  for (int mask = 0; mask < 128; ++mask) {
    bool faults[ERROR_COUNT] = {};
    faults[NO_IMU] = mask & 1;
    faults[NO_PRESSURE] = mask & 2;
    faults[NO_COMPASS] = mask & 4;
    faults[NO_GPS] = mask & 8;
    faults[NO_RECEIVER] = mask & 16;
    faults[LOW_VOLTAGE] = mask & 32;
    faults[LATE_LOOP] = mask & 64;
    assert(must_disarm(faults, true) == bool(mask & 1));
    assert(must_disarm(faults, false) == bool(mask & 17));
    for (int request = 1; request <= 4; ++request) {
      for (int home = 0; home <= 1; ++home) {
        ModeSelector selector;
        int mode = selector.select(request, faults, true, home, now);
        int desired = faults[NO_RECEIVER] ? 4 : request;
        assert(selector.requested == desired);
        if (!home && desired == 4) desired = 3;
        if ((mask & 12) && desired > 2) desired = 2;
        if (mask & 2) desired = 1;
        if (mask & 1) desired = 0;
        assert(mode == desired);
      }
    }
  }
  // Restore each capability independently, including across millis rollover.
  ModeSelector modes;
  bool fault[ERROR_COUNT] = {};
  auto select = [&](uint32_t t, uint8_t request = RETURN_HOME) {
    return modes.select(request, fault, true, true, t);
  };
  fault[NO_GPS] = fault[NO_PRESSURE] = true;
  assert(select(UINT32_MAX - 1001) == LEVEL);
  fault[NO_PRESSURE] = false;
  assert(select(UINT32_MAX - 999) == LEVEL);
  assert(select(999) == LEVEL);
  assert(select(1000) == ALTITUDE);
  fault[NO_GPS] = false;
  assert(select(1100) == ALTITUDE);
  fault[NO_COMPASS] = true;
  assert(select(3099) == ALTITUDE);
  fault[NO_COMPASS] = false;
  assert(select(3100) == ALTITUDE);
  assert(select(5099) == ALTITUDE);
  assert(select(5100, LEVEL) == LEVEL);
  assert(select(5101, POSITION) == POSITION);
  assert(select(5102) == RETURN_HOME);

  assert(!read_receiver());
  now = UINT32_MAX - 100;
  pulse(5000);
  for (int i = 0; i < 6; ++i) pulse(1500);
  assert(read_receiver());
  now += 299;
  pulse(5000);
  pulse(800);
  for (int i = 0; i < 6; ++i) pulse(1800);
  assert(read_receiver() && channel_1 == 1500);
  now++;
  assert(!read_receiver());

  ppm_frame(1000);
  assert(read_receiver() && channel_3 == 1000);
  ppm_frame(949);
  for (int i = 0; i < 10; ++i)
    assert(read_receiver() && channel_3 == 1000);
  ppm_frame(925);
  assert(read_receiver());
  ppm_frame(950);
  assert(read_receiver() && channel_3 == 950);
  ppm_frame(899);
  ppm_frame(900);
  assert(read_receiver());
  ppm_frame(949);
  assert(!read_receiver() && errors[NO_RECEIVER] && channel_3 == 1000);
  ppm_frame(925);
  assert(!read_receiver());
  ppm_frame(950);
  assert(read_receiver() && !errors[NO_RECEIVER]);
  now += 299;
  ppm_frame(925);
  assert(read_receiver());
  ++now;
  assert(!read_receiver());  // Low throttle did not renew the watchdog.

  start = 2;
  flight_mode = POSITION;
  takeoff_detected = waypoint_set = home_point_recorded = 1;
  fly_to_new_waypoint = 1;
  ppm_frame(1500);
  assert(read_receiver());
  for (int i = 0; i < 3; ++i) ppm_frame(925);
  assert(!read_receiver() && channel_3 == 1500);
  resolve_failsafe();
  assert(flight_mode == POSITION && !fly_to_new_waypoint && !waypoint_set);
  waypoint_set = 1;
  resolve_failsafe();
  assert(flight_mode == RETURN_HOME);
  compass = false;
  assert(update_sensors());
  resolve_failsafe();
  assert(flight_mode == ALTITUDE);
  compass = true;
  for (int i = 0; i < 26; ++i) assert(update_sensors());
  resolve_failsafe();
  assert(!errors[NO_COMPASS] && flight_mode == ALTITUDE);
  waypoint_set = 0;
  now += recovery_ms - 1;
  resolve_failsafe();
  assert(flight_mode == ALTITUDE);
  ++now;
  resolve_failsafe();
  assert(flight_mode == POSITION);
  waypoint_set = 1;
  resolve_failsafe();
  assert(flight_mode == RETURN_HOME && !fly_to_new_waypoint);
  errors[NO_RECEIVER] = false;
  channel_5 = 1700;
  resolve_failsafe();
  assert(flight_mode == POSITION);
  pressure = false;
  pid_output_altitude = 99;
  assert(update_sensors());
  resolve_failsafe();
  assert(flight_mode == LEVEL && !pid_output_altitude);
  pressure = true;
  for (int i = 0; i < 26; ++i) assert(update_sensors());
  resolve_failsafe();
  assert(flight_mode == LEVEL);
  now += recovery_ms;
  resolve_failsafe();
  assert(flight_mode == POSITION && pid_altitude_setpoint == actual_pressure);
  errors[NO_GPS] = true;
  resolve_failsafe();
  assert(flight_mode == ALTITUDE);
  errors[NO_GPS] = false;
  resolve_failsafe();
  now += recovery_ms;
  resolve_failsafe();
  assert(flight_mode == POSITION);
  for (int lost = 0; lost <= 1; ++lost) {
    errors[NO_RECEIVER] = lost;
    start = 2;
    takeoff_detected = 1;
    imu = false;
    assert(!update_sensors());
    assert(!update_sensors());
    assert(start == 2 && !errors[NO_IMU]);
    assert(update_sensors());
    resolve_failsafe();
    assert(errors[NO_IMU] && flight_mode == NO_FLIGHT);
    assert(!start && !takeoff_detected);
    imu = true;
    assert(update_sensors());
    resolve_failsafe();
    assert(!errors[NO_IMU] && !start && !takeoff_detected);
  }
}
