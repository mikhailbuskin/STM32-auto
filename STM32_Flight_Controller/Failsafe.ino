// During the first two misses TIM4 repeats the previous motor outputs.
bool update_sensors() {
  static uint8_t misses, pressureRetry, compassRetry;
  if ((I2C2->SR2 & I2C_SR2_BUSY) || !gyro_signalen()) {
    if (misses < 3) ++misses;
    if (misses < 3 && start == 2 && !errors[NO_IMU]) return false;
    errors[NO_IMU] = true;
    return true;
  }
  misses = 0;
  errors[NO_IMU] = false;
  if (pressureRetry) --pressureRetry;
  else if (!read_barometer()) {
    pressureRetry = 25;
    errors[NO_PRESSURE] = true;
    return true;
  }
  else if (barometer_counter == 1 && temperature_counter > 1)
    errors[NO_PRESSURE] = false;

  if (compassRetry) --compassRetry;
  else {
    errors[NO_COMPASS] = !read_compass();
    if (errors[NO_COMPASS]) compassRetry = 25;
  }
  return true;
}

void resolve_failsafe() {
  static ModeSelector selector;
  bool airborne = start == 2 && takeoff_detected;
  // Drop the old target when a link loss interrupts a waypoint flight.
  // Leave a return already in progress (including its landing phase) alone.
  if (errors[NO_RECEIVER] && !selector.lost && flight_mode == POSITION)
    reset_position_hold();
  if (must_disarm(errors, airborne)) {
    start = takeoff_detected = 0;
    airborne = false;
  }
  if (errors[NO_IMU]) {
    pid_i_mem_roll = pid_i_mem_pitch = pid_i_mem_yaw = 0;
    pid_last_roll_d_error = pid_last_pitch_d_error = pid_last_yaw_d_error = 0;
  }
  uint8_t previous = flight_mode;
  flight_mode = selector.select(requested_mode(channel_5), errors, airborne,
                                waypoint_set == 1 && home_point_recorded, millis());
  requested_flight_mode = selector.requested;
  heading_lock = channel_6 > 1200 && !errors[NO_COMPASS] && !errors[NO_IMU];
  if (flight_mode != RETURN_HOME) {
    return_to_home_step = 0;
    return_to_home_lat_factor = return_to_home_lon_factor = 0;
  }
  if (flight_mode != POSITION || errors[NO_RECEIVER] || !airborne) {
    fly_to_new_waypoint = fly_to_new_waypoint_step = 0;
  }
  // RTH may run before the next barometer PID cycle.
  if (airborne && previous < ALTITUDE && flight_mode >= ALTITUDE)
    pid_altitude_setpoint = actual_pressure;
  if (flight_mode < ALTITUDE && previous >= ALTITUDE) {
    pid_altitude_setpoint = pid_output_altitude = pid_i_mem_altitude = 0;
    manual_throttle = 0;
    manual_altitude_change = 1;
  }
}
