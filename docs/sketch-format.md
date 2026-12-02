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
* `single`: `true` untuk font single-line (seperti Hershey). Otomatis `true` bila `font` adalah keluarga Hershey.
* `tol` (number, opsional): toleransi "fit real curves" (`> 0`). Menentukan hasil konversi → Curve.
* `fitCurve` (boolean, opsional): `true` menandai objek memakai "fit real curves"; selamat lewat save+load.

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
* `notes` (array, opsional): komentar di dalam grup — tiap item `{ t, u, v }` (teks + posisi ternormalisasi). Selamat lewat save+load dan dikembalikan sebagai entity `note` saat ungroup.
* `gen` (object, opsional): identitas generator (mis. box maker, gear) — `{ kind, params }`. Membuat objek bisa di-edit ulang setelah reload.
* `tol` (number, opsional): toleransi "fit real curves" (`> 0`).
* `fitCurve` (boolean, opsional): `true` menandai objek memakai "fit real curves".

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
  "groundAt": { "u": 0, "v": 0, "wx": null, "wy": null },
  "width": null,
  "color": "#000000",
  "name": "Bracket A",
  "layer": 1
}
```
* `pose` (object): transformasi pose part — `tx`, `ty` (translasi mm) dan `rot` (rotasi). Ketiganya default `0`.
* `grounded` (boolean): `true` jika part di-ground (jangkar perakitan).
* `fixed` (boolean): `true` jika part terkunci posisinya (tidak bisa digerakkan).
* `groundAt` (object/null): penanda jangkar ground dalam koordinat lokal — `u`, `v` (titik referensi) dan `wx`, `wy` (opsional, titik dunia). Hanya relevan saat `grounded: true`.
* `width` (number/null): lebar part (`> 0`), dipakai generator/preview tertentu. `null` jika tidak dipakai.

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
```json
{
  "id": 11,
  "type": "image",
  "p0": 1,
  "pw": 2,
  "ph": 3,
  "guide": [],
  "src": "data:image/png;base64,...",
  "iw": 800,
  "ih": 600,
  "ratio": 1.3333,
  "color": "#000000",
  "layer": 1
}
```
* `src` (string, wajib): Data URL atau path gambar. Jika bukan string / kosong, entity diabaikan saat dimuat.
* `iw`, `ih` (number): dimensi asli gambar dalam piksel (default `0`).
* `ratio` (number): rasio aspek (default `1`).
* `guide` (array of entity IDs, opsional): garis guide pembingkai.
* `color`, `layer`: sama seperti entity umum.

### J. `array` (Pola Array / Clone)
Menyimpan `kind` (`"grid"`, `"polar"`, `"guide"`, atau `"clone"`), `params`, `masters` (array ID entity master), dan `shapes` (hasil snapshot polyline). Contoh array grid:
```json
{
  "id": 12,
  "type": "array",
  "kind": "grid",
  "params": { "cols": 3, "rows": 2, "dx": 20, "dy": 20 },
  "masters": [5],
  "shapes": [
    { "color": "#000000", "fill": null, "closed": true, "pts": [[0, 0], [10, 0], [10, 10], [0, 10]] }
  ],
  "color": "#000000",
  "layer": 1
}
```
* `kind`: `"grid"` (default), `"polar"`, `"guide"`, atau `"clone"`. Nilai lain dibaca sebagai `"grid"`.
* `params` (object): parameter pola, isinya bergantung pada `kind` (mis. `cols`/`rows`/`dx`/`dy` untuk grid; `count`/`radius`/`angle` untuk polar).
* `masters` (array of entity IDs): entity master yang dikloning. Boleh kosong jika array membawa snapshot sendiri.
* `shapes` (array, opsional): snapshot polyline hasil array. Tiap item: `color`, `fill` (`gray`/`yellow`/null), `closed` (boolean), dan `pts` (array `[x, y]` mm, minimal 2 titik).
* `curveSrc` (array, opsional): node Bézier sumber untuk array yang dibuat dari kurva (format sama dengan `curveSrc` pada `art`). Disimpan agar ungroup tetap bekerja setelah reload.
* `instances` (array, opsional, hanya `kind: "clone"`): matriks penempatan tiap instance — `m` (array 6 angka) dan `a` (anchor `[x, y]`, opsional).
* `guideId` (entity ID, opsional): guide milik array polar.
* `p0`, `pw`, `ph` (point ID, opsional): frame untuk array berbasis frame.
* `guide` (array of entity IDs, opsional): garis pembatas/guide.

---

## 5. `state.constraints` & `state.mates`

### 5a. `constraints`
Menyimpan relasi geometris antar point/entity. Loader mengenali **18 tipe** berikut (tipe lain diabaikan saat dimuat). Semua mereferensikan ID `point`/`entity`/`line` yang valid, jika tidak akan diabaikan.

| `type` | Referensi wajib | Catatan |
| --- | --- | --- |
| `fix` | `p` | Kunci titik di posisinya (jangkar). |
| `distance` | `p1`, `p2` | Jarak antar dua titik; `value` (mm) ikut disimpan. |
| `coincident` | `p1`, `p2` | Dua titik berimpit. |
| `horizontalPoints` | `p1`, `p2` | Dua titik segaris horizontal. |
| `verticalPoints` | `p1`, `p2` | Dua titik segaris vertikal. |
| `pointOn` | `p`, `entity` | Titik terletak pada entity. |
| `midpoint` | `p`, `entity` | Titik adalah titik tengah entity. |
| `aspect` | `entity`, `p0`, `pw`, `ph` | Rasio frame teks/gambar; `ratio` (`> 0`, default `1`). |
| `tangent` | `line`, `entity` | Garis menyinggung lingkaran/arc. |
| `tangentAt` | `line`, `entity`, `p` | Garis menyinggung arc tepat di titik `p`. |
| `pointDim` | `p`, `entity` | Dimensi titik-ke-entity; `value`, `side` ikut disimpan. |
| `radius` | `entity` | Jari-jari lingkaran/arc. |
| `horizontal` | `entity` | Garis horizontal. |
| `vertical` | `entity` | Garis vertikal. |
| `parallel` | `line1`, `line2` | Dua garis sejajar. |
| `perpendicular` | `line1`, `line2` | Dua garis tegak lurus. |
| `equal` | `line1`, `line2` | Dua garis sama panjang. |
| `angle` | `line1`, `line2` | Sudut antar dua garis; `value` (derajat) ikut disimpan. |

Contoh umum:
```json
"constraints": {
  "11": { "id": 11, "type": "fix", "p": 1 },
  "12": { "id": 12, "type": "distance", "p1": 1, "p2": 2, "value": 100 },
  "13": { "id": 13, "type": "coincident", "p1": 1, "p2": 2 },
  "14": { "id": 14, "type": "horizontalPoints", "p1": 1, "p2": 2 },
  "15": { "id": 15, "type": "radius", "entity": 4 },
  "16": { "id": 16, "type": "tangentAt", "line": 3, "entity": 5, "p": 2 }
}
```
* `distance` dan `pointDim` menyimpan `value` yang dibulatkan 2 desimal saat diserialisasi.
* Constraint `aspect` otomatis dibangun ulang per entity teks saat paste, jadi tidak perlu disalin manual.

### 5b. `mates` (relasi assembly antar `part`)
`mates` menyimpan sambungan antar dua `part` (`a` dan `b`). Objek kosong `{}` jika tidak ada assembly. Loader hanya menerima 4 `type`: `pin`, `slider`, `string`, `arc`. Semua `aRef`/`bRef` memakai koordinat lokal part `{ u, v }`.

```json
"mates": {
  "20": { "id": 20, "type": "pin", "a": 9, "aRef": { "u": 0, "v": 0 }, "b": 10, "bRef": { "u": 50, "v": 0 } }
}
```

* **`pin`** — dua penanda direkatkan (rotasi tetap bebas). Field: `a`, `aRef`, `b`, `bRef`.
* **`slider`** — penanda `b` bergerak di sepanjang tepi part `b`. Field tambahan `bEdge: { pl, i }` (indeks polyline & segmen pada part `b`).
* **`string`** — mate pengukur/jarak: dua penanda dengan panjang tali. Field tambahan `len` (`> 0`) dan `bRef`.
* **`arc`** — mate busur (mengukur rotasi). Field tambahan `bRef` dan opsional `startB: { x, y }`.

Mates hanya bertahan saat kedua part (`a` dan `b`) ikut termuat, dan referensi penanda (`aRef`/`bRef`) valid.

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
