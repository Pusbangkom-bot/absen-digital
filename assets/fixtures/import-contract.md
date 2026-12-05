# Proposed import template contract (PO review)
Claude Code must create real downloadable XLSX templates in implementation using ExcelJS; these are provisional headers, not a final import schema. All examples are synthetic. NIP column must be formatted as TEXT before entry; validate 18-digit identifiers and reject numeric precision loss, not infer digits. Parse dates explicitly (ISO YYYY-MM-DD or actual Excel date cell), time HH:mm 24h local WIB. Preview and validate all rows, report row number and reason, block invalid imports or use explicit approved partial mode, confirmation before transaction.

Master pegawai: Nama, NIP, Jabatan, Unit Kerja, Tingkat Jabatan, Golongan, Status (Aktif/Nonaktif). Internal master should use authorized identifiers only. Additional metadata optional after review; never calculate DOB from invalid NIP.

Jadwal mapel: Tanggal, Waktu Mulai, Waktu Selesai, Mata Pelatihan. Pengajar per sesi can be selected from master in admin after import; an Excel column for teacher mapping/multiple teachers is an open decision. Reject duplicate identical rows and dates out of range, validate overlaps with PO policy.

No Excel export of attendance. CSV fixtures are for developer testing only, not an alternative to XLSX import requirement.
