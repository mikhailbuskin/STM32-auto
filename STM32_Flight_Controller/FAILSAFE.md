# Flight controller failsafes

Edit the mode dependencies and disarm rules in Failsafe.h. Failsafe.ino applies
them once per loop. DroneErrors.h still defines the LED and telemetry codes.
The existing startup checks remain mandatory.

| Available feedback | Highest allowed airborne mode |
| --- | --- |
| IMU missing, with or without receiver | 0 Disarmed |
| IMU only, pressure unavailable | 1 Auto level with pilot throttle |
| IMU and pressure, GPS or compass unavailable | 2 Altitude hold |
| All four, no home or position target yet | 3 Position hold |
| All four, home and position target ready | 4 Return home |

In flight, a fault immediately limits assistance. After two continuous seconds
of healthy status, assistance returns automatically up to the current switch
setting. Pressure and GPS/compass recovery are timed independently. For example,
pressure recovery can restore altitude hold while GPS is still unavailable.
Another failure restarts the affected timer. Changing the switch or receiver
status does not bypass these timers.

With the receiver lost, recovery targets return home. Position hold acquires
a fresh target first. Return home requires a recorded home and restarts from
its initial step. Cancelled waypoint missions stay cancelled. When altitude
control resumes it uses current pressure. Verify throttle transitions on the
bench because switching from manual throttle can change thrust.
Low battery and loop overruns remain warnings.

## Loss of control inputs

- Three consecutive complete PPM frames with channel 3 below 950 µs signal
  transmitter loss. These frames never update stick commands or renew the
  300 ms timeout. The last valid commands remain in use until either limit
  triggers. The next complete valid frame restores the link. Channel 3 must
  be 950–2100 µs and the other five channels 900–2100 µs.
- With propellers removed, verify normal low throttle stays above the threshold
  and switching off the transmitter produces the low marker or stops frames.
  A receiver that holds the last valid commands can still mask radio loss.
- With no receiver in flight, center the sticks and request return home.
  The table limits that request. Without pressure, centered throttle plus
  takeoff trim cannot guarantee altitude. There is no timed automatic landing
  in the hold modes.
- During arming or before takeoff detection, either fault disarms.
- In flight, the first two missed IMU reads leave the previous PWM commands
  in place. The third consecutive miss disarms all four motors (1000 µs)
  regardless of receiver status. This also applies if the shared bus stays
  busy. IMU recovery clears the fault but requires a new arming sequence.
- GPS requires a checksum-valid GGA fix in the existing fixed-width format,
  at least six satellites and an age below one second. Interpolation never
  refreshes this timer. Failed compass and pressure transactions trigger
  a 25-loop retry delay. A shared bus fault can also disable the IMU.
  Successful bus reads cannot rule out stuck or biased measurements.

## Checks before flight

Run from the repository root.

```sh
c++ -std=c++14 -Wall -Wextra tests/failsafe.cpp -o /tmp/failsafe-test
/tmp/failsafe-test
(cd STM32_Flight_Monitor && node test.js)
```

Build for BluePill F103C8 with STM32 core 3.1.0, CDCgen and -Os with LTO.
Keep the image below the EEPROM page at 64512 bytes.

With propellers removed, verify actual transmitter loss, arming cancellation,
motor direction and mixing, disarm pulses, the 4 ms loop during bus faults,
and throttle changes when altitude control drops out. Simulate airborne
faults and recovery before relying on the controller. Host tests cannot
validate aircraft dynamics, timing or landing behavior.
