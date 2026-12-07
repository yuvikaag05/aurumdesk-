#!/bin/bash
# Run once on a fresh Amazon Linux 2023 EC2 instance, from the folder holding the unpacked bundle:
#   bash aws/setup-server.sh loans.example.com
# The argument is the domain name (or 1-2-3-4.sslip.io style name) that points at this server.
set -euo pipefail
SITE="${1:?usage: bash aws/setup-server.sh your.domain.name}"

# Docker + compose plugin
sudo dnf install -y docker
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"
sudo mkdir -p /usr/local/lib/docker/cli-plugins
sudo curl -fsSL "https://github.com/docker/compose/releases/latest/download/docker-compose-linux-$(uname -m)" -o /usr/local/lib/docker/cli-plugins/docker-compose
sudo chmod +x /usr/local/lib/docker/cli-plugins/docker-compose
# Recent compose needs a newer buildx than the one Amazon Linux ships
BX=$(curl -fsSL -o /dev/null -w '%{url_effective}' https://github.com/docker/buildx/releases/latest | sed 's|.*/||')
ARCH=$(uname -m | sed 's/x86_64/amd64/; s/aarch64/arm64/')
sudo curl -fsSL "https://github.com/docker/buildx/releases/download/$BX/buildx-$BX.linux-$ARCH" -o /usr/local/lib/docker/cli-plugins/docker-buildx
sudo chmod +x /usr/local/lib/docker/cli-plugins/docker-buildx

# 2 GB swap so small instances do not run out of memory while building
if [ ! -f /swapfile ]; then
  sudo dd if=/dev/zero of=/swapfile bs=1M count=2048
  sudo chmod 600 /swapfile; sudo mkswap /swapfile; sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

# Settings for docker compose (random database password, kept only on this server)
if [ ! -f .env ]; then
  umask 077
  printf 'DB_PASSWORD=%s\nSITE_ADDRESS=%s\n' "$(openssl rand -hex 24)" "$SITE" > .env
fi
if [ ! -f .env.production ]; then
  umask 077
  cp .env.production.example .env.production
  sed -i "s|^SESSION_SECRET=.*|SESSION_SECRET=$(openssl rand -hex 32)|; s|^ADMIN_PASSWORD=.*|ADMIN_PASSWORD=$(openssl rand -base64 18 | tr -d '/+=')|; s|^PUBLIC_URL=.*|PUBLIC_URL=https://$SITE|" .env.production
fi
echo
echo "Done. Next: edit .env.production (nano .env.production) to add Twilio, email and Gemini keys,"
echo "note the generated ADMIN_PASSWORD there, then log out and back in and run: docker compose up -d --build"
