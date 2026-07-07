# PRD — Migrasi Produk ke Gambar (Cloudinary)

**Untuk:** AI/developer yang memelihara **dashboard Laravel (existing)**
**Dari:** Backend API `kasircia-api` (Express + Prisma + PostgreSQL)
**Tanggal:** 2026-07-07
**Status:** Sudah ter-deploy di API. Dashboard perlu menyesuaikan.

---

## 1. Ringkasan Perubahan

Produk **tidak lagi** memakai "tile berwarna + badge 2 huruf". Sekarang setiap produk
memakai **gambar (image)** yang disimpan di **Cloudinary** (CDN). API hanya menyimpan
URL + handle-nya di Postgres; file gambarnya sendiri ada di Cloudinary.

### Yang DIHAPUS (breaking)
| Field lama | Status |
|---|---|
| `tileColor` (string hex, mis. `#79CBAE`) | **Dihapus** dari schema, request, response, dan `/catalog` |
| `badge` (string 2 huruf, mis. `MC`) | **Dihapus** dari schema, request, response, dan `/catalog` |

### Yang DITAMBAH
| Field baru | Tipe | Keterangan |
|---|---|---|
| `imageUrl` | `string \| null` | URL gambar (sudah ada sebelumnya, kini jadi cara utama tampilan produk) |
| `imagePublicId` | `string \| null` | Handle Cloudinary untuk replace/hapus gambar |

> **Aksi wajib dashboard:** hapus semua UI/kolom/DB-mirror yang merujuk `tileColor` dan
> `badge`. Kirim/terima field itu lagi = diabaikan (create/patch) dan tidak akan muncul di response.

---

## 2. Kontrak API Baru (yang dipakai dashboard)

Base URL: `/v1`. Semua butuh header `Authorization: Bearer <accessToken>`.
Upload gambar butuh role **admin** atau **manager**.

### 2.1 Upload / ganti gambar produk
```
POST /v1/products/:id/image
Content-Type: multipart/form-data
Field: file = <binary image>   (image/* saja, maks 5 MB)
```
Response `201`:
```json
{
  "product": { "id": "...", "imageUrl": "https://res.cloudinary.com/.../products/xxx.png",
               "imagePublicId": "kasircia/products/xxx", "version": 3, "...": "..." },
  "image": { "url": "...", "publicId": "...", "width": 300, "height": 300,
             "format": "png", "bytes": 6278 }
}
```
Catatan:
- Upload akan **mengganti** gambar lama (asset lama otomatis dihapus dari Cloudinary).
- Jika Cloudinary belum dikonfigurasi di server → `503 IMAGE_UPLOAD_DISABLED`.
- File bukan gambar / > 5 MB → `400 BAD_REQUEST`.

### 2.2 Hapus gambar produk
```
DELETE /v1/products/:id/image
```
Response `200`: produk dengan `imageUrl` & `imagePublicId` = `null`.

### 2.3 Create / update produk (JSON) — tidak berubah polanya
`POST /v1/products` dan `PATCH /v1/products/:id` menerima `imageUrl` (opsional, harus URL valid),
**tanpa** `tileColor`/`badge` lagi. Untuk mengunggah file gunakan endpoint 2.1 (bukan JSON).

### 2.4 Catalog (dipakai untuk render grid produk)
`GET /v1/catalog` → tiap produk kini punya `imageUrl` (string|null) dan **tidak lagi**
punya `tileColor`/`badge`.

---

## 3. Yang Harus Disesuaikan di Dashboard Laravel

1. **Migration DB lokal (jika dashboard mirror produk):**
   - Drop kolom `tile_color` / `badge` (atau `tileColor`/`badge`) bila ada.
   - Tambah kolom `image_url` (nullable) dan `image_public_id` (nullable) bila belum ada.

2. **Model / DTO (`Product`):**
   - Hapus atribut `tileColor`, `badge` dari `$fillable`, cast, resource/transformer.
   - Tambah `imageUrl`, `imagePublicId`.

3. **Form produk (Blade/Livewire/Inertia):**
   - Hapus input color picker & input badge.
   - Tambah input `<input type="file">` untuk gambar.
   - Alur simpan: buat/update produk via JSON dulu → lalu jika ada file,
     kirim ke `POST /v1/products/:id/image` (multipart, field **`file`**).

4. **Tampilan grid/list produk:**
   - Ganti render "kotak warna + 2 huruf" menjadi `<img src="{{ imageUrl }}">`.
   - **Fallback** bila `imageUrl` null: tampilkan placeholder (mis. inisial nama produk atau ikon default) — jangan pakai `tileColor` lagi.

5. **Optimasi gambar (opsional tapi disarankan):**
   Cloudinary bisa transformasi via URL. Untuk thumbnail hemat bandwidth, sisipkan
   `f_auto,q_auto` (dan resize) setelah `/upload/`:
   ```
   .../image/upload/f_auto,q_auto,w_200,h_200,c_fill/v1/kasircia/products/xxx
   ```
   `f_auto` = format terbaik (WebP/AVIF), `q_auto` = kualitas otomatis, `c_fill,w,h` = crop thumbnail.

6. **HTTP client dashboard → API:**
   - Endpoint upload memakai `multipart/form-data`, **bukan** JSON. Pakai
     `Http::attach('file', $contents, $filename)->post(...)` (Laravel HTTP client).
   - Sertakan `Authorization: Bearer` seperti request lain.

7. **Import massal produk (jika dipakai):**
   `POST /v1/products/import` — kolom baris: `name, basePrice, categoryName?, sku?, imageUrl?`.
   `tileColor`/`badge` sudah dihapus dari format import.

---

## 4. Catatan Operasional

- Kredensial Cloudinary di-set sebagai env server API (`CLOUDINARY_CLOUD_NAME`,
  `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`). Dashboard **tidak perlu** kredensial ini —
  dashboard cukup memanggil endpoint upload API dan menampilkan `imageUrl` yang dikembalikan.
- Penyimpanan Postgres tetap ringan: hanya 2 string pendek per produk, bukan blob biner.
- Gambar lama otomatis dibersihkan saat diganti; tidak ada orphan di CDN.

---

## 5. Checklist Cepat untuk AI Dashboard
- [ ] Hapus referensi `tileColor` & `badge` (DB, model, form, view, validasi).
- [ ] Tambah `imageUrl` + `imagePublicId`.
- [ ] Ganti tile warna → `<img>` dengan fallback placeholder.
- [ ] Tambah upload file → `POST /v1/products/:id/image` (multipart `file`).
- [ ] Tambah tombol hapus gambar → `DELETE /v1/products/:id/image`.
- [ ] (Opsional) Pakai `f_auto,q_auto,c_fill,w,h` untuk thumbnail.
- [ ] Update format import (`imageUrl` menggantikan `tileColor`/`badge`).
