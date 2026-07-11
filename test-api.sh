#!/usr/bin/env bash
# Smoke test CPOS API pakai HTTPie.
#   Usage: BASE=https://cpos-api.kuadrattech.my.id ./test-api.sh
# Cert Let's Encrypt belum valid? tambahkan flag --verify=no (lihat HTTP var di bawah).
set -euo pipefail

BASE="${BASE:-https://cpos-api.kuadrattech.my.id}"
EMAIL="${EMAIL:-admin@ciaaaa.test}"
PASSWORD="${PASSWORD:-admin1234}"

# Kalau sertifikat HTTPS belum terbit, ganti jadi: HTTP="http --verify=no"
HTTP="http"

echo "== 1. Health =="
$HTTP GET "$BASE/v1/health"

echo; echo "== 2. Login ($EMAIL) =="
LOGIN_JSON=$($HTTP --print=b POST "$BASE/v1/auth/login" email="$EMAIL" password="$PASSWORD")
echo "$LOGIN_JSON"

# Ambil accessToken (butuh jq). Kalau tak ada jq, copy token manual.
TOKEN=$(echo "$LOGIN_JSON" | jq -r '.accessToken')
echo "TOKEN=${TOKEN:0:24}..."

echo; echo "== 3. Siapa saya (GET /v1/auth/me) =="
$HTTP GET "$BASE/v1/auth/me" "Authorization: Bearer $TOKEN"

echo; echo "== 4. Katalog (produk + modifier, butuh auth) =="
$HTTP GET "$BASE/v1/catalog" "Authorization: Bearer $TOKEN"

echo; echo "== 5. Daftar produk =="
$HTTP GET "$BASE/v1/products" "Authorization: Bearer $TOKEN"

echo; echo "Selesai. Kalau semua 200 & data seed muncul, DB + seed OK."
