-- Chat attachments accept MinerU-supported documents up to 50 MiB per file.
-- Keep the application guard and both signed-upload buckets in sync.
update storage.buckets
set
  public = false,
  file_size_limit = 52428800
where id in ('agent-attachments', 'attachments-staging', 'attachments');
