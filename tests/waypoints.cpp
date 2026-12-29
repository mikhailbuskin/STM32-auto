#include <cassert>
#include <cmath>
#include "../STM32_Flight_Controller/Protocol.h"
using std::abs;

uint32_t now = 100, waypoint_started_at, si_last_input_change, si_last_input_change_previous;
uint32_t millis() { return now; }
struct { int CCR1, CCER; } timer;
auto TIM3 = &timer;
const int TIM_CCER_CC1P = 2;
int si_time_array[waypointBits + 2], si_measured_time, si_measured_time_start;
uint8_t si_received_bytes[waypointBytes], si_time_array_counter, si_print_flag, si_rising_edge_set;
uint16_t waypoint_ack, waypoint_altitude_dm;
int waypoint_set = 1, home_point_recorded = 1, flight_mode = 3, start = 2, takeoff_detected = 1;
int new_waypoint_available, fly_to_new_waypoint, fly_to_new_waypoint_step, waypoint_monitor;
int32_t wp_lat_gps, wp_lon_gps, l_lat_waypoint = 12000000, l_lon_waypoint = -120000000;
float fly_to_waypoint_lat_factor, fly_to_waypoint_lon_factor, fly_to_waypoint_move_factor;
float l_lat_gps_float_adjust, l_lon_gps_float_adjust;
float ground_pressure = 101325, actual_pressure = 101300, pid_altitude_setpoint = actual_pressure;
int channel_3 = 1500, manual_altitude_change;

#define USBCON
#define USBD_USE_CDC
struct {
  int capacity = 16, writes = 0;
  uint8_t sent[16];
  int availableForWrite() { return capacity; }
  void write(const uint8_t *frame, unsigned size) {
    assert(size == sizeof(sent));
    memcpy(sent, frame, size);
    ++writes;
  }
} SerialUSB;
#include "../STM32_Flight_Controller/Soft_serial_handling.ino"
#include "../STM32_Flight_Controller/fly_waypoints.ino"

int main() {
  // Same 12.5 m frame as the monitor test, sampled as 9600 baud 8N1.
  uint8_t frame[] = {87,65,0,27,183,0,0,242,216,248,52,18,125,0,99,159};
  auto receive = [](const uint8_t *frame) {
    bool level = true;
    for (unsigned bit = 0; bit < waypointBits; ++bit) {
      unsigned pos = bit % 10;
      bool next = pos == 9 || (pos && (frame[bit / 10] & (1 << (pos - 1))));
      if (next != level) {
        timer.CCR1 = bit * 10000 / 96;
        Serial_input_handler();
        level = next;
      }
    }
    now += 60;
    si_translate_bytes();
  };
  uint8_t photo[] = {80,72,210,2,150,73,0,0,0,0,0,0,0,0,88,109};
  receive(photo);
  assert(SerialUSB.writes == 1 && !memcmp(SerialUSB.sent, photo, 16));
  assert(!waypoint_ack && !fly_to_new_waypoint);
  SerialUSB.capacity = 0;
  receive(photo);
  SerialUSB.capacity = 16;
  photo[2] ^= 1;
  receive(photo);
  assert(SerialUSB.writes == 1);
  receive(frame);
  assert(waypoint_ack == 0x1234 && waypoint_altitude_dm == 125);
  assert(wp_lat_gps == l_lat_waypoint && wp_lon_gps == l_lon_waypoint);
  frame[12] ^= 1;
  assert(!validWaypoint(frame));
  frame[12] = 1; // Below minimum even with a valid CRC.
  uint16_t crc = 0xffff;
  for (int i = 0; i < 14; ++i) crc = crcUpdate(crc, frame[i]);
  frame[14] = crc;
  frame[15] = crc >> 8;
  assert(!validWaypoint(frame));

  channel_3 = 1700;
  fly_waypoints();
  assert(pid_altitude_setpoint == actual_pressure);
  channel_3 = 1500;
  for (int i = 0; i < 4000; ++i) {
    float previous = pid_altitude_setpoint;
    fly_waypoints();
    assert(pid_altitude_setpoint <= previous && previous - pid_altitude_setpoint < 0.05f);
    now += 4;
  }
  assert(waypoint_monitor == 6 && fly_to_new_waypoint);
  assert(abs((ground_pressure - pid_altitude_setpoint) * 0.117f - 12.5f) < 0.01f);
  actual_pressure = pid_altitude_setpoint;
  fly_waypoints();
  assert(!fly_to_new_waypoint);

  fly_to_new_waypoint = 1;
  waypoint_altitude_dm = 50;
  fly_waypoints();
  assert(pid_altitude_setpoint > actual_pressure);
  float previous = pid_altitude_setpoint;
  waypoint_altitude_dm = 0;
  fly_waypoints();
  assert(pid_altitude_setpoint == previous && !fly_to_new_waypoint);
}
