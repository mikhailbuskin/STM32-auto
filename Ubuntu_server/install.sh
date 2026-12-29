#!/bin/bash
# Install from a root-owned copy in /opt/drone-camera on the SetMage host.
set -euo pipefail
cd /opt/drone-camera
id drone-camera >/dev/null 2>&1 || useradd --system --home /var/lib/drone-camera --shell /usr/sbin/nologin drone-camera
install -d -m 0700 -o drone-camera -g drone-camera /var/lib/drone-camera/photos
npm ci --omit=dev --ignore-scripts --no-audit --no-fund
python3 configure.py
install -m644 drone-camera.service /etc/systemd/system/
install -D -m644 coturn-network.conf /etc/systemd/system/coturn.service.d/drone-camera-network.conf
systemctl unmask coturn
systemctl daemon-reload
systemctl enable drone-camera coturn
systemctl restart drone-camera coturn
systemctl is-active drone-camera coturn
curl --retry 8 --retry-connrefused --retry-delay 1 -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/latest | grep -qx 401
site=/etc/nginx/conf.d/setmage.com.conf
snippet=/etc/nginx/snippets/drone-camera.conf
backup=$(mktemp -d /var/backups/drone-camera.XXXXXXXX)
cp -p "$site" "$backup/site"
if test -f "$snippet"; then cp -p "$snippet" "$backup/snippet"; fi
echo "nginx backup: $backup"
install -m644 drone-camera.nginx "$snippet"
if ! grep -Fq "include $snippet;" "$site"; then
    test "$(grep -c 'listen 443 ssl http2;' "$site")" = 1
    sed -i "/listen 443 ssl http2;/a\    include $snippet;" "$site"
fi
if ! nginx -t || ! systemctl reload nginx; then
    cp -p "$backup/site" "$site"
    if test -f "$backup/snippet"; then cp -p "$backup/snippet" "$snippet"; fi
    exit 1
fi
