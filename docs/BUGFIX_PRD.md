# PRD Bugfix — CIAAAA POS API (kasircia-api)

> **Status:** Draft final — perbaikan bug, BUKAN fitur baru.
> **Repo:** `E:\Sekolah Skenik\Web\File Belajar\JS\kasircia-api` (Node + Express + Prisma + PM2 cluster)
> **Tanggal:** 2026-07-09
> **Baca juga PRD saudara:** `kasir-dashboard/docs/BUGFIX_PRD.md`, `kasircia/docs/BUGFIX_PRD.md`

Dokumen ini WAJIB dibaca penuh sebelum menulis kode.

---

## ★ Prinsip Wajib
1. **API adalah satu-satunya sumber kebenaran** untuk mobile & dashboard. Konsistensi data > mikro-optimasi.
2. **Cluster-safe.** Semua state yang memengaruhi response HARUS shared (Redis/DB), TIDAK boleh per-proses.
3. **Tidak ada breaking change kontrak** kecuali diminta eksplisit di sini (§BUG-API-3 & §standarisasi opsional).

---

## BUG-API-1 — Katalog yang sudah dihapus muncul lagi (stale catalog, prioritas TERTINGGI)

### Gejala (dilaporkan)
- Produk/katalog dihapus di dashboard → **di dashboard tetap benar terhapus** (tidak muncul lagi).
- Tapi **di MOBILE produk yang sudah dihapus muncul kembali**. Ini bug **khusus jalur mobile**.
- Perilaku tidak konsisten (kadang hilang, kadang muncul).

### Kenapa hanya mobile yang kena (PENTING — jangan salah arah)
Dashboard dan mobile memakai endpoint **berbeda** untuk daftar produk:
- **Dashboard** → `GET /products` = query DB langsung, **TANPA cache** (`ProductsController.php:24`). Selalu benar.
- **Mobile** → `GET /catalog` = **pakai cache in-memory per-worker** (`catalog.cache.ts`). Hanya inilah yang basi.

Jadi cache bermasalah ini **hanya menyentuh `/catalog`** (mobile), sama sekali tidak menyentuh
`/products` (dashboard). Itulah sebabnya gejalanya: admin benar terhapus, tapi di HP muncul lagi.

### Akar masalah (SUDAH DIVERIFIKASI)
Cache katalog **dan** counter versi disimpan sebagai `Map` **in-memory per-proses**:

```ts
// src/modules/catalog/catalog.cache.ts
const cache = new Map<string, CatalogEntry>();     // per-proses
const versions = new Map<string, number>();        // per-proses

export function invalidateCatalog(outletId: string): void {
  versions.set(outletId, getCatalogVersion(outletId) + 1);
  cache.delete(outletId);
}
```

Sementara runtime jalan **cluster multi-worker**:

```js
// ecosystem.config.cjs
instances: process.env.WEB_CONCURRENCY || 'max',   // N worker
exec_mode: 'cluster',
```

Alur bug:
1. DELETE produk masuk ke **worker A** → `invalidateCatalog` menaikkan versi & hapus cache **hanya di worker A**.
2. Worker B, C, … **tidak tahu** ada perubahan → versi mereka masih lama, cache lama masih ada.
3. `GET /catalog` dari mobile di-load-balance ke worker B → menyajikan katalog **lama** (produk terhapus muncul lagi) **dengan ETag lama**.
4. Karena ETag antar-worker berbeda-beda untuk versi yang sama, `If-None-Match`→304 jadi tidak reliabel → kadang 200 data basi, kadang 304.

Komentar di file mengklaim "stateless workers → safe to run N of them", padahal cache ini membuat worker **stateful** → inilah sumber bug.

