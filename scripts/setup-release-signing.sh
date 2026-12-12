#!/usr/bin/env bash
set -euo pipefail

command -v keytool >/dev/null || { echo "keytool is required (install a JDK 17+)."; exit 1; }
command -v gh >/dev/null || { echo "GitHub CLI (gh) is required."; exit 1; }
gh auth status >/dev/null
gh repo view >/dev/null

KEY_ALIAS="myearning-upload"
KEY_DIR="$HOME/.myearning"
KEYSTORE_FILE="$KEY_DIR/myearning-upload.jks"
mkdir -p "$KEY_DIR"
chmod 700 "$KEY_DIR"

read -r -s -p "Enter the keystore password (12+ characters): " STORE_PASSWORD
echo
read -r -s -p "Enter the private-key password (may be the same): " KEY_PASSWORD
echo

if [ "${#STORE_PASSWORD}" -lt 12 ] || [ "${#KEY_PASSWORD}" -lt 12 ]; then
  echo "Both passwords must be at least 12 characters."
  exit 1
fi

if [ -e "$KEYSTORE_FILE" ]; then
  echo "Reusing existing permanent keystore at $KEYSTORE_FILE."
  keytool -list -keystore "$KEYSTORE_FILE" -storepass "$STORE_PASSWORD" -alias "$KEY_ALIAS" >/dev/null
else
  keytool -genkeypair -v -noprompt \
    -keystore "$KEYSTORE_FILE" \
    -storetype JKS \
    -storepass "$STORE_PASSWORD" \
    -keypass "$KEY_PASSWORD" \
    -alias "$KEY_ALIAS" \
    -keyalg RSA -keysize 4096 -validity 10000 \
    -dname "CN=MyEarning AI, OU=Android, O=DigiHisaab"
fi

chmod 600 "$KEYSTORE_FILE"

KEYSTORE_BASE64="$(base64 -w 0 "$KEYSTORE_FILE")"
printf '%s' "$KEYSTORE_BASE64" | gh secret set MYEAR_KEYSTORE_BASE64
printf '%s' "$STORE_PASSWORD" | gh secret set MYEAR_KEYSTORE_PASSWORD
printf '%s' "$KEY_ALIAS" | gh secret set MYEAR_KEY_ALIAS
printf '%s' "$KEY_PASSWORD" | gh secret set MYEAR_KEY_PASSWORD

FINGERPRINT="$(keytool -list -v -keystore "$KEYSTORE_FILE" -storepass "$STORE_PASSWORD" -alias "$KEY_ALIAS" | sed -n 's/^.*SHA256: /SHA256: /p')"
unset KEYSTORE_BASE64 STORE_PASSWORD KEY_PASSWORD

echo
echo "Permanent release signing key created and GitHub Actions secrets configured."
echo "Securely back up this file; it is required for every future app update:"
echo "$KEYSTORE_FILE"
echo "$FINGERPRINT"
echo
echo "IMPORTANT: This new key differs from the old temporary debug certificate."
echo "The first APK signed with it cannot update the old debug-signed installation in place."
echo "Do not uninstall the existing app until cloud/local-data migration has been reviewed."
