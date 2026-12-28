// Publish only complete PPM frames. A sync gap alone cannot renew the link.
void handler_channel_1(void) {
  static uint16_t pending[6], previous;
  static uint8_t count = 6, lowThrottleFrames;
  uint16_t capture = TIM2->CCR1;
  uint16_t pulse = capture - previous;
  previous = capture;
  if (pulse > 3000) {
    if (count < 6) lowThrottleFrames = 0;  // Incomplete frame.
    count = 0;
  }
  else if (count < 6) {
    // Channel 3 may be below the normal PPM range as a radio-loss marker.
    if ((pulse < 900 && count != 2) || pulse > 2100) {
      lowThrottleFrames = 0;
      count = 6;
      return;
    }
    pending[count++] = pulse;
    if (count == 6) {
      // Count frames, not control loops. Never send the marker to the motors
      // or arming logic, and never extend the normal 300 ms watchdog with it.
      if (pending[2] < 950) {
        if (lowThrottleFrames < 3) ++lowThrottleFrames;
        if (lowThrottleFrames == 3) receiver_seen = false;
        return;
      }
      lowThrottleFrames = 0;
      for (int i = 0; i < 6; ++i) receiver_frame[i] = pending[i];
      receiver_time = millis();
      receiver_seen = true;
    }
  }
}

bool read_receiver() {
  noInterrupts();
  channel_1 = receiver_frame[0];
  channel_2 = receiver_frame[1];
  channel_3 = receiver_frame[2];
  channel_4 = receiver_frame[3];
  channel_5 = receiver_frame[4];
  channel_6 = receiver_frame[5];
  bool fresh = receiver_seen && uint32_t(millis() - receiver_time) < 300;
  if (!fresh) receiver_seen = false;
  interrupts();
  errors[NO_RECEIVER] = !fresh;
  if (!fresh) {
    channel_1 = channel_2 = channel_4 = 1500;
    channel_3 = takeoff_detected ? 1500 : 1000;
    channel_5 = channel_6 = 1000;
  }
  return fresh;
}