**Multi-worker sudah TERKONFIRMASI di produksi** (bukan asumsi):
- `docker-compose.yml` → `WEB_CONCURRENCY: ${WEB_CONCURRENCY:-2}` → **default 2 worker**.
- `package.json` → `"start:prod": "pm2-runtime start ecosystem.config.cjs"`; `ecosystem.config.cjs` → `exec_mode: 'cluster'`, `instances: WEB_CONCURRENCY || 'max'`.
- **Redis sudah terpasang & jalan** di stack (`redis:7-alpine`, `REDIS_URL` di-set) + repo punya `src/lib/redis.ts` & `src/lib/cache.ts`. Jadi tidak perlu infra baru.

### Perbaikan (WAJIB) — Opsi A: pindahkan versi + cache katalog ke Redis
Ini **satu-satunya solusi yang diterima**. Redis sudah ada, jadi kerjakan langsung dengan `src/lib/redis.ts` / `src/lib/cache.ts`.

Ubah `src/modules/catalog/catalog.cache.ts` dari `Map` in-memory → Redis (semua fungsi jadi `async`):
- `getCatalogVersion(outletId)` → baca counter Redis key `catalog:ver:{outletId}` (default 1 bila belum ada).
- `invalidateCatalog(outletId)` → `INCR catalog:ver:{outletId}` **dan** `DEL catalog:payload:{outletId}`. Karena INCR atomik di Redis, semua worker langsung lihat versi terbaru.
- `getCachedCatalog(outletId)` / `setCachedCatalog(outletId, entry)` → simpan/baca `{version, etag, payload}` (JSON) di key `catalog:payload:{outletId}` dengan TTL wajar (mis. 1 jam).
- ETag WAJIB deterministik terhadap `(version, payload)` untuk SEMUA worker (formula hash `cat-{version}-{sha1(payload)}` sudah oke — pastikan input identik & payload disimpan/dibaca dari Redis yang sama).
- Sesuaikan `src/modules/catalog/catalog.routes.ts`: `await` semua pemanggilan cache/version yang sekarang jadi async.
- Reuse koneksi Redis yang ada; jangan buka koneksi baru per-request.

**Fallback perilaku bila Redis down (WAJIB ditangani, jangan bikin 500):**
Bila Redis tak terjangkau, **jangan** sajikan data dari cache proses lama. Rebuild payload dari DB
apa adanya (lewati layer cache) dan tetap kirim ETag deterministik dari payload — lebih lambat
tapi selalu benar & cluster-safe. Katalog tidak boleh gagal hanya karena cache miss.

> **JANGAN** "menyelesaikan" ini dengan menurunkan `instances` ke 1 — itu mengorbankan
> skalabilitas dan hanya menyembunyikan bug. Boleh HANYA sebagai mitigasi darurat sesaat
> sambil menunggu Opsi A rilis; solusi permanen tetap shared state via Redis.

### Pastikan semua mutasi memanggil invalidasi
Sisir semua route yang mengubah entitas yang masuk payload katalog dan pastikan memanggil
`invalidateCatalog(outletId)`:
- products (create/update/**delete/soft-delete**/toggle active/ubah harga/gambar)
- categories, modifiers & modifier groups, payment methods, store profile
Buat daftar temuan di PR. Ini penting: kalau DELETE produk tidak memanggil invalidasi, bug tetap ada bahkan setelah cache dibuat shared.

### Acceptance criteria
- [ ] Hapus produk di dashboard → dalam ≤ (staleTime mobile 30s) produk hilang di mobile **dan tetap hilang** setelah refresh berkali-kali.
- [ ] Jalankan API dengan `WEB_CONCURRENCY=4` (atau `max`) → hasil `GET /catalog` identik dari semua worker (ETag sama untuk versi sama).
- [ ] `If-None-Match` dengan ETag terbaru → 304; setelah mutasi apa pun → 200 dengan data baru + ETag baru.

---

## BUG-API-2 — Riwayat transaksi tiba-tiba hilang (timezone bucketing)

### Gejala (dilaporkan)
- Di mobile, daftar Riwayat transaksi kadang **tiba-tiba kosong / kehilangan sebagian transaksi** yang seharusnya ada hari itu.

### Akar masalah (SUDAH DIVERIFIKASI)
`GET /orders?date=YYYY-MM-DD` membucket hari pakai **UTC midnight**:

