"""Run as root after installing coturn and the relay on the SetMage host."""
import ipaddress
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess

os.umask(0o077)
domain = 'setmage.com'
wan = ipaddress.IPv4Address(socket.gethostbyname(domain))
if not wan.is_global:
    raise SystemExit('Expected a public IPv4 address for setmage.com')
with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
    s.connect(('1.1.1.1', 53))
    lan = s.getsockname()[0]
env = Path('/etc/drone-camera.env')
if env.exists():
    settings = dict(line.split('=', 1) for line in env.read_text().splitlines())
    password = json.loads(settings['ICE_SERVERS'].strip("'"))[1]['credential']
else:
    password = secrets.token_hex(32)
    ice = [{'urls': f'stun:{domain}:3478'}]
    for transport in ('udp', 'tcp'):
        ice.append({'urls': f'turn:{domain}:3478?transport={transport}',
                    'username': 'drone', 'credential': password})
    env.write_text(f"CAMERA_TOKEN={secrets.token_hex(32)}\n"
                   "PHOTO_DIR=/var/lib/drone-camera/photos\n"
                   f"ICE_SERVERS='{json.dumps(ice)}'\n")
template = Path(__file__).with_name('turnserver.conf.in').read_text()
config = Path('/etc/turnserver.conf')
if not Path('/etc/turnserver.conf.pre-drone').exists():
    subprocess.run(['cp', '-p', config, '/etc/turnserver.conf.pre-drone'], check=True)
config.write_text(template.replace('LAN_IP', lan).replace('WAN_IP', str(wan))
                  .replace('TURN_PASSWORD', password))
subprocess.run(['chown', 'root:turnserver', config], check=True)
config.chmod(0o640)
