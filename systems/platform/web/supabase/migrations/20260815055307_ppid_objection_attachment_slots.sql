begin;

alter table ppid.berkas_keberatan
  add column jenis_berkas varchar(30);

update ppid.berkas_keberatan
set jenis_berkas = 'dokumen_pendukung'
where jenis_berkas is null;

alter table ppid.berkas_keberatan
  alter column jenis_berkas set not null;

alter table ppid.berkas_keberatan
  drop constraint if exists uq_berkas_keberatan_id;

alter table ppid.berkas_keberatan
  add constraint ck_berkas_keberatan_jenis
  check (jenis_berkas in ('ktp', 'dokumen_pendukung'));

alter table ppid.berkas_keberatan
  add constraint uq_berkas_keberatan_jenis
  unique (keberatan_id, jenis_berkas);

update ppid.alembic_version
set version_num = '20260815_06'
where version_num = '20260727_05';

commit;;
