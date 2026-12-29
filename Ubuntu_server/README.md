# Camera relay on setmage.com

The active service runs from `/opt/drone-camera`. Pulling a new revision updates your checkout only. Nothing here automatically deploys or restarts a server.

## After pulling a reviewed relay update

Run from the repository root on Ubuntu. Only do this when the relay code or its dependencies change. It briefly interrupts camera signaling.

```sh
git pull --ff-only
cd Ubuntu_server
npm ci --ignore-scripts
npm test
sudo install -m 644 relay.js package.json package-lock.json /opt/drone-camera/
sudo npm --prefix /opt/drone-camera ci --omit=dev --ignore-scripts
sudo systemctl restart drone-camera
systemctl is-active drone-camera
```

This leaves nginx, TURN, credentials and photographs in place. The relay tests run in a temporary directory on an ephemeral loopback port.

## Host-specific configuration

- nginx serves `https://setmage.com/drone-camera/` using the existing site's certificate and proxies requests to 127.0.0.1 port 8080. The Android and desktop base URL is `https://setmage.com/drone-camera`.
- `/etc/drone-camera.env` holds the camera token and ICE settings. Only the camera token goes into the Pixel app and the Mac monitor's private `.env`. Keep both files out of Git.
- `/var/lib/drone-camera/photos` stores original JPEGs. Check available disk space regularly.
- The host needs Node 22+, Python 3, nginx, coturn, and systemd. The install script is specific to this existing nginx site. It runs from /opt/drone-camera, writes coturn configuration, installs the service, restarts both daemons, backs up nginx and reloads it after validation. Do not use it for ordinary code updates.
- The TURN template uses port 3478 over TCP and UDP and relay ports 49160–49200 over UDP. These need to reach the Ubuntu machine through the home router for external TURN access. The generated config uses the LAN address and current public IPv4 address resolved from setmage.com at installation time. If either changes, check DNS, port mappings and /etc/turnserver.conf.
- A 401 response from an unauthenticated GET to `https://setmage.com/drone-camera/latest` confirms the HTTPS route answers. It does not test WebSocket negotiation or TURN. Check the live feed over cellular and look for a selected relay candidate in Chrome WebRTC internals to confirm TURN media delivery.
