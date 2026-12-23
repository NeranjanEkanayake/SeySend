#!/usr/bin/env bash
# Run ONCE on your PC (Git Bash / WSL) or generate keys with ssh-keygen on Windows,
# then install the public key on the Droplet and the private key as a GitHub secret.
#
# Windows PowerShell equivalent is documented in deploy/CI.md
set -euo pipefail

KEY_DIR="${1:-$HOME/.ssh}"
NAME="${2:-seysend-github-deploy}"
PRIVATE="$KEY_DIR/$NAME"
PUBLIC="$PRIVATE.pub"

mkdir -p "$KEY_DIR"
if [[ -f $PRIVATE ]]; then
  echo "Key already exists: $PRIVATE"
else
  ssh-keygen -t ed25519 -f "$PRIVATE" -C "$NAME" -N ""
fi

echo ""
echo "=== 1) Add this PUBLIC key to the Droplet ==="
echo "ssh root@YOUR_DROPLET_IP"
echo "Then append the line below to /root/.ssh/authorized_keys (or /home/deploy/.ssh/authorized_keys)"
echo ""
cat "$PUBLIC"
echo ""
echo "=== 2) Add PRIVATE key as GitHub secret DROPLET_SSH_KEY ==="
echo "GitHub repo → Settings → Secrets and variables → Actions → New repository secret"
echo "Name: DROPLET_SSH_KEY"
echo "Value: entire contents of: $PRIVATE"
echo ""
echo "Also set:"
echo "  DROPLET_HOST=your.droplet.ip"
echo "  DROPLET_USER=root"
echo "  EXPO_PUBLIC_API_URL_PROD=https://seysend.seyquantalabs.com"
echo "  EXPO_PUBLIC_API_URL_UAT=https://seysend-uat.seyquantalabs.com"
