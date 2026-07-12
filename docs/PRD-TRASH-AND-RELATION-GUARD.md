# PRD — Sampah (Trash), Pemulihan, Hapus Permanen & Guard Relasi

> **Repo ini:** `kasircia-api` (Express + Prisma + Postgres + Zod)
> **Diminta oleh:** dashboard admin (`kasir-dashboard`) — lihat `kasir-dashboard/docs/BUGFIX_PRD_V2.md` item **#5** dan **#10**
> **Tanggal:** 2026-07-12
> **Metode:** **TDD — tulis test dulu, pastikan MERAH, baru tulis kode, sampai HIJAU.**

---

## ⚠️ BACA INI DULU — Kondisi data saat ini (sudah diverifikasi, bukan dugaan)

Dashboard menampilkan pesan **"Produk dihapus. Anda masih bisa memulihkannya."** Padahal
**tidak ada satu pun UI atau endpoint untuk melihat daftar item yang terhapus.** Jadi pertanyaan
"data yang sudah saya hapus itu ke mana?" harus dijawab dengan jelas:

### Jawabannya: data TIDAK hilang, tapi jadi residu yang tak terjangkau

1. **Baris tetap ada di database, selamanya.** `DELETE` di API bukan hard delete — semuanya
   `UPDATE ... SET "deletedAt" = now()`. Contoh: `products.routes.ts` (`DELETE /:id`),
   `categories.routes.ts`, `modifiers.routes.ts`. Model dengan `deletedAt`: `Outlet`, `User`,
   `Category`, `Product`, `ModifierGroup`, `Modifier`, `PaymentMethod`, `Ingredient`, `Supplier`.
2. **Tapi tidak ada cara melihatnya.** Semua endpoint list memfilter `where: { deletedAt: null }`.
   Tidak ada query param `trashed`. Jadi begitu dihapus, baris itu **lenyap dari seluruh
   permukaan aplikasi** meski masih duduk di tabel.
3. **Pemulihan hanya sebagian, dan tanpa UI.** `POST /:id/restore` **ADA** untuk `products`,
   `categories`, `ingredients`, `users`. **TIDAK ADA** untuk `modifier-groups`, `suppliers`,
   `outlets` — resource itu sekali dihapus benar-benar **tidak bisa dipulihkan lewat API**.
   Dan karena tidak ada halaman Sampah, admin bahkan tidak tahu id apa yang harus dipulihkan.
4. **Bukan "duplikat", tapi memang residu.** Nama tidak ikut terkunci: pengecekan duplikat
   memfilter `deletedAt: null`, jadi admin tetap bisa membuat produk baru bernama sama. Tidak ada
   error unique-constraint. Yang menumpuk adalah **baris mati** yang tak pernah dibersihkan.
5. **Efek samping yang sudah TERBUKTI terjadi di produksi** — referensi menggantung, karena
   tidak ada guard relasi:

   - `ProductModifierGroup` (pivot) tetap menunjuk `ModifierGroup` yang sudah dihapus.
     **Sudah ditemukan 1 kasus nyata di API produksi:** sebuah produk punya 3 baris pivot, salah
     satunya menunjuk grup yang `deletedAt`-nya terisi, sehingga di form edit produk grup itu
     tampil tanpa nama.
   - `Product.categoryId` bisa tetap menunjuk `Category` yang sudah dihapus.
   - **Gambar Cloudinary produk yang dihapus tidak pernah dibersihkan** → aset yatim menumpuk di
     CDN selamanya (`imagePublicId` masih tersimpan, tapi tak ada yang menghapusnya).

**Kesimpulan:** data lama **aman dan masih bisa diselamatkan**. Setelah PRD ini dikerjakan,
semuanya akan muncul kembali di halaman Sampah dan bisa dipulihkan atau dihapus permanen.
**Tidak ada data yang perlu dimigrasi atau dibuang.**

---

## ⚠️ KEPUTUSAN — SUDAH DIKONFIRMASI PEMILIK PRODUK (2026-07-12)

Pertanyaan berikut **wajib** dikonfirmasi sebelum koding, dan sudah dijawab. Jangan menyimpang
dari jawaban ini tanpa konfirmasi ulang.

**K1. Hapus permanen — siapa yang boleh?**
→ **`requireRole('admin', 'manager')`** — sama seperti aksi katalog lainnya.

**K2. Hapus permanen produk yang pernah terjual?**
→ **TOLAK.** Bila produk punya `OrderItem`, `DELETE /products/:id/force` harus membalas
`409` dengan `details = { reason: 'in_use', entity: 'order', count }`.
*Konteks: `OrderItem.productId` nullable dan `nameSnapshot` menyimpan nama, jadi struk lama
sebenarnya tidak rusak — tetapi laporan yang mengelompokkan per `productId` (mis. top-products)
akan kehilangan atribusi. Karena itu penjualan historis dilindungi.*

**K3. Guard relasi — tolak, atau lepaskan otomatis?**
→ **TOLAK** dengan `409 in_use` + jumlah pemakai. Dashboard sudah siap menanganinya.

**K4. Retensi otomatis Sampah?** → **Tidak.** Purge hanya manual lewat hapus permanen.

---

## Kontrak yang diminta dashboard

Dashboard sudah memetakan error `409` berbentuk berikut menjadi pesan ramah
(`InteractsWithPosApi::throwPosError`), jadi **bentuk ini mengikat**:

