#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

DOMAIN="authguard.duckdns.org"
EMAIL="${1:-admin@authguard.local}"

mkdir -p certbot/conf certbot/www

echo "Requesting Let's Encrypt SSL certificate for ${DOMAIN}..."
docker run --rm \
  -v "$(pwd)/certbot/conf:/etc/letsencrypt" \
  -v "$(pwd)/certbot/www:/var/www/certbot" \
  certbot/certbot certonly \
  --webroot -w /var/www/certbot \
  -d "${DOMAIN}" \
  --email "${EMAIL}" \
  --agree-tos --no-eff-email --non-interactive

echo "Restarting nginx with HTTPS enabled..."
docker compose restart nginx
echo "SSL enabled! Visit https://${DOMAIN}"
