# Dokumentasi Format File `.sketch` (MiniKarya v3)

Dokumen ini menjelaskan spesifikasi lengkap format file **`.sketch`** yang digunakan oleh **MiniKarya**, berdasarkan implementasi `serializeDoc()`, `serializeState()`, dan `loadDocument()` pada `app.js`.

---

## 1. Gambaran Umum & Struktur Tingkat Atas

File `.sketch` adalah file **JSON** standar dengan ekstensi `.sketch`.

```json
{
  "format": "minikarya",
  "version": 3,
  "created": "2026-12-02T06:00:00.000Z",
  "state": {
    "points": {},
    "entities": {},
    "constraints": {},
    "mates": {},
    "layers": [
      { "id": 1, "name": "Layer 1", "visible": true, "locked": false }
    ],
    "nextLayerId": 2,
    "nextId": 1
  },
  "view": {
    "cx": 0,
    "cy": 0,
    "zoom": 1
  }
}
```

### Aturan Sistem Koordinat & Satuan
* **Satuan:** Milimeter (**mm**).
* **Sistem Koordinat (Versi 3):** **Y-down** (sama seperti layar/SVG: `x` membesar ke kanan, `y` membesar ke bawah). *(Catatan: dokumen versi < 3 menggunakan Y-up dan otomatis dikonversi saat dimuat).*
* **ID Unik:** Semua `point`, `entity`, dan `constraint` berbagi ruang ID integer positif (`1, 2, 3, ...`) yang dicatat oleh `nextId` (harus lebih besar dari ID tertinggi yang ada).

---

## 2. `state.points`

Menyimpan semua titik geometri. Key adalah string dari ID integer (`"1"`, `"2"`, dst.).

### Format Ringkas (Standar v3 — Direkomendasikan)
```json
"points": {
  "1": [10.5, 20.25],
  "2": [110.5, 20.25, 1]
}
```
* `[x, y]`: koordinat dalam mm (dibulatkan 2 desimal).
* `[x, y, 1]`: elemen ketiga bernilai `1` menandakan `pr: true` (titik terkunci/pinned/prioritas).

*(Format lama `{ "x": 10.5, "y": 20.25 }` juga masih didukung saat dibaca oleh `loadDocument`, namun format array `[x, y]` lebih ringkas).*

---

## 3. `state.layers` & `state.nextLayerId`

Daftar layer dokumen. Minimal harus ada 1 layer.
```json
"layers": [
  { "id": 1, "name": "Layer 1", "visible": true, "locked": false }
],
"nextLayerId": 2
```

---

## 4. `state.entities`

Key adalah string dari ID entity (`"3"`, `"4"`, dst.). Setiap entity memiliki properti umum:
* `id` (number): sama dengan key.
* `type` (string): salah satu dari `line`, `circle`, `arc`, `spline`, `text`, `art`, `part`, `image`, `array`, `note`.
* `color` (string, opsional): warna hex (default `"#000000"`).
* `layer` (number, opsional): ID layer (default `1`).
* `name` (string, opsional): nama objek (maks 80 karakter).
* `group` (string, opsional): ID/nama grup.
* `fill` (string, opsional): `"gray"` atau `"yellow"` (untuk loop tertutup).
* `sortWeight` (number, opsional): bobot urutan potong (`-100` sampai `100`).
* `depth` (number, opsional): override kedalaman potong dalam mm (`> 0`).

Berikut detail masing-masing `type`:

### A. `line` (Garis Lurus)
Menghubungkan dua point `a` dan `b`.
```json
{
  "id": 3,
  "type": "line",
  "a": 1,
  "b": 2,
  "color": "#000000",
  "layer": 1
}
```

### B. `circle` (Lingkaran)
Berpusat di point `c` dengan jari-jari `r` (mm, minimal `0.01`).
```json
{
  "id": 4,
  "type": "circle",
  "c": 1,
  "r": 25.5,
  "color": "#000000",
  "layer": 1
}
```

### C. `arc` (Busur Lingkaran)
Busur dari titik awal `s` ke titik akhir `e` dengan pusat `c` (ID point).
```json
{
  "id": 5,
  "type": "arc",
  "c": 1,
  "s": 2,
  "e": 3,
  "color": "#000000",
  "layer": 1
}
```

### D. `spline` (Kurva Bézier / Polyline)
Kurva melalui daftar point `pts` (minimal 2 point ID).
```json
{
  "id": 6,
  "type": "spline",
  "pts": [1, 2, 3, 4],
  "closed": true,
  "hs": {
    "o": [[10, 0], [0, 10], null, null],
    "i": [null, [-10, 0], [0, -10], null]
  },
  "color": "#000000",
  "layer": 1
}
```
* `closed` (boolean, opsional): `true` jika kurva tertutup.
* `hs` (object/null, opsional): handle Bézier kubik untuk setiap node di `pts` (`o` = out-handle, `i` = in-handle). Panjang `hs.o` dan `hs.i` harus sama dengan `pts.length`. Tiap elemen berupa `[dx, dy]` relatif atau `null`. Jika `hs` tidak ada/null, kurva dihitung otomatis.

