# Pixel drone camera

The right-hand **Drone camera** panel plays the rear camera feed automatically. **Take photo** starts a new request when telemetry and the RC receiver are active. Click the latest image to download the original JPEG. Collapse the panel to expose more of the map.

The radio carries commands. The Pixel sends video over WebRTC and uploads JPEG files over HTTPS. A separate relay pairs one Pixel with one active viewer and stores the images. The ground station keeps its existing localhost-only serial bridge. A manual upload retry can only request a pending JPEG from the Pixel. Neither the Pixel nor the relay has a path to send flight commands.

## 1. Server

See the [Ubuntu server guide](Ubuntu_server/README.md) for the separate Node relay, nginx, coturn and instructions for updating the service after a Git pull. This deployment uses `https://setmage.com/drone-camera`.

## 2. Prepare the controller and Pixel

- Use the board's native USB data port with the Pixel as USB host. Verify the separately powered controller's USB power arrangement before connecting it. Use a data cable.
- Build the flight controller with STM32duino USB CDC enabled. The tested build uses the STMicroelectronics 3.1.0 core and the following Blue Pill configuration. Confirm that it matches your hardware before flashing.
- Build the Android app with SDK 37 and Android Studio's JDK. Install `STM32_Gateway/app/build/outputs/apk/debug/app-debug.apk` on the Pixel.

```sh
arduino-cli compile --fqbn 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8,xserial=generic,usb=CDCgen,xusb=FS,opt=oslto,dbg=none,rtlib=nano,upload_method=serialMethod' STM32_Flight_Controller
cd STM32_Gateway
./gradlew :app:assembleDebug :app:testDebugUnitTest :app:lintDebug
```

Open the app, enter the HTTPS URL `https://setmage.com/drone-camera` and the camera token. Tap **Start camera** while the app is visible and grant camera and USB access. If USB is plugged in later, tap **Reconnect USB**. The app uses the first CDC ACM device. Check for **STM32 connected** and a rear camera resolution. The foreground service stays active until stopped. Reopen the app and start it after a reboot or if Android stops it.

Mount the phone in landscape and check the sensor orientation. The app uses the rear camera's native orientation, 1280 × 720 preview and the largest advertised regular JPEG size up to 13 MP when available, at quality 98. Camera2 may briefly interrupt video during a capture. Android chooses the network, so turn Wi-Fi off to test cellular.

## 3. Start the ground station

Run from a separate checkout or the existing workspace on the computer. The monitor reads CAMERA_URL and CAMERA_TOKEN from STM32_Flight_Monitor/.env on Node 22+. Use the serial device for your ground radio.

```sh
cd STM32_Flight_Monitor
npm ci
npm start -- /dev/cu.usbserial-1140
```

Open http://127.0.0.1:6060 in a single browser tab. A second viewer replaces the first. Without the relay variables, serial monitoring and the photo command still work. The Pixel needs its own relay settings before starting, but can capture without a network connection.

## 4. Bench checks before flight

Remove the propellers. Check the camera feed and the radio separately. The controller's normal receiver-loss protection still discards commands. Wait for valid telemetry, then click **Take photo**. Check the phone's status, the received photo and downloaded dimensions. The preview is a camera JPEG, independent of the live video resolution.

- The 16-byte frame contains ASCII `PH`, a nonzero little-endian uint32 request ID, eight zero bytes and a little-endian CRC-16/CCITT-FALSE over bytes 0–13. IDs start from the computer's Unix time in seconds. Keep the ground station clock correct.
- The controller forwards a valid frame only when the USB transmit buffer has room. The monitor highlights Send, Capture, Upload and Receive below the shutter button. There is no STM32 acknowledgement. “No Pixel reply” can mean a radio, USB or network problem. The monitor retries the same request ID up to three times automatically, then offers Retry. Choose an earlier failure from the failed count beside the status. This history lasts until the page reloads.
- A capture retry can take a photo later if the original command never arrived. Once the Pixel confirms a save, retries only check delivery or resend the saved file. New captures have their own IDs. The relay supports authenticated GET /latest?id=NUMBER to retrieve a specific file.
- Disconnect cellular, capture, reconnect and verify queued delivery. Pending JPEGs are saved in the app's private storage and retried while the service runs, newest first. New captures trigger immediate upload with no app-level speed cap. During transfers the live video bitrate ceiling drops from 3 Mbit/s to 300 kbit/s and returns to normal on completion or failure. The phone keeps pending uploads even after the monitor exhausts its automatic checks. Older arrivals never replace a newer preview.
- Confirm that unplugging USB, turning off the screen and interrupting cellular do not disrupt flight control. Measure the 4 ms control loop under load, check for overrun warnings, and verify waypoint operation. Check video latency, camera temperature and battery endurance on the actual mount.

## Software checks

Run `npm test` separately in STM32_Flight_Monitor and Ubuntu_server. The relay tests bind a temporary loopback port. Run the Android tests above. From the repository root, compile and run `tests/waypoints.cpp` and `tests/failsafe.cpp` with a C++17 compiler. The JavaScript, STM32 and Kotlin tests share a reference photo packet.
