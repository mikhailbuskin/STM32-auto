// One timer tick is one microsecond for both input capture and ESC pulses.
void timer_setup(void) {
  static HardwareTimer receiver(TIM2), telemetry(TIM3), motors(TIM4);
  receiver.setMode(1, TIMER_INPUT_CAPTURE_RISING, PA0);
  receiver.setPrescaleFactor(receiver.getTimerClkFreq() / 1000000);
  receiver.setOverflow(65536, TICK_FORMAT);
  receiver.attachInterrupt(1, handler_channel_1);
  receiver.refresh();
  receiver.resume();

  telemetry.setMode(1, TIMER_INPUT_CAPTURE_FALLING, PA6);
  telemetry.setPrescaleFactor(telemetry.getTimerClkFreq() / 1000000);
  telemetry.setOverflow(65536, TICK_FORMAT);
  telemetry.attachInterrupt(1, Serial_input_handler);
  telemetry.refresh();
  telemetry.resume();

  // The flight loop writes all four preloads and sets CNT to 5000.
  const uint32_t pins[] = {PB6, PB7, PB8, PB9};
  motors.setPrescaleFactor(motors.getTimerClkFreq() / 1000000);
  motors.setOverflow(5001, TICK_FORMAT);
  for (unsigned channel = 1; channel <= 4; ++channel) {
    motors.setMode(channel, TIMER_OUTPUT_COMPARE_PWM1, pins[channel - 1]);
    motors.setCaptureCompare(channel, 1000, TICK_COMPARE_FORMAT);
  }
  motors.refresh();
  motors.resume();
}