### E. `text` (Teks)
Teks ditempatkan dalam frame 3 titik: `p0` (sudut kiri-atas), `pw` (sudut kanan-atas/lebar), `ph` (sudut kiri-bawah/tinggi).
```json
{
  "id": 7,
  "type": "text",
  "p0": 1,
  "pw": 2,
  "ph": 3,
  "guide": [4, 5],
  "text": "Halo Dunia",
  "font": "sans-serif",
  "weight": 400,
  "italic": false,
  "tracking": 0,
  "leading": 125,
  "align": "left",
  "single": false,
  "color": "#000000",
  "layer": 1
}
```
* `guide` (array of entity IDs, opsional): daftar ID `line` pembentuk frame pembatas.
* `leading`: jarak baris dalam persen (`50`–`400`, default `125`).
* `align`: `"left"`, `"center"`, atau `"right"`.
* `single`: `true` untuk font single-line (seperti Hershey).

### F. `art` (Grup Vektor / Hasil Import SVG/DXF/Generator)
Sama seperti `text`, menggunakan frame 3 titik (`p0`, `pw`, `ph`) dan koordinat kontur **ternormalisasi** `[u, v]` (rentang `0.0` sampai `1.0` di dalam frame, 6 desimal).
```json
{
  "id": 8,
  "type": "art",
  "p0": 1,
  "pw": 2,
  "ph": 3,
  "guide": [],
  "contours": [
    [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]
  ],
  "closed": [true],
  "ratio": 1,
  "color": "#000000",
  "layer": 1
}
```
* `contours`: array of loops, tiap loop adalah array titik `[u, v]`.
* `closed`: array boolean sejajar dengan `contours`.
* `contourColors` & `contourFills` (opsional): array sejajar dengan `contours` untuk warna/fill per kontur.
* `curveSrc` (opsional): menyimpan node Bézier asli (`{ closed, curved, n: [{ p: [u,v], o: [u,v]|null, i: [u,v]|null }] }`). Jika `curveSrc` ada dan `curved: true`, `contours` boleh dihilangkan karena akan diregenerasi otomatis saat file dibuka.

### G. `part` (Komponen / Frozen Master)
Objek mandiri yang tidak bergantung pada `state.points`. Koordinat `polylines` menggunakan **mm lokal**.
```json
{
  "id": 9,
  "type": "part",
  "polylines": [
    [[0, 0], [50, 0], [50, 30], [0, 30], [0, 0]]
  ],
  "pose": { "tx": 100, "ty": 50, "rot": 0 },
  "grounded": false,
  "fixed": false,
  "color": "#000000",
  "name": "Bracket A",
  "layer": 1
}
```

### H. `note` (Catatan)
Menempel pada satu point `p`.
```json
{
  "id": 10,
  "type": "note",
  "p": 1,
  "text": "Lubang M4",
  "layer": 1
}
```

### I. `image` (Gambar Referensi)
Menempel pada frame 3 titik (`p0`, `pw`, `ph`) dengan `src` berupa Data URL / path gambar, `iw` (lebar asli px), `ih` (tinggi asli px), `ratio`.

### J. `array` (Pola Array / Clone)
Menyimpan `kind` (`"grid"`, `"polar"`, `"guide"`, atau `"clone"`), `params`, `masters` (array ID entity master), dan `shapes` (hasil snapshot polyline).

---

## 5. `state.constraints` & `state.mates`

* `constraints`: menyimpan relasi geometris antar point/entity. Contoh umum:
  * `fix`: `{ "id": 11, "type": "fix", "p": 1 }`
  * `distance`: `{ "id": 12, "type": "distance", "p1": 1, "p2": 2, "value": 100 }`
  * `coincident`: `{ "id": 13, "type": "coincident", "p1": 1, "p2": 2 }`
  * `horizontalPoints` / `verticalPoints`: `{ "id": 14, "type": "horizontalPoints", "p1": 1, "p2": 2 }`
* `mates`: objek kosong `{}` jika tidak ada relasi assembly antar `part`.

---

## 6. Contoh File `.sketch` Minimal yang Valid (Persegi 100x50 mm)

Contoh ini bisa langsung disimpan sebagai `kotak.sketch` dan dibuka di MiniKarya:

```json
{
  "format": "minikarya",
  "version": 3,
  "created": "2026-12-02T06:00:00.000Z",
  "state": {
    "points": {
      "1": [0, 0],
      "2": [100, 0],
      "3": [100, 50],
      "4": [0, 50]
    },
    "entities": {
      "5": { "id": 5, "type": "line", "a": 1, "b": 2, "color": "#000000", "layer": 1 },
      "6": { "id": 6, "type": "line", "a": 2, "b": 3, "color": "#000000", "layer": 1 },
      "7": { "id": 7, "type": "line", "a": 3, "b": 4, "color": "#000000", "layer": 1 },
      "8": { "id": 8, "type": "line", "a": 4, "b": 1, "color": "#000000", "layer": 1 }
    },
    "constraints": {},
    "mates": {},
    "layers": [
      { "id": 1, "name": "Layer 1", "visible": true, "locked": false }
    ],
    "nextLayerId": 2,
    "nextId": 9
  },
  "view": {
    "cx": 50,
    "cy": 25,
    "zoom": 4
  }
}
```

---

## 7. Checklist untuk AI Pembuat File `.sketch`

1. Pastikan `format` adalah `"minikarya"` dan `version` adalah `3`.
2. Pastikan setiap ID di `points`, `entities`, dan `constraints` unik, dan `nextId` bernilai `maxId + 1`.
3. Pastikan koordinat menggunakan **mm** dengan sumbu **Y ke bawah (Y-down)**.
4. Pastikan semua ID point yang direferensikan oleh entity (`a`, `b`, `c`, `s`, `e`, `pts`, `p0`, `pw`, `ph`, `p`) benar-benar ada di dalam `state.points`, jika tidak entity tersebut akan diabaikan saat file dimuat.