```jsonc
// 409 saat menghapus resource yang masih direferensikan
{
  "error": {
    "code": "CONFLICT",
    "message": "Category is still in use",
    "details": { "reason": "in_use", "entity": "product", "count": 3 }
  }
}
```

`details.entity` yang dikenali dashboard: `product`, `ingredient`, `purchase`, `order`.
Lempar dengan helper yang sudah ada:

```ts
throw errors.conflict('Category is still in use', { reason: 'in_use', entity: 'product', count });
```

---

## Lingkup pekerjaan

### A. Guard relasi saat soft-delete (item #10)

Sebelum `deletedAt` di-set, hitung pemakaian; bila > 0 → `409 in_use`.

| Resource dihapus  | Cek pemakaian oleh                            | entity         |
| ----------------- | --------------------------------------------- | -------------- |
| `Category`      | `Product` aktif dgn `categoryId` itu      | `product`    |
| `ModifierGroup` | `ProductModifierGroup` → `Product` aktif | `product`    |
| `Supplier`      | `Ingredient` aktif dgn `supplierId` itu   | `ingredient` |
| `Uom`           | `Ingredient` aktif dgn `uomId` itu        | `ingredient` |

> "Aktif" = `deletedAt: null`. Produk yang sudah di-soft-delete **tidak** menghalangi penghapusan.

Berlaku juga untuk **bulk-delete**: bila ada satu saja yang masih dipakai, **tolak seluruh batch**
(atomik) dengan `409 in_use` — jangan hapus sebagian.

### B. Daftar item terhapus (item #5)

`GET /v1/<resource>/trashed` → `{ "data": [...] }`, hanya `deletedAt: { not: null }`, di-scope
`outletId`, urut `deletedAt` terbaru dulu.
Resource: `products`, `categories`, `modifier-groups`, `ingredients`, `suppliers`, `users`, `outlets`.

> **Hati-hati urutan route Express:** daftarkan `/trashed` **sebelum** `/:id`, kalau tidak
> `/trashed` akan tertangkap sebagai `:id` dan balas 404.

### C. Lengkapi restore yang hilang

`POST /v1/<resource>/:id/restore` untuk `modifier-groups`, `suppliers`, `outlets`
(ikuti pola `products.routes.ts:249`). Harus `400` bila item tidak dalam keadaan terhapus.

### D. Hapus permanen

`DELETE /v1/<resource>/:id/force` — hanya untuk item yang **sudah** soft-deleted (kalau belum →
`400`). Wajib:

- Hapus baris turunan yang tidak ter-cascade.
- **Produk: hapus aset Cloudinary** (`imagePublicId`) via `deleteImage()` sebelum baris dihancurkan
  — kalau tidak, aset yatim akan menumpuk selamanya.
- Tulis `audit()` dengan action `force_delete`.
- Patuhi keputusan **K1** (RBAC) dan **K2** (produk yang pernah terjual).

---

## TDD — tulis test ini DULU, pastikan MERAH

Letakkan di `tests/integration/trash.test.ts` dan `tests/integration/relation-guard.test.ts`.
Pakai `tests/helpers.ts` (`api`, `login`, `bearer`). Jalankan: `npm test`.
(Postgres test: container `kasircia-postgres` di `:5433`, di-reset & seed otomatis oleh
`tests/global-setup.ts`.)

Kasus wajib:

**Guard relasi**

1. Hapus kategori yang dipakai produk → `409`, `details.reason === 'in_use'`, `entity === 'product'`, `count > 0`; kategori **tetap** tidak ter-`deletedAt`.
2. Hapus grup modifier yang menempel ke produk → `409 in_use`.
3. Hapus kategori yang **tidak** dipakai → `204`, dan kategori muncul di `/categories/trashed`.
4. Kategori yang hanya dipakai produk **yang sudah terhapus** → boleh dihapus (`204`).
5. Bulk-delete berisi satu item yang masih dipakai → **seluruh batch ditolak** `409`, tidak ada yang terhapus.

**Sampah / restore / force**
6. `GET /products/trashed` hanya memuat yang `deletedAt` terisi, tidak memuat yang aktif.
7. Soft-delete produk → muncul di `/products/trashed` → `POST /:id/restore` → hilang dari trashed & muncul lagi di `GET /products`.
8. `restore` pada item yang **tidak** terhapus → `400`.
9. `DELETE /:id/force` pada item yang **belum** soft-deleted → `400`.
10. Soft-delete → `force` → baris benar-benar hilang (`GET /:id` → `404`, tidak ada di trashed).
11. Force-delete produk bergambar → `imagePublicId` ikut dibersihkan dari Cloudinary (mock `lib/cloudinary`).
12. Restore grup modifier / supplier / outlet (endpoint baru) bekerja.
13. Isolasi tenant: `/trashed`, `restore`, `force` **tidak** boleh menyentuh outlet lain (ikuti pola `tenant-isolation.test.ts`).
14. RBAC sesuai keputusan **K1**.

---

## Acceptance criteria

- [X] Semua test di atas HIJAU (`npm test`), termasuk suite lama yang tidak boleh regresi.
- [X] `npm run typecheck` bersih.
- [X] Menghapus resource yang masih dipakai **selalu** ditolak `409` dengan `details.reason='in_use'`.
- [X] Setiap resource ber-`deletedAt` punya `/trashed`, `/restore`, `/force`.
- [X] Force-delete produk tidak meninggalkan aset yatim di Cloudinary.
- [X] Tidak ada referensi menggantung baru yang bisa tercipta.
- [X] Perilaku diuji di container Docker (Postgres test `:5433`), bukan hanya unit murni.