```ts
// src/modules/orders/orders.routes.ts
const start = new Date(`${date}T00:00:00.000Z`);   // ⛔ UTC, bukan waktu outlet
const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
dateFilter = { gte: start, lt: end };
```

Sementara mobile mengirim `date` = **tanggal lokal perangkat (Asia/Jakarta, UTC+7)**
(lihat `kasircia/src/features/pos/hooks/useOrders.ts` → `todayStr()`).

Akibat skew 7 jam:
- Transaksi jam 00:00–06:59 **waktu Jakarta** tersimpan sebagai hari **kemarin** dalam UTC → tidak muncul di "hari ini".
- Saat hari UTC berganti (07:00 WIB), jendela filter bergeser → transaksi pagi "menghilang" dari daftar hari ini.

### Perbaikan (WAJIB) — bucket berdasarkan timezone outlet
1. Tentukan timezone outlet. Kalau belum ada, gunakan konstanta `Asia/Jakarta` (dan/atau field `outlet.timezone`). Sepakati dengan mobile & dashboard.
2. Konversi `date` (tanggal lokal outlet) → rentang UTC yang benar:
   - Untuk `Asia/Jakarta` (UTC+7, tanpa DST): `start = new Date(`${date}T00:00:00+07:00`)`, `end = start + 24h`.
   - Idealnya gunakan util timezone (mis. `date-fns-tz`/`luxon`) agar aman bila timezone outlet berubah.
3. Terapkan bucketing yang sama di `GET /orders` (list) **dan** endpoint report/agregat lain yang memfilter per-hari, agar dashboard & mobile konsisten.

> **Alternatif kontrak (opsional, koordinasikan):** terima juga `from`/`to` ISO datetime eksplisit
> dari client dan pakai apa adanya. Kalau ini dipilih, mobile & dashboard harus ikut berubah.
> Untuk perbaikan minimal & tanpa breaking change, cukup benahi konversi timezone di server.

### Acceptance criteria
- [ ] Transaksi dibuat jam 08:00 WIB dan jam 23:30 WIB pada tanggal X → keduanya muncul di `GET /orders?date=X`.
- [ ] Transaksi jam 00:30 WIB tanggal X muncul di `date=X` (bukan X-1).
- [ ] Jumlah transaksi "hari ini" di mobile == di dashboard untuk tanggal & outlet sama.

---

## BUG-API-3 — Dukungan shift end-to-end (pendukung fix mobile)

### Konteks
Mobile akan mulai mengirim `shiftId` pada order dan memakai `/shifts/open|close|current`
(lihat `kasircia/docs/BUGFIX_PRD.md`). API **sudah** punya endpoint ini
(`src/modules/shifts/shifts.routes.ts`) dan `POST /orders` **sudah** menerima `shiftId` opsional.

### Yang perlu dipastikan/diperbaiki di API
1. **`shiftId` benar-benar tersimpan di order.** Verifikasi `createOrder` (`orders.service.ts`)
   menuliskan `shiftId` ke DB. Saat ini route menerus `shiftId: body.shiftId ?? null` — pastikan service memakainya, bukan mengabaikannya.
2. **`POST /orders/sync` juga meneruskan `shiftId`.** Body `CreateOrderBody` sudah punya `shiftId`,
   pastikan loop sync meneruskannya ke `createOrder` (saat ini `shiftId: o.shiftId ?? null` — cek service memakainya).
