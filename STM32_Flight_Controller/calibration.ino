// Commit a complete signed 16-bit record with one flash page erase.
void saveCalibration(int address, const int16_t *values, unsigned count) {
  eeprom_buffer_fill();
  eeprom_buffered_write_byte(address++, lowByte(calibrationTag));
  eeprom_buffered_write_byte(address++, highByte(calibrationTag));
  for (unsigned i = 0; i < count; ++i) {
    eeprom_buffered_write_byte(address++, lowByte(values[i]));
    eeprom_buffered_write_byte(address++, highByte(values[i]));
  }
  eeprom_buffer_flush();
}

///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
//In this part the level and compass calibration procedres are handled.
///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
void calibrate_compass(void) {
  compass_calibration_on = 1;                                                //Set the compass_calibration_on variable to disable the adjustment of the raw compass values.
  red_led(HIGH);                                                             //The red led will indicate that the compass calibration is active.
  green_led(LOW);                                                            //Turn off the green led as we don't need it.
  while (read_receiver() && channel_2 < 1900) {                                                 //Stay in this loop until the pilot lowers the pitch stick of the transmitter.
    send_telemetry_data();                                                   //Send telemetry data to the ground station.
    delayMicroseconds(3700);                                                 //Simulate a 250Hz program loop.
    if (!read_compass()) {
      errors[NO_COMPASS] = true;
      break;
    }                                                          //Read the raw compass values.
    //In the following lines the maximum and minimum compass values are detected and stored.
    if (compass_x < compass_cal_values[0])compass_cal_values[0] = compass_x; // min
    if (compass_x > compass_cal_values[1])compass_cal_values[1] = compass_x; // max
    if (compass_y < compass_cal_values[2])compass_cal_values[2] = compass_y; // min
    if (compass_y > compass_cal_values[3])compass_cal_values[3] = compass_y; // max
    if (compass_z < compass_cal_values[4])compass_cal_values[4] = compass_z; // min
    if (compass_z > compass_cal_values[5])compass_cal_values[5] = compass_z; // max
  }
  compass_calibration_on = 0;                                                //Reset the compass_calibration_on variable.

  //The maximum and minimum values are needed for the next startup and are stored
  if (!errors[NO_RECEIVER] && !errors[NO_COMPASS]) saveCalibration(compassAddress, compass_cal_values, 6);

  setup_compass();                                                           //Initiallize the compass and set the correct registers.
  read_compass();                                                            //Read and calculate the compass data.
  angle_yaw = actual_compass_heading;                                        //Set the initial compass heading.

  red_led(LOW);
  for (int i = 0; i < 15; i ++) {
    green_led(HIGH);
    delay(50);
    green_led(LOW);
    delay(50);
  }

  loop_timer = micros();                                                     //Set the timer for the next loop.
}


void calibrate_level(void) {
  level_calibration_on = 1;

  while (read_receiver() && channel_2 < 1100) {
    send_telemetry_data();                                                   //Send telemetry data to the ground station.
    delay(10);
  }
  red_led(HIGH);
  green_led(LOW);

  acc_pitch_cal_value = 0;
  acc_roll_cal_value = 0;

  bool valid = true;
  for (int i = 0; i < 64; ++i) {
    send_telemetry_data();                                                   //Send telemetry data to the ground station.
    if (!gyro_signalen()) { valid = false; break; }
    acc_pitch_cal_value += acc_y;
    acc_roll_cal_value += acc_x;
    if (acc_y > 500 || acc_y < -500 || acc_x > 500 || acc_x < -500) {
      valid = false;
      break;
    }
    delayMicroseconds(3700);
  }

  acc_pitch_cal_value /= 64;
  acc_roll_cal_value /= 64;

  red_led(LOW);
  errors[LEVEL_FAILED] = !valid;
  if (valid) {
    const int16_t offsets[] = {acc_pitch_cal_value, acc_roll_cal_value};
    saveCalibration(levelAddress, offsets, 2);
    for (int i = 0; i < 15; ++i) {
      green_led(HIGH);
      delay(50);
      green_led(LOW);
      delay(50);
    }
  }
  level_calibration_on = 0;
  gyro_signalen();
  //Accelerometer angle calculations
  acc_total_vector = sqrtf((acc_x * acc_x) + (acc_y * acc_y) + (acc_z * acc_z));    //Calculate the total accelerometer vector.

  if (abs(acc_y) < acc_total_vector) {                                             //Prevent the asin function to produce a NaN.
    angle_pitch_acc = asin((float)acc_y / acc_total_vector) * 57.296;              //Calculate the pitch angle.
  }
  if (abs(acc_x) < acc_total_vector) {                                             //Prevent the asin function to produce a NaN.
    angle_roll_acc = asin((float)acc_x / acc_total_vector) * 57.296;               //Calculate the roll angle.
  }
  angle_pitch = angle_pitch_acc;                                                   //Set the gyro pitch angle equal to the accelerometer pitch angle when the quadcopter is started.
  angle_roll = angle_roll_acc;
  loop_timer = micros();                                                           //Set the timer for the next loop.
}


