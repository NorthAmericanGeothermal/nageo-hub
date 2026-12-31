-- Chat takes any file. `photo` holds the stored path of an attachment; file_name is set
-- for ordinary files and left empty for photos.
alter table public.chat_messages add column if not exists file_name text check (char_length(file_name) <= 200);
alter table public.chat_messages add column if not exists file_size bigint;
grant insert (file_name, file_size) on public.chat_messages to authenticated;
update storage.buckets set allowed_mime_types = null, file_size_limit = 52428800 where id = 'chat-photos';
