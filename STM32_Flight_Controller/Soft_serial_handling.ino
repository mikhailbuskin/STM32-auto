void si_translate_bytes(void) {
  if (si_print_flag || millis() - si_last_input_change <= 50) return;
  si_print_flag = 1;
  if (!si_time_array_counter || si_time_array_counter > 120) return;

  // Sample at bit centers relative to the first falling edge.
  uint8_t edge = 1, level = 0;
  for (unsigned bit = 0; bit < sizeof(si_received_bytes) * 10; ++bit) {
    unsigned center = (2 * bit + 1) * 10000UL / 192;
    while (edge < si_time_array_counter && si_time_array[edge] <= (int)center) {
      level ^= 1;
      ++edge;
    }
    unsigned pos = bit % 10;
    if (pos == 0) {
      if (level) return;
      si_received_bytes[bit / 10] = 0;
    } else if (pos == 9) {
      if (!level) return;
    } else si_received_bytes[bit / 10] |= level << (pos - 1);
  }
  if (edge != si_time_array_counter || !validWaypoint(si_received_bytes)) return;
  memcpy(&wp_lat_gps, si_received_bytes + 2, 4);
  memcpy(&wp_lon_gps, si_received_bytes + 6, 4);
  new_waypoint_available = 1;
  if (waypoint_set == 1 && home_point_recorded == 1 && flight_mode == 3) {
    fly_to_new_waypoint = 1;
    fly_to_new_waypoint_step = 0;
    fly_to_waypoint_lat_factor = 0;
    fly_to_waypoint_lon_factor = 0;
  }
}

void Serial_input_handler(void) {
  if (si_rising_edge_set) {                                    //If the receiver channel 1 input pulse on A0 is high.
    TIM3->CCER |= TIM_CCER_CC1P;                   //Change the input capture mode to the falling edge of the pulse.
    si_rising_edge_set = 0;
  }
  else {
    TIM3->CCER &= ~TIM_CCER_CC1P;                  //Change the input capture mode to the rising edge of the pulse.
    si_rising_edge_set = 1;
  }

  si_measured_time = TIM3->CCR1 - si_measured_time_start;
  if (si_measured_time < 0)si_measured_time += 0x10000;

  si_last_input_change = millis();
  if (si_last_input_change - si_last_input_change_previous > 50 || !si_time_array_counter) {
    si_print_flag = 0;
    si_time_array_counter = 1;
    si_measured_time_start = TIM3->CCR1;
  }
  else {
    si_time_array[si_time_array_counter] = si_measured_time;
    if (si_time_array_counter < 121)si_time_array_counter++;
  }
  si_last_input_change_previous = si_last_input_change;
}