3. **Hitungan close shift benar.** `POST /shifts/close` menghitung `cashSales` dari
   `order where shiftId = shift.id AND status='paid' AND paymentMethod='tunai'`. Ini hanya benar
   bila order membawa `shiftId` (lihat #1). Tambahkan test: buat shift → beberapa order tunai + qris
   dengan `shiftId` itu → close → `expectedCash = openingCash + totalTunai`, `variance` benar.
4. **Validasi opsional (disarankan):** saat `POST /orders` menerima `shiftId`, boleh validasi
   bahwa shift tersebut `open` dan milik `userId`+`outletId` yang sama; kalau tidak, tolak/normalkan.
   Jangan sampai membuat order gagal saat offline-sync — putuskan perilaku dan dokumentasikan.

### Acceptance criteria
- [ ] Order yang dibuat saat ada shift terbuka tersimpan dengan `shiftId` terisi (cek DB).
- [ ] Order via `/orders/sync` juga membawa `shiftId`.
- [ ] `POST /shifts/close` mengembalikan `cashSales`/`expectedCash`/`variance` yang benar sesuai order tunai selama shift.
- [ ] `GET /shifts/current` mengembalikan shift terbuka milik kasir.

---

## FEAT-API-1 — Endpoint bulk-delete (untuk hapus massal di dashboard)

### Konteks
Dashboard menambah checkbox pilih-banyak + "Hapus terpilih" (lihat
`kasir-dashboard/docs/BUGFIX_PRD.md` §FEAT-DASH-1). User memilih pendekatan **endpoint bulk atomik**
di API (bukan loop klien).

### Endpoint baru (per resource yang sudah punya DELETE tunggal)
Buat untuk: **products, categories, modifier-groups, suppliers, ingredients, users, outlets.**
(Metode pembayaran belum punya delete → dikecualikan.)

Bentuk seragam:
```
POST /v1/<resource>/bulk-delete
Body: { ids: string[] }           // 1..N id, divalidasi zod (min 1, batasi mis. max 100)
Resp: { deleted: number }         // jumlah baris yang benar-benar terhapus
```

### Aturan WAJIB (samakan dengan delete tunggal yang sudah ada)
1. **RBAC identik** dengan delete tunggal masing-masing (mis. categories/modifiers/suppliers/
   ingredients = `admin|manager`; users/outlets = `admin`).
2. **Scope outlet WAJIB** (kecuali resource global-admin seperti outlets/users sesuai model
   tenancy — lihat [[kasircia-api-tenancy-model]]). Untuk entitas outlet-scoped, hapus HANYA baris
   milik `outletId` aktor: `updateMany({ where: { id: { in: ids }, outletId }, data: { deletedAt: now } })`.
   `deleted` = `count`. Jangan pernah menghapus by-id tanpa filter outlet (hindari IDOR massal —
   lihat pola guard yang sudah dipakai di delete tunggal).
3. **Soft-delete** (set `deletedAt`/`isActive=false`) konsisten dengan delete tunggal tiap resource.
4. **Invalidasi katalog** untuk entitas yang masuk payload katalog (products, categories,
   modifier-groups): panggil `await invalidateCatalog(outletId)` sekali setelah bulk.
5. **Audit**: tulis satu entri audit `bulk_delete` berisi `{ ids, deleted }` (atau per-id bila perlu granular).
6. **Atomik**: bungkus dalam satu transaksi bila ada efek turunan (mis. products → productModifierGroup/recipe cleanup mengikuti pola delete tunggal).
7. **Guard self-delete** pada users (actor tak boleh menghapus dirinya) — sama seperti delete tunggal.

### Acceptance criteria
- [ ] `POST /<resource>/bulk-delete { ids }` menghapus hanya baris milik outlet aktor; balikan `deleted` benar.
- [ ] Id milik outlet lain dalam `ids` diabaikan (tidak terhapus) — tidak bocor lintas-outlet.
- [ ] RBAC & soft-delete konsisten dengan delete tunggal.
- [ ] Katalog ter-invalidate untuk products/categories/modifier-groups.
- [ ] Test: bulk-delete campuran id valid + id outlet lain → hanya yang valid terhapus.

---

## Standarisasi envelope (opsional tapi disarankan)
Bug dashboard BUG-DASH-1 berakar pada ketidakseragaman: list balikin data telanjang,
detail dibungkus `{ order }`. Pertimbangkan menyeragamkan konvensi response (mis. semua
resource dibungkus key entitasnya, atau semua telanjang) dan dokumentasikan di `API_PRD.md`.
Bila diubah, koordinasikan dengan dashboard & mobile karena ini breaking change.
